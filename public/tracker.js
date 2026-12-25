// Webcam body + finger tracking. Turns MediaPipe landmarks into normalised, mirrored
// points (0..1 of the video frame, x flipped so moving right goes right on screen).
import { FilesetResolver, HandLandmarker, PoseLandmarker } from './mediapipe/vision_bundle.mjs';

const VISIBLE = 0.5;
// Pose landmark ids per arm: [wrist, index knuckle, elbow]
const ARMS = [[15, 19, 13], [16, 20, 14]];
export const BONES = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24]];
// Hand landmark ids: 0 is the wrist, then four joints per finger, thumb first.
export const FINGERTIPS = [4, 8, 12, 16, 20];
export const HAND_BONES = HandLandmarker.HAND_CONNECTIONS.map(c => [c.start, c.end]);
const PALM = 9; // base of the middle finger
const SAME_HAND = 0.15;
const GUESS_MS = 3000;         // how long an arm with its elbow out of the picture stands in for a hand seen on it
const REMEMBER_MS = 250;
const OFFSET_MS = [300, 1500];  // how long an arm's palm offset is trusted: fully, then fading to nothing
// Look for more than one player needs, so false finds in the room can't crowd out the real ones.
const MAX_HANDS = 4, MAX_BODIES = 2;
const BODY = [11, 12, 13, 14, 15, 16, 23, 24]; // shoulders, elbows, wrists, hips
const MIN_SIGHTINGS = 3;
const STORE = 'orb-slash-background';

// The site may live in a subfolder, as on GitHub Pages.
const asset = path => new URL(path, import.meta.url).href;
const mirror = p => ({ x: 1 - p.x, y: p.y });
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

async function createLandmarker(Type, files, model, options) {
  const create = delegate => Type.createFromOptions(files, {
    baseOptions: { modelAssetPath: asset(`models/${model}`), delegate },
    runningMode: 'VIDEO',
    ...options,
  });
  return create('GPU').catch(err => {
    console.warn(`GPU unavailable for ${model}, using CPU`, err);
    return create('CPU');
  });
}

