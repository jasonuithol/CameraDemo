// Shared by the games: the camera picture, buttons pressed by holding a hand on them, and the
// settings page with background calibration. Choices are saved, and apply to every game.
import { BONES, FINGERTIPS, HAND_BONES } from './tracker.js';

const HOLD_SECONDS = 1;       // how long to hold a hand on a button
const HOLD_GRACE = 0.3;       // tracking may drop out this long without losing hold progress
const REARM_SECONDS = 0.8;    // hand must be off a button this long before it can fire again
const CLEAR_SECONDS = 5;      // calibration: time to step out of view
const RECORD_SECONDS = 5;     // calibration: time spent watching the empty room
const DEAD_AREA = '#5a5a5a';
export const PALM_RADIUS = 0.03, TIP_RADIUS = 0.014;   // of the screen's shorter side

export const settings = {
  video: load('video', ['on', 'off']),        // off only hides the picture; tracking continues
  zoom: load('zoom', ['whole', 'fill']),       // whole: all of the picture; fill: fill the window, cropped
};
export function load(name, options, fallback = options[0]) {
  let saved = null;
  try { saved = localStorage.getItem(`orb-slash-${name}`); } catch { /* storage blocked */ }
  return options.includes(saved) ? saved : fallback;
}
export function change(name, value) {
  settings[name] = value;
  try { localStorage.setItem(`orb-slash-${name}`, value); } catch { /* storage blocked */ }
}

// Where the camera picture goes in a w by h window; landmarks go through the same mapping.
export function videoRect(video, w, h) {
  if (!video.videoWidth) return { x: 0, y: 0, w, h };
  const fit = settings.zoom === 'fill' ? Math.max : Math.min;
  const scale = fit(w / video.videoWidth, h / video.videoHeight);
  const rw = video.videoWidth * scale, rh = video.videoHeight * scale;
  return { x: (w - rw) / 2, y: (h - rh) / 2, w: rw, h: rh };
}
// The part of the window where hands can be seen.
export function visiblePart(r, w, h) {
  const x = Math.max(0, r.x), y = Math.max(0, r.y);
  return { x, y, w: Math.min(w, r.x + r.w) - x, h: Math.min(h, r.y + r.h) - y };
}
export const toScreen = (p, r) => ({ x: r.x + p.x * r.w, y: r.y + p.y * r.h });

