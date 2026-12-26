import { createTracker } from './tracker.js';
import { createUI, settings, toScreen, videoRect, visiblePart } from './settings.js';
import { BALL_R, PADDLE_R, REACH, WALL_Z, serve, step } from './tennis-physics.js';
import * as duel from './tennis-match.js';
import * as trio from './tennis-trio.js';
import { createAI } from './tennis-ai.js';
import { createArena } from './arena.js';

const $ = id => document.getElementById(id);
const canvas = $('canvas'), ctx = canvas.getContext('2d'), video = $('video');

// Where the court is seen from; tilt is how far it looks down, in radians. The view is low in menus
// and settings, where the paddle has to reach the whole screen, and rises during play to show the
// ball's flight.
const LOW = { y: 1.6, z: -3.2, tilt: 0 }, HIGH = { y: 3.6, z: -4.2, tilt: 0.32 };
const RISE_SECONDS = 0.8;
// Difficulty is the radius of your paddle. The computer always plays its best, with a hard-sized one.
const SIZES = { easy: PADDLE_R * 2, normal: PADDLE_R * 1.5, hard: PADDLE_R };
const COURT = { x: 3.2, wall: 4 };         // half width, and wall height
// Steadying: a slow hand is smoothed a lot, which hides tremble; a fast one hardly at all, so
// swings don't lag. Frequencies are in Hz: lower is steadier, and SWING adds some per m/s of speed.
const STEADY = 1.2, SWING = 3, SPEED_CUTOFF = 3;
const ARM_SWING = 1;                       // instead of SWING when only the arm is seen, as it's less exact
const RAISED = 0.4;                        // how high in the picture (0 is the top) a hand must be to take over the paddle
const GUESS_HEIGHT = 0.1;                  // share of a guessed arm's height to believe per picture: it is mostly noise
const GLIDE = 0.02;                        // seconds to glide to each new position, as the screen is faster than the camera
const HAND_AREA = { left: 0.15, right: 0.85, top: 0.12, bottom: 0.8 };  // part of the drawing area that covers the full reach
const HOLD_SECONDS = 1, LOST_SECONDS = 0.7, STEP = 1 / 240;
const ARENA_TURN = 90;                     // seconds for the three-player arena to go round once
const RESUME_SECONDS = 3;                  // countdown when settings close during play

let W, H, F;                               // size of the drawing area and focal length, in pixels
let eye = LOW, rise = 0;                   // the view now, and how far it is from LOW (0) to HIGH (1)
let size = PADDLE_R, shown = PADDLE_R;     // your paddle in this game, and as drawn: it grows as play starts
let mouseAt = null;                        // last mouse position in the window
let left = 0, top = 0, picture;            // the drawing area's corner in the window; the camera picture within it
let state = 'intro';                       // intro | menu | serving | playing | over
let mode = 'wall';                         // wall | easy | normal | hard | trio-easy | trio-normal | trio-hard
let rules = null, match = null, opponents = [],   // rules: duel or trio
  unused = 0;   // unused: time not yet simulated
let banner = null;                         // { text, life }
let tracker = null, mouse = false, audio = null;
let paddle = { x: 0, y: 1.3, vx: 0, vy: 0, angle: 0, aim: 'left' };
const goal = { x: 0, y: 1.3, sx: 0, sy: 0, rawX: 0, rawY: 1.3, time: 0 };   // where the hand wants the paddle
let raised = 0;                            // camera frames the other hand has been clearly higher
let resumeIn = 0;
const drawArena = createArena();
let arenaAngle = 0;
let slot = null;                           // which of the tracker's hands is playing
let hand = null;                           // last seen playing hand, in 0..1 of the picture
let ball = null, hits = 0, best = 0, held = {}, armed = true, wait = 0, spot = null;
let lastSeen = 0, lastFrame = performance.now();
try { best = Number(localStorage.getItem('tennis-best')) || 0; } catch { /* storage blocked */ }

function resize() {
  const dpr = Math.min(devicePixelRatio, 2);
  canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  layout();
}
// Everything is drawn within the part of the window the camera can see.
function layout() {
  const rect = videoRect(video, innerWidth, innerHeight), area = visiblePart(rect, innerWidth, innerHeight);
  left = area.x; top = area.y; W = area.w; H = area.h;
  picture = { ...rect, x: rect.x - left, y: rect.y - top };
  F = focal(eye, shown);
}
// Zoomed so the paddle's full reach fits across.
const focal = (from, radius = PADDLE_R) => Math.min(H * 0.94, W / 2 * -from.z / (REACH.x + radius + 0.1));
addEventListener('resize', resize);
resize();