export async function createTracker(video) {
  // Ask for 16:9: many webcams make 4:3 by cropping the sides, which looks zoomed in.
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }, facingMode: 'user' },
    audio: false,
  });
  let poser, hander;
  try {
    video.srcObject = stream;
    await video.play();
    const files = await FilesetResolver.forVisionTasks(asset('mediapipe/wasm'));
    poser = await createLandmarker(PoseLandmarker, files, 'pose_landmarker_lite.task', { numPoses: MAX_BODIES });
    hander = await createLandmarker(HandLandmarker, files, 'hand_landmarker.task', { numHands: MAX_HANDS });
  } catch (err) {
    stream.getTracks().forEach(t => t.stop());
    throw err;
  }

  // Keep each hand in the same slot from frame to frame by matching it to the nearest
  // previous position. The model's own order and left/right labels can flip at any time.
  const previous = {};
  function gap(hand, slot, now) {
    const last = previous[slot];
    return last && now - last.time < REMEMBER_MS ? distance(hand.palm, last.palm) : 0.3;
  }
  function assign(seen, now) {
    const total = slots => seen.reduce((sum, hand, i) => sum + gap(hand, slots[i], now), 0);
    const slots = total(['a', 'b']) <= total(['b', 'a']) ? ['a', 'b'] : ['b', 'a'];
    const hands = {};
    seen.forEach((hand, i) => {
      hands[slots[i]] = hand;
      previous[slots[i]] = { palm: hand.palm, time: now };
    });
    return hands;
  }

  // An arm alone gives a point nearer the wrist than the real palm. Remember the difference while
  // the hand is seen, so the palm doesn't jump each time the fingers blur in or out of sight.
  const armPalm = (points, [wrist, knuckle]) =>
    ({ x: (points[wrist].x + points[knuckle].x) / 2, y: (points[wrist].y + points[knuckle].y) / 2 });
  const offsets = ARMS.map(() => ({ x: 0, y: 0, time: -Infinity }));
  function learnOffset(points, joints, now) {
    const near = ARMS.map(([wrist]) => points?.[wrist].visible ? distance(points[wrist], joints[0]) : Infinity);
    const i = near[0] <= near[1] ? 0 : 1, last = offsets[i];
    if (near[i] >= SAME_HAND) return;
    const guess = armPalm(points, ARMS[i]), ease = now - last.time < OFFSET_MS[1] ? 0.3 : 1;
    offsets[i] = {
      x: last.x + (joints[PALM].x - guess.x - last.x) * ease,
      y: last.y + (joints[PALM].y - guess.y - last.y) * ease, time: now,
    };
  }
  function guessPalm(points, i, now) {
    const guess = armPalm(points, ARMS[i]), { x, y, time } = offsets[i], [trusted, gone] = OFFSET_MS;
    const trust = Math.max(0, Math.min(1, (gone - (now - time)) / (gone - trusted)));
    return { x: guess.x + x * trust, y: guess.y + y * trust };
  }

  // ---- background calibration ----
  // Things in the empty room that get mistaken for hands or bodies: { hands: [], bodies: [] }.
  let background = { hands: [], bodies: [] }, recording = null;
  try { background = JSON.parse(localStorage.getItem(STORE)) ?? background; } catch { /* none saved */ }

  // Centre and size, in units of the picture's height so both directions compare fairly.
  function outline(points) {
    const aspect = video.videoWidth / video.videoHeight;
    const xs = points.map(p => p.x * aspect), ys = points.map(p => p.y);
    const [l, r, t, b] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    return { x: (l + r) / 2, y: (t + b) / 2, size: Math.hypot(r - l, b - t), points: points.map((p, i) => [xs[i], ys[i]]) };
  }
  // A false hand often changes shape from frame to frame, so compare only place and size.
  const sameHand = (a, b) => distance(a, b) < b.size * 0.35 && a.size / b.size > 0.6 && a.size / b.size < 1.6;
  // A player may stand right where a false body is, so there the whole posture has to match.
  const posture = (a, points) => a.points.reduce((sum, [x, y], i) =>
    sum + Math.hypot(x - points[i][0], y - points[i][1]), 0) / a.points.length / a.size;
  const sameBody = (a, b) => posture(a, b.points) < 0.12;
  // Near-exact match with something recorded: the object itself, not a hand in front of it.
  const isObject = (a, b) => b.shapes.some(points => posture(a, points) < 0.08);
  const bodyOutline = pose => outline(BODY.map(i => pose[i]));

  function record(list, item, same) {
    const known = list.find(other => same(item, other));
    if (!known) { list.push({ ...item, seen: 1, shapes: [item.points] }); return; }
    known.seen++;
    if (known.shapes.length < 12 && !isObject(item, known)) known.shapes.push(item.points);
  }

  // The browser can offer the same camera picture several times; reading it again only adds noise.
  let lastTime = -1, pictures = 0, lastPicture = -1;
  if (video.requestVideoFrameCallback) {
    const count = () => { pictures++; video.requestVideoFrameCallback(count); };
    video.requestVideoFrameCallback(count);
  }
  const inPicture = p => p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1;

  return {
    startCalibration() { recording = { hands: [], bodies: [] }; },
    cancelCalibration() { recording = null; },
    finishCalibration() {
      const often = list => list.filter(item => item.seen >= MIN_SIGHTINGS);
      background = { hands: often(recording.hands), bodies: often(recording.bodies) };
      recording = null;
      try { localStorage.setItem(STORE, JSON.stringify(background)); } catch { /* storage blocked */ }
    },
    // Ignored objects as { x, y, r }, in the same 0..1 units as the landmarks (r: of the height).
    ignored() {
      const aspect = video.videoWidth / video.videoHeight;
      return [...background.hands, ...background.bodies].map(b => ({ x: b.x / aspect, y: b.y, r: b.size / 2 }));
    },
    // Returns null when there is no new camera frame, else { points, hands }.
    // hands.a / hands.b = { palm, joints }; joints is null when only the arm was seen,
    // and guess is then true if even the arm was mostly out of the picture.
    poll(now) {
      if (video.readyState < 2 || video.currentTime === lastTime || (pictures && pictures === lastPicture)) return null;
      lastPicture = pictures;
      lastTime = video.currentTime;
      const bodies = poser.detectForVideo(video, now).landmarks.map(pose =>
        pose.map(p => ({ ...mirror(p), visible: p.visibility > VISIBLE })));
      const found = hander.detectForVideo(video, now).landmarks.map(landmarks => landmarks.map(mirror));
      if (recording) {
        for (const body of bodies) record(recording.bodies, bodyOutline(body), sameBody);
        for (const joints of found) record(recording.hands, outline(joints), sameHand);
        return { points: null, hands: {} };
      }

      // The player is the biggest body that isn't part of the background.
      const points = bodies
        .map(body => ({ body, shape: bodyOutline(body) }))
        .filter(({ shape }) => !background.bodies.some(b => sameBody(shape, b)))
        .sort((a, b) => b.shape.size - a.shape.size)[0]?.body ?? null;
      const onArm = joints => ARMS.some(([wrist]) =>
        points?.[wrist].visible && distance(points[wrist], joints[0]) < SAME_HAND);
      const seen = [];
      for (const joints of found) {
        const shape = outline(joints), attached = onArm(joints);
        if (seen.some(h => sameHand(shape, h.shape))) continue;   // the same hand found twice
        const match = background.hands.filter(b => sameHand(shape, b));
        if (match.some(b => isObject(shape, b)) || (match.length && !attached)) continue;
        learnOffset(points, joints, now);
        seen.push({ palm: joints[PALM], joints, attached, shape });
      }
      // If there are more than two, keep those on an arm or continuing from the last frame.
      const doubt = h => (h.attached ? 0 : 0.3) + Math.min(...['a', 'b'].map(slot => gap(h, slot, now)));
      seen.sort((a, b) => doubt(a) - doubt(b));
      // Fast swipes blur fingers away; the arm is usually still tracked, so use that.
      const loose = seen.some(h => !h.attached);   // a hand seen away from both arms: probably one of theirs
      for (const [i, [wrist, , elbow]] of ARMS.entries()) {
        if (!points?.[wrist].visible || !inPicture(points[wrist])) continue;
        // With its elbow out of the picture too, the arm is mostly made up. Only use it to follow
        // a hand that was there a moment ago, and not if that hand may be in sight elsewhere.
        if (!inPicture(points[elbow]) && (loose || now - offsets[i].time > GUESS_MS)) continue;
        const w = points[wrist];
        // An arm with no visible hand, ending at a background object, is usually imagined.
        const end = outline([w]);
        if (background.hands.some(b => distance(end, b) < b.size * 0.7)) continue;
        if (seen.some(h => distance(h.joints?.[0] ?? h.palm, w) < SAME_HAND)) continue;
        seen.push({ palm: guessPalm(points, i, now), joints: null, guess: !inPicture(points[elbow]) });
      }
      const hands = assign(seen.slice(0, 2), now);
      return { points, hands };
    },
  };
}