export function distanceToSegment(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

// view() describes the game's drawing area at this moment:
// { W, H, S: shorter side, area: visiblePart, rect: videoRect, tracker, mouse },
// and optionally corner: { x, y, r, reach }, where the cog goes.
export function createUI({ ctx, video, beep, view, onZoom = () => {}, onClose = () => {} }) {
  let page = null;                           // null | settings | calibrating
  let calibration = 0, calibrated = false;   // seconds into calibration; whether one just finished

  const toggleVideo = () => change('video', settings.video === 'on' ? 'off' : 'on');
  function toggleZoom() { change('zoom', settings.zoom === 'whole' ? 'fill' : 'whole'); onZoom(); }
  function open() { page = 'settings'; }
  function close() { page = null; calibrated = false; onClose(); }

  // ---------- drawing ----------
  function text(str, x, y, size, color = '#fff') {
    const { W } = view();
    ctx.font = `700 ${size}px system-ui, sans-serif`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = size / 6; ctx.lineJoin = 'round'; ctx.strokeStyle = '#0b1020cc';
    ctx.strokeText(str, x, y, W * 0.94);
    ctx.fillStyle = color; ctx.fillText(str, x, y, W * 0.94);
  }

  function circle(x, y, r, fill) {
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = fill; ctx.fill();
  }

  // The camera picture in a w by h window, with the body's outline when points are given.
  function drawCamera(w, h, points = null) {
    ctx.fillStyle = '#0b1020'; ctx.fillRect(0, 0, w, h);
    if (!view().tracker || !video.videoWidth) return;
    const r = videoRect(video, w, h);
    // Grey marks where the camera can't see, so hands can't reach.
    ctx.fillStyle = DEAD_AREA; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#0b1020'; ctx.fillRect(r.x, r.y, r.w, r.h);
    if (settings.video === 'on') {
      ctx.save();
      ctx.translate(w, 0); ctx.scale(-1, 1); ctx.globalAlpha = 0.45;
      ctx.drawImage(video, r.x, r.y, r.w, r.h);
      ctx.restore();
    }
    if (!points) return;
    ctx.strokeStyle = '#5eead480'; ctx.lineWidth = 4; ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [a, b] of BONES) {
      if (!points[a].visible || !points[b].visible) continue;
      const p = toScreen(points[a], r), q = toScreen(points[b], r);
      ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y);
    }
    ctx.stroke();
  }

  // A hand in drawing coordinates; joints is null when only the arm was seen.
  function drawHand({ palm, joints }) {
    const { S } = view();
    if (!joints) { circle(palm.x, palm.y, PALM_RADIUS * S, '#fff'); return; }
    ctx.strokeStyle = '#5eead4'; ctx.lineWidth = S * 0.008; ctx.lineCap = 'round';
    ctx.beginPath();
    for (const [a, b] of HAND_BONES) {
      ctx.moveTo(joints[a].x, joints[a].y); ctx.lineTo(joints[b].x, joints[b].y);
    }
    ctx.stroke();
    for (const p of joints) circle(p.x, p.y, S * 0.006, '#fff');
    for (const id of FINGERTIPS) circle(joints[id].x, joints[id].y, TIP_RADIUS * S, '#fff');
  }

  function drawCog(x, y, r) {
    const teeth = 8;
    ctx.beginPath();
    for (let i = 0; i < teeth * 4; i++) {
      const a = (i - 0.5) / (teeth * 4) * Math.PI * 2, d = i % 4 < 2 ? r : r * 0.74;
      ctx.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
    }
    ctx.closePath();
    ctx.moveTo(x + r * 0.34, y); ctx.arc(x, y, r * 0.34, 0, Math.PI * 2);
    ctx.fillStyle = '#fff'; ctx.fill('evenodd');
  }

  // ---------- buttons ----------
  // { id, x, y, r, action, label or icon, and optionally caption, off, repeat, reach }.
  // id -> { held: 0..1, away: seconds since touched, armed }. A new button is armed unless a
  // hand is already on it. After firing, it re-arms only once hands have been clear of it for
  // longer than a tracking dropout, so one long hold can't press it twice.
  let holds = {};

  // Draws the buttons, and presses any that one of the points has been held on.
  function runButtons(list, points, dt) {
    const { S } = view(), next = {};
    let fired = null;
    for (const b of list) {
      const touching = points.some(p => distanceToSegment(p, b, b.reach ?? b) < b.r);
      const h = next[b.id] = holds[b.id] ?? { held: 0, away: 0, armed: !touching };
      h.away = touching ? 0 : h.away + dt;
      if (h.away > REARM_SECONDS) h.armed = true;
      if (touching && h.armed) h.held += dt / HOLD_SECONDS;
      else if (h.away > HOLD_GRACE) h.held = Math.max(0, h.held - dt * 2 / HOLD_SECONDS);
      if (b.off) h.held = 0;
      if (h.held >= 1) { h.held = 0; h.armed = !!b.repeat; fired ??= b; }

      ctx.globalAlpha = b.off ? 0.35 : 1;
      circle(b.x, b.y, b.r, b.icon ? '#134e4ae6' : '#134e4a99');
      if (b.icon) { ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.stroke(); }   // stands out during play
      ctx.beginPath(); ctx.arc(b.x, b.y, b.r, -Math.PI / 2, -Math.PI / 2 + h.held * Math.PI * 2);
      ctx.strokeStyle = '#5eead4'; ctx.lineWidth = S * 0.014; ctx.stroke();
      if (b.caption) text(b.caption, b.x, b.y - b.r - S * 0.045, S * 0.04, '#c7d0ee');
      if (b.icon) { b.icon(b.x, b.y, b.r * 0.55); continue; }   // never off, so alpha is already 1
      const words = b.label.split(' '), size = b.r * (b.label.length > 6 ? 0.36 : 0.46);
      words.forEach((word, i) => text(word, b.x, b.y + (i - (words.length - 1) / 2) * size * 1.15, size));
      ctx.globalAlpha = 1;
    }
    holds = next;
    if (fired) { beep(660, 0.12, 'sine'); fired.action(); }
  }

  function click(list, x, y) {
    const hit = list.find(b => Math.hypot(x - b.x, y - b.y) < b.r);
    if (!hit || hit.off) return;
    if (holds[hit.id]) Object.assign(holds[hit.id], { held: 0, armed: false });
    hit.action();
  }

  // The cog, and Done in its place while settings are open. Kept inside the camera picture,
  // as hands can't be seen outside it. The touch area stretches down a little, because hands
  // near the top edge are partly cut off.
  function corner() {
    const { H, S, area, corner } = view();
    if (corner) return corner;
    const place = { x: area.x + area.w * 0.9, y: S * 0.07 + 12, r: S * 0.07 };
    return { ...place, reach: { x: place.x, y: Math.max(place.y, H * 0.16) } };
  }
  const cog = action => ({ id: 'settings', icon: drawCog, ...corner(), action });

  // ---------- settings page ----------
  // y: height of the row, 0..1. Games can add buttons of their own.
  function pageButtons(y = 0.45, extra = []) {
    if (page !== 'settings') return [];
    const { W, H, S, tracker, mouse } = view(), row = { y: H * y, r: S * 0.125 };
    // Labels say what pressing the button will do.
    return [
      { id: 'zoom', caption: 'Zoom', label: settings.zoom === 'whole' ? 'Fit to screen' : 'Fit to camera', x: W / 2 - S * 0.34, ...row, off: !!mouse, action: toggleZoom },
      { id: 'video', caption: 'Camera video', label: settings.video === 'on' ? 'Hide video' : 'Show video', x: W / 2, ...row, off: !!mouse, action: toggleVideo },
      { id: 'calibrate', caption: 'Background', label: 'Calibrate', x: W / 2 + S * 0.34, ...row, off: !tracker, action: () => { page = 'calibrating'; calibration = 0; } },
      ...extra,
      { id: 'done', label: 'Done', ...corner(), action: close },
    ];
  }

  function drawPage() {
    const { W, H, S, mouse } = view();
    if (page === 'calibrating') {
      ctx.fillStyle = '#0b102080'; ctx.fillRect(0, 0, W, H);
      const clearing = calibration < CLEAR_SECONDS;
      text(clearing ? 'Step out of view' : 'Stay out of view', W / 2, H * 0.25, S * 0.1);
      text(Math.ceil((clearing ? 0 : RECORD_SECONDS) + CLEAR_SECONDS - calibration), W / 2, H * 0.5, S * 0.22, '#5eead4');
      text(clearing ? 'Listen for the long beep, then wait for the high one' : 'Learning what to ignore in the room', W / 2, H * 0.72, S * 0.04);
    } else {
      ctx.fillStyle = '#0b1020b0'; ctx.fillRect(0, 0, W, H);
      drawIgnored();
      text('Settings', W / 2, H * 0.075, S * 0.08);
      if (mouse) text('These need the camera. Reload the page to play with it.', W / 2, H * 0.88, S * 0.04, '#fbbf24');
    }
  }

  // Dashed rings around the background objects being ignored.
  function drawIgnored() {
    const { W, H, S, rect, tracker } = view();
    if (!tracker) return;
    const ignored = tracker.ignored();
    ctx.save();
    ctx.setLineDash([8, 8]); ctx.lineWidth = 3; ctx.strokeStyle = '#fbbf24';
    for (const thing of ignored) {
      const p = toScreen(thing, rect);
      ctx.beginPath(); ctx.arc(p.x, p.y, thing.r * rect.h, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.restore();
    if (!ignored.length && !calibrated) return;
    text(ignored.length ? `Ignoring ${ignored.length} thing${ignored.length > 1 ? 's' : ''} in the background` : 'Nothing in the background needs ignoring',
      W / 2, H * 0.87, S * 0.035, '#fbbf24');
  }

  // Call every frame; moves calibration along when it is running.
  function run(dt) {
    if (page !== 'calibrating') return;
    const { tracker } = view(), before = calibration;
    calibration += dt;
    // Beeps, because the player is away from the screen.
    if (Math.floor(before) !== Math.floor(calibration) && calibration < CLEAR_SECONDS) beep(440, 0.1, 'sine');
    if (before < CLEAR_SECONDS && calibration >= CLEAR_SECONDS) { tracker.startCalibration(); beep(660, 0.3, 'sine'); }
    if (calibration >= CLEAR_SECONDS + RECORD_SECONDS) {
      tracker.finishCalibration();
      calibrated = true;
      page = 'settings';
      beep(990, 0.6, 'sine');
    }
  }

  // V and Z work any time, Esc backs out of the page. Returns whether the key was used.
  function key(e) {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return false;
    if (e.code === 'KeyV' && !view().mouse) toggleVideo();
    else if (e.code === 'KeyZ' && !view().mouse) toggleZoom();
    else if (e.code === 'Escape' && page === 'calibrating') { view().tracker.cancelCalibration(); page = 'settings'; }
    else if (e.code === 'Escape' && page) close();
    else return false;
    return true;
  }

  return {
    get page() { return page; },
    open, close, run, key, text, circle, drawCamera, drawHand, drawPage, cog, pageButtons, runButtons, click,
  };
}