const ui = createUI({
  ctx, video, beep,
  view: () => ({ W, H, S: Math.min(W, H), area: { x: 0, y: 0, w: W, h: H }, rect: picture, tracker, mouse, corner: cogPlace() }),
  onZoom: layout,
  onClose: () => { if (inPlay()) resumeIn = RESUME_SECONDS; },
});
const { text } = ui;

// The cog sits where the paddle can always get to: above its furthest top right position.
function cogPlace() {
  const r = Math.min(W, H) * 0.07, furthest = pointerAt(REACH.x, REACH.high);
  return { x: furthest.x, y: Math.max(r + 12, furthest.y - r), r, reach: furthest };
}

function project(x, y, z, from = eye, f = F) {
  const up = y - from.y, away = z - from.z, cos = Math.cos(from.tilt), sin = Math.sin(from.tilt);
  const k = f / (away * cos - up * sin);
  return { x: W / 2 + x * k, y: H / 2 - (up * cos + away * sin) * k, k };
}
// Buttons are pressed by where the paddle is in the low view, so they can be reached during play too.
const pointerAt = (x, y) => project(x, y, 0, LOW, focal(LOW));

// What the player is pointing at: the mouse itself, or the paddle as the low view has it.
const pointer = () => mouseAt && inPlay() ? { x: mouseAt.x - left, y: mouseAt.y - top } : pointerAt(paddle.x, paddle.y);

// Where the paddle is drawn. The high view would keep it far below the cog, so on nearing that
// corner it flies up to the pointer. No shot arrives that high, so it never leaves the ball.
function paddleSpot() {
  const p = project(paddle.x, paddle.y, 0), to = pointer(), cog = cogPlace();
  const near = clamp((3 - Math.hypot(to.x - cog.x, to.y - cog.y) / cog.r) / 2, 0, 1), part = near * near * (3 - 2 * near);
  return { x: p.x + (to.x - p.x) * part, y: p.y + (to.y - p.y) * part, k: p.k };
}

