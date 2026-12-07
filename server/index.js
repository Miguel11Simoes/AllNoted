// AllNoted server: sync, files, recordings, push notifications and AI.
import fs from 'node:fs';
import dns from 'node:dns';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { Store } from './store.js';
import { Config, mask } from './config.js';
import { Push, deadlineOf } from './push.js';
// This network drops IPv6 connections to some hosts (huggingface.co): prefer IPv4 for all outgoing requests.
dns.setDefaultResultOrder('ipv4first');

import { MeetingAI, warmupLocalAsr, fasterWhisperPython, finalizeRecording, audioDuration, hasFfmpeg, run } from './ai.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = process.env.ALLNOTED_DATA || path.join(ROOT, 'data');
const FILES = path.join(DATA, 'files');
const REC = path.join(DATA, 'rec');
const DIST = path.join(ROOT, 'dist');
const PORT = Number(process.env.PORT || 4280);
const HOST = process.env.HOST || '127.0.0.1';
const DEV = process.argv.includes('--dev');
for (const d of [DATA, FILES, REC]) fs.mkdirSync(d, { recursive: true });

const store = new Store(DATA);
const config = new Config(DATA);
const push = new Push(DATA, config, store);
const ai = new MeetingAI({ store, config, dataDir: DATA, recDir: REC });
push.start();
setInterval(() => store.compact(), 6 * 3600e3);

const app = express();
app.disable('x-powered-by');
const safeId = (s) => /^[\w-]{1,80}$/.test(String(s));

// ---------- sync ----------
const clients = new Set();
store.onChange((changes) => {
  const msg = `data: ${JSON.stringify({ rev: store.data.rev, changes })}\n\n`;
  for (const res of clients) res.write(msg);
});

app.get('/api/info', async (_req, res) => {
  res.json({
    dbId: store.data.dbId,
    rev: store.data.rev,
    vapidPublicKey: push.publicKey,
    ffmpeg: await hasFfmpeg(),
    office: !!findSoffice(),
  });
});

app.get('/api/sync/pull', (req, res) => {
  const since = Number(req.query.since) || 0;
  const dbId = String(req.query.dbId || '');
  res.json(store.changesSince(dbId === store.data.dbId ? since : 0));
});

app.post('/api/sync/push', express.json({ limit: '20mb' }), (req, res) => {
  const changes = Array.isArray(req.body?.changes) ? req.body.changes : [];
  const accepted = store.apply(changes, 'client');
  res.json({ rev: store.data.rev, accepted: accepted.length });
});

app.get('/api/events', (req, res) => {
  res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();
  res.write(`data: ${JSON.stringify({ hello: true, dbId: store.data.dbId, rev: store.data.rev })}\n\n`);
  clients.add(res);
  const hb = setInterval(() => res.write(': hb\n\n'), 25_000);
  req.on('close', () => {
    clearInterval(hb);
    clients.delete(res);
  });
});

// ---------- files ----------
const upload = multer({
  storage: multer.diskStorage({
    destination: FILES,
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^.\w]/g, '').slice(0, 12);
      cb(null, crypto.randomUUID() + ext);
    },
  }),
  limits: { fileSize: 1024 * 1024 * 1024 },
});

app.post('/api/files', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'no file' });
  // multer decodes the original name as latin1; restore UTF-8 names (accents etc.).
  const name = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  res.json({ file: req.file.filename, url: `/files/${req.file.filename}`, name, size: req.file.size, type: req.file.mimetype });
});

app.use('/files', express.static(FILES, { immutable: true, maxAge: '365d' }));

function findSoffice() {
  const candidates = [
    process.env.SOFFICE_PATH,
    'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
    'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
    '/usr/bin/soffice',
    '/Applications/LibreOffice.app/Contents/MacOS/soffice',
  ].filter(Boolean);
  return candidates.find((c) => fs.existsSync(c));
}

