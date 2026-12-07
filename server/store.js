// Document store with per-field last-write-wins sync (an LWW-map per document).
// Clients send *patches*: { id, updatedAt, ...changedFields }. Each field keeps
// its own timestamp in `_f`, so the phone editing a title and the PC moving the
// same item never overwrite each other. The server stamps a monotonically
// increasing `rev` on every accepted change so clients can pull "since rev N".
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const COLLECTIONS = ['projects', 'folders', 'notes', 'items', 'tasks', 'meetings', 'recordings', 'ai', 'settings'];
const META = new Set(['id', 'updatedAt', 'rev', '_f']);

export class Store {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, 'db.json');
    this.data = { dbId: crypto.randomUUID(), rev: 0, cols: {} };
    for (const c of COLLECTIONS) this.data.cols[c] = {};
    this.listeners = new Set();
    this.saveTimer = null;
    this.load();
  }

  load() {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of [this.file, this.file + '.bak']) {
      if (!fs.existsSync(f)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(f, 'utf8'));
        this.data.dbId = parsed.dbId || this.data.dbId;
        this.data.rev = parsed.rev || 0;
        for (const c of COLLECTIONS) this.data.cols[c] = parsed.cols?.[c] || {};
        return;
      } catch (e) {
        console.error(`[store] could not read ${f}:`, e.message);
      }
    }
    this.saveNow();
  }

  scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 400);
  }

  saveNow() {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    if (fs.existsSync(this.file)) fs.copyFileSync(this.file, this.file + '.bak');
    fs.renameSync(tmp, this.file);
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get(col, id) {
    const d = this.data.cols[col]?.[id];
    return d && !d.deleted ? d : undefined;
  }

  all(col) {
    return Object.values(this.data.cols[col] || {}).filter((d) => !d.deleted);
  }

  // Apply a batch of patches. Returns accepted changes as full documents.
  apply(changes, origin = 'server') {
    const accepted = [];
    for (const { col, doc: patch } of changes) {
      if (!COLLECTIONS.includes(col) || !patch || typeof patch.id !== 'string') continue;
      const cur = this.data.cols[col][patch.id] || { id: patch.id, _f: {}, updatedAt: 0 };
      const baseTs = Number(patch.updatedAt) || Date.now();
      const next = { ...cur, _f: { ...(cur._f || {}) } };
      let changed = false;
      for (const [k, v] of Object.entries(patch)) {
        if (META.has(k)) continue;
        const ts = Number(patch._f?.[k]) || baseTs;
        if (ts >= (next._f[k] || 0)) {
          next[k] = v;
          next._f[k] = ts;
          changed = true;
        }
      }
      if (!changed) continue;
      next.updatedAt = Math.max(cur.updatedAt || 0, baseTs);
      next.rev = ++this.data.rev;
      this.data.cols[col][patch.id] = next;
      accepted.push({ col, doc: next });
    }
    if (accepted.length) {
      this.scheduleSave();
      for (const fn of this.listeners) fn(accepted, origin);
    }
    return accepted;
  }

  // Server-side convenience: patch a document with "now" timestamps.
  patch(col, id, fields) {
    return this.apply([{ col, doc: { id, ...fields, updatedAt: Date.now() } }])[0]?.doc;
  }

  changesSince(rev) {
    const out = [];
    for (const c of COLLECTIONS) {
      for (const d of Object.values(this.data.cols[c])) if (d.rev > rev) out.push({ col: c, doc: d });
    }
    out.sort((a, b) => a.doc.rev - b.doc.rev);
    return { dbId: this.data.dbId, rev: this.data.rev, changes: out };
  }

  // Drop tombstones older than 90 days to keep the file small.
  compact() {
    const cutoff = Date.now() - 90 * 864e5;
    let n = 0;
    for (const c of COLLECTIONS) {
      for (const [id, d] of Object.entries(this.data.cols[c])) {
        if (d.deleted && d.updatedAt < cutoff) {
          delete this.data.cols[c][id];
          n++;
        }
      }
    }
    if (n) this.scheduleSave();
  }
}
