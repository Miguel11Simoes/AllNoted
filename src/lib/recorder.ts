// Meeting recorder. Audio is recorded in 4-second chunks; every chunk is first
// saved in IndexedDB and then uploaded to the PC, so nothing is lost if the
// connection drops or the app is killed (unsent chunks are resumed on start).
import { createStore, get, set, setMany, del, keys } from 'idb-keyval';
import { db, uid } from './sync';
import { native } from './native';

const idb = createStore('allnoted-rec', 'chunks');
export type RecKind = 'call' | 'audio';

export interface RecState {
  active: boolean;
  paused: boolean;
  kind: RecKind | null;
  meetingId: string | null;
  recId: string | null;
  startedAt: number;
  elapsed: number; // seconds of recorded audio
  level: number; // 0..1
  pendingChunks: number;
  finishing: boolean;
  error: string | null;
}

const initial: RecState = { active: false, paused: false, kind: null, meetingId: null, recId: null, startedAt: 0, elapsed: 0, level: 0, pendingChunks: 0, finishing: false, error: null };

class Recorder {
  state: RecState = { ...initial };
  private listeners = new Set<() => void>();
  private mr: MediaRecorder | null = null;
  private streams: MediaStream[] = [];
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private seq = 0;
  private queue: { recId: string; seq: number }[] = [];
  private uploading = false;
  private tick: any = null;
  private segStart = 0;
  private accumulated = 0;
  private wakeLock: any = null;
  private mime = '';
  private nativeRec = false; // recording done by the Android app itself (works with the screen locked)

  private releaseOwnership: (() => void) | null = null;
  private writes: Promise<void> = Promise.resolve();
  private writeError: unknown = null;
  private graphTime = 0;
  private graphStalledAt = 0;

