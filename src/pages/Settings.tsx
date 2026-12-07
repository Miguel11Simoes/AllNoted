import { useEffect, useMemo, useState } from 'react';
import { ChartColumn, SlidersHorizontal, Globe, Bell, Palette, Sparkles, Database, Download, Check, X, TriangleAlert } from 'lucide-react';
import { db, useCol, useSettings, saveSettings, useNetStatus, localPref, setLocalPref, THEMES } from '../lib/sync';
import { useT } from '../lib/i18n';
import { isAndroidApp } from '../lib/native';
import { navigate } from '../lib/router';
import { dateStr, taskState, todayStr, tsToDateStr, fmtDate } from '../lib/dates';

export function SettingsPage({ sub }: { sub?: string }) {
  const t = useT();
  const tab = sub === 'prefs' ? 'prefs' : 'stats';
  return (
    <div className="page">
      <header className="page-head">
        <h1>{t('settings')}</h1>
      </header>
      <div className="tabs">
        <button className={tab === 'stats' ? 'on' : ''} onClick={() => navigate('settings')}>
          <ChartColumn /> {t('stats')}
        </button>
        <button className={tab === 'prefs' ? 'on' : ''} onClick={() => navigate('settings/prefs')}>
          <SlidersHorizontal /> {t('preferences')}
        </button>
      </div>
      <div className="scroll settings-body">{tab === 'stats' ? <Stats /> : <Prefs />}</div>
    </div>
  );
}

