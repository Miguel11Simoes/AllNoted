import { useEffect } from 'react';
import { House, NotebookPen, ListChecks, Mic, Settings as SettingsIcon, type LucideIcon } from 'lucide-react';
import { useRoute, navigate } from './lib/router';
import { useNetStatus, useSettings, useCol, db, THEMES } from './lib/sync';
import { useT, TKey } from './lib/i18n';
import { HomePage } from './pages/Home';
import { NotesPage } from './pages/Notes';
import { TasksPage } from './pages/Tasks';
import { MeetingsPage, useRecorder } from './pages/Meetings';
import { SettingsPage } from './pages/Settings';
import { fmtDuration } from './lib/dates';
import { native } from './lib/native';

const TABS: { id: string; icon: LucideIcon; label: TKey }[] = [
  { id: '', icon: House, label: 'home' },
  { id: 'notes', icon: NotebookPen, label: 'notes' },
  { id: 'tasks', icon: ListChecks, label: 'tasks' },
  { id: 'meetings', icon: Mic, label: 'meetings' },
  { id: 'settings', icon: SettingsIcon, label: 'settings' },
];

export function App() {
  const route = useRoute();
  const t = useT();
  const settings = useSettings();
  const net = useNetStatus();
  const tab = route[0] || '';
  const rec = useRecorder();
  const tasks = useCol('tasks');

  // Android app: when tasks change, re-plan the deadline notifications and the widget.
  const taskSig = tasks.map((x) => x.id + (x.done ? 1 : 0) + x.due + (x.dueTime || '') + x.title).join();
  useEffect(() => {
    if (!native) return;
    const tm = setTimeout(() => native!.refreshWidget(), 2500);
    return () => clearTimeout(tm);
  }, [taskSig]);

  useEffect(() => {
    const root = document.documentElement;
    root.style.setProperty('--accent', settings.accent);
    root.dataset.theme = settings.theme;
    root.lang = settings.lang;
    const meta = document.querySelector('meta[name="theme-color"]');
    meta?.setAttribute('content', THEMES.find((x) => x.id === settings.theme)?.bg || '#111214');
    native?.setTheme(THEMES.find((x) => x.id === settings.theme)?.bg || '#111214', settings.theme === 'light' || settings.theme === 'paper');
  }, [settings.accent, settings.lang, settings.theme]);

  let page;
  switch (tab) {
    case 'notes':
      page = <NotesPage route={route.slice(1)} />;
      break;
    case 'tasks':
      page = <TasksPage />;
      break;
    case 'meetings':
      page = <MeetingsPage id={route[1]} />;
      break;
    case 'settings':
      page = <SettingsPage sub={route[1]} />;
      break;
    default:
      page = <HomePage />;
  }

  const netTitle = net === 'online' ? t('syncOnline') : net === 'syncing' ? t('syncSyncing') : `${t('syncOffline')} (${db.pending()} ${t('pending')})`;

  return (
    <div className="app">
      <nav className="rail">
        <img className="rail-logo" src="/logo.svg" alt="AllNoted" title="AllNoted" draggable={false} />
        <div className="rail-tabs">
        {TABS.map((x) => (
          <button key={x.id} className={'rail-btn' + (tab === x.id ? ' active' : '')} onClick={() => navigate(x.id)} title={t(x.label)}>
            <x.icon className="rail-icon" />
            <span className="rail-label">{t(x.label)}</span>
            {x.id === 'meetings' && rec.active && <span className="rec-badge">{fmtDuration(rec.elapsed)}</span>}
          </button>
        ))}
        </div>
        <div className={'net-dot ' + net} title={netTitle} />
      </nav>
      <main className="main">{page}</main>
    </div>
  );
}