function moveEye(dt) {
  const before = rise;
  rise = clamp(rise + (inPlay() && !ui.page ? dt : -dt) / RISE_SECONDS, 0, 1);
  const part = rise * rise * (3 - 2 * rise);
  shown = PADDLE_R + (size - PADDLE_R) * part;
  if (rise === before) return;
  const mix = key => LOW[key] + (HIGH[key] - LOW[key]) * part;
  eye = { y: mix('y'), z: mix('z'), tilt: mix('tilt') };
  F = focal(eye, shown);
  if (mouseAt) {                           // keep the paddle under a resting mouse
    const at = underMouse();
    Object.assign(goal, at); Object.assign(paddle, at);
  }
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- input ----------
const smoothed = (from, to, cutoff, dt) => from + (to - from) * (1 - Math.exp(-2 * Math.PI * cutoff * dt));

// Where the paddle should go. steady is for a tracked hand; a mouse needs no help.
function movePaddle(x, y, now, steady, swing = SWING) {
  x = clamp(x, -REACH.x, REACH.x); y = clamp(y, REACH.low, REACH.high);
  const dt = clamp((now - goal.time) / 1000, 1 / 120, 0.2);
  if (steady) {
    // Speed of the raw hand, itself smoothed, decides how much to trust the new position.
    goal.sx = smoothed(goal.sx, (x - goal.rawX) / dt, SPEED_CUTOFF, dt);
    goal.sy = smoothed(goal.sy, (y - goal.rawY) / dt, SPEED_CUTOFF, dt);
    const cutoff = STEADY + swing * Math.hypot(goal.sx, goal.sy);
    goal.rawX = x; goal.rawY = y;
    x = smoothed(goal.x, x, cutoff, dt); y = smoothed(goal.y, y, cutoff, dt);
  }
  Object.assign(paddle, { vx: (x - goal.x) / dt, vy: (y - goal.y) / dt });
  Object.assign(goal, { x, y, time: now });
  if (!steady) Object.assign(paddle, { x, y });
}
function glidePaddle(dt) {
  const part = 1 - Math.exp(-dt / GLIDE);
  paddle.x += (goal.x - paddle.x) * part;
  paddle.y += (goal.y - paddle.y) * part;
}

function readHand(now) {
  const frame = tracker?.poll(now);
  if (!frame) return;
  const hands = Object.entries(frame.hands).map(([slot, h]) => ({ ...h, slot })).sort((a, b) => a.palm.y - b.palm.y);
  if (!hands.length) return;
  // Before a rally the raised hand gets the paddle. During one, stay with the same hand: if it
  // drops out of sight for a moment, wait for it rather than jump to the other one.
  const inRally = inPlay() && !ui.page && hand && now - lastSeen < 500;
  let chosen = hands[0];
  if (inRally) {
    for (const h of hands) if (h.guess) h.palm = { x: h.palm.x, y: hand.y + (h.palm.y - hand.y) * GUESS_HEIGHT };
    const far = h => Math.hypot(h.palm.x - hand.x, h.palm.y - hand.y);
    // An arm's position can be wildly wrong for a moment, so it may only move as fast as a real swing.
    const near = h => far(h) < (h.joints ? 0.4 : 0.1 + (now - lastSeen) / 1000 * 2.5);
    chosen = hands.find(h => h.slot === slot && near(h)) ?? hands.find(h => far(h) < 0.12);
    if (!chosen) return;
  }
  // Three-player tennis can call for the other hand: raise it high, above the first one, to swap.
  // Not while a ball is arriving, as reaching down for it would look the same.
  const arriving = match?.to === 0 && ball && ball.vz < 0 && ball.z / -ball.vz < 0.6;
  if (inRally && rules === trio && mode !== 'wall' && !arriving && hands[0].joints &&
      hands[0].palm.y < Math.min(RAISED, chosen.palm.y - 0.15)) {
    if (++raised >= 10) { chosen = hands[0]; raised = 0; }
  } else raised = 0;
  hand = chosen.palm;
  slot = chosen.slot;
  lastSeen = now;
  const a = HAND_AREA, at = toScreen(hand, picture);
  const across = (at.x / W - a.left) / (a.right - a.left), down = (at.y / H - a.top) / (a.bottom - a.top);
  movePaddle((across * 2 - 1) * REACH.x, REACH.high - down * (REACH.high - REACH.low), now, true, chosen.joints ? SWING : ARM_SWING);
  if (chosen.joints) {   // lean the paddle the way the hand leans
    const [wrist, , , , , , , , , knuckle] = chosen.joints;
    paddle.aim = thumbSide(chosen.joints) ?? paddle.aim;
    const lean = Math.atan2((knuckle.x - wrist.x) * video.videoWidth, (wrist.y - knuckle.y) * video.videoHeight);
    paddle.angle += (clamp(lean, -1.6, 1.6) - paddle.angle) * 0.4;
  }
}

// Which side the thumb would be on if the hand were upright, however it is tilted now.
// Null when the hand is too edge-on to tell. Turning the hand over changes the side.
function thumbSide(joints) {
  const at = i => ({ x: joints[i].x * video.videoWidth, y: joints[i].y * video.videoHeight });
  const wrist = at(0), middle = at(9), index = at(5), little = at(17);
  const up = { x: middle.x - wrist.x, y: middle.y - wrist.y };
  const across = ((index.x - little.x) * -up.y + (index.y - little.y) * up.x) / (up.x ** 2 + up.y ** 2);
  return Math.abs(across) < 0.25 ? null : across > 0 ? 'right' : 'left';
}

// Clicking with any mouse button changes the aim, unless it's on one of the game's buttons.
// mousedown, as pointerdown misses a second button pressed while the first is still down.
addEventListener('mousedown', e => {
  if (!mouse || !inPlay() || ui.page) return;
  if (uiButtons().some(b => Math.hypot(e.clientX - left - b.x, e.clientY - top - b.y) < b.r)) return;
  paddle.aim = paddle.aim === 'left' ? 'right' : 'left';
});
// A right click is just a click in three-player tennis: no browser menu to interrupt play.
addEventListener('contextmenu', e => { if (inPlay() && mode.startsWith('trio-')) e.preventDefault(); });
addEventListener('pointermove', e => {
  if (!mouse) return;
  mouseAt = { x: e.clientX, y: e.clientY };
  const at = underMouse();
  movePaddle(at.x, at.y, performance.now(), false);
});
// The spot in the paddle's plane that the mouse points at.
function underMouse() {
  const across = (mouseAt.x - left - W / 2) / F, up = (H / 2 - (mouseAt.y - top)) / F;
  const cos = Math.cos(eye.tilt), sin = Math.sin(eye.tilt), away = -eye.z / (cos + up * sin);
  return {
    x: clamp(across * away, -REACH.x, REACH.x),
    y: clamp(eye.y + (up * cos - sin) * away, REACH.low, REACH.high),
  };
}

// ---------- rules ----------
const inPlay = () => state === 'playing' || state === 'serving';

function start(chosen = mode) {
  mode = chosen;
  held = {}; resumeIn = 0; ball = null; spot = null; banner = null; hits = 0;
  size = SIZES[mode.replace('trio-', '')] ?? PADDLE_R;    // practice has no levels
  if (mode === 'wall') { state = 'serving'; wait = 1; return; }
  const three = mode.startsWith('trio-');
  rules = three ? trio : duel;
  opponents = Array.from({ length: three ? 2 : 1 }, () => createAI());
  match = rules.createMatch({ seed: Date.now() | 0, sizes: [size, ...opponents.map(() => PADDLE_R)] });
  unused = 0;
  state = 'playing';
}
function finish() { state = 'over'; armed = false; }
function showMenu() { state = 'menu'; armed = false; ball = null; }

function advance(dt) {
  if (mode === 'wall') practise(dt); else playMatch(dt);
}

// Who a side is, to the person playing here (always player 0).
const nameOf = side => side === 0 ? 'You' : rules === duel ? 'Computer' : side === 1 ? 'Left' : 'Right';

// The other players' inputs come from the computer, and could come from anywhere.
function playMatch(dt) {
  let wrong = null;                   // who just hit the wrong way
  for (unused += dt; unused >= duel.TICK && state === 'playing'; unused -= duel.TICK) {
    const inputs = [paddle, ...opponents.map((think, i) => think(rules.viewFrom(match, i + 1), duel.TICK))];
    for (const { type, side } of rules.stepMatch(match, inputs)) {
      if (type === 'hit' || type === 'serve') beep([520, 400, 460][side], 0.09);
      if (type === 'floor') beep(180, 0.07);
      if (type === 'warning') beep(140, 0.7, 'square', 0.12);                       // the buzzer
      if (type === 'switch') { beep(1050, 1.2, 'sine', 0.3); beep(2620, 0.7, 'sine', 0.12); }   // the bell
      if (type === 'wrong') wrong = side;
      if (type === 'point') {
        const why = wrong === null ? '' : wrong === 0 ? 'Wrong way! ' : `${nameOf(wrong)} hit the wrong way! `;
        wrong = null;
        banner = { text: why + (side === 0 ? 'Your point' : `${nameOf(side)}'s point`), life: 1.4 };
        beep(side === 0 ? 780 : 110, 0.35);
      }
      if (type === 'over') { banner = null; finish(); }
    }
  }
}

function practise(dt) {
  if (state === 'serving') {
    wait -= dt;
    if (wait <= 0) { ball = serve(); state = 'playing'; }
    return;
  }
  for (let t = dt; t > 0 && state === 'playing'; t -= STEP) {
    const event = step(ball, paddle, Math.min(t, STEP), hits);
    if (event === 'hit') { hits++; beep(520, 0.09); }
    if (event === 'wall') { spot = { x: ball.x, y: ball.y, life: 1 }; beep(300, 0.09); }
    if (event === 'floor') beep(180, 0.07);
    if (event === 'missed') {
      finish();
      beep(110, 0.4);
      if (hits > best) {
        best = hits;
        try { localStorage.setItem('tennis-best', best); } catch { /* storage blocked */ }
      }
    }
  }
}

function beep(freq, length, type = 'triangle', volume = 0.2) {
  if (!audio) return;
  const osc = audio.createOscillator(), gain = audio.createGain(), t = audio.currentTime;
  osc.type = type; osc.frequency.value = freq;
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + length);
  osc.connect(gain).connect(audio.destination);
  osc.start(t); osc.stop(t + length);
}

