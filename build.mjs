// Gathers everything the site needs into _site, for static hosting such as GitHub Pages.
import { cp, mkdir, rm } from 'node:fs/promises';

const mediapipe = 'node_modules/@mediapipe/tasks-vision';
await rm('_site', { recursive: true, force: true });
await cp('public', '_site', { recursive: true });
await mkdir('_site/mediapipe/wasm', { recursive: true });
for (const file of [
  'vision_bundle.mjs', 'LICENSE', 'NOTICE',
  'wasm/vision_wasm_internal.js', 'wasm/vision_wasm_internal.wasm',
]) await cp(`${mediapipe}/${file}`, `_site/mediapipe/${file}`);
