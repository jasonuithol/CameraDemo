# Orb Slash

A webcam game: swipe your hands through the orbs and avoid the mines. Body tracking is
[MediaPipe](https://github.com/google-ai-edge/mediapipe) Pose and Hand Landmarker (Apache-2.0).

    npm install
    npm start

Then open http://localhost:8000.

Hold a hand on any on-screen button for a second to press it. Keys: Space starts or resumes,
Esc pauses, V shows or hides the video, Z changes the zoom. The cog (top right) opens settings.

If things in the room are mistaken for hands, use Calibrate in settings and step out of view.
Recalibrate after moving the camera.

- `public/tracker.js`: webcam to body and finger points. Reusable for other games.
- `public/game.js`: rules and drawing. Tuning constants are at the top.
- `server.mjs`: local static server. Its Content-Security-Policy blocks external connections,
  because MediaPipe otherwise sends usage metrics to Google.
- `public/models/pose_landmarker_lite.task`: from
  https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task
- `public/models/hand_landmarker.task`: from
  https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