// ---------- drawing ----------
function line(a, b, color, width = 2) {
  const p = project(...a), q = project(...b);
  ctx.strokeStyle = color; ctx.lineWidth = width;
  ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
}
function shape(corners, color) {
  ctx.beginPath();
  for (const c of corners) { const p = project(...c); ctx.lineTo(p.x, p.y); }
  ctx.closePath(); ctx.fillStyle = color; ctx.fill();
}
function shadow(x, z, r) {
  const p = project(x, 0, z), near = project(x, 0, z - r), far = project(x, 0, z + r);
  ctx.beginPath(); ctx.ellipse(p.x, p.y, r * p.k, Math.max(1, (near.y - far.y) / 2), 0, 0, Math.PI * 2);
  ctx.fillStyle = '#0007'; ctx.fill();
}
// Surfaces let the camera picture show through, when there is one.
const surface = color => color + (tracker && settings.video === 'on' ? '99' : '');

function drawCourt() {
  if (state === 'intro') return;
  if (mode.startsWith('trio-') && state !== 'menu') { drawHexagon(); return; }
  const X = COURT.x, front = -1.2, wall = mode === 'wall', end = wall ? WALL_Z : duel.LENGTH;
  if (!wall) shape([[-X * 2, 0, end], [X * 2, 0, end], [X * 2, 0, end + 6], [-X * 2, 0, end + 6]], surface('#173f33'));
  shape([[-X, 0, front], [X, 0, front], [X, 0, end], [-X, 0, end]], surface('#1f5f4a'));
  if (wall) shape([[-X, 0, end], [X, 0, end], [X, COURT.wall, end], [-X, COURT.wall, end]], surface('#3b4a78'));
  for (const x of [-X, 0, X]) line([x, 0, front], [x, 0, end], '#ffffff80');
  for (let i = 0; i <= 4; i++) line([-X, 0, end * i / 4], [X, 0, end * i / 4], '#ffffff50');
  if (wall) line([-X, 0.9, end], [X, 0.9, end], '#fff', 3);     // net height
}