  // Recovery must never finalize a live recording owned by another window.
  private async acquireOwnership() {
    if (!navigator.locks) throw new Error('Recording requires a secure browser with Web Locks support.');
    return new Promise<boolean>((resolve, reject) => {
      navigator.locks.request('allnoted-recorder', { ifAvailable: true }, async (lock) => {
        if (!lock) return resolve(false);
        await new Promise<void>((release) => {
          this.releaseOwnership = release;
          resolve(true);
        });
      }).catch(reject);
    });
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = () => this.state;
  private setState(p: Partial<RecState>) {
    this.state = { ...this.state, ...p };
    for (const fn of this.listeners) fn();
  }

  async start(meetingId: string, kind: RecKind, lang: 'pt' | 'en' = 'pt') {
    if (this.state.active) throw new Error('Already recording');
    if (!await this.acquireOwnership()) throw new Error('A recording or recovery is active in another window.');
    try {
      await this.startRecording(meetingId, kind, lang);
    } catch (e) {
      this.cleanup();
      this.releaseOwnership?.();
      this.releaseOwnership = null;
      throw e;
    }
  }

  private async startRecording(meetingId: string, kind: RecKind, lang: 'pt' | 'en') {
    if (kind === 'audio' && native?.recStart) {
      const recId = uid();
      db.create('recordings', { id: recId, meetingId, kind, lang, startedAt: Date.now(), status: 'recording', mime: 'audio/aac', native: true });
      if (native.recStart(recId)) {
        this.nativeRec = true;
        this.segStart = Date.now();
        this.accumulated = 0;
        this.setState({ ...initial, active: true, kind, meetingId, recId, startedAt: Date.now() });
        this.tick = setInterval(() => this.onTick(), 250);
        if (this.keepOn) native.keepScreenOn(true);
        return;
      }
      // No microphone permission yet (Android asks now): drop the empty entry; the next tap records.
      db.remove('recordings', recId);
      throw new DOMException('mic permission requested', 'NotAllowedError');
    }
    const micConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    let recordStream: MediaStream;
    this.ctx = new AudioContext();
    const dest = this.ctx.createMediaStreamDestination();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 512;

    if (kind === 'call') {
      const display = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
        systemAudio: 'include',
        selfBrowserSurface: 'exclude',
        surfaceSwitching: 'include',
      } as any);
      this.streams.push(display);
      if (!display.getAudioTracks().length) {
        this.cleanup();
        throw new Error('NO_AUDIO');
      }
      this.ctx.createMediaStreamSource(new MediaStream(display.getAudioTracks())).connect(dest);
      // Stop when the user clicks "Stop sharing" in the browser bar.
      display.getVideoTracks()[0]?.addEventListener('ended', () => this.stop());
      const mic = await navigator.mediaDevices.getUserMedia({ audio: micConstraints }).catch(() => null);
      if (mic) {
        this.streams.push(mic);
        this.ctx.createMediaStreamSource(mic).connect(dest);
      }
      recordStream = dest.stream;
    } else {
      const mic = await navigator.mediaDevices.getUserMedia({ audio: micConstraints });
      this.streams.push(mic);
      // Avoid dependence on a running Web Audio graph for microphone capture.
      recordStream = mic;
    }
    await this.ctx.resume();
    this.graphTime = this.ctx.currentTime;
    this.graphStalledAt = Date.now();
    for (const stream of this.streams) {
      for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => {
        if (!this.state.active || this.state.finishing) return;
        this.setState({ error: 'Audio source disconnected. Recording stopped; captured audio is being saved.' });
        this.stop();
      });
    }
    this.ctx.createMediaStreamSource(recordStream).connect(this.analyser);

    this.mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
    const mr = new MediaRecorder(recordStream, { ...(this.mime ? { mimeType: this.mime } : {}), audioBitsPerSecond: 64000 });
    this.mr = mr;
    const recId = uid();
    this.seq = 0;
    this.writes = Promise.resolve();
    this.writeError = null;
    await set(`meta:${recId}`, { mime: this.mime, finished: false }, idb);

    db.create('recordings', { id: recId, meetingId, kind, lang, startedAt: Date.now(), status: 'recording', mime: this.mime });

    mr.ondataavailable = (e) => {
      if (!e.data.size) return;
      const seq = this.seq++;
      const duration = this.accumulated + (this.state.paused || this.state.finishing ? 0 : (Date.now() - this.segStart) / 1000);
      this.writes = this.writes.then(async () => {
        if (this.writeError) return;
        await setMany([
          [`chunk:${recId}:${String(seq).padStart(6, '0')}`, e.data],
          [`meta:${recId}`, { mime: this.mime, finished: false, chunks: seq + 1, duration }],
        ], idb);
        this.queue.push({ recId, seq });
        this.setState({ pendingChunks: this.queue.length });
        void this.pump();
      }).catch((error) => {
        this.writeError = error;
        this.setState({ error: `Audio storage failed: ${String(error)}` });
        this.stop();
      });
    };
    mr.onerror = () => { this.setState({ error: 'Audio capture failed.' }); this.stop(); };
    mr.onstop = () => {
      if (!this.state.finishing) {
        if (!this.state.paused) this.accumulated += (Date.now() - this.segStart) / 1000;
        this.setState({ finishing: true, error: 'Audio capture stopped unexpectedly.' });
      }
      void this.onStopped(recId);
    };
    mr.start(4000);

    this.segStart = Date.now();
    this.accumulated = 0;
    this.setState({ ...initial, active: true, kind, meetingId, recId, startedAt: Date.now() });
    this.tick = setInterval(() => this.onTick(), 250);
    this.requestWakeLock();
    native?.recording(true);
  }

  pause() {
    if (this.nativeRec) {
      if (this.state.paused || !native?.recPause?.()) return;
    } else {
      if (!this.mr || this.state.paused) return;
      this.mr.pause();
    }
    this.accumulated += (Date.now() - this.segStart) / 1000;
    this.setState({ paused: true });
  }
  resume() {
    if (this.nativeRec) {
      if (!this.state.paused || !native?.recResume?.()) return;
    } else {
      if (!this.mr || !this.state.paused) return;
      this.mr.resume();
    }
    this.segStart = Date.now();
    this.setState({ paused: false });
  }

  stop() {
    if (this.nativeRec) {
      if (!this.state.paused) this.accumulated += (Date.now() - this.segStart) / 1000;
      const recId = this.state.recId!;
      clearInterval(this.tick);
      native?.recStop?.(); // the app uploads the file to the PC (and retries until it arrives)
      native?.keepScreenOn(false);
      this.nativeRec = false;
      this.releaseOwnership?.();
      this.releaseOwnership = null;
      db.put('recordings', { id: recId, status: 'uploading', duration: this.accumulated });
      this.setState({ ...initial });
      return;
    }
    if (!this.mr || this.mr.state === 'inactive') return;
    if (!this.state.paused) this.accumulated += (Date.now() - this.segStart) / 1000;
    this.setState({ finishing: true, elapsed: this.accumulated });
    this.mr.stop();
  }

  keepOn = false;
  async setKeepScreenOn(on: boolean) {
    this.keepOn = on;
    native?.keepScreenOn(on && this.state.active);
    if (!this.state.active) return;
    if (on) await this.requestWakeLock(true);
    else {
      await this.wakeLock?.release?.().catch(() => {});
      this.wakeLock = null;
    }
  }

  private async requestWakeLock(force = false) {
    if (!force && !this.keepOn) return;
    try {
      native?.keepScreenOn(true);
      this.wakeLock = await (navigator as any).wakeLock?.request('screen');
    } catch {
      /* not supported */
    }
  }

  private onTick() {
    let level = 0;
    if (!this.nativeRec && this.ctx && !this.state.paused && !this.state.finishing && this.state.kind === 'call') {
      if (this.ctx.currentTime > this.graphTime) {
        this.graphTime = this.ctx.currentTime;
        this.graphStalledAt = Date.now();
      } else {
        void this.ctx.resume().catch(() => {});
        if (Date.now() - this.graphStalledAt > 15000) {
          this.setState({ error: 'Audio capture was suspended. Recording stopped; captured audio is being saved.' });
          this.stop();
        }
      }
    } else this.graphStalledAt = Date.now();
    if (this.nativeRec && native?.recActive && !native.recActive()) return this.stop(); // stopped from the notification
    if (this.nativeRec) level = this.state.paused ? 0 : native?.recLevel?.() || 0;
    else if (this.analyser && !this.state.paused) {
      const buf = new Uint8Array(this.analyser.fftSize);
      this.analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += ((v - 128) / 128) ** 2;
      level = Math.min(1, Math.sqrt(sum / buf.length) * 4);
    }
    const elapsed = this.accumulated + (this.state.paused ? 0 : (Date.now() - this.segStart) / 1000);
    this.setState({ elapsed, level });
  }

  private async onStopped(recId: string) {
    clearInterval(this.tick);
    native?.recording(false);
    const duration = this.accumulated;
    this.cleanup();
    db.put('recordings', { id: recId, status: 'uploading', duration });
    try {
      await this.writes;
      if (this.writeError) throw this.writeError;
      const meta = ((await get(`meta:${recId}`, idb)) as any) || {};
      await set(`meta:${recId}`, { ...meta, finished: true, duration }, idb);
      await this.drain();
      await this.finish(recId);
      this.setState({ ...initial, error: this.state.error, pendingChunks: this.queue.length });
    } catch (e) {
      this.setState({ ...initial, error: String(e), pendingChunks: this.queue.length });
    } finally {
      this.releaseOwnership?.();
      this.releaseOwnership = null;
    }
  }

  private cleanup() {
    for (const s of this.streams) s.getTracks().forEach((tr) => tr.stop());
    this.streams = [];
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.analyser = null;
    this.mr = null;
    native?.keepScreenOn(false);
    this.wakeLock?.release?.().catch(() => {});
    this.wakeLock = null;
  }

  private async pump() {
    if (this.uploading) return;
    this.uploading = true;
    while (this.queue.length) {
      const { recId, seq } = this.queue[0];
      const key = `chunk:${recId}:${String(seq).padStart(6, '0')}`;
      try {
        const blob = (await get(key, idb)) as Blob | undefined;
        if (!blob) throw new Error('Missing local audio chunk');
        if (blob) {
          const res = await fetch(`/api/rec/${recId}/chunk?seq=${seq}`, { method: 'POST', body: blob });
          if (res.status === 409) {
            const { next } = await res.json();
            if (next <= seq) throw new Error(`server expects chunk ${next}`);
          } else if (!res.ok) throw new Error('upload ' + res.status);
        }
        // Keep the original until the entire recording has been validated.
        this.queue.shift();
        this.setState({ pendingChunks: this.queue.length });
      } catch {
        await new Promise((r) => setTimeout(r, 4000));
      }
    }
    this.uploading = false;
  }

  private async drain() {
    while (this.queue.length || this.uploading) {
      this.pump();
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  private async finish(recId: string) {
    const meta = ((await get(`meta:${recId}`, idb)) as any) || {};
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch(`/api/rec/${recId}/finish`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mime: meta.mime, chunks: meta.chunks, duration: meta.duration, interrupted: meta.finished === false }) });
        if (res.ok) break;
        if (res.status >= 400 && res.status < 500 && res.status !== 409) throw new Error(`Recording validation: ${await res.text()}`);
      } catch (e) {
        if (e instanceof Error && e.message.startsWith('Recording validation:')) throw e;
        /* retry */
      }
      await new Promise((r) => setTimeout(r, Math.min(30000, 2000 * (attempt + 1))));
    }
    for (const key of await keys(idb)) if (String(key).startsWith(`chunk:${recId}:`)) await del(key, idb);
    await del(`meta:${recId}`, idb);
  }

  /** Upload chunks left over from a previous session (app closed, crash, offline). */
  async resumePending() {
    if (!await this.acquireOwnership()) return;
    try {
      const all = (await keys(idb)) as string[];
      const chunkKeys = all.filter((k) => k.startsWith('chunk:')).sort();
      for (const k of chunkKeys) {
        const [, recId, seq] = k.split(':');
        this.queue.push({ recId, seq: Number(seq) });
      }
      const recIds = new Set(all.filter((k) => k.startsWith('meta:')).map((k) => k.slice(5)));
      if (this.queue.length) {
        this.setState({ pendingChunks: this.queue.length });
        void this.pump();
      }
      for (const recId of recIds) {
        await this.drain();
        try {
          await this.finish(recId);
        } catch (e) {
          this.setState({ error: String(e) });
        }
      }
    } finally {
      this.releaseOwnership?.();
      this.releaseOwnership = null;
    }
  }
}

export const recorder = new Recorder();
export const canRecordCall = () =>
  !!navigator.mediaDevices && 'getDisplayMedia' in navigator.mediaDevices && !/Android|iPhone|iPad/i.test(navigator.userAgent);
export const canRecordAudio = () => !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';
