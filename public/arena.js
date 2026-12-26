// The stadium around the three-player court: stands with a crowd, floodlights and a city at night.
// Only scenery. It is drawn turned by an angle, so turning it slowly makes the court seem to revolve.
// Metres, measured from the middle of the court; angles in radians, seen from above.
const TAU = Math.PI * 2, NEAR = 0.5;
const STANDS = [                              // one behind each player, with gaps between
  { seats: '#1d2f57', crowd: ['#4a6fb5', '#7f94c4', '#39507f', '#8b93a8'] },
  { seats: '#4a3218', crowd: ['#a8763a', '#b5946a', '#74532c', '#8f8a86'] },
  { seats: '#4d1f28', crowd: ['#a84a57', '#b5808a', '#74343e', '#908890'] },
];
const ARC = TAU / 3 * 0.84, PANELS = 10;      // how much of its third each stand fills, and pieces it is drawn in
// Bands of a stand from the back to the front: radius and height at the bottom, then at the top.
const UPPER = [27, 7, 34, 13], WALL = [26, 5.2, 26, 7.2], LOWER = [19, 1.2, 26, 5.2], BOARDS = [19, 0, 19, 1.2];
const ROWS = 7, SEAT = 0.95, EDGE = 19;
const TOWERS = 6, TOWER = { radius: 37, height: 23 };

// The same arena every time.
let seed = 7;
const random = () => {
  seed = (seed * 16807) % 2147483647;
  return seed / 2147483647;
};
const between = (lo, hi) => lo + random() * (hi - lo);

const crowd = [];                             // { color, seats: [[angle, radius, height], ...] }
STANDS.forEach((stand, i) => {
  const groups = stand.crowd.map(color => ({ color, seats: [] }));
  for (const [r0, y0, r1, y1] of [UPPER, LOWER]) {
    for (let row = 0; row < ROWS; row++) {
      const part = (row + 0.6) / ROWS, r = r0 + (r1 - r0) * part, y = y0 + (y1 - y0) * part + 0.35;
      for (let along = 0.6; along < ARC * r - 0.6; along += SEAT) {
        if (random() < 0.12) continue;        // empty seat
        const angle = i * TAU / 3 - ARC / 2 + (along + between(-0.15, 0.15)) / r;
        groups[Math.floor(random() * groups.length)].seats.push([angle, r, y + between(-0.1, 0.1)]);
      }
    }
  }
  crowd.push(...groups);
});
const city = Array.from({ length: 90 }, (_, i) => ({
  angle: (i + between(-0.4, 0.4)) / 90 * TAU, width: between(0.03, 0.07), height: random() < 0.2 ? between(45, 75) : between(14, 42),
  color: ['#141c38', '#182142', '#111830'][i % 3],
  windows: Array.from({ length: 9 }, () => [between(-0.4, 0.4), between(0.1, 0.95)]),
}));
const stars = Array.from({ length: 260 }, () => ({ angle: random() * TAU, up: Math.asin(between(0.12, 0.95)), size: between(0.8, 2) }));
const MOON = { angle: 0.9, up: 0.5 };