// ---------- three-player court, seen from this player's end ----------
const TURN = Math.PI / 3;
const around = (radius, a) => [radius * Math.cos(a), 0, trio.MIDDLE + radius * Math.sin(a)];
const PLACES = { left: { side: 1, color: '#3b82f6e0', body: '#8b9bd6' }, right: { side: 2, color: '#f59e0be0', body: '#d6b98b' } };

function drawHexagon() {
  const showsVideo = tracker && settings.video === 'on';
  drawArena(ctx, { W, H, F, eye, middle: trio.MIDDLE }, arenaAngle, showsVideo ? 0.6 : 1);
  const ring = radius => [0, 1, 2, 3, 4, 5].map(i => around(radius, i * TURN));
  shape(ring(trio.CORNER * 1.25), surface('#173f33'));
  shape(ring(trio.CORNER), surface('#1f5f4a'));
  const corners = ring(trio.CORNER);
  corners.forEach((c, i) => line(c, corners[(i + 1) % 6], '#ffffff80'));
}

// Arrows on the floor show which way the ball goes round. They flash between buzzer and bell.
function drawDirection(view, now) {
  const flash = view.warning > 0 && now % 300 < 150;
  const size = trio.MIDDLE * 0.44, way = view.clockwise ? -1 : 1;                 // seen from above, +z away
  ctx.strokeStyle = view.warning > 0 ? (flash ? '#fbbf24' : '#fbbf2440') : '#5eead4a0';
  ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (let i = 0; i < 3; i++) {
    const middle = -Math.PI / 2 + i * TURN * 2, from = middle - way * 0.6, points = [];
    for (let k = 0; k <= 12; k++) points.push(around(size, from + way * 1.2 * k / 12));
    const tip = from + way * 1.2, back = tip - way * 0.25;
    points.push(around(size * 0.82, back), around(size, tip), around(size * 1.18, back));
    ctx.beginPath();
    for (const c of points) { const p = project(...c); ctx.lineTo(p.x, p.y); }
    ctx.stroke();
  }
}

function drawProng(a) {
  const [x, , z] = around(trio.MIDDLE, a), h = trio.NET_HEIGHT;
  shape([[0, 0, trio.MIDDLE], [x, 0, z], [x, h, z], [0, h, trio.MIDDLE]], '#ffffff22');
  for (let i = 0; i <= 14; i++) {
    const px = x * i / 14, pz = trio.MIDDLE + (z - trio.MIDDLE) * i / 14;
    line([px, 0, pz], [px, h, pz], '#ffffff30', 1);
  }
  line([0, h, trio.MIDDLE], [x, h, z], '#fff', 4);
}

