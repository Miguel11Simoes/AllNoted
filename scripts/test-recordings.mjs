// Isolated regression: real Chrome MediaRecorder + cross-tab recovery + 3h media.
// Requires Chrome and FFmpeg on the test machine. Does not touch user data.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { run, audioDuration } from '../server/ai.js';

const root = path.resolve(import.meta.dirname, '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'allnoted-recording-test-'));
const base = 'http://127.0.0.1:4289';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const processes = [];
function launch(command, args, env = {}) {
  const child = spawn(command, args, { cwd: root, windowsHide: true, env: { ...process.env, ...env }, stdio: 'ignore' });
  processes.push(child);
  return child;
}
async function waitFor(fn, timeout = 30000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    try { const result = await fn(); if (result) return result; } catch {}
    await delay(250);
  }
  throw new Error('Timed out waiting for condition');
}
async function page() {
  const target = await (await fetch('http://127.0.0.1:9339/json/new?' + base, { method: 'PUT' })).json();
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => socket.addEventListener('open', resolve, { once: true }));
  const pending = new Map();
  let id = 0;
  socket.addEventListener('message', ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); }
  });
  const call = (method, params) => new Promise((resolve, reject) => {
    const seq = ++id;
    const timer = setTimeout(() => { pending.delete(seq); reject(new Error('CDP timeout: ' + method)); }, 30000);
    pending.set(seq, (m) => { clearTimeout(timer); m.error ? reject(new Error(JSON.stringify(m.error))) : resolve(m.result); });
    socket.send(JSON.stringify({ id: seq, method, params }));
  });
  const evaluate = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  await waitFor(() => evaluate(`location.origin === '${base}' && document.readyState === "complete"`));
  await evaluate('import("/src/lib/recorder.ts").then(m => window.rec = m.recorder).then(() => true)');
  return { evaluate, socket, activate: () => call('Page.bringToFront', {}) };
}
async function post(route, body) {
  return fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

try {
  launch(process.execPath, ['server/index.js', '--dev'], { PORT: '4289', ALLNOTED_DATA: temp });
  await waitFor(async () => (await fetch(base + '/api/info')).ok);
  launch(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', [
    '--headless=new', '--remote-debugging-port=9339', `--user-data-dir=${path.join(temp, 'chrome')}`,
    '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--no-first-run', '--disable-background-timer-throttling', 'about:blank',
  ]);
  await waitFor(async () => (await fetch('http://127.0.0.1:9339/json/version')).ok);
  const first = await page();
  await delay(1000);
  await first.evaluate('rec.start("regression-meeting", "audio").then(() => true)');
  const recId = await first.evaluate('rec.state.recId');
  await delay(5000);
  const second = await page();
  await second.evaluate('rec.resumePending().then(() => true)');
  assert.equal(fs.existsSync(path.join(temp, 'rec', recId + '.m4a')), false, 'Second tab must not finalize live audio');
  assert.equal(await first.evaluate('rec.state.active'), true);
  console.log('PASS: second window cannot finalize active recording');
  // Simulate network loss, then restore and verify queued chunks drain.
  await first.evaluate('window.realFetch = window.fetch; window.fetch = (...args) => String(args[0]).includes("/chunk?") ? Promise.reject(new Error("offline test")) : realFetch(...args); true');
  await delay(9000);
  assert.ok(await first.evaluate('rec.state.pendingChunks > 0'));
  await first.evaluate('window.fetch = window.realFetch; rec.pause(); true');
  await delay(2000);
  await first.evaluate('rec.resume(); true');
  await delay(57000);
  // Delay persistence at stop: finish must wait for the final IndexedDB write.
  await first.evaluate('rec.writes = rec.writes.then(() => new Promise(r => setTimeout(r, 800))); rec.stop(); true');
  await waitFor(() => first.evaluate('!rec.state.active'), 30000);
  assert.equal(await first.evaluate('rec.state.error'), null);
  const file = path.join(temp, 'rec', recId + '.m4a');
  const duration = await audioDuration(file);
  assert.ok(duration > 65, `Recording was truncated: ${duration}s`);
  assert.ok(fs.existsSync(path.join(temp, 'rec', recId + '.part')), 'Original must be retained');
  console.log(`PASS: capture saved ${duration}s including final chunk after offline retry and pause`);
  await first.activate();
  const seek = await first.evaluate(`new Promise((resolve, reject) => {
    const a = new Audio('/rec/${recId}.m4a');
    document.body.appendChild(a);
    a.onloadedmetadata = () => { a.currentTime = 65; };
    a.onseeked = () => { a.play().then(() => setTimeout(() => { a.pause(); resolve(a.currentTime); }, 500)).catch(reject); };
    a.onerror = () => reject(new Error('Audio playback failed'));
  })`);
  assert.ok(seek >= 65, `Seek reset to ${seek}`);
  console.log(`PASS: Chrome capture ${duration}s, offline retry, pause/resume, delayed final chunk, seek beyond 1min (${seek}s)`);
  const count = Number(fs.readFileSync(path.join(temp, 'rec', recId + '.seq'), 'utf8'));
  assert.equal((await post(`/api/rec/${recId}/finish`, { chunks: count + 1, duration })).status, 422);
  assert.equal((await post(`/api/rec/${recId}/finish`, { chunks: count, duration: 600 })).status, 422);
  assert.equal((await post(`/api/rec/${recId}/finish`, { chunks: count, duration })).status, 200);
  assert.equal((await fetch(base + `/api/rec/${recId}/chunk?seq=-1`, { method: 'POST', body: 'bad' })).status, 400);
  console.log('PASS: missing chunks and truncated duration rejected; retry succeeds without losing original');
  // Exercise the call mixer with real MediaStreams from Chrome's fake devices.
  await first.evaluate('navigator.mediaDevices.getDisplayMedia = () => navigator.mediaDevices.getUserMedia({ audio: true, video: true }); rec.start("regression-call", "call").then(() => true)');
  const callId = await first.evaluate('rec.state.recId');
  const callStarted = Date.now();

  const long = path.join(temp, 'three-hours.webm');
  // Encode continuously. Looping an encoded Opus file repeats codec padding and
  // introduces timestamp gaps, so it is not an exact three-hour audio fixture.
  console.log('Generating continuous 3h tone...');
  await run('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000:duration=10800', '-c:a', 'libopus', '-b:a', '16k', long]);
  const bytes = fs.readFileSync(long);
  let seq = 0;
  for (let offset = 0; offset < bytes.length; offset += 256 * 1024) {
    const r = await fetch(base + `/api/rec/three-hours/chunk?seq=${seq++}`, { method: 'POST', body: bytes.subarray(offset, offset + 256 * 1024) });
    assert.equal(r.status, 200);
  }
  console.log(`3h fixture uploaded: ${bytes.length} bytes, ${seq} chunks; converting...`);
  const finalized = await post('/api/rec/three-hours/finish', { chunks: seq, duration: 10800 });
  assert.equal(finalized.status, 200, await finalized.text());
  const output = path.join(temp, 'rec', 'three-hours.m4a');
  const longDuration = await audioDuration(output);
  assert.ok(Math.abs(longDuration - 10800) < 2, `3h duration: ${longDuration}`);
  for (const second of [480, 5398, 10798]) {
    const { buf } = await run('ffmpeg', ['-v', 'error', '-ss', String(second), '-i', output, '-t', '1', '-f', 's16le', '-ar', '16000', '-ac', '1', 'pipe:1'], { stdout: true });
    assert.ok(buf.length >= 31000, `Missing decoded audio at ${second}s`);
    assert.ok(buf.some((b) => b !== 0), 'Audio unexpectedly silent');
  }
  const ranged = await fetch(base + '/rec/three-hours.m4a', { headers: { Range: 'bytes=100000-100999' } });
  assert.equal(ranged.status, 206);
  assert.equal((await ranged.arrayBuffer()).byteLength, 1000);
  console.log(`PASS: ${longDuration}s media preserved; decoded sound at 8min, 1h30, and 2h59m58s; HTTP Range 206`);
  if (Date.now() - callStarted < 70000) await delay(70000 - (Date.now() - callStarted));
  await first.evaluate('rec.stop(); true');
  await waitFor(() => first.evaluate('!rec.state.active'), 30000);
  assert.equal(await first.evaluate('rec.state.error'), null);
  const callDuration = await audioDuration(path.join(temp, 'rec', callId + '.m4a'));
  assert.ok(callDuration > 65, `Call mixer was truncated: ${callDuration}s`);
  console.log(`PASS: call mixer captured ${callDuration}s with system + microphone test streams`);
  first.socket.close(); second.socket.close();
  console.log('All recording regressions passed. Test artifacts: ' + temp);
} finally {
  for (const p of processes.reverse()) p.kill();
}
