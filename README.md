# Orb Slash

Play it at https://jasonuithol.github.io/CameraDemo/ (needs a webcam; video stays on your device).

A webcam game: swipe your hands through the orbs and avoid the mines. Body tracking is
[MediaPipe](https://github.com/google-ai-edge/mediapipe) Pose and Hand Landmarker (Apache-2.0).

To run it locally:

    npm install
    npm start

Then open http://localhost:8000.

Hold a hand on any on-screen button for a second to press it. Keys: Space starts or resumes,
Esc pauses (in Air Tennis, back to the menu), V shows or hides the video, Z changes the zoom. The cog (top right) opens settings.

If things in the room are mistaken for hands, use Calibrate in settings and step out of view.
Recalibrate after moving the camera.

- `public/tracker.js`: webcam to body and finger points. Reusable for other games.
- `public/settings.js`: the settings page, calibration, camera picture and hold-to-press buttons,
  shared by both games.
- `public/game.js`: rules and drawing. Tuning constants are at the top.
- `public/index.html`: its Content-Security-Policy blocks external connections, because
  MediaPipe otherwise sends usage metrics to Google.
- `public/tennis.*`: Air Tennis, a second game: your hand is the paddle, against a wall or the
  computer. `tennis-physics.js` is the ball, `tennis-match.js` the two-player match (made to be
  networked: see the notes at its top) `tennis-trio.js` the three-player one on a hexagon
  (`arena.js` draws the stadium turning around it),
  and `tennis-ai.js` the computer player.
- `server.mjs`: local static server.
- `build.mjs`: gathers the site into `_site`. GitHub Actions publishes it on every push to main.
- `public/models/pose_landmarker_lite.task`: from
  https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task
- `public/models/hand_landmarker.task`: from
  https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