// A ring under whoever has to hit the ball next.
function drawReceiver(view) {
  if (!view.to) return;
  const p = view.to === 'me' ? { x: 0, z: 0.3 } : fromSeat(0, PLACES[view.to].side);
  const mid = project(p.x, 0, p.z), near = project(p.x, 0, p.z - 0.9), far = project(p.x, 0, p.z + 0.9);
  ctx.beginPath(); ctx.ellipse(mid.x, mid.y, 0.9 * mid.k, (near.y - far.y) / 2, 0, 0, Math.PI * 2);
  ctx.strokeStyle = '#d9f24b'; ctx.lineWidth = 4; ctx.stroke();
}

// Where a spot on another player's own baseline is, in this player's view.
function fromSeat(x, side) {
  const a = -side * TURN * 2;
  return { x: x * Math.cos(a) + trio.MIDDLE * Math.sin(a), z: trio.MIDDLE + x * Math.sin(a) - trio.MIDDLE * Math.cos(a) };
}

function drawTrio(view, now) {
  drawDirection(view, now);
  drawReceiver(view);
  for (const [place, { side, color, body }] of Object.entries(PLACES)) {
    const at = fromSeat(view[place].x, side);
    drawPlayer(at.x, view[place].y, at.z, color, body);
  }
  drawProng(Math.PI / 2);
  // The two near prongs hide the ball unless it is in this player's own third.
  const angle = ball && Math.atan2(ball.z - trio.MIDDLE, ball.x) + Math.PI / 2;
  const mine = !ball || Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle))) < TURN;
  if (!mine) drawBall();
  drawProng(-Math.PI / 6); drawProng(-Math.PI * 5 / 6);
  if (mine && ball && ball.z >= 0) drawBall();
}

// An arrow on the thumb side of the paddle: where a hit would go. Red if that's the wrong way.
function drawAim(view) {
  const p = paddleSpot(), r = shown * p.k, way = paddle.aim === 'left' ? -1 : 1;
  ctx.beginPath();
  ctx.moveTo(p.x + way * r * 1.75, p.y);
  ctx.lineTo(p.x + way * r * 1.2, p.y - r * 0.4); ctx.lineTo(p.x + way * r * 1.2, p.y + r * 0.4);
  ctx.closePath();
  ctx.fillStyle = (paddle.aim === 'left') === view.clockwise ? '#5eead4' : '#ff4d5e'; ctx.fill();
}

// ---------- two-player court ----------
function drawDuel(view) {
  drawPlayer(view.them.x, view.them.y, duel.LENGTH, '#3b82f6e0', '#8b9bd6');
  const far = ball && ball.z > duel.NET.z;
  if (far) drawBall();
  drawNet();
  if (!far && ball && ball.z >= 0) drawBall();
}

function drawNet() {
  const X = COURT.x, { z, height } = duel.NET;
  shape([[-X, 0, z], [X, 0, z], [X, height, z], [-X, height, z]], '#ffffff22');
  for (let x = -X; x <= X + 0.01; x += X / 12) line([x, 0, z], [x, height, z], '#ffffff30', 1);
  line([-X, height, z], [X, height, z], '#fff', 4);
}

// A plain figure behind the paddle makes the other players easier to follow.
function drawPlayer(x, y, z, color, bodyColor) {
  shadow(x, z, PADDLE_R);
  const body = project(x - 0.35, 1, z + 0.5), k = body.k;
  ctx.fillStyle = bodyColor;
  ctx.beginPath(); ctx.roundRect(body.x - 0.24 * k, body.y - 0.45 * k, 0.48 * k, 1.4 * k, 0.2 * k); ctx.fill();
  ctx.beginPath(); ctx.arc(body.x, body.y - 0.68 * k, 0.19 * k, 0, Math.PI * 2); ctx.fill();
  drawRacket(project(x, y, z), 0, color);
}

function drawBall() {
  if (!ball) return;
  const p = project(ball.x, ball.y, ball.z);
  if (p.k <= 0 || ball.z < eye.z + 0.5) return;
  ctx.beginPath(); ctx.arc(p.x, p.y, Math.max(BALL_R * p.k, H * 0.007), 0, Math.PI * 2);
  ctx.fillStyle = '#d9f24b'; ctx.fill();
  ctx.lineWidth = 1.5; ctx.strokeStyle = '#0b1020'; ctx.stroke();   // stands out against the crowd
}

