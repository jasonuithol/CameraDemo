// The computer player. It gets the same view of the match as a person would, and answers with
// the same kind of input, so a networked player can take its place without other changes.
import { arrival } from './tennis-match.js';
import { REACH, clamp } from './tennis-physics.js';

export const LEVELS = {
  // speed: metres per second; delay: seconds to react; error: typical misjudgement in metres; aim: 0..1, how much it
  // tries to hit away from the opponent; turn: seconds to adjust when three-player tennis
  // changes direction
  easy:   { speed: 2.2, delay: 0.40, error: 0.31, aim: 0.1, turn: 0.9 },
  normal: { speed: 3.2, delay: 0.28, error: 0.21, aim: 0.5, turn: 0.65 },
  hard:   { speed: 4.6, delay: 0.18, error: 0.15, aim: 0.9, turn: 0.5 },
};

const wobble = () => (Math.random() + Math.random() + Math.random() - 1.5) * 2;   // roughly normal, spread 1

export function createAI(level) {
  const { speed, delay, error, aim, turn } = LEVELS[level];
  const paddle = { x: 0, y: 1.2, vx: 0, vy: 0 };
  let shot = null;                    // the plan for the ball now on its way: { hits, wait, dx, dy }

  let clockwise = true, late = 0;     // which way it believes play is going, and how long it's been wrong

  return function think(view, dt) {
    if (view.phase !== 'rally') { clockwise = true; late = 0; }
    else if (view.clockwise !== undefined && view.clockwise !== clockwise && (late += dt) >= turn) {
      clockwise = view.clockwise;
      late = 0;
    }
    const coming = view.phase === 'rally' && view.incoming !== false ? arrival(view.ball) : null;
    let goal = { x: 0, y: 1.2 };      // wait in the middle
    if (coming) {
      if (shot?.hits !== view.hits) {
        // Fast balls and long runs are harder to judge.
        const run = Math.hypot(coming.x - paddle.x, coming.y - paddle.y);
        const spread = error * (2 / Math.max(coming.time, 0.75)) * (0.8 + run * 0.25);
        // Hitting off-centre steers the ball, so aim that way.
        const away = view.them.x > 0 ? -1 : 1;
        shot = {
          hits: view.hits, wait: delay,
          dx: wobble() * spread - away * aim * 0.2 * Math.random(), dy: wobble() * spread,
        };
      }
      shot.wait -= dt;
      goal = shot.wait > 0 ? paddle : { x: coming.x + shot.dx, y: coming.y + shot.dy };
    } else {
      shot = null;
    }
    const x = clamp(goal.x, -REACH.x, REACH.x) - paddle.x, y = clamp(goal.y, REACH.low, REACH.high) - paddle.y;
    const far = Math.hypot(x, y), move = far ? Math.min(1, speed * dt / far) : 0;
    Object.assign(paddle, { x: paddle.x + x * move, y: paddle.y + y * move, vx: x * move / dt, vy: y * move / dt });
    return { ...paddle, aim: clockwise ? 'left' : 'right' };
  };
}
