// Client side of the sync: keeps a local copy of everything (IndexedDB) so the
// app opens instantly and works offline, queues edits in an outbox, and
// receives live changes from the PC server over Server-Sent Events.
import { useSyncExternalStore } from 'react';
import { createStore, get, set } from 'idb-keyval';

export type Col = 'projects' | 'folders' | 'notes' | 'items' | 'tasks' | 'meetings' | 'recordings' | 'ai' | 'settings';
export const COLS: Col[] = ['projects', 'folders', 'notes', 'items', 'tasks', 'meetings', 'recordings', 'ai', 'settings'];

export interface Doc {
  id: string;
  updatedAt: number;
  deleted?: boolean;
  rev?: number;
  _f?: Record<string, number>;
  [k: string]: any;
}
type Patch = Partial<Doc> & { id: string; updatedAt: number };
interface Change {
  col: Col;
  doc: Patch;
}

export const uid = (): string =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : Date.now().toString(36) + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 10);

const idb = createStore('allnoted', 'kv');
export type NetStatus = 'online' | 'offline' | 'syncing';

class SyncStore {
  private server = new Map<Col, Map<string, Doc>>(COLS.map((c) => [c, new Map()]));
  private view = new Map<Col, Map<string, Doc>>(COLS.map((c) => [c, new Map()]));
  private outbox: Change[] = [];
  private rev = 0;
  private dbId = '';
  private lastTs = 0;
  private colListeners = new Set<() => void>();
  private versions = new Map<Col, number>(COLS.map((c) => [c, 0]));
  private arrays = new Map<Col, { v: number; arr: Doc[] }>();
  private flushing = false;
  private flushTimer: any = null;
  private saveTimer: any = null;
  private es: EventSource | null = null;
  status: NetStatus = 'offline';
  ready = false;