function drawRacket(p, angle, color, radius = PADDLE_R) {
  const r = radius * p.k;
  ctx.save();
  ctx.translate(p.x, p.y); ctx.rotate(angle);
  ctx.fillStyle = '#c98a4b'; ctx.fillRect(-r * 0.14, r * 0.9, r * 0.28, r * 0.8);
  ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fillStyle = color; ctx.fill();
  ctx.lineWidth = r * 0.08; ctx.strokeStyle = '#fff'; ctx.stroke();
  ctx.restore();
}

// See-through, to keep the ball in sight.
const drawPaddle = () => drawRacket(paddleSpot(), paddle.angle, '#ef444480', shown);

// ---------- buttons ----------
// Hold the paddle on a circle to press it.
const menuSize = () => Math.min(W * 0.67, H);      // keeps the menu clear of the cog in narrow windows
function buttons() {
  const size = menuSize(), y = H * 0.45;
  if (state === 'over') return [
    { label: 'Again', x: W / 2 - size * 0.16, y, r: size * 0.12, action: () => start() },
    { label: 'Menu', x: W / 2 + size * 0.16, y, r: size * 0.12, action: showMenu },
  ];
  const r = size * 0.09, at = i => W / 2 + (i - 1.5 + (i ? 0.15 : -0.15)) * size * 0.25;
  const levels = (prefix, y) => ['easy', 'normal', 'hard'].map((level, i) => ({
    id: prefix + level, label: level[0].toUpperCase() + level.slice(1), x: at(i + 1), y, r, action: () => start(prefix + level),
  }));
  return [
    { id: 'wall', label: 'Wall', x: at(0), y: H * 0.32, r, action: () => start('wall') },
    { id: 'settings-menu', label: 'Settings', x: at(0), y: H * 0.7, r, action: ui.open },
    ...levels('', H * 0.32), ...levels('trio-', H * 0.7),
  ];
}

// Only during a game: leaves it for the main menu.
const quitButton = () => ({
  id: 'quit', label: 'Main menu', x: W / 2, y: H * 0.72, r: Math.min(W, H) * 0.1,
  action: () => { showMenu(); ui.close(); },         // in this order, so nothing counts down to resume
});
const uiButtons = () => ui.page ? ui.pageButtons(undefined, inPlay() ? [quitButton()] : []) : state === 'intro' ? [] : [ui.cog(ui.open)];
canvas.addEventListener('pointerdown', e => ui.click([...uiButtons(), ...(!ui.page && (state === 'menu' || state === 'over') ? buttons() : [])], e.clientX - left, e.clientY - top));

function drawMenu(dt) {
  const p = pointerAt(paddle.x, paddle.y), size = menuSize(), list = buttons();
  const near = list.find(b => Math.hypot(p.x - b.x, p.y - b.y) < b.r);
  if (!near) armed = true;            // a paddle that was already there has to leave first
  for (const b of list) {
    const was = held[b.id ?? b.label] ?? 0;
    const now = held[b.id ?? b.label] = Math.max(0, was + (b === near && armed ? dt : -dt * 2) / HOLD_SECONDS);
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2); ctx.fillStyle = '#134e4acc'; ctx.fill();
    ctx.beginPath(); ctx.arc(b.x, b.y, b.r, -Math.PI / 2, -Math.PI / 2 + Math.min(now, 1) * Math.PI * 2);
    ctx.strokeStyle = '#5eead4'; ctx.lineWidth = 10; ctx.stroke();
    text(b.label, b.x, b.y, b.r * 0.42);
  }
  if (state === 'over') {
    text(mode === 'wall' ? `Rally: ${hits}` : match.winner === 0 ? 'You win!' : `${nameOf(match.winner)} wins`, W / 2, H * 0.2, size * 0.1);
  } else {
    text('Practise', list[0].x, H * 0.18, size * 0.035, '#c7d0ee');
    text('Two players, first to 7', list[3].x, H * 0.18, size * 0.035, '#c7d0ee');
    text('Three players, first to 5', list[6].x, H * 0.56, size * 0.035, '#c7d0ee');
  }
  text(mouse ? 'Hold the paddle on a circle' : 'Raise your playing hand and hold the paddle on a circle', W / 2, H * (state === 'over' ? 0.7 : 0.88), size * 0.035);
  if (near && held[near.id ?? near.label] >= 1) { held = {}; near.action(); }
}