function Stats() {
  const t = useT();
  const tasks = useCol('tasks');
  const projects = useCol('projects');
  const folders = useCol('folders');
  const notes = useCol('notes');
  const meetings = useCol('meetings');
  const recs = useCol('recordings');
  const today = todayStr();

  const s = useMemo(() => {
    let open = 0, onTime = 0, late = 0;
    for (const x of tasks) {
      const st = taskState(x, today);
      if (st === 'open') open++;
      else if (st === 'onTime') onTime++;
      else late++;
    }
    const hours = recs.reduce((a, r) => a + (r.duration || 0), 0) / 3600;
    return { open, onTime, late, hours };
  }, [tasks, recs, today]);

  // Activity per day: tasks created/completed, notes edited, meetings.
  const activity = useMemo(() => {
    const m = new Map<string, number>();
    const add = (d?: string) => d && m.set(d, (m.get(d) || 0) + 1);
    for (const x of tasks) {
      if (x.createdAt) add(tsToDateStr(x.createdAt));
      if (x.done && x.doneAt) add(tsToDateStr(x.doneAt));
    }
    for (const n of notes) for (const d of n.days || []) add(d);
    for (const x of meetings) add(x.date);
    return m;
  }, [tasks, notes, meetings]);

  const weeks = 20;
  const cells = useMemo(() => {
    const end = new Date();
    const start = new Date(end);
    start.setDate(end.getDate() - (weeks * 7 - 1));
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7)); // align to Monday
    const out: { d: string; n: number; future: boolean }[] = [];
    const cur = new Date(start);
    while (cur <= end || out.length % 7) {
      const k = dateStr(cur);
      out.push({ d: k, n: activity.get(k) || 0, future: k > today });
      cur.setDate(cur.getDate() + 1);
    }
    return out;
  }, [activity, today]);
  const max = Math.max(1, ...cells.map((c) => c.n));
  const level = (n: number) => (n === 0 ? 0 : Math.min(4, Math.ceil((n / max) * 4)));
  const finished = s.onTime + s.late;
  const rate = finished ? Math.round((s.onTime / finished) * 100) : null;
  const activeDays = cells.filter((c) => c.n > 0).length;

  const tiles: [string, string | number, string?][] = [
    [t('totalTasks'), tasks.length],
    [t('openTasks'), s.open],
    [t('onTime'), s.onTime, 'done'],
    [t('lateOrMissed'), s.late, 'task late'],
    [t('completionRate'), rate === null ? '—' : rate + '%'],
    [t('projectsCount'), projects.length],
    [t('foldersCount'), folders.length],
    [t('notesCount'), notes.length],
    [t('meetingsCount'), meetings.length],
    [t('recordedHours'), s.hours.toFixed(1)],
  ];

  return (
    <div className="stats">
      <div className="stat-grid">
        {tiles.map(([label, value, dot]) => (
          <div key={label} className="stat-tile">
            <div className="stat-label">
              {dot && <i className={'dot ' + dot} />}
              {label}
            </div>
            <div className="stat-value">{value}</div>
          </div>
        ))}
      </div>

      {tasks.length > 0 && (
        <section className="card">
          <h3 className="card-title">{t('tasks')}</h3>
          <div className="stack-bar" role="img" aria-label={`${t('onTime')} ${s.onTime}, ${t('lateOrMissed')} ${s.late}, ${t('openTasks')} ${s.open}`}>
            {[
              ['good', s.onTime, t('onTime')],
              ['bad', s.late, t('lateOrMissed')],
              ['open', s.open, t('openTasks')],
            ].map(([cls, n, label]) =>
              (n as number) > 0 ? <div key={cls as string} className={'seg-' + cls} style={{ flexGrow: n as number }} title={`${label}: ${n}`} /> : null,
            )}
          </div>
          <div className="legend">
            <span>
              <i className="sw seg-good" /> {t('onTime')} <b>{s.onTime}</b>
            </span>
            <span>
              <i className="sw seg-bad" /> {t('lateOrMissed')} <b>{s.late}</b>
            </span>
            <span>
              <i className="sw seg-open" /> {t('openTasks')} <b>{s.open}</b>
            </span>
          </div>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h3 className="card-title">{t('activity')}</h3>
          <span className="muted small">
            · {t('last20Weeks')} · {activeDays} {t('activeDays')}
          </span>
        </div>
        <div className="heatmap" style={{ gridTemplateRows: 'repeat(7, 1fr)' }}>
          {cells.map((c) => (
            <div
              key={c.d}
              className={'hm-cell l' + level(c.n) + (c.future ? ' future' : '') + (c.d === today ? ' today' : '')}
              title={`${fmtDate(c.d, t.locale, { weekday: 'short', day: 'numeric', month: 'short' })}: ${c.n}`}
            />
          ))}
        </div>
        <div className="legend right">
          {t('less')}
          {[0, 1, 2, 3, 4].map((l) => (
            <i key={l} className={'hm-cell l' + l} />
          ))}
          {t('more')}
        </div>
      </section>
    </div>
  );
}

const ACCENTS = ['#5e6ad2', '#3b82f6', '#0e9f8e', '#16a34a', '#d97706', '#db2777', '#71717a'];

function Row({ label, desc, children }: { label: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="pref-row">
      <div className="pref-text">
        <div className="pref-label">{label}</div>
        {desc && <div className="pref-desc">{desc}</div>}
      </div>
      {children}
    </div>
  );
}

function Prefs() {
  const t = useT();
  const settings = useSettings();
  const net = useNetStatus();
  const [secrets, setSecrets] = useState<any>(null);
  const [info, setInfo] = useState<any>(null);
  const [storage, setStorage] = useState<any>(null);
  const [anthropicKey, setAnthropicKey] = useState('');
  const [openaiKey, setOpenaiKey] = useState('');
  const [wheel, setWheel] = useState(() => localPref('wheel', 'zoom'));
  const [pushOn, setPushOn] = useState<boolean | null>(null);
  const [msg, setMsg] = useState('');

  const load = () => {
    fetch('/api/secrets').then((r) => r.json()).then(setSecrets).catch(() => {});
    fetch('/api/info').then((r) => r.json()).then(setInfo).catch(() => {});
    fetch('/api/storage').then((r) => r.json()).then(setStorage).catch(() => {});
  };
  useEffect(() => {
    load();
    navigator.serviceWorker?.ready.then((reg) => reg.pushManager.getSubscription()).then((s) => setPushOn(!!s)).catch(() => setPushOn(false));
  }, []);

  const flash = (m: string) => {
    setMsg(m);
    setTimeout(() => setMsg(''), 2000);
  };
  const saveSecrets = async (fields: Record<string, any>) => {
    await fetch('/api/secrets', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fields) });
    load();
    flash(t('saved'));
  };

  const pushSupported = 'serviceWorker' in navigator && 'PushManager' in window && window.isSecureContext;
  const enablePush = async () => {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') return;
      const reg = await navigator.serviceWorker.ready;
      const key = info?.vapidPublicKey || (await (await fetch('/api/info')).json()).vapidPublicKey;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(key) });
      await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: sub, device: /Android|iPhone|iPad/i.test(navigator.userAgent) ? 'phone' : 'pc' }),
      });
      setPushOn(true);
    } catch (e: any) {
      alert(e.message || String(e));
    }
  };
  const disablePush = async () => {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) {
      await fetch('/api/push/unsubscribe', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ endpoint: sub.endpoint }) });
      await sub.unsubscribe();
    }
    setPushOn(false);
  };

  const mb = (n: number) => (n / 1e6).toFixed(1) + ' MB';
  const engine = secrets?.transcription || 'local';

  return (
    <div className="prefs">
      {msg && (
        <div className="toast">
          <Check size={16} /> {msg}
        </div>
      )}

      <section className="card pref-group">
        <h3>
          <Palette /> {t('appearance')}
        </h3>
        <div className="pref-row">
          <div className="pref-text">
            <div className="pref-label">{t('theme')}</div>
          </div>
          <div className="theme-grid">
            {THEMES.map((th) => (
              <button key={th.id} className={'theme-opt' + (settings.theme === th.id ? ' on' : '')} onClick={() => saveSettings({ theme: th.id })}>
                <span className="theme-swatch" style={{ background: th.bg }}>
                  <i style={{ background: th.surface }} />
                  <b style={{ background: th.id === 'light' || th.id === 'paper' ? '#1d1d21' : '#e6e6e9' }} />
                  <b style={{ background: settings.accent }} />
                </span>
                {th.label[settings.lang]}
              </button>
            ))}
          </div>
        </div>
        <Row label={t('accent')}>
          <div className="row center">
            {ACCENTS.map((c) => (
              <button key={c} className={'swatch-btn' + (settings.accent === c ? ' on' : '')} style={{ background: c }} onClick={() => saveSettings({ accent: c })} />
            ))}
          </div>
        </Row>
        <Row label={t('language')}>
          <div className="seg">
            <button className={settings.lang === 'en' ? 'on' : ''} onClick={() => saveSettings({ lang: 'en' })}>
              English
            </button>
            <button className={settings.lang === 'pt' ? 'on' : ''} onClick={() => saveSettings({ lang: 'pt' })}>
              Português (Portugal)
            </button>
          </div>
        </Row>
        <Row label={t('weekStart')}>
          <select value={settings.weekStart} onChange={(e) => saveSettings({ weekStart: Number(e.target.value) as 0 | 1 })}>
            <option value={1}>{t('monday')}</option>
            <option value={0}>{t('sunday')}</option>
          </select>
        </Row>
        <Row label={t('wheel')} desc={t('wheelDesc')}>
          <select
            value={wheel}
            onChange={(e) => {
              setWheel(e.target.value);
              setLocalPref('wheel', e.target.value);
            }}
          >
            <option value="zoom">{t('wheelZoom')}</option>
            <option value="pan">{t('wheelPan')}</option>
          </select>
        </Row>
      </section>

      <section className="card pref-group">
        <h3>
          <Bell /> {t('notifications')}
        </h3>
        {isAndroidApp ? (
          <Row label={t('thisDevice')} desc={t('nativeNotifyDesc')}>
            <span className="status-ok">
              <Check size={15} /> {t('notificationsOn')}
            </span>
          </Row>
        ) : (
        <Row label={t('thisDevice')} desc={pushSupported ? undefined : t('notifyUnsupported')}>
          {pushSupported &&
            (pushOn ? (
              <div className="row gap center">
                <span className="status-ok">
                  <Check size={15} /> {t('notificationsOn')}
                </span>
                <button className="btn small" onClick={() => fetch('/api/push/test', { method: 'POST' })}>
                  {t('testNotification')}
                </button>
                <button className="icon-btn tiny" onClick={disablePush} title={t('disable')}>
                  <X />
                </button>
              </div>
            ) : (
              <button className="btn primary small" onClick={enablePush}>
                {t('enableNotifications')}
              </button>
            ))}
        </Row>
        )}
        <Row label={t('notifyTime')} desc={t('notifyTimeDesc')}>
          <input type="time" value={settings.notifyTime} onChange={(e) => e.target.value && saveSettings({ notifyTime: e.target.value })} />
        </Row>
      </section>

      <section className="card pref-group">
        <h3>
          <Sparkles /> {t('ai')}
        </h3>
        <Row label={t('anthropicKey')} desc={t('anthropicKeyHint')}>
          <div className="col" style={{ minWidth: 260 }}>
            <span className="muted small">{secrets?.anthropicKey || (secrets?.anthropicEnv ? 'env' : t('notSet'))}</span>
            <div className="row gap">
              <input className="grow" type="password" placeholder="sk-ant-…" value={anthropicKey} onChange={(e) => setAnthropicKey(e.target.value)} autoComplete="off" />
              <button
                className="btn small"
                disabled={!anthropicKey}
                onClick={() => {
                  saveSecrets({ anthropicKey });
                  setAnthropicKey('');
                }}
              >
                {t('save')}
              </button>
              {secrets?.anthropicKey && (
                <button className="icon-btn tiny" onClick={() => saveSecrets({ anthropicKey: null })} title={t('delete')}>
                  <X />
                </button>
              )}
            </div>
          </div>
        </Row>
        <Row label={t('organizer')} desc={t('organizerDesc')}>
          <select value={secrets?.organizer || 'ollama'} onChange={(e) => saveSecrets({ organizer: e.target.value })}>
            <option value="ollama">{t('organizerOllama')}</option>
            <option value="claude">{t('organizerClaude')}</option>
          </select>
        </Row>
        {(secrets?.organizer || 'ollama') === 'ollama' && (
          <Row label={t('ollamaModel')} desc={t('ollamaModelDesc')}>
            <input
              key={secrets?.ollamaModel}
              defaultValue={secrets?.ollamaModel || 'qwen3:14b'}
              onBlur={(e) => e.target.value.trim() && e.target.value.trim() !== secrets?.ollamaModel && saveSecrets({ ollamaModel: e.target.value.trim() })}
              style={{ minWidth: 180 }}
            />
          </Row>
        )}
        <Row label={t('transcription')}>
          <select value={engine} onChange={(e) => saveSecrets({ transcription: e.target.value })}>
            <option value="local">{t('transcriptionLocal')}</option>
            <option value="openai">{t('transcriptionOpenAI')}</option>
          </select>
        </Row>
        {engine === 'local' ? (
          <Row label={t('whisperModel')} desc={t('whisperModelDesc')}>
            <select value={secrets?.whisperModel || 'onnx-community/whisper-small'} onChange={(e) => saveSecrets({ whisperModel: e.target.value })}>
              <option value="onnx-community/whisper-base">Base — {t('fast')}</option>
              <option value="onnx-community/whisper-small">Small — {t('balanced')}</option>
              <option value="onnx-community/whisper-large-v3-turbo">Large v3 Turbo — {t('best')}</option>
            </select>
          </Row>
        ) : (
          <Row label={t('openaiKey')}>
            <div className="col" style={{ minWidth: 260 }}>
              <span className="muted small">{secrets?.openaiKey || t('notSet')}</span>
              <div className="row gap">
                <input className="grow" type="password" placeholder="sk-…" value={openaiKey} onChange={(e) => setOpenaiKey(e.target.value)} autoComplete="off" />
                <button
                  className="btn small"
                  disabled={!openaiKey}
                  onClick={() => {
                    saveSecrets({ openaiKey });
                    setOpenaiKey('');
                  }}
                >
                  {t('save')}
                </button>
              </div>
            </div>
          </Row>
        )}
        <Row label={t('meetingLang')} desc={t('meetingLangDesc')}>
          <select value={settings.meetingLang === 'en' ? 'en' : 'pt'} onChange={(e) => saveSettings({ meetingLang: e.target.value as any })}>
            <option value="pt">Português (Portugal)</option>
            <option value="en">English</option>
          </select>
        </Row>
        <Row label={t('summaryLang')}>
          <select value={settings.summaryLang} onChange={(e) => saveSettings({ summaryLang: e.target.value as any })}>
            <option value="auto">{t('sameAsMeeting')}</option>
            <option value="pt">Português (Portugal)</option>
            <option value="en">English</option>
          </select>
        </Row>
        {info && !info.ffmpeg && (
          <div className="pref-row ai-error">
            <TriangleAlert /> ffmpeg not found on the PC
          </div>
        )}
      </section>

      <section className="card pref-group">
        <h3>
          <Database /> {t('data')}
        </h3>
        <Row label={t('sync')} desc={net === 'online' ? t('syncOnline') : net === 'syncing' ? t('syncSyncing') : t('syncOffline')}>
          <div className="row gap center">
            <span className={'net-dot inline ' + net} />
            {db.pending() > 0 && (
              <span className="muted small">
                {db.pending()} {t('pending')}
              </span>
            )}
          </div>
        </Row>
        {storage && (
          <Row label={t('storage')} desc={`${t('database')} ${mb(storage.db)} · ${t('files')} ${mb(storage.files)} · ${t('audio')} ${mb(storage.recordings)}`}>
            <span className="small">{mb(storage.db + storage.files + storage.recordings)}</span>
          </Row>
        )}
        <Row label={t('backup')} desc={t('backupDesc')}>
          <a className="btn small" href="/api/backup" download>
            <Download /> {t('download')}
          </a>
        </Row>
        <Row label={t('androidWidget')} desc={t('androidWidgetDesc')}>
          <a className="btn small" href="/allnoted.apk" download="AllNoted.apk">
            <Download /> APK
          </a>
        </Row>
      </section>
      <p className="app-foot">
        <img src="/logo.svg" alt="" />
        <span className="wordmark">
          All<b>Noted</b>
        </span>
        <span>· {location.host}</span>
      </p>
    </div>
  );
}

function urlB64(base64: string) {
  const pad = '='.repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
