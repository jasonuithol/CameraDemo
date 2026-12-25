import { FINGERTIPS, createTracker } from './tracker.js';
import { PALM_RADIUS, TIP_RADIUS, change, createUI, distanceToSegment, load, settings, toScreen, videoRect, visiblePart } from './settings.js';

const $ = id => document.getElementById(id);
const canvas = $('canvas'), ctx = canvas.getContext('2d'), video = $('video');

// Tuning. Distances and speeds are in units of the screen's shorter side.
const LIVES = 3;
const GRAVITY = 0.75;
const ORB_RADIUS = 0.07;
const MIN_SLASH_SPEED = 0.7;  // slower than this and a hand passes straight through
const SMOOTHING = 0.65;       // 1 = raw tracking, lower = steadier but laggier
const MAX_JUMP = 0.5;         // a bigger move in one camera frame is a tracking glitch, not a swipe
const LOST_SECONDS = 0.7;     // pause after losing sight of the player this long
const SPEEDS = ['50', '75', '100', '125', '150', '200'];   // percent, chosen in settings
const SIDE_WIDTH = 0.2;       // outer share of the playable area that counts as a side
const SIDE_CHANCE = 0.7;      // how often a throw starts at a side
const STAY_CHANCE = 0.65;     // how often a throw from a side also lands on that side
const WAVE_EVERY = 50;        // points between bonus waves
const WAVE = ['mine', 'mine', 'heart', 'mine', 'mine'];   // thrown in this order
const WAVE_GAP = 0.2;         // seconds between throws in a wave
const COLORS = ['#5eead4', '#fbbf24', '#a78bfa', '#60a5fa', '#f472b6'];

let W = 0, H = 0, S = 0;
let tracker = null, mouse = null, points = null;
let state = 'intro';          // intro | ready | playing | paused | over
let wave = [], waveIn = 0;    // bonus throws still to come
let hands = {}, orbs = [], bits = [];
let score = 0, lives = LIVES, best = 0, elapsed = 0, spawnIn = 0, flash = 0;
let lastSeen = 0, lastFrame = performance.now(), audio = null;
try { best = Number(localStorage.getItem('orb-slash-best')) || 0; } catch { /* storage blocked */ }