function loop(now) {
  const dt = Math.min((now - lastFrame) / 1000, 0.05);
  lastFrame = now;
  readHand(now);
  glidePaddle(dt);
  if (now - goal.time > 100) paddle.vx = paddle.vy = 0;
  layout();
  moveEye(dt);
  ui.run(dt);
  const lost = tracker && now - lastSeen > LOST_SECONDS * 1000;
  if (inPlay() && !lost && !ui.page) {
    if (resumeIn > 0) resumeIn -= dt;
    else {
      advance(dt);
      arenaAngle = (arenaAngle + dt * Math.PI * 2 / ARENA_TURN) % (Math.PI * 2);
    }
  }
  const view = mode !== 'wall' && state !== 'menu' && match ? rules.viewFrom(match, 0) : null;
  if (view) ball = view.ball;

  ui.drawCamera(innerWidth, innerHeight);
  ctx.save();
  ctx.translate(left, top);
  ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
  drawCourt();
  if (spot && (spot.life -= dt * 2) > 0) {
    const p = project(spot.x, spot.y, WALL_Z);
    ctx.beginPath(); ctx.arc(p.x, p.y, (1.4 - spot.life) * 0.5 * p.k, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(217,242,75,${spot.life})`; ctx.lineWidth = 3; ctx.stroke();
  }
  if (state !== 'intro') {
    if (ball && ball.z > -1.2) shadow(ball.x, ball.z, BALL_R * 1.3);
    shadow(paddle.x, 0, shown);
    const inFront = ball && ball.z < 0;                     // nearer than the paddle
    if (!view) { if (!inFront) drawBall(); }
    else if (rules === trio) drawTrio(view, now);
    else drawDuel(view);
    if (!ui.page) drawPaddle();
    if (view && rules === trio && state === 'playing' && !ui.page) drawAim(view);
    if (inFront) drawBall();
    if (ui.page) ui.drawPage();
    else if (state === 'menu' || state === 'over') drawMenu(dt);
    if (ui.page) { /* nothing over the settings */ }
    else if (inPlay() && resumeIn > 0) text(Math.ceil(resumeIn), W / 2, H * 0.3, H * 0.2, '#5eead4');
    else if (banner && (banner.life -= dt) > 0) text(banner.text, W / 2, H * 0.25, H * 0.08);
    else if (state === 'serving' || (state === 'playing' && view?.phase === 'serve')) {
      text(view ? (match.server === 0 ? 'Your serve' : `${nameOf(match.server)} serves`) : 'Ready…', W / 2, H * 0.25, H * 0.06);
      if (rules === trio && view) text(mouse ? 'Click to change which way you hit' : 'You hit towards your thumb. Turn your hand over, or raise the other one, to change', W / 2, H * 0.34, H * 0.035);
    } else if (inPlay() && rules === trio && view) {
      const way = view.clockwise ? 'left' : 'right';
      text(view.warning > 0 ? 'About to switch!' : `Hit to the ${way}`, W / 2, H * 0.17, H * 0.045, view.warning > 0 ? '#fbbf24' : '#5eead4');
    }
    ui.runButtons(uiButtons(), [pointer()], dt);
    if (ui.page === 'settings') drawPaddle();
    if (lost && ui.page !== 'calibrating') text(inPlay() && !ui.page ? "Paused: can't see your hand" : "Can't see your hand yet", W / 2, H * (ui.page ? 0.94 : 0.88), H * 0.05, '#fbbf24');
  }
  ctx.restore();
  document.body.dataset.state = ui.page ?? state;
  $('hud').hidden = state === 'intro' || !!ui.page;
  Object.assign($('hud').style, { left: `${left}px`, top: `${top}px` });
  $('score-name').textContent = view ? 'You' : 'Rally';
  $('best-name').textContent = view ? nameOf(1) : 'Best';
  $('score').textContent = view ? view.score[0] : hits;
  $('best').textContent = view ? view.score[1] : best;
  $('third').hidden = !(view && rules === trio);
  $('third-score').textContent = view?.score[2] ?? 0;
  requestAnimationFrame(loop);
}

// ---------- startup ----------
function begin() {
  audio = new AudioContext();
  $('intro').hidden = true;
  lastSeen = performance.now();
  state = 'menu';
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
$('mouse').onclick = () => { mouse = true; begin(); };
addEventListener('keydown', e => {
  if (ui.key(e)) return;
  if (e.code === 'Space' && !ui.page && (state === 'menu' || state === 'over')) { e.preventDefault(); start(); }
  if (e.code === 'Escape' && (inPlay() || state === 'over')) showMenu();
});

requestAnimationFrame(loop);