  async init() {
    try {
      const snap = (await get('state', idb)) as { dbId: string; rev: number; docs: Record<string, Doc[]> } | undefined;
      if (snap) {
        this.dbId = snap.dbId;
        this.rev = snap.rev;
        for (const c of COLS) for (const d of snap.docs[c] || []) this.server.get(c)!.set(d.id, d);
      }
      this.outbox = ((await get('outbox', idb)) as Change[]) || [];
    } catch (e) {
      console.warn('local cache unavailable', e);
    }
    for (const c of COLS) for (const id of this.server.get(c)!.keys()) this.recompute(c, id);
    for (const ch of this.outbox) this.recompute(ch.col, ch.doc.id);
    this.ready = true;
    this.bumpAll();
    this.connect();
    window.addEventListener('online', () => this.connect());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.pull().then(() => this.flush());
    });
  }

  // ---------- reading ----------
  subscribe = (fn: () => void) => {
    this.colListeners.add(fn);
    return () => this.colListeners.delete(fn);
  };
  version(col: Col) {
    return this.versions.get(col)!;
  }
  list(col: Col): Doc[] {
    const v = this.versions.get(col)!;
    const cached = this.arrays.get(col);
    if (cached && cached.v === v) return cached.arr;
    const arr = [...this.view.get(col)!.values()].filter((d) => !d.deleted);
    this.arrays.set(col, { v, arr });
    return arr;
  }
  get(col: Col, id: string | undefined | null): Doc | undefined {
    if (!id) return undefined;
    const d = this.view.get(col)!.get(id);
    return d && !d.deleted ? d : undefined;
  }

  // ---------- writing ----------
  put(col: Col, patch: Partial<Doc> & { id: string }) {
    this.putMany([{ col, patch }]);
  }
  putMany(list: { col: Col; patch: Partial<Doc> & { id: string } }[]) {
    const touched = new Set<Col>();
    for (const { col, patch } of list) {
      const ts = (this.lastTs = Math.max(Date.now(), this.lastTs + 1));
      const { rev: _r, _f: _ff, ...clean } = patch as Doc;
      this.outbox.push({ col, doc: { ...clean, updatedAt: ts } });
      this.recompute(col, patch.id);
      touched.add(col);
    }
    for (const c of touched) this.bump(c);
    this.notify();
    set('outbox', this.outbox, idb).catch(() => {});
    this.scheduleFlush();
  }
  create(col: Col, fields: Record<string, any>): Doc {
    const id = fields.id || uid();
    this.put(col, { createdAt: Date.now(), ...fields, id });
    return this.get(col, id)!;
  }
  remove(col: Col, id: string) {
    this.put(col, { id, deleted: true });
  }

  // ---------- internals ----------
  private recompute(col: Col, id: string) {
    let doc: Doc | undefined = this.server.get(col)!.get(id);
    for (const ch of this.outbox) {
      if (ch.col === col && ch.doc.id === id) doc = { ...(doc || { id, updatedAt: 0 }), ...ch.doc } as Doc;
    }
    if (doc) this.view.get(col)!.set(id, doc);
    else this.view.get(col)!.delete(id);
  }
  private bump(col: Col) {
    this.versions.set(col, this.versions.get(col)! + 1);
  }
  private bumpAll() {
    for (const c of COLS) this.bump(c);
    this.notify();
  }
  private notify() {
    for (const fn of this.colListeners) fn();
  }
  private setStatus(s: NetStatus) {
    if (this.status !== s) {
      this.status = s;
      this.notify();
    }
  }

  private applyServer(changes: { col: Col; doc: Doc }[]) {
    const touched = new Set<Col>();
    for (const { col, doc } of changes) {
      if (!this.server.has(col)) continue;
      this.server.get(col)!.set(doc.id, doc);
      this.recompute(col, doc.id);
      touched.add(col);
    }
    for (const c of touched) this.bump(c);
    if (touched.size) this.notify();
    this.scheduleSave();
  }

  private scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      const docs: Record<string, Doc[]> = {};
      for (const c of COLS) docs[c] = [...this.server.get(c)!.values()];
      set('state', { dbId: this.dbId, rev: this.rev, docs }, idb).catch(() => {});
    }, 1500);
  }

  private scheduleFlush(delay = 300) {
    clearTimeout(this.flushTimer);
    this.flushTimer = setTimeout(() => this.flush(), delay);
  }

  async flush() {
    if (this.flushing || !this.outbox.length) return;
    this.flushing = true;
    const batch = this.outbox.slice(0, 500);
    try {
      this.setStatus('syncing');
      const res = await fetch('/api/sync/push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ changes: batch }),
      });
      if (!res.ok) throw new Error('push failed ' + res.status);
      // Make sure the server state includes our writes before dropping them from the outbox.
      await this.pull(true);
      const sent = new Set(batch);
      this.outbox = this.outbox.filter((c) => !sent.has(c));
      for (const c of batch) this.recompute(c.col, c.doc.id);
      for (const c of new Set(batch.map((b) => b.col))) this.bump(c);
      this.notify();
      await set('outbox', this.outbox, idb).catch(() => {});
      this.setStatus('online');
    } catch {
      this.setStatus('offline');
      this.flushing = false;
      this.scheduleFlush(5000);
      return;
    }
    this.flushing = false;
    if (this.outbox.length) this.scheduleFlush(0);
  }

  async pull(throwOnError = false) {
    try {
      const res = await fetch(`/api/sync/pull?since=${this.rev}&dbId=${encodeURIComponent(this.dbId)}`);
      if (!res.ok) throw new Error('pull failed');
      const data = (await res.json()) as { dbId: string; rev: number; changes: { col: Col; doc: Doc }[] };
      if (data.dbId !== this.dbId) {
        // Server database changed (first connection or restored backup): start from scratch.
        for (const c of COLS) this.server.get(c)!.clear();
        for (const c of COLS) this.view.get(c)!.clear();
        for (const ch of this.outbox) this.recompute(ch.col, ch.doc.id);
        this.dbId = data.dbId;
      }
      this.rev = data.rev;
      this.applyServer(data.changes);
      this.bumpAll();
      if (this.status !== 'syncing') this.setStatus('online');
    } catch (e) {
      this.setStatus('offline');
      if (throwOnError) throw e;
    }
  }

  private connect() {
    if (this.es && this.es.readyState !== EventSource.CLOSED) return;
    this.es?.close();
    const es = (this.es = new EventSource('/api/events'));
    es.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.hello) {
        this.pull().then(() => this.flush());
        return;
      }
      if (msg.changes) {
        this.rev = Math.max(this.rev, msg.rev);
        this.applyServer(msg.changes);
        if (this.status === 'offline') this.setStatus('online');
      }
    };
    es.onerror = () => {
      this.setStatus('offline');
      if (es.readyState === EventSource.CLOSED) setTimeout(() => this.connect(), 5000);
    };
  }

  pending() {
    return this.outbox.length;
  }
}