function resize() {
  const dpr = Math.min(devicePixelRatio, 2);
  W = innerWidth; H = innerHeight; S = Math.min(W, H);
  canvas.width = W * dpr; canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
addEventListener('resize', resize);
resize();

// ---------- settings ----------
settings.speed = load('speed', SPEEDS, '100');
const ui = createUI({
  ctx, video, beep,
  view: () => ({ W, H, S, area: reachable(), rect: videoRect(video, W, H), tracker, mouse }),
  onZoom: () => { hands = {}; },   // positions on screen all shift, which is not a swipe
});
const { text, circle } = ui;
function changeSpeed(step) {
  change('speed', SPEEDS[SPEEDS.indexOf(settings.speed) + step] ?? settings.speed);
}
function openSettings() { pause(); ui.open(); }

// ---------- input ----------
// The playable area: the part of the window where hands can be seen.
function reachable() {
  return tracker ? visiblePart(videoRect(video, W, H), W, H) : { x: 0, y: 0, w: W, h: H };
}
function readInput(now) {
  if (mouse) {
    lastSeen = now;
    if (mouse.moved) { mouse.moved = false; moveHand('mouse', { palm: mouse, joints: null }, now, 1); }
    return;
  }
  const frame = tracker?.poll(now);
  if (!frame) return;
  points = frame.points;
  if (points || Object.keys(frame.hands).length) lastSeen = now;
  const rect = videoRect(video, W, H);
  for (const name of ['a', 'b']) {
    const hand = frame.hands[name];
    if (!hand) { delete hands[name]; continue; }
    moveHand(name, {
      palm: toScreen(hand.palm, rect),
      joints: hand.joints?.map(p => toScreen(p, rect)) ?? null,
    }, now, SMOOTHING);
  }
}

// Each hand has several blades: the palm, plus five fingertips when fingers are visible.
function moveHand(name, target, now, smoothing) {
  let old = hands[name];
  if (old && (now - old.time > 250 || name !== 'mouse' &&
      Math.hypot(target.palm.x - old.blades.palm.x, target.palm.y - old.blades.palm.y) > MAX_JUMP * S)) old = null;
  const ease = (from, to) => from
    ? { x: from.x + (to.x - from.x) * smoothing, y: from.y + (to.y - from.y) * smoothing }
    : { x: to.x, y: to.y };
  const joints = target.joints?.map((p, i) => ease(old?.joints?.[i], p)) ?? null;
  const tips = { palm: ease(old?.blades.palm, target.palm) };
  if (joints) for (const id of FINGERTIPS) tips[id] = joints[id];

  const blades = {}, swipes = [];
  const dt = old ? Math.max((now - old.time) / 1000, 1 / 120) : 1;
  for (const [id, p] of Object.entries(tips)) {
    const from = old?.blades[id];
    const r = id === 'palm' ? PALM_RADIUS : TIP_RADIUS;
    blades[id] = { ...p, r, trail: from ? [...from.trail, { x: from.x, y: from.y, time: now }] : [] };
    if (from && Math.hypot(p.x - from.x, p.y - from.y) / S / dt > MIN_SLASH_SPEED) swipes.push([from, p, r]);
  }
  hands[name] = { time: now, joints, blades };
  for (const swipe of swipes) if (state === 'playing') slash(...swipe);
}

// Test the whole path since the last camera frame, so fast swipes can't skip an orb.
function slash(a, b, radius) {
  for (const orb of orbs) {
    if (!orb.hit && distanceToSegment(orb, a, b) < (orb.r + radius) * S) {
      orb.hit = true;
      burst(orb);
      if (orb.kind === 'mine') { loseLife(); beep(90, 0.35, 'sawtooth'); }
      else if (orb.kind === 'heart') {
        lives++;
        bits.push({ x: orb.x, y: orb.y, vx: 0, vy: -S * 0.5, life: 1.5, label: '+1 life' });
        beep(990, 0.5, 'sine');
      } else {
        score++;
        if (score % WAVE_EVERY === 0) { wave = [...WAVE]; waveIn = 0; }
        beep(480 + Math.random() * 300, 0.12, 'triangle');
      }
      if (state !== 'playing') return;
    }
  }
}

// ---------- rules ----------
function start() {
  state = 'playing';
  score = 0; lives = LIVES; elapsed = 0; spawnIn = 0.5;
  orbs = []; bits = []; wave = [];
}

function loseLife() {
  flash = 1;
  if (--lives > 0) return;
  state = 'over';
  orbs = [];
  if (score > best) {
    best = score;
    try { localStorage.setItem('orb-slash-best', best); } catch { /* storage blocked */ }
  }
}

// Orbs fly anywhere in the playable area, edge to edge, favouring the sides.
function spawn(kind = Math.random() < Math.min(0.12 + elapsed / 400, 0.3) ? 'mine' : 'orb') {
  const area = reachable(), r = ORB_RADIUS * S;
  const place = share => area.x + r + share * (area.w - 2 * r);
  const atSide = right => right ? 1 - Math.random() * SIDE_WIDTH : Math.random() * SIDE_WIDTH;
  const right = Math.random() < 0.5, fromSide = Math.random() < SIDE_CHANCE;
  const stays = fromSide && Math.random() < STAY_CHANCE;
  const x = place(fromSide ? atSide(right) : Math.random());
  const landing = place(stays ? atSide(right) : Math.random());
  const climb = area.h * (0.45 + Math.random() * 0.55);   // up to touching the top edge
  const vy = -Math.sqrt(2 * GRAVITY * S * climb);
  const airtime = 2 * -vy / (GRAVITY * S);
  orbs.push({
    x, y: area.y + area.h + r, vx: (landing - x) / airtime, vy,
    r: ORB_RADIUS, spin: Math.random() * 6,
    kind,
    color: COLORS[Math.floor(Math.random() * COLORS.length)],
  });
}

// Keep orbs in the same relative place when the zoom or window size changes mid-round.
let lastArea = null;
function followArea() {
  const a = reachable(), b = lastArea;
  lastArea = a;
  if (!b || (a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h)) return;
  for (const orb of orbs) {
    orb.x = a.x + (orb.x - b.x) * a.w / b.w; orb.vx *= a.w / b.w;
    orb.y = a.y + (orb.y - b.y) * a.h / b.h; orb.vy *= a.h / b.h;
  }
}

function update(dt) {
  const bottom = lastArea.y + lastArea.h;
  elapsed += dt;
  spawnIn -= dt;
  waveIn -= dt;
  if (wave.length && waveIn <= 0) {
    spawn(wave.shift());
    waveIn = WAVE_GAP;
    spawnIn = Math.max(spawnIn, 1);   // hold ordinary throws back so the wave stands out
  }
  if (spawnIn <= 0) {
    spawn();
    spawnIn = Math.max(0.45, 1.4 - elapsed / 60) * (0.7 + Math.random() * 0.6);
  }
  for (const orb of orbs) {
    orb.vy += GRAVITY * S * dt;
    orb.x += orb.vx * dt; orb.y += orb.vy * dt; orb.spin += dt * 2;
    if (!orb.hit && orb.vy > 0 && orb.y > bottom + orb.r * S) {
      orb.hit = true;
      if (orb.kind === 'orb') { loseLife(); beep(160, 0.2, 'square'); }
      if (state !== 'playing') return;
    }
  }
  orbs = orbs.filter(o => !o.hit);
}

function burst(orb) {
  for (let i = 0; i < 18; i++) {
    const angle = Math.random() * Math.PI * 2, v = S * (0.1 + Math.random() * 0.5);
    bits.push({ x: orb.x, y: orb.y, vx: Math.cos(angle) * v, vy: Math.sin(angle) * v,
      life: 1, color: orb.kind === 'orb' ? orb.color : '#ff4d5e' });
  }
}

function beep(freq, length, type) {
  if (!audio) return;
  const osc = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime;
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  osc.frequency.exponentialRampToValueAtTime(freq / 2, t + length);
  gain.gain.setValueAtTime(0.15, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + length);
  osc.connect(gain).connect(audio.destination);
  osc.start(t); osc.stop(t + length);
}

// ---------- drawing ----------
function drawOrb(orb) {
  const r = orb.r * S;
  if (orb.kind === 'heart') {
    ctx.save(); ctx.translate(orb.x, orb.y); ctx.scale(r, r);
    ctx.beginPath(); ctx.moveTo(0, 0.95);
    ctx.bezierCurveTo(-1.5, -0.1, -0.9, -1.15, 0, -0.45);
    ctx.bezierCurveTo(0.9, -1.15, 1.5, -0.1, 0, 0.95);
    ctx.closePath();
    ctx.fillStyle = '#ff6b9d'; ctx.fill();
    ctx.lineWidth = 0.12; ctx.lineJoin = 'round'; ctx.strokeStyle = '#fff'; ctx.stroke();
    ctx.restore();
  } else if (orb.kind === 'mine') {
    ctx.save(); ctx.translate(orb.x, orb.y); ctx.rotate(orb.spin);
    ctx.beginPath();
    for (let i = 0; i < 20; i++) {
      const a = i / 20 * Math.PI * 2, d = i % 2 ? r * 0.75 : r * 1.15;
      ctx.lineTo(Math.cos(a) * d, Math.sin(a) * d);
    }
    ctx.closePath(); ctx.fillStyle = '#ff4d5e'; ctx.fill();
    ctx.restore();
    circle(orb.x, orb.y, r * 0.6, '#2b0a12');
    text('!', orb.x, orb.y, r * 0.9, '#ff4d5e');
  } else {
    circle(orb.x, orb.y, r, orb.color);
    circle(orb.x - r * 0.3, orb.y - r * 0.35, r * 0.25, '#ffffffb0');
  }
}

function drawHands(now) {
  for (const { joints, blades } of Object.values(hands)) {
    ctx.lineCap = 'round';
    for (const blade of Object.values(blades)) {
      blade.trail = blade.trail.filter(p => now - p.time < 180);
      const path = [...blade.trail, blade];
      for (let i = 1; i < path.length; i++) {
        ctx.strokeStyle = `rgba(255,255,255,${i / path.length * 0.6})`;
        ctx.lineWidth = i / path.length * blade.r * S;
        ctx.beginPath(); ctx.moveTo(path[i - 1].x, path[i - 1].y);
        ctx.lineTo(path[i].x, path[i].y); ctx.stroke();
      }
    }
    ui.drawHand({ palm: blades.palm, joints });
  }
}

// ---------- buttons ----------
// Every button works by holding a hand on it, or by clicking it.
function buttons() {
  const list = [], y = H * 0.42, r = S * 0.095;
  if (ui.page) {
    const low = { y: H * 0.72, r: S * 0.1, repeat: true };
    return ui.pageButtons(0.36, [
      { id: 'slower', label: 'Slower', x: W / 2 - S * 0.3, ...low, off: settings.speed === SPEEDS[0], action: () => changeSpeed(-1) },
      { id: 'faster', label: 'Faster', x: W / 2 + S * 0.3, ...low, off: settings.speed === SPEEDS.at(-1), action: () => changeSpeed(1) },
    ]);
  }
  if (state === 'paused') {
    list.push({ id: 'resume', label: 'Resume', x: W / 2, y, r: S * 0.13, action: resume });
    list.push({ id: 'restart', label: 'Restart', x: W / 2 - S * 0.38, y, r, action: start });
  } else if (state === 'ready' || state === 'over') {
    list.push({ id: 'start', label: state === 'over' ? 'Again' : 'Start', x: W / 2, y, r: S * 0.13, action: start });
  }
  list.push(ui.cog(openSettings));
  return list;
}
function pause() { if (state === 'playing') state = 'paused'; }
function resume() { if (state === 'paused') state = 'playing'; }

canvas.addEventListener('pointerdown', e => ui.click(buttons(), e.clientX, e.clientY));

function drawMenu() {
  if (ui.page) {
    ui.drawPage();
    if (ui.page === 'settings') {
      text('Speed', W / 2, H * 0.67, S * 0.04, '#c7d0ee');
      text(`${settings.speed}%`, W / 2, H * 0.74, S * 0.075);
    }
    return;
  }
  if (state === 'over') text(`Game over: ${score}`, W / 2, H * 0.17, S * 0.1);
  if (state === 'paused') text('Paused', W / 2, H * 0.17, S * 0.1);
  text('Hold a hand on a button', W / 2, H * 0.66, S * 0.04);
}

function loop(now) {
  const dt = Math.min((now - lastFrame) / 1000, 0.05);
  lastFrame = now;
  readInput(now);
  ui.drawCamera(W, H, points);

  const lost = now - lastSeen > LOST_SECONDS * 1000;
  followArea();
  ui.run(dt);
  if (state === 'playing' && !lost) update(dt * settings.speed / 100);
  ctx.save();
  ctx.beginPath(); ctx.rect(lastArea.x, lastArea.y, lastArea.w, lastArea.h); ctx.clip();
  orbs.forEach(drawOrb);
  ctx.restore();
  for (const b of bits) {
    if (!b.label) b.vy += GRAVITY * S * dt;
    b.x += b.vx * dt; b.y += b.vy * dt; b.life -= dt * 1.6;
    if (b.life > 0 && b.label) text(b.label, b.x, b.y, S * 0.06, '#ff9dbd');
    else if (b.life > 0) circle(b.x, b.y, S * 0.012 * b.life, b.color);
  }
  bits = bits.filter(b => b.life > 0);
  if (ui.page || (state !== 'playing' && state !== 'intro')) drawMenu();
  ui.runButtons(buttons(), Object.values(hands).flatMap(hand => Object.values(hand.blades)), dt);
  drawHands(now);
  if (tracker && lost && ui.page !== 'calibrating') text(state === 'playing' ? 'Paused: step into view' : "Can't see you yet", W / 2, H * 0.94, S * 0.05, '#fbbf24');
  if (flash > 0) {
    ctx.fillStyle = `rgba(255,60,80,${flash * 0.35})`; ctx.fillRect(0, 0, W, H);
    flash -= dt * 3;
  }

  document.body.dataset.state = ui.page ?? state;
  $('intro').hidden = state !== 'intro' || !!ui.page;
  $('hud').hidden = state === 'intro' || !!ui.page;
  $('score').textContent = score;
  $('best').textContent = best;
  $('lives').textContent = lives > 6 ? `♥ × ${lives}` : '♥'.repeat(lives) + '♡'.repeat(Math.max(0, LIVES - lives));
  requestAnimationFrame(loop);
}

// ---------- startup ----------
function begin() {
  audio = new AudioContext();
  state = 'ready';
  lastSeen = performance.now();
}

const cameraErrors = {
  NotAllowedError: 'Camera access was blocked. Allow it from the address bar, then try again.',
  NotFoundError: 'No webcam found. Plug one in and try again.',
  NotReadableError: 'The webcam is busy. Close other apps using it and try again.',
};

$('camera').onclick = async () => {
  const status = $('status');
  $('camera').disabled = $('mouse').disabled = true;
  status.className = '';
  status.textContent = 'Starting camera and loading the tracking model…';
  try {
    tracker = await createTracker(video);
    begin();
  } catch (err) {
    console.error(err);
    status.className = 'error';
    status.textContent = cameraErrors[err.name] ?? `Couldn't start tracking: ${err.message}`;
    $('camera').disabled = $('mouse').disabled = false;
  }
};

$('mouse').onclick = e => {
  mouse = { x: e.clientX, y: e.clientY, moved: false };
  addEventListener('pointermove', ev => Object.assign(mouse, { x: ev.clientX, y: ev.clientY, moved: true }));
  begin();
};

addEventListener('keydown', e => {
  if (ui.key(e)) return;
  if (e.code === 'Escape' && !e.repeat) {
    if (state === 'paused') resume();
    else pause();
  }
  if (e.code === 'Space' && !ui.page && ['ready', 'over', 'paused'].includes(state)) {
    e.preventDefault();
    state === 'paused' ? resume() : start();
  }
});

requestAnimationFrame(loop);