// Convert an uploaded Office document (pptx, docx, xlsx, odt...) to PDF with LibreOffice.
app.post('/api/convert/:file', async (req, res) => {
  const name = path.basename(req.params.file);
  const src = path.join(FILES, name);
  if (!fs.existsSync(src)) return res.status(404).json({ error: 'not found' });
  const soffice = findSoffice();
  if (!soffice) return res.status(501).json({ error: 'office' });
  try {
    const outDir = path.join(DATA, 'tmp', crypto.randomUUID());
    fs.mkdirSync(outDir, { recursive: true });
    await run(soffice, ['--headless', '--convert-to', 'pdf', '--outdir', outDir, src]);
    const pdf = fs.readdirSync(outDir).find((f) => f.endsWith('.pdf'));
    if (!pdf) throw new Error('conversion produced no PDF');
    const outName = crypto.randomUUID() + '.pdf';
    fs.renameSync(path.join(outDir, pdf), path.join(FILES, outName));
    fs.rmSync(outDir, { recursive: true, force: true });
    res.json({ file: outName, url: `/files/${outName}` });
  } catch (e) {
    res.status(500).json({ error: String(e.message || e) });
  }
});

// ---------- recordings (chunked upload, survives flaky mobile connections) ----------
const seqFile = (id) => path.join(REC, `${id}.seq`);
const finalizing = new Set();
const expectedSeq = (id) => {
  try {
    return Number(fs.readFileSync(seqFile(id), 'utf8')) || 0;
  } catch {
    return 0;
  }
};

app.post('/api/rec/:id/chunk', express.raw({ type: () => true, limit: '100mb' }), (req, res) => {
  const { id } = req.params;
  if (!safeId(id)) return res.status(400).end();
  const seq = Number(req.query.seq);
  if (!Number.isSafeInteger(seq) || seq < 0 || !Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'invalid audio chunk' });
  const expected = expectedSeq(id);
  if (seq < expected) return res.json({ next: expected }); // duplicate, already stored
  if (finalizing.has(id)) return res.status(409).json({ next: expected });
  if (seq > expected) return res.status(409).json({ next: expected });
  fs.appendFileSync(path.join(REC, `${id}.part`), req.body);
  fs.writeFileSync(seqFile(id), String(seq + 1));
  res.json({ next: seq + 1 });
});

// Whole recording file in one request (the Android app records natively and uploads when it stops).
app.post('/api/rec/:id/file', (req, res) => {
  const { id } = req.params;
  if (!safeId(id)) return res.status(400).end();
  const part = path.join(REC, `${id}.part`);
  const tmp = part + '.upload';
  if (finalizing.has(id)) return res.status(409).json({ error: 'recording is being finalized' });
  const out = fs.createWriteStream(tmp);
  req.pipe(out);
  out.on('finish', () => {
    fs.renameSync(tmp, part); // replaces any half-uploaded earlier attempt
    fs.rmSync(seqFile(id), { force: true });
    res.json({ ok: true, size: fs.statSync(part).size });
  });
  out.on('error', (e) => res.status(500).json({ error: String(e.message || e) }));
  req.on('aborted', () => out.destroy());
});

app.post('/api/rec/:id/finish', express.json(), async (req, res) => {
  const { id } = req.params;
  if (!safeId(id)) return res.status(400).end();
  const part = path.join(REC, `${id}.part`);
  if (!fs.existsSync(part)) return res.status(404).json({ error: 'no audio received' });
  if (finalizing.has(id)) return res.status(409).json({ error: 'recording is being finalized' });
  const chunks = req.body?.chunks;
  if (chunks !== undefined && (!Number.isSafeInteger(chunks) || chunks < 1 || chunks !== expectedSeq(id))) {
    return res.status(422).json({ error: 'Incomplete recording: uploaded chunk count does not match.', expected: expectedSeq(id) });
  }
  const expectedDuration = Number(req.body?.duration);
  if (req.body?.duration !== undefined && (!Number.isFinite(expectedDuration) || expectedDuration < 0)) return res.status(400).json({ error: 'invalid duration' });
  const out = path.join(REC, `${id}.m4a`);
  const temp = path.join(REC, `${id}.finalizing.m4a`);
  finalizing.add(id);
  try {
    if (await hasFfmpeg()) {
      await finalizeRecording(part, temp);
      const duration = await audioDuration(temp);
      const tolerance = Math.max(5, Math.min(30, expectedDuration * 0.005));
      if (!duration || (expectedDuration > 0 && Math.abs(duration - expectedDuration) > tolerance)) {
        const error = `Incomplete audio: received ${duration.toFixed(1)}s; expected ${expectedDuration.toFixed(1)}s. Original audio retained for recovery.`;
        store.patch('recordings', id, { status: 'error', error, capturedDuration: duration, expectedDuration });
        return res.status(422).json({ error });
      }
      fs.renameSync(temp, out);
      // Keep .part and .seq: the original is recoverable and retries are idempotent.
      store.patch('recordings', id, {
        status: req.body?.interrupted ? 'interrupted' : 'ready',
        url: `/rec/${id}.m4a?v=${fs.statSync(out).mtimeMs}`, duration,
        expectedDuration: expectedDuration || duration,
        error: req.body?.interrupted ? 'Recording interrupted. Recovered audio may not contain the complete meeting.' : null,
      });
    } else {
      throw new Error('FFmpeg is required to validate and prepare seekable audio. Original audio retained.');
    }
    res.json({ ok: true });
  } catch (e) {
    store.patch('recordings', id, { status: 'error', error: String(e.message || e) });
    res.status(500).json({ error: String(e.message || e) });
  } finally {
    fs.rmSync(temp, { force: true });
    finalizing.delete(id);
  }
});

