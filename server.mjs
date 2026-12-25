// Tiny static server. Webcam access needs a secure context; http://localhost counts as one.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const publicDir = join(root, 'public');
const mediapipeDir = join(root, 'node_modules', '@mediapipe', 'tasks-vision');
const port = Number(process.env.PORT) || 8000;

const types = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.task': 'application/octet-stream',
};

// connect-src 'self' matters: MediaPipe otherwise sends usage metrics to Google.
const csp = [
  "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'", "connect-src 'self'",
  "media-src 'self' blob:", "img-src 'self' data: blob:", "worker-src 'self' blob:",
].join('; ');

createServer(async (req, res) => {
  try {
    const path = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    const [dir, rel] = path.startsWith('/mediapipe/')
      ? [mediapipeDir, path.slice('/mediapipe/'.length)]
      : [publicDir, path === '/' ? 'index.html' : path.slice(1)];
    const file = normalize(join(dir, rel));
    if (!file.startsWith(dir + sep)) throw new Error('outside root');
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': types[extname(file)] ?? 'application/octet-stream',
      'Content-Security-Policy': csp,
      'Cache-Control': 'no-cache',
    });
    res.end(body);
  } catch {
    res.writeHead(404).end('Not found');
  }
}).listen(port, '127.0.0.1', () => console.log(`Orb Slash: http://localhost:${port}`));
