// Runs the Auto demo in REAL mode against the local backend and records every /api/chat, /api/focus and /api/search request body,
// so the lead can prewarm exactly those answers and re-export the recorded demo.
//
// SAFETY: every /api/chat, /api/focus and /api/search request is intercepted in the browser and answered with a fake reply.
// None of them reaches the backend, so no LLM call is made. Everything else (patients, timeline, images, text) is a
// plain GET that goes through the Vite proxy to the backend, as in normal use.
//
// Usage (from frontend/):  PUPPETEER_DIR=/path/to/node_modules/puppeteer node scripts/capture-autodemo-requests.mjs
//   env: BACKEND (default http://127.0.0.1:8001), PORT (default 5185), OUT (default ../backend/app/autodemo_requests.json)
// puppeteer is not a dependency of this project: point PUPPETEER_DIR at an installed copy (or install it where node resolves it).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const PORT = Number(process.env.PORT ?? 5185);
const OUT = process.env.OUT ?? path.resolve(root, '../backend/app/autodemo_requests.json');
const require = createRequire(process.env.PUPPETEER_DIR ? process.env.PUPPETEER_DIR + '/' : root + '/');
const puppeteer = require('puppeteer');

// Vite on our own port; the proxy target (127.0.0.1:8001) comes from vite.config.ts.
const vite = spawn(path.join(root, 'node_modules/.bin/vite'), ['--port', String(PORT), '--strictPort', '--bypass-lock', '--host', '127.0.0.1'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
console.log('vite pid', vite.pid);
let up = false;
vite.stdout.on('data', (d) => { if (String(d).includes('Local')) up = true; });
vite.stderr.on('data', (d) => process.stderr.write(d));
const stopVite = () => { try { vite.kill('SIGTERM'); } catch { /* already gone */ } };
process.on('exit', stopVite);

const captured = [];
let browser;
try {
  for (let i = 0; i < 100 && !up; i++) await new Promise((r) => setTimeout(r, 100));
  if (!up) throw new Error('vite did not start');
  browser = await puppeteer.launch({ headless: true });
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const u = new URL(req.url());
    if (req.method() === 'POST' && (u.pathname === '/api/chat' || u.pathname === '/api/focus' || u.pathname === '/api/search')) {
      const body = JSON.parse(req.postData() ?? 'null');
      captured.push({ path: u.pathname, body });
      const meta = { model: 'fake', modelLabel: 'capture (fake)', costUsd: 0, cached: true, patientSpentUsd: 0, patientLimitUsd: 5, totalSpentUsd: 0, totalLimitUsd: 30 };
      if (u.pathname === '/api/chat') {
        const lines = [{ type: 'text', delta: 'Capture run: this is a fake answer. No AI call was made.' }, { type: 'meta', meta }, { type: 'done' }];
        void req.respond({ status: 200, contentType: 'application/x-ndjson', body: lines.map((l) => JSON.stringify(l)).join('\n') + '\n' });
      } else if (u.pathname === '/api/search') {
        const fake = { answer: 'Capture run: this is a fake answer. No AI call was made.', queries: [], matches: [{ patientId: 'siimandy', reason: 'capture' }], total: 1, meta };
        void req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(fake) });
      } else {
        void req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ result: { kind: 'item', targetIds: [], what: 'capture', related: [], sections: [] }, meta }) });
      }
      return;
    }
    void req.continue();
  });
  page.on('pageerror', (e) => console.error('pageerror', e.message));
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'networkidle0' });
  await page.click('button[data-demo-control]');
  await page.waitForFunction(() => /Replay/.test(document.querySelector('button[data-demo-control]')?.textContent ?? ''), { timeout: 240000 });
} finally {
  await browser?.close();
  stopVite();
}

// Keep one entry per distinct body (the demo asks each question once, but be safe).
const seen = new Set();
const unique = captured.filter((c) => { const k = c.path + JSON.stringify(c.body); if (seen.has(k)) return false; seen.add(k); return true; });
fs.writeFileSync(OUT, JSON.stringify(unique, null, 2) + '\n');
console.log(`captured ${captured.length} request(s), ${unique.length} distinct -> ${OUT}`);
for (const c of unique) console.log(' ', c.path, c.body.kind ?? '', JSON.stringify(c.body.message ?? ''), 'targets', (c.body.summarizeItemIds ?? []).length, 'anchor', c.body.anchorItemId ?? null);