app.delete('/api/rec/:id', (req, res) => {
  const { id } = req.params;
  if (!safeId(id)) return res.status(400).end();
  for (const f of fs.readdirSync(REC)) if (f.startsWith(id + '.')) fs.rmSync(path.join(REC, f), { force: true });
  res.json({ ok: true });
});

app.use('/rec', express.static(REC, { maxAge: '1h' }));

// ---------- AI ----------
app.post('/api/meetings/:id/ai', express.json(), (req, res) => {
  const { id } = req.params;
  if (ai.running.has(id)) return res.status(409).json({ error: 'running' });
  ai.status(id, { status: 'queued', progress: 0, error: null });
  ai.process(id, { retranscribe: !!req.body?.retranscribe });
  res.status(202).json({ ok: true });
});

app.get('/api/secrets', (_req, res) => {
  res.json({
    anthropicKey: mask(config.get('anthropicKey')),
    openaiKey: mask(config.get('openaiKey')),
    transcription: config.get('transcription', 'local'),
    whisperModel: config.get('whisperModel', 'onnx-community/whisper-small'),
    organizer: config.get('organizer', 'ollama'),
    ollamaModel: config.get('ollamaModel', 'qwen3:14b'),
    anthropicEnv: !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN),
  });
});

app.post('/api/secrets', express.json(), (req, res) => {
  const allowed = ['anthropicKey', 'openaiKey', 'transcription', 'whisperModel', 'organizer', 'ollamaModel', 'vocabulary', 'fasterModel'];
  const fields = {};
  for (const k of allowed) if (k in (req.body || {})) fields[k] = req.body[k];
  config.set(fields);
  res.json({ ok: true });
});

