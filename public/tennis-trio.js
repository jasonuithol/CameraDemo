// Three-player tennis on a hexagon, built like the two-player match in tennis-match.js:
// one step function, one input per player from their own end, plain JSON, its own seed.
//
// The net has three prongs from the centre, giving each player a third of the court. The ball
// goes round: clockwise means hitting to the player on your left. A buzzer warns that the
// direction is about to change, then a bell changes it. Each input also has an aim, 'left' or
// 'right', and the ball goes there. Missing, or hitting the wrong way, gives the point to whoever
// hit the ball to you.
import { BALL_R, HIT_DEPTH, PADDLE_R, REACH, clamp, fly, heightAfter } from './tennis-physics.js';
import { TICK, chance } from './tennis-match.js';

// Positions are measured from the centre. Every player has the same view of the court, turned:
// themselves at z = 0 facing +z, with the centre at z = MIDDLE.
export const MIDDLE = 7.5;                          // from the centre to each edge of the hexagon
export const CORNER = MIDDLE / Math.cos(Math.PI / 6);
export const NET_HEIGHT = 0.9;
const SLOWEST = 2, FASTEST = 1.25, QUICKEN = 0.98;
const SERVE_WAIT = 1.5;
const STEADY = [4.5, 9];                            // seconds before the buzzer
export const WARNING = 3;                         // seconds from buzzer to bell

const GRACE = 0.75;                                // seconds after the bell when either way is fine

const leftOf = side => (side + 1) % 3, rightOf = side => (side + 2) % 3;
const angle = side => -side * Math.PI * 2 / 3;    // players 0, 1, 2 stand clockwise

const spin = (x, z, a) => ({ x: x * Math.cos(a) - z * Math.sin(a), z: x * Math.sin(a) + z * Math.cos(a) });
// Between the shared court (from the centre) and one player's own view.
export function toView(ball, side) {
  if (!ball) return null;
  const p = spin(ball.x, ball.z, -angle(side)), v = spin(ball.vx ?? 0, ball.vz ?? 0, -angle(side));
  return { ...ball, x: p.x, z: p.z + MIDDLE, vx: v.x, vz: v.z };
}
const toCourt = (x, z, side) => spin(x, z - MIDDLE, angle(side));

export function createMatch({ target = 5, seed = 1, sizes = [PADDLE_R, PADDLE_R, PADDLE_R] } = {}) {
  return {
    phase: 'serve',                               // serve | rally | over
    wait: SERVE_WAIT, server: 0, score: [0, 0, 0], target, winner: null,
    hits: 0, ball: null, to: null, last: null, seed, sizes: [...sizes],   // to: who the ball is for; last: who hit it
    clockwise: true, steady: 0, warning: 0, sinceBell: GRACE,
    paddles: [0, 1, 2].map(() => ({ x: 0, y: 1.2, vx: 0, vy: 0, aim: 'left' })),
  };
}

export function viewFrom(match, side) {
  const left = leftOf(side), right = rightOf(side);
  const name = who => who === null ? null : who === side ? 'me' : who === left ? 'left' : 'right';
  const next = match.paddles[match.clockwise ? left : right];
  return {
    phase: match.phase, wait: match.wait, hits: match.hits, clockwise: match.clockwise, warning: match.warning,
    score: [match.score[side], match.score[left], match.score[right]],
    server: name(match.server), to: name(match.to), winner: name(match.winner),
    won: match.winner === null ? null : match.winner === side,
    incoming: match.to === side,
    ball: toView(match.ball, side),
    me: { ...match.paddles[side] },
    left: { ...match.paddles[left] }, right: { ...match.paddles[right] },   // each from their own end
    them: { ...next, x: -next.x, vx: -next.vx },  // whoever you would hit to now
  };
}

