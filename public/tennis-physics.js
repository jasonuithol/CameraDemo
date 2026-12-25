// Ball physics, and the rules for hitting against a wall. Metres and seconds; no drawing or input here.
// x: right, y: up, z: away from the player. The paddle moves in the plane z = 0.
export const WALL_Z = 13.5;
export const BALL_R = 0.12;
export const PADDLE_R = 0.36;
export const REACH = { x: 2.1, low: 0.25, high: 2.7 };   // where the paddle can go
export const GRAVITY = 9.8;
const BOUNCE = 0.75;          // speed kept after hitting the floor
export const HIT_DEPTH = 0.35;       // the ball can be hit this far either side of the paddle's plane
const SLOWEST = 1.8, FASTEST = 0.95;   // seconds for the ball to cross the court
const QUICKEN = 0.98;         // each hit shortens the crossing by this factor

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const between = (lo, hi) => lo + Math.random() * (hi - lo);

export const crossingTime = hits => Math.max(FASTEST, SLOWEST * QUICKEN ** hits);

// The ball starts at the wall and comes to the player.
export function serve() {
  const ball = { x: 0, y: 1.8, z: WALL_Z - BALL_R, vx: 0, vy: 0, vz: 0, time: SLOWEST, incoming: true };
  comeBack(ball, between(-0.5, 0.5), 1.3);
  return ball;
}

// Aim the ball from the wall so it reaches the paddle's plane near (x, y). The player can't run
// forward, so the bounce is chosen to always give a playable ball: at most one floor bounce.
function comeBack(ball, x, y) {
  const T = ball.time;
  ball.vz = -ball.z / T;
  ball.vx = (x - ball.x) / T;
  let best = null;
  for (let vy = -14; vy <= 8; vy += 0.05) {
    const end = heightAfter(ball.y, vy, T);
    const error = Math.abs(end.y - y) + (end.bounces === 1 ? 0 : end.bounces === 0 ? 0.5 : 100);
    if (!best || error < best.error) best = { vy, error };
  }
  ball.vy = best.vy;
  ball.incoming = true;
}

// Height after some seconds of flight, and how often it bounced on the way.
export function heightAfter(y, vy, time) {
  let bounces = 0;
  while (bounces < 3) {
    const landing = (vy + Math.sqrt(vy * vy + 2 * GRAVITY * Math.max(0, y - BALL_R))) / GRAVITY;
    if (landing >= time) break;
    time -= landing;
    vy = (GRAVITY * landing - vy) * BOUNCE;
    y = BALL_R;
    bounces++;
  }
  return { y: y + vy * time - GRAVITY * time * time / 2, bounces };
}

// Send the ball to the wall. Swinging steers it and adds pace; so does hitting it off-centre.
function hit(ball, paddle, hits) {
  const swing = Math.hypot(paddle.vx, paddle.vy);
  ball.time = Math.max(FASTEST, crossingTime(hits) / (1 + Math.min(swing * 0.05, 0.35)));
  const x = clamp(ball.x * 0.6 + paddle.vx * 0.25 + (ball.x - paddle.x) * 1.5, -2.6, 2.6);
  const y = clamp(1.7 + paddle.vy * 0.2 + (ball.y - paddle.y) * 1.2, 0.9, 3.3);
  const T = ball.time;
  ball.vz = (WALL_Z - BALL_R - ball.z) / T;
  ball.vx = (x - ball.x) / T;
  ball.vy = (y - ball.y) / T + GRAVITY * T / 2;
  ball.incoming = false;
}

// Moves the ball through the air by dt. Returns whether it bounced on the floor.
export function fly(ball, dt) {
  ball.x += ball.vx * dt;
  ball.y += ball.vy * dt - GRAVITY * dt * dt / 2;
  ball.vy -= GRAVITY * dt;
  ball.z += ball.vz * dt;
  if (ball.y >= BALL_R || ball.vy >= 0) return false;
  ball.y = BALL_R;
  ball.vy *= -BOUNCE;
  return true;
}

// Wall practice: moves on by dt. Returns what happened: 'hit', 'wall', 'floor', 'missed' or null.
export function step(ball, paddle, dt, hits) {
  const event = fly(ball, dt) ? 'floor' : null;
  if (!ball.incoming && ball.z >= WALL_Z - BALL_R) {
    ball.z = WALL_Z - BALL_R;
    comeBack(ball, clamp(ball.x * 0.7 + between(-0.8, 0.8), -1.8, 1.8), between(0.8, 1.9));
    return 'wall';
  }
  if (ball.incoming && Math.abs(ball.z) < HIT_DEPTH &&
      Math.hypot(ball.x - paddle.x, ball.y - paddle.y) < PADDLE_R + BALL_R) {
    hit(ball, paddle, hits);
    return 'hit';
  }
  if (ball.incoming && ball.z < -1.5) return 'missed';
  return event;
}
