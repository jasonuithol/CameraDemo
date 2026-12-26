// A two-player match, as a plain simulation: no drawing, input devices or clocks in here.
//
// Built so either player can be a person, the computer, or someone across a network:
//  - stepMatch(match, [input0, input1], dt) is the only thing that changes a match.
//  - An input is { x, y, vx, vy }: that player's paddle, as seen from their own end.
//  - viewFrom(match, side) is all a player gets to see, also from their own end.
//  - sizes gives each player's paddle radius, so a bigger paddle can make a match easier.
//  - A match is plain JSON, and chance comes from its own seed, so the same start and
//    inputs always give the same match. It can be sent, saved, replayed or re-run.
import { BALL_R, GRAVITY, PADDLE_R, REACH, HIT_DEPTH, clamp, fly, heightAfter } from './tennis-physics.js';

export const LENGTH = 15;             // player 0's paddle is at z = 0, player 1's at z = LENGTH
export const NET = { z: LENGTH / 2, height: 0.9 };
export const TICK = 1 / 120;          // always step by this, so every machine agrees
const SLOWEST = 2, FASTEST = 1.2;  // seconds for the ball to cross the court
const QUICKEN = 0.975;                // each hit in a rally shortens the crossing
const SERVE_WAIT = 1.5;

export function createMatch({ target = 7, seed = 1, sizes = [PADDLE_R, PADDLE_R] } = {}) {
  return {
    phase: 'serve',                   // serve | rally | over
    wait: SERVE_WAIT, server: 0, score: [0, 0], target, winner: null,
    hits: 0, ball: null, seed, sizes: [...sizes],
    paddles: [0, 1].map(() => ({ x: 0, y: 1.2, vx: 0, vy: 0 })),   // each from its own end
  };
}

const other = side => 1 - side;
// The court turned round, so whoever is asking is always at z = 0 looking towards +z.
const turn = (ball, side) => side === 0 || !ball ? ball && { ...ball }
  : { ...ball, x: -ball.x, z: LENGTH - ball.z, vx: -ball.vx, vz: -ball.vz };

export function viewFrom(match, side) {
  const them = match.paddles[other(side)];
  return {
    phase: match.phase, wait: match.wait, hits: match.hits, serving: match.server === side,
    score: [match.score[side], match.score[other(side)]],
    won: match.winner === null ? null : match.winner === side,
    ball: turn(match.ball, side),
    me: { ...match.paddles[side] },
    them: { ...them, x: -them.x, vx: -them.vx },
  };
}

// Where a ball coming towards you (in your own view) will cross your paddle's plane.
export function arrival(ball) {
  if (!ball || ball.vz >= 0) return null;
  const time = ball.z / -ball.vz;
  return { time, x: ball.x + ball.vx * time, y: heightAfter(ball.y, ball.vy, time).y };
}

export function chance(match) {       // 0..1, from the match's own seed
  match.seed = (match.seed + 0x6d2b79f5) | 0;
  let t = Math.imul(match.seed ^ (match.seed >>> 15), 1 | match.seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

// Send the ball from z near 0 to cross the far plane at (x, y) after T seconds, clearing the
// net and bouncing at most once, on the far side.
function shoot(ball, x, y, T) {
  const distance = LENGTH - ball.z, toNet = T * (NET.z - ball.z) / distance;
  let best = null;
  for (let vy = -4; vy <= 12; vy += 0.05) {
    const net = heightAfter(ball.y, vy, toNet), end = heightAfter(ball.y, vy, T);
    if (net.bounces || net.y < NET.height + BALL_R * 1.5 || end.bounces > 1) continue;
    const error = Math.abs(end.y - y) + (end.bounces === 1 ? 0 : 0.4);
    if (!best || error < best.error) best = { vy, error };
  }
  Object.assign(ball, { vx: (x - ball.x) / T, vy: best.vy, vz: distance / T });
}

// The hitter's paddle decides where it goes: swing or hit off-centre to steer, swing for pace.
function strike(match, side) {
  const ball = turn(match.ball, side), paddle = match.paddles[side];
  const swing = Math.hypot(paddle.vx, paddle.vy);
  const T = Math.max(FASTEST, SLOWEST * QUICKEN ** match.hits / (1 + Math.min(swing * 0.05, 0.35)));
  const scale = PADDLE_R / match.sizes[side];          // the same part of any paddle steers the same
  const x = clamp(ball.x * 0.3 + paddle.vx * 0.25 + (ball.x - paddle.x) * scale * 4, -1.85, 1.85);
  const y = clamp(1.2 + paddle.vy * 0.1 + (ball.y - paddle.y) * scale, 0.7, 1.9);
  shoot(ball, x, y, T);
  match.ball = turn(ball, side);
  match.hits++;
}

// Advances the match by one tick and returns what happened: [{ type, side }].
// Types: serve, hit, floor, point, over. The side is who did it, or who won it.
export function stepMatch(match, inputs, dt = TICK) {
  const events = [];
  if (match.phase === 'over') return events;
  inputs.forEach((input, side) => {
    if (!input) return;               // nothing new from this player: the paddle stays put
    match.paddles[side] = {
      x: clamp(input.x, -REACH.x, REACH.x), y: clamp(input.y, REACH.low, REACH.high),
      vx: clamp(input.vx, -20, 20), vy: clamp(input.vy, -20, 20),
    };
  });

  if (match.phase === 'serve') {
    match.wait -= dt;
    if (match.wait > 0) return events;
    const ball = { x: 0, y: 1.3, z: 0, vx: 0, vy: 0, vz: 0 };
    shoot(ball, chance(match) * 1.6 - 0.8, 1.2, SLOWEST);
    match.ball = turn(ball, match.server);
    match.phase = 'rally';
    match.hits = 0;
    events.push({ type: 'serve', side: match.server });
    return events;
  }

  if (fly(match.ball, dt)) events.push({ type: 'floor' });
  const side = match.ball.vz < 0 ? 0 : 1;             // whoever it is heading for
  const ball = turn(match.ball, side), paddle = match.paddles[side];
  if (Math.abs(ball.z) < HIT_DEPTH && Math.hypot(ball.x - paddle.x, ball.y - paddle.y) < match.sizes[side] + BALL_R) {
    strike(match, side);
    events.push({ type: 'hit', side });
  } else if (ball.z < -1.5) {
    const winner = other(side);
    match.score[winner]++;
    match.ball = null;
    match.server = other(match.server);
    match.phase = 'serve';
    match.wait = SERVE_WAIT;
    events.push({ type: 'point', side: winner });
    if (match.score[winner] >= match.target) {
      match.phase = 'over';
      match.winner = winner;
      events.push({ type: 'over', side: winner });
    }
  }
  return events;
}