// ---------- push ----------
app.post('/api/push/subscribe', express.json(), (req, res) => {
  try {
    push.subscribe(req.body?.subscription, req.body?.device);
    res.json({ ok: true });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});
app.post('/api/push/unsubscribe', express.json(), (req, res) => {
  push.unsubscribe(req.body?.endpoint);
  res.json({ ok: true });
});
app.post('/api/push/test', express.json(), async (req, res) => {
  const pt = (store.get('settings', 'main') || {}).lang === 'pt';
  const n = await push.sendAll({ title: 'AllNoted', body: pt ? 'As notificações estão a funcionar.' : 'Notifications are working.', url: '/' });
  res.json({ sent: n });
});

// ---------- Android widget: month summary, same rules as the Home calendar ----------
const pad2 = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

app.get('/api/widget', (req, res) => {
  const now = new Date();
  const m = /^(\d{4})-(\d{2})$/.exec(String(req.query.month || ''));
  const year = m ? Number(m[1]) : now.getFullYear();
  const month = m ? Number(m[2]) - 1 : now.getMonth();
  // Range covering every cell the grid can show (previous/next month spill).
  const from = localDay(new Date(year, month, -7));
  const to = localDay(new Date(year, month + 1, 14));
  const today = localDay(now);
  const days = {};
  const add = (day, kind, title) => {
    if (day < from || day > to) return;
    (days[day] ||= []).push({ k: kind, t: String(title || '').slice(0, 80) });
  };
  for (const x of store.all('meetings')) if (x.date) add(x.date, 'meet', x.title);
  for (const x of store.all('tasks')) {
    if (x.due) add(x.due, x.done ? 'done' : x.due < today ? 'late' : 'task', x.title);
    if (x.done && x.doneAt) {
      const d = localDay(new Date(x.doneAt));
      if (d !== x.due) add(d, 'done', x.title);
    }
  }
  for (const n of store.all('notes')) {
    const set = new Set(n.days || []);
    if (n.createdAt) set.add(localDay(new Date(n.createdAt)));
    for (const d of set) add(d, 'note', n.title);
  }
  const s = store.get('settings', 'main') || {};
  res.set('Cache-Control', 'no-store');
  res.json({
    month: `${year}-${pad2(month + 1)}`,
    today,
    weekStart: s.weekStart ?? 1,
    lang: s.lang || 'en',
    theme: s.theme || 'dark',
    accent: s.accent || '#5e6ad2',
    days,
  });
});

// Android app: deadline reminders and alarms to schedule locally (same deadline rule as push.js).
// at = reminder 24 h before the deadline (due date + due time; no time = settings.notifyTime that day).
// dueAt = the deadline itself; tasks with a due time also get alarms at dueAt − 1 h and at dueAt.
// Overdue tasks stay listed so the phone keeps their notification until the task is completed.
app.get('/api/notify-plan', (_req, res) => {
  const s = store.get('settings', 'main') || {};
  const from = localDay(new Date(Date.now() - 30 * 864e5));
  const until = localDay(new Date(Date.now() + 15 * 864e5));
  const projects = Object.fromEntries(store.all('projects').map((p) => [p.id, p.name]));
  const fmt = (d) => `${localDay(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const items = [];
  for (const t of store.all('tasks')) {
    if (t.deleted || t.done || !t.due || t.due < from || t.due > until) continue;
    const due = deadlineOf(t, s);
    if (!due) continue;
    const at = new Date(due.getTime() - 24 * 3600e3);
    items.push({ id: t.id, at: fmt(at), dueAt: fmt(due), atMs: at.getTime(), dueAtMs: due.getTime(), alarm: !!t.dueTime, due: t.due, title: t.title || '', project: projects[t.projectId] || '', dueTime: t.dueTime || '' });
  }
  res.set('Cache-Control', 'no-store');
  res.json({ lang: s.lang || 'en', items });
});

// Mark a task completed (the "Task completed" button of the phone notification).
app.post('/api/tasks/:id/done', (req, res) => {
  const t = store.get('tasks', req.params.id);
  if (!t || t.deleted) return res.status(404).json({ error: 'not found' });
  if (!t.done) store.patch('tasks', t.id, { done: true, doneAt: Date.now() });
  res.json({ ok: true });
});

// ---------- backup ----------
app.get('/api/backup', (_req, res) => {
  res.set('Content-Disposition', `attachment; filename="allnoted-backup-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json(store.data);
});

app.get('/api/storage', (_req, res) => {
  const size = (dir) => {
    let total = 0;
    for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      total += f.isDirectory() ? size(p) : fs.statSync(p).size;
    }
    return total;
  };
  res.json({ files: size(FILES), recordings: size(REC), db: fs.existsSync(store.file) ? fs.statSync(store.file).size : 0 });
});

app.use('/api', (_req, res) => res.status(404).json({ error: 'not found' }));

// ---------- web app ----------
if (DEV) {
  const { createServer } = await import('vite');
  const vite = await createServer({ root: ROOT, server: { middlewareMode: true }, appType: 'spa' });
  app.use(vite.middlewares);
} else {
  if (!fs.existsSync(path.join(DIST, 'index.html'))) {
    console.error('dist/ not found. Run "npm run build" first (or "npm run dev").');
    process.exit(1);
  }
  app.use(
    express.static(DIST, {
      setHeaders: (res, p) => {
        if (p.endsWith('sw.js') || p.endsWith('.html') || p.endsWith('.webmanifest')) res.setHeader('Cache-Control', 'no-cache');
        else if (p.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }),
  );
  app.use((req, res, next) => (req.method === 'GET' ? res.sendFile(path.join(DIST, 'index.html')) : next()));
}

const server = app.listen(PORT, HOST, () => {
  console.log(`AllNoted running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}${DEV ? ' (dev)' : ''}`);
  console.log(`Data folder: ${DATA}`);
  if (config.get('transcription', 'local') === 'local' && !fasterWhisperPython()) warmupLocalAsr(config.get('whisperModel', 'onnx-community/whisper-small'), path.join(DATA, 'models'));
});
server.requestTimeout = 0; // long uploads

const shutdown = () => {
  store.saveNow();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