export function createArena() {
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  const glow = document.createElement('canvas');
  glow.width = glow.height = 128;
  {
    const g = glow.getContext('2d'), light = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    light.addColorStop(0, '#e8f0ffb0'); light.addColorStop(0.25, '#bcd0ff40'); light.addColorStop(1, '#bcd0ff00');
    g.fillStyle = light; g.fillRect(0, 0, 128, 128);
  }

  // view: { W, H, F: focal length, eye: { y, z, tilt }, middle: z of the middle of the court }.
  // opacity below 1 lets whatever is already on the target show through.
  return function draw(target, { W, H, F, eye, middle }, turn, opacity = 1) {
    const w = Math.max(1, Math.round(W)), h = Math.max(1, Math.round(H));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }

    // Across, up and depth from the eye, which looks down by its tilt.
    const cos = Math.cos(eye.tilt), sin = Math.sin(eye.tilt);
    const tilted = (x, up, away) => [x, up * cos + away * sin, away * cos - up * sin];
    const place = (angle, r, y) => tilted(r * Math.cos(angle + turn), y - eye.y, middle + r * Math.sin(angle + turn) - eye.z);
    const onScreen = ([x, y, d]) => [W / 2 + x * F / d, H / 2 - y * F / d];
    // Part of the ring runs behind the eye, so cut shapes off just in front of it.
    function shape(corners, color) {
      const kept = [];
      corners.forEach((a, i) => {
        const b = corners[(i + 1) % corners.length];
        if (a[2] >= NEAR) kept.push(a);
        if ((a[2] >= NEAR) !== (b[2] >= NEAR)) {
          const t = (NEAR - a[2]) / (b[2] - a[2]);
          kept.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, NEAR]);
        }
      });
      if (kept.length < 3) return;
      ctx.beginPath();
      for (const c of kept) ctx.lineTo(...onScreen(c));
      ctx.closePath(); ctx.fillStyle = color; ctx.fill();
    }
    const band = ([r0, y0, r1, y1], from, to, color) =>
      shape([place(from, r0, y0), place(to, r0, y0), place(to, r1, y1), place(from, r1, y1)], color);
    // Something so far away that only its direction matters.
    const far = ({ angle, up }) => {
      const p = tilted(Math.cos(angle + turn) * Math.cos(up), Math.sin(up), Math.sin(angle + turn) * Math.cos(up));
      return p[2] < 0.1 ? null : onScreen(p);
    };

    const sky = ctx.createLinearGradient(0, 0, 0, H / 2 - F * Math.tan(eye.tilt));
    sky.addColorStop(0, '#070b1c'); sky.addColorStop(0.6, '#141a3c'); sky.addColorStop(1, '#3a2a55');
    ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#c7d0eeb0';
    for (const star of stars) {
      const p = far(star);
      if (p) ctx.fillRect(p[0], p[1], star.size, star.size);
    }
    const moon = far(MOON);
    if (moon) {
      ctx.beginPath(); ctx.arc(moon[0], moon[1], F * 0.04, 0, TAU);
      ctx.fillStyle = '#d5dbef'; ctx.fill();
    }

    for (const b of city) {
      const mid = place(b.angle, 150, 0);
      if (mid[2] < 20) continue;
      band([150, 0, 150, b.height], b.angle - b.width / 2, b.angle + b.width / 2, b.color);
      ctx.fillStyle = '#8d86a870';
      for (const [across, up] of b.windows) {
        const p = onScreen(place(b.angle + across * b.width, 150, up * b.height));
        ctx.fillRect(p[0], p[1], 2, 2);
      }
    }

    // Dark ground between the stands and the city.
    for (let i = 0; i < 24; i++) band([EDGE, 0, 150, 0], i / 24 * TAU, (i + 1) / 24 * TAU + 0.002, '#0d1229');
    for (let i = 0; i < TOWERS; i++) {
      const angle = (i + 0.5) / TOWERS * TAU, top = place(angle, TOWER.radius, TOWER.height);
      if (top[2] < 4) continue;
      const wide = 0.045;
      band([TOWER.radius, 0, TOWER.radius, TOWER.height], angle - 0.008, angle + 0.008, '#2a3358');
      band([TOWER.radius, TOWER.height, TOWER.radius, TOWER.height + 2.4], angle - wide, angle + wide, '#cfdcff');
      const [x, y] = onScreen(top), size = 22 * F / top[2];
      ctx.drawImage(glow, x - size / 2, y - size / 2, size, size);
    }

    const eachPanel = (paint) => STANDS.forEach((stand, i) => {
      for (let k = 0; k < PANELS; k++) {
        const from = i * TAU / 3 - ARC / 2 + ARC * k / PANELS;
        paint(stand, from, from + ARC / PANELS + 0.002, k);   // a little overlap hides the joins
      }
    });
    eachPanel((stand, from, to) => {
      band(UPPER, from, to, stand.seats);
      band(WALL, from, to, '#0e1430');
      band(LOWER, from, to, stand.seats);
    });
    ctx.globalAlpha = 0.55;                   // dim, so the ball stands out
    for (const { color, seats } of crowd) {
      ctx.fillStyle = color;
      for (const [angle, r, y] of seats) {
        const p = place(angle, r, y);
        if (p[2] < 3) continue;
        const k = F / p[2], x = W / 2 + p[0] * k, size = 0.5 * k;
        if (x > -size && x < W + size) ctx.fillRect(x - size / 2, H / 2 - p[1] * k - size / 2, size, size * 1.2);
      }
    }

    ctx.globalAlpha = 1;

    // The ground, with spokes so its turning shows, then the boards at the foot of the stands.
    for (let i = 0; i < 24; i++) {
      const from = i / 24 * TAU, to = (i + 1) / 24 * TAU + 0.002;
      shape([place(from, 0, 0), place(from, EDGE, 0), place(to, EDGE, 0)], i % 2 ? '#1b2444' : '#202a50');
    }
    eachPanel((stand, from, to, k) => band(BOARDS, from, to, k % 2 ? '#2b3a6b' : stand.crowd[2]));

    target.save();
    target.globalAlpha = opacity;
    target.drawImage(canvas, 0, 0, W, H);
    target.restore();
  };
}