// Send the ball from one player to another, to arrive at (x, y) in the receiver's own view after
// T seconds. It clears the prong between them and bounces at most once, on the receiver's third.
function shoot(match, from, to, x, y, T) {
  const ball = match.ball, end = toCourt(x, 0, to);
  const dx = end.x - ball.x, dz = end.z - ball.z;
  const a = toCourt(0, 0, from), b = toCourt(0, 0, to), nx = a.x + b.x, nz = a.z + b.z;   // along the prong
  const part = clamp((ball.z * nx - ball.x * nz) / (dx * nz - dz * nx), 0.2, 0.8);
  let best = null;
  for (let vy = -4; vy <= 12; vy += 0.05) {
    const net = heightAfter(ball.y, vy, T * part), stop = heightAfter(ball.y, vy, T);
    if (net.bounces || net.y < NET_HEIGHT + BALL_R * 1.5 || stop.bounces > 1) continue;
    const error = Math.abs(stop.y - y) + (stop.bounces === 1 ? 0 : 0.4);
    if (!best || error < best.error) best = { vy, error };
  }
  Object.assign(ball, { vx: dx / T, vy: best.vy, vz: dz / T });
  match.to = to;
  match.last = from;
}

const steadyTime = match => STEADY[0] + chance(match) * (STEADY[1] - STEADY[0]);

// Advances by one tick and returns what happened: [{ type, side }]. Types: serve, hit, floor,
// warning (the buzzer), switch (the bell), wrong (hit the wrong way), point, over.
export function stepMatch(match, inputs, dt = TICK) {
  const events = [];
  if (match.phase === 'over') return events;
  inputs.forEach((input, side) => {
    if (!input) return;
    match.paddles[side] = {
      x: clamp(input.x, -REACH.x, REACH.x), y: clamp(input.y, REACH.low, REACH.high),
      vx: clamp(input.vx, -20, 20), vy: clamp(input.vy, -20, 20),
      aim: input.aim === 'right' ? 'right' : 'left',
    };
  });

  if (match.phase === 'serve') {
    match.wait -= dt;
    if (match.wait > 0) return events;
    Object.assign(match, { phase: 'rally', hits: 0, sinceBell: GRACE, steady: steadyTime(match) });
    match.ball = { y: 1.3, vx: 0, vy: 0, vz: 0, ...toCourt(0, 0, match.server) };
    shoot(match, match.server, leftOf(match.server), chance(match) * 1.6 - 0.8, 1.2, SLOWEST);
    return [{ type: 'serve', side: match.server }];
  }

  match.sinceBell += dt;
  if (match.warning > 0) {
    match.warning -= dt;
    if (match.warning <= 0) {
      Object.assign(match, { warning: 0, sinceBell: 0, clockwise: !match.clockwise, steady: steadyTime(match) });
      events.push({ type: 'switch' });
    }
  } else if ((match.steady -= dt) <= 0) {
    match.warning = WARNING;
    events.push({ type: 'warning' });
  }

  if (fly(match.ball, dt)) events.push({ type: 'floor' });
  const side = match.to, ball = toView(match.ball, side), paddle = match.paddles[side];
  if (Math.abs(ball.z) < HIT_DEPTH && Math.hypot(ball.x - paddle.x, ball.y - paddle.y) < match.sizes[side] + BALL_R) {
    if ((paddle.aim === 'left') !== match.clockwise && match.sinceBell >= GRACE) {
      events.push({ type: 'wrong', side });
      award(match, match.last, events);
      return events;
    }
    const swing = Math.hypot(paddle.vx, paddle.vy);
    const T = Math.max(FASTEST, SLOWEST * QUICKEN ** match.hits / (1 + Math.min(swing * 0.05, 0.35)));
    const scale = PADDLE_R / match.sizes[side];      // the same part of any paddle steers the same
    const steer = clamp(paddle.vx * 0.25 + (ball.x - paddle.x) * scale * 4, -1.85, 1.85);
    const y = clamp(1.2 + paddle.vy * 0.1 + (ball.y - paddle.y) * scale, 0.7, 1.9);
    // Your right is the receiver's left, as they face you.
    shoot(match, side, paddle.aim === 'left' ? leftOf(side) : rightOf(side), -steer, y, T);
    match.hits++;
    events.push({ type: 'hit', side });
  } else if (ball.z < -1.5) {
    award(match, match.last, events);
  }
  return events;
}

function award(match, winner, events) {
  match.score[winner]++;
  Object.assign(match, {
    phase: 'serve', wait: SERVE_WAIT, server: leftOf(match.server), ball: null, to: null, last: null,
    clockwise: true, warning: 0,
  });
  events.push({ type: 'point', side: winner });
  if (match.score[winner] >= match.target) {
    Object.assign(match, { phase: 'over', winner });
    events.push({ type: 'over', side: winner });
  }
}