export const db = new SyncStore();

// ---------- React hooks ----------
export function useCol(col: Col): Doc[] {
  return useSyncExternalStore(db.subscribe, () => db.list(col));
}
export function useDoc(col: Col, id: string | null | undefined): Doc | undefined {
  return useSyncExternalStore(db.subscribe, () => db.get(col, id));
}
export function useNetStatus(): NetStatus {
  return useSyncExternalStore(db.subscribe, () => db.status);
}

// ---------- settings ----------
export type ThemeId = 'dark' | 'midnight' | 'black' | 'light' | 'paper';
export const THEMES: { id: ThemeId; bg: string; surface: string; label: { en: string; pt: string } }[] = [
  { id: 'dark', bg: '#111214', surface: '#1a1b1e', label: { en: 'Graphite', pt: 'Grafite' } },
  { id: 'midnight', bg: '#0c111d', surface: '#131a2a', label: { en: 'Midnight', pt: 'Meia-noite' } },
  { id: 'black', bg: '#000000', surface: '#0d0d0e', label: { en: 'Black', pt: 'Preto' } },
  { id: 'light', bg: '#f5f5f6', surface: '#ffffff', label: { en: 'Light', pt: 'Claro' } },
  { id: 'paper', bg: '#f3f0ea', surface: '#fbf9f5', label: { en: 'Paper', pt: 'Papel' } },
];

export interface Settings {
  theme: ThemeId;
  lang: 'en' | 'pt';
  notifyTime: string;
  weekStart: 0 | 1;
  accent: string;
  taskSort: 'date' | 'custom';
  meetingLang: 'auto' | 'pt' | 'en';
  summaryLang: 'auto' | 'pt' | 'en';
  defaultPen: string;
}
export const DEFAULT_SETTINGS: Settings = {
  theme: 'dark',
  lang: 'en',
  notifyTime: '09:00',
  weekStart: 1,
  accent: '#5e6ad2',
  taskSort: 'date',
  meetingLang: 'pt',
  summaryLang: 'auto',
  defaultPen: '#ffffff',
};
export function useSettings(): Settings {
  const d = useDoc('settings', 'main');
  return { ...DEFAULT_SETTINGS, ...(d || {}) } as Settings;
}
export function saveSettings(patch: Partial<Settings>) {
  db.put('settings', { id: 'main', ...patch });
}

// ---------- files ----------
export interface Uploaded {
  file: string;
  url: string;
  name: string;
  size: number;
  type: string;
}
export async function uploadFile(blob: Blob, name: string): Promise<Uploaded> {
  const form = new FormData();
  form.append('file', blob, name);
  const res = await fetch('/api/files', { method: 'POST', body: form });
  if (!res.ok) throw new Error('Upload failed (is the PC server reachable?)');
  return res.json();
}

// Device-local preferences (not synced).
export function localPref<T>(key: string, fallback: T): T {
  try {
    const v = localStorage.getItem('an:' + key);
    return v == null ? fallback : (JSON.parse(v) as T);
  } catch {
    return fallback;
  }
}
export function setLocalPref(key: string, value: unknown) {
  localStorage.setItem('an:' + key, JSON.stringify(value));
}
