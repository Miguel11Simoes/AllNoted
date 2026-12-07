import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { marked } from 'marked';
import {
  ArrowLeft, Plus, Trash2, Monitor, Mic, Pause, Play, Square, CloudUpload, LoaderCircle, Sparkles, TriangleAlert,
  Headphones, FileText, AudioLines, Languages, Pencil, Check, FileCode2, HardDrive, X,
} from 'lucide-react';
import { db, Doc, useCol, useDoc, useSettings, localPref, setLocalPref } from '../lib/sync';
import { useT } from '../lib/i18n';
import { navigate } from '../lib/router';
import { fmtDate, fmtDuration, todayStr } from '../lib/dates';
import { recorder, canRecordCall, canRecordAudio, RecKind } from '../lib/recorder';
import { Empty, useIsMobile } from '../components/ui';
import { sanitizeHtml } from '../canvas/items';

export function useRecorder() {
  return useSyncExternalStore(recorder.subscribe, recorder.getState);
}

/** Audio player: native controls on PC; on phone a custom full-width seek bar (the native one is too short). */
function RecPlayer({ src, onEl }: { src: string; onEl: (el: HTMLAudioElement | null) => void }) {
  const isMobile = useIsMobile();
  const ref = useRef<HTMLAudioElement | null>(null);
  const [cur, setCur] = useState(0);
  const [dur, setDur] = useState(0);
  const [playing, setPlaying] = useState(false);
  const fmt = (s: number) => {
    s = Math.max(0, Math.floor(s || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  return (
    <>
      <audio
        controls={!isMobile}
        preload="metadata"
        src={src}
        ref={(el) => {
          ref.current = el;
          onEl(el);
        }}
        onLoadedMetadata={(e) => setDur(e.currentTarget.duration)}
        onDurationChange={(e) => isFinite(e.currentTarget.duration) && setDur(e.currentTarget.duration)}
        onTimeUpdate={(e) => setCur(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
      />
      {isMobile && (
        <div className="m-player">
          <button
            className="icon-btn"
            onClick={() => {
              const a = ref.current;
              if (a) a.paused ? a.play() : a.pause();
            }}
          >
            {playing ? <Pause /> : <Play />}
          </button>
          <input
            type="range"
            min={0}
            max={dur || 0}
            step={0.1}
            value={Math.min(cur, dur || 0)}
            onChange={(e) => {
              const a = ref.current;
              const v = Number(e.target.value);
              if (a) a.currentTime = v;
              setCur(v);
            }}
          />
          <span className="small muted">{fmt(cur)} / {fmt(dur)}</span>
        </div>
      )}
    </>
  );
}

export function MeetingsPage({ id }: { id?: string }) {
  if (id) return <MeetingView id={id} />;
  return <MeetingList />;
}

const LANGS = [
  { id: 'pt', label: 'Português (Portugal)' },
  { id: 'en', label: 'English' },
] as const;

function MeetingList() {
  const t = useT();
  const meetings = useCol('meetings');
  const recs = useCol('recordings');
  const ai = useCol('ai');
  const { meetingLang } = useSettings();
  const sorted = [...meetings].sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.createdAt || 0) - (a.createdAt || 0));
  const create = () => {
    const m = db.create('meetings', { title: '', date: todayStr(), notes: '', lang: meetingLang === 'en' ? 'en' : 'pt' });
    navigate('meetings/' + m.id);
  };
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('meetings')}</h1>
        <div className="spacer" />
        <button className="btn primary new-task-btn" onClick={create} title={t('newMeeting')} aria-label={t('newMeeting')}>
          <Plus /> <span className="new-task-label">{t('newMeeting')}</span>
        </button>
      </header>
      <div className="meeting-grid scroll">
        {sorted.map((m) => {
          const mine = recs.filter((r) => r.meetingId === m.id);
          const dur = mine.reduce((s, r) => s + (r.duration || 0), 0);
          const st = ai.find((a) => a.id === m.id);
          return (
            <button key={m.id} className="meeting-card card" onClick={() => navigate('meetings/' + m.id)}>
              <div className="meeting-date">{fmtDate(m.date, t.locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</div>
              <div className="meeting-title">{m.title || t('untitled')}</div>
              <div className="meeting-meta">
                {mine.length > 0 && (
                  <span>
                    <AudioLines /> {fmtDuration(dur)}
                  </span>
                )}
                {m.lang && (
                  <span>
                    <Languages /> {m.lang.toUpperCase()}
                  </span>
                )}
                {st?.summary && (
                  <span>
                    <Sparkles /> {t('summary')}
                  </span>
                )}
                {st && ['queued', 'transcribing', 'organizing'].includes(st.status) && (
                  <span>
                    <LoaderCircle className="spin" />
                  </span>
                )}
              </div>
              <div className="meeting-snippet">{snippet(st?.summary || m.notes)}</div>
            </button>
          );
        })}
      </div>
      {!sorted.length && <Empty>{t('emptyMeetings')}</Empty>}
    </div>
  );
}

const snippet = (s?: string) =>
  (s || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/[#*_>`-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);

function MeetingView({ id }: { id: string }) {
  const t = useT();
  const meeting = useDoc('meetings', id);
  const ai = useDoc('ai', id);
  const allRecs = useCol('recordings');
  const recs = useMemo(() => allRecs.filter((r) => r.meetingId === id).sort((a, b) => a.startedAt - b.startedAt), [allRecs, id]);
  const [showTr, setShowTr] = useState(false);
  const players = useRef(new Map<string, HTMLAudioElement>());

  if (!meeting) return <Empty>…</Empty>;

  const seek = (recId: string, t0: number) => {
    const rec = recs.find((r) => r.id === recId);
    const el = players.current.get(recId);
    if (!el || !rec) return;
    el.currentTime = Math.max(0, t0 - Math.round((rec.startedAt - recs[0].startedAt) / 1000));
    el.play();
  };

  const notesPane = (
    <section className="card meeting-notes">
      <h3 className="card-title">{t('myNotes')}</h3>
      <RichNotes meetingId={id} html={meeting.notes || ''} placeholder={t('notesPlaceholder')} />
    </section>
  );
  const aiPane = <AiPane meetingId={id} ai={ai} title={meeting.title} recs={recs} />;
  const transcriptPane = (
    <section className="card">
      <h3 className="card-title">{t('transcript')}</h3>
      <div className="transcript">
        {(ai?.transcript || []).map((l: any, i: number) => (
          <div key={i} className="tr-line">
            <button className="ts" onClick={() => seek(l.recId, l.t)}>
              {fmtDuration(l.t)}
            </button>
            <span>{l.text}</span>
          </div>
        ))}
        {!ai?.transcript?.length && <div className="empty small">—</div>}
      </div>
    </section>
  );

  return (
    <div className="page meeting-view">
      <header className="page-head">
        <button className="icon-btn" onClick={() => navigate('meetings')} title={t('back')}>
          <ArrowLeft />
        </button>
        <input
          className="title-input"
          placeholder={t('untitled')}
          defaultValue={meeting.title}
          key={meeting.id + (meeting._f?.title || '')}
          onBlur={(e) => e.target.value !== meeting.title && db.put('meetings', { id, title: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
        />
        <input type="date" className="date-input" value={meeting.date || ''} onChange={(e) => db.put('meetings', { id, date: e.target.value })} />
        <button
          className="icon-btn"
          title={t('delete')}
          onClick={() => {
            if (!confirm(t('confirmDelete'))) return;
            for (const r of recs) fetch(`/api/rec/${r.id}`, { method: 'DELETE' }).catch(() => {});
            db.putMany([
              { col: 'meetings', patch: { id, deleted: true } },
              { col: 'ai', patch: { id, deleted: true } },
              ...recs.map((r) => ({ col: 'recordings' as const, patch: { id: r.id, deleted: true } })),
            ]);
            navigate('meetings');
          }}
        >
          <Trash2 />
        </button>
      </header>

      <RecorderPanel meeting={meeting} />

      {recs.length > 0 && (
        <section className="card recs">
          <h3 className="card-title">{t('recordings')}</h3>
          {recs.map((r) => (
            <div key={r.id} className="rec-row">
              {r.kind === 'call' ? <Monitor /> : <Mic />}
              <span className="small">{new Date(r.startedAt).toLocaleTimeString(t.locale, { hour: '2-digit', minute: '2-digit' })}</span>
              {r.lang && <span className="muted small">{r.lang.toUpperCase()}</span>}
              {(r.status === 'ready' || r.status === 'interrupted') && r.url ? (
                <RecPlayer
                  src={r.url}
                  onEl={(el) => {
                    if (el) players.current.set(r.id, el);
                  }}
                />
              ) : (
                <span className="muted small grow">
                  {r.status === 'recording' ? t('recording') : r.status === 'error' ? r.error || 'error' : t('processing') + '…'}
                </span>
              )}
              <span className="muted small">{r.duration ? fmtDuration(r.duration) : ''}</span>
              {r.status === 'interrupted' && <span role="alert" className="small"><TriangleAlert size={14} /> {r.error}</span>}
              {r.status !== 'recording' && (
                <button
                  className="icon-btn tiny"
                  title={t('delete')}
                  onClick={() => {
                    if (!confirm(t('confirmDelete'))) return;
                    fetch(`/api/rec/${r.id}`, { method: 'DELETE' }).catch(() => {});
                    db.remove('recordings', r.id);
                  }}
                >
                  <Trash2 />
                </button>
              )}
            </div>
          ))}
        </section>
      )}

      {notesPane}
      {aiPane}
      <div className="transcript-toggle">
        <button className="btn" onClick={() => setShowTr(!showTr)}>
          <Headphones /> {showTr ? t('hideTranscript') : t('showTranscript')}
          {ai?.transcript?.length ? <span className="muted small">({ai.transcript.length})</span> : null}
        </button>
      </div>
      {showTr && transcriptPane}
    </div>
  );
}

function RecorderPanel({ meeting }: { meeting: Doc }) {
  const t = useT();
  const st = useRecorder();
  const mobile = useIsMobile(); // phones cannot capture another app's audio: no "Record call" there
  const { meetingLang } = useSettings();
  const [keepOn, setKeepOn] = useState(() => localPref('keepScreenOn', false));
  const lang: 'pt' | 'en' = meeting.lang === 'en' || meeting.lang === 'pt' ? meeting.lang : meetingLang === 'en' ? 'en' : 'pt';
  const here = st.active && st.meetingId === meeting.id;
  const elsewhere = st.active && st.meetingId !== meeting.id;

  const start = async (kind: RecKind) => {
    try {
      if (meeting.lang !== lang) db.put('meetings', { id: meeting.id, lang });
      await recorder.start(meeting.id, kind, lang);
      if (keepOn) recorder.setKeepScreenOn(true);
    } catch (e: any) {
      if (e?.message === 'NO_AUDIO') alert(t('recordCallHint'));
      else if (e?.name !== 'NotAllowedError' && e?.name !== 'AbortError') alert(e?.message || String(e));
    }
  };

  if (elsewhere)
    return (
      <section className="card rec-panel">
        <span className="rec-dot" />
        <button className="btn" onClick={() => navigate('meetings/' + st.meetingId)}>
          {t('recording')} · {fmtDuration(st.elapsed)}
        </button>
      </section>
    );

  if (here)
    return (
      <section className="card rec-panel live">
        {st.error && <div role="alert"><TriangleAlert size={16} /> {st.error}</div>}
        <span className={'rec-dot' + (st.paused ? ' paused' : '')} />
        <span className="rec-time">{fmtDuration(st.elapsed)}</span>
        <div className="level">
          <i style={{ width: `${Math.round(st.level * 100)}%` }} />
        </div>
        <span className="muted small">
          <Languages size={13} /> {lang === 'pt' ? 'Português' : 'English'}
        </span>
        <div className="spacer" />
        {st.finishing ? (
          <span className="muted row gap center">
            <CloudUpload /> {t('uploading')} {st.pendingChunks ? `(${st.pendingChunks})` : ''}
          </span>
        ) : (
          <>
            {st.pendingChunks > 2 && (
              <span className="muted small row center" style={{ gap: 5 }}>
                <CloudUpload size={14} /> {st.pendingChunks}
              </span>
            )}
            <button className="btn" onClick={() => (st.paused ? recorder.resume() : recorder.pause())}>
              {st.paused ? <Play /> : <Pause />} {st.paused ? t('resume') : t('pause')}
            </button>
            <button className="btn danger" onClick={() => recorder.stop()}>
              <Square /> {t('stop')}
            </button>
          </>
        )}
      </section>
    );

  return (
    <section className="card rec-setup">
      {st.error && <div role="alert"><TriangleAlert size={16} /> {st.error}</div>}
      <div className="rec-lang">
        <span className="card-title">
          <Languages /> {t('recLanguage')}
        </span>
        <div className="seg">
          {LANGS.map((l) => (
            <button key={l.id} className={lang === l.id ? 'on' : ''} onClick={() => db.put('meetings', { id: meeting.id, lang: l.id })}>
              {l.label}
            </button>
          ))}
        </div>
        <div className="spacer" />
        <label className="toggle small">
          <input
            type="checkbox"
            checked={keepOn}
            onChange={(e) => {
              setKeepOn(e.target.checked);
              setLocalPref('keepScreenOn', e.target.checked);
              recorder.setKeepScreenOn(e.target.checked);
            }}
          />
          {t('keepScreenOn')}
        </label>
      </div>
      <div className="rec-options">
        {!mobile && (
        <button className="rec-choice" disabled={!canRecordCall()} onClick={() => start('call')}>
          <Monitor />
          <div>
            <b>{t('recordCall')}</b>
            <small>{canRecordCall() ? t('recordCallHint') : t('callNotSupported')}</small>
          </div>
        </button>
        )}
        <button className="rec-choice" disabled={!canRecordAudio()} onClick={() => start('audio')}>
          <Mic />
          <div>
            <b>{t('recordAudio')}</b>
            <small>{t('recordAudioHint')}</small>
          </div>
        </button>
      </div>
    </section>
  );
}

function AiPane({ meetingId, ai, title, recs }: { meetingId: string; ai?: Doc; title?: string; recs: Doc[] }) {
  const t = useT();
  const busy = ai && ['queued', 'transcribing', 'organizing'].includes(ai.status);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const run = async () => {
    if (ai?.summary && !confirm(t('aiRedo') + '?')) return;
    // Always redo the transcript too (fast on the GPU, and picks up model improvements).
    const res = await fetch(`/api/meetings/${meetingId}/ai`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ retranscribe: true }) }).catch(() => null);
    if (!res) alert(t('syncOffline'));
  };
  const html = useMemo(() => (ai?.summary ? sanitizeHtml(marked.parse(ai.summary, { async: false }) as string) : ''), [ai?.summary]);
  const fileName = ((title || '').trim() || 'meeting').replace(/[\/:*?"<>|]+/g, '-') + '.md';
  const save = () => {
    if (draft !== (ai?.summary || '')) db.put('ai', { id: meetingId, summary: draft });
    setEditing(false);
  };
  return (
    <section className="card ai-doc">
      <header className="ai-doc-head">
        <FileCode2 />
        <span className="ai-doc-name">{fileName}</span>
        <span className="muted small">{t('summary')}</span>
        <div className="spacer" />
        {editing ? (
          <button className="btn small primary" onClick={save}>
            <Check /> {t('saveEdit')}
          </button>
        ) : (
          ai?.summary &&
          !busy && (
            <button className="btn small" onClick={() => (setDraft(ai.summary || ''), setEditing(true))}>
              <Pencil /> {t('edit')}
            </button>
          )
        )}
        {!busy && !editing && (
          <button className="btn small" onClick={run}>
            <Sparkles /> {ai?.summary ? t('aiRedo') : t('aiOrganize')}
          </button>
        )}
      </header>
      {busy && (
        <div className="ai-status">
          <LoaderCircle className="spin" />
          {ai!.status === 'queued' && t('aiQueued')}
          {ai!.status === 'transcribing' && `${t('aiTranscribing')} · ${Math.round((ai!.progress || 0) * 100)}%`}
          {ai!.status === 'organizing' && `${t('aiOrganizing')}${ai!.progress ? ' · ' + Math.round(ai!.progress * 100) + '%' : ''}`}
        </div>
      )}
      {ai?.status === 'done' && ai.storage && !ai.storageDismissed && recs.length > 0 && (
        <div className="storage-hint">
          <HardDrive />
          <span>{t('storageHint').replace('{mb}', String(ai.storage.mb)).replace('{min}', String(ai.storage.minutes))}</span>
          <div className="spacer" />
          <button
            className="btn small danger"
            onClick={() => {
              if (!confirm(t('deleteAudioConfirm'))) return;
              for (const r of recs) {
                fetch(`/api/rec/${r.id}`, { method: 'DELETE' }).catch(() => {});
                db.remove('recordings', r.id);
              }
              db.put('ai', { id: meetingId, storageDismissed: true });
            }}
          >
            <Trash2 /> {t('deleteAudio')}
          </button>
          <button className="icon-btn tiny" title={t('dismiss')} onClick={() => db.put('ai', { id: meetingId, storageDismissed: true })}>
            <X />
          </button>
        </div>
      )}
      {ai?.status === 'error' && (
        <div className="ai-error">
          <TriangleAlert /> <span>{ai.error}</span>
        </div>
      )}
      <div className="ai-doc-body">
        {editing ? (
          <textarea className="ai-doc-edit" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} autoFocus />
        ) : html ? (
          <div className="md-body" dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          !busy && <div className="empty small">—</div>
        )}
      </div>
    </section>
  );
}

function RichNotes({ meetingId, html, placeholder }: { meetingId: string; html: string; placeholder: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const timer = useRef<any>(null);
  useEffect(() => {
    if (ref.current && !focused.current && ref.current.innerHTML !== html) ref.current.innerHTML = sanitizeHtml(html);
  }, [html]);
  const save = () => {
    clearTimeout(timer.current);
    const v = ref.current?.innerHTML || '';
    if (v !== html) db.put('meetings', { id: meetingId, notes: v });
  };
  return (
    <div
      ref={ref}
      className="rich-notes"
      contentEditable
      suppressContentEditableWarning
      data-placeholder={placeholder}
      onFocus={() => (focused.current = true)}
      onBlur={() => {
        focused.current = false;
        save();
      }}
      onInput={() => {
        clearTimeout(timer.current);
        timer.current = setTimeout(save, 1200);
      }}
    />
  );
}
