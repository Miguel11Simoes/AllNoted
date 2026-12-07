import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, History, Mic, FileText } from 'lucide-react';
import { useCol, useSettings, db, Doc } from '../lib/sync';
import { useT } from '../lib/i18n';
import { dateStr, monthKey, todayStr, tsToDateStr, parseDate, fmtDate } from '../lib/dates';
import { navigate } from '../lib/router';
import { TaskRow, DueChip, toggleTask, sortTasks } from './Tasks';

interface DayInfo {
  tasksDue: Doc[];
  tasksDone: Doc[];
  notes: Doc[];
  meetings: Doc[];
}
const emptyDay = (): DayInfo => ({ tasksDue: [], tasksDone: [], notes: [], meetings: [] });

export function HomePage() {
  const t = useT();
  const settings = useSettings();
  const tasks = useCol('tasks');
  const notes = useCol('notes');
  const meetings = useCol('meetings');
  const today = todayStr();
  const [cursor, setCursor] = useState(() => monthKey(new Date()));
  const [selected, setSelected] = useState(today);
  const [historyOpen, setHistoryOpen] = useState(false);

  // Index every piece of content by day.
  const byDay = useMemo(() => {
    const m = new Map<string, DayInfo>();
    const at = (d: string) => {
      let v = m.get(d);
      if (!v) m.set(d, (v = emptyDay()));
      return v;
    };
    for (const x of tasks) {
      if (x.due) at(x.due).tasksDue.push(x);
      if (x.done && x.doneAt) at(tsToDateStr(x.doneAt)).tasksDone.push(x);
    }
    for (const n of notes) {
      const days = new Set<string>(n.days || []);
      if (n.createdAt) days.add(tsToDateStr(n.createdAt));
      for (const d of days) at(d).notes.push(n);
    }
    for (const x of meetings) if (x.date) at(x.date).meetings.push(x);
    return m;
  }, [tasks, notes, meetings]);

  const contentMonths = useMemo(() => [...new Set([...byDay.keys()].map((d) => d.slice(0, 7)))].sort(), [byDay]);
  const currentMonth = monthKey(new Date());
  const minMonth = contentMonths[0] && contentMonths[0] < currentMonth ? contentMonths[0] : currentMonth;
  const maxMonth = contentMonths.length && contentMonths[contentMonths.length - 1] > currentMonth ? contentMonths[contentMonths.length - 1] : currentMonth;

  const shift = (delta: number) => {
    const d = parseDate(cursor + '-01');
    d.setMonth(d.getMonth() + delta);
    const k = monthKey(d);
    if (k >= minMonth && k <= maxMonth) setCursor(k);
  };

  const cells = useMemo(() => {
    const first = parseDate(cursor + '-01');
    const offset = (first.getDay() - settings.weekStart + 7) % 7;
    const start = new Date(first);
    start.setDate(1 - offset);
    const out: Date[] = [];
    for (let i = 0; i < 42; i++) {
      const d = new Date(start);
      d.setDate(start.getDate() + i);
      out.push(d);
    }
    // Drop a trailing week that is entirely in the next month.
    return out[35].getMonth() !== first.getMonth() ? out.slice(0, 35) : out;
  }, [cursor, settings.weekStart]);

  const weekdays = useMemo(() => {
    const base = new Date(2024, 0, 7 + settings.weekStart); // 7 Jan 2024 is a Sunday
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(base);
      d.setDate(base.getDate() + i);
      return d.toLocaleDateString(t.locale, { weekday: 'short' }).replace('.', '').slice(0, 3);
    });
  }, [settings.weekStart, t.locale]);

  const monthName = parseDate(cursor + '-01').toLocaleDateString(t.locale, { month: 'long' });
  const monthLabel = monthName.charAt(0).toUpperCase() + monthName.slice(1) + ' ' + cursor.slice(0, 4);
  const day = byDay.get(selected) || emptyDay();
  const overdue = tasks.filter((x) => !x.done && x.due && x.due < today).sort((a, b) => a.due.localeCompare(b.due));
  const projects = useCol('projects');
  const projectName = (id?: string) => projects.find((p) => p.id === id)?.name;

  const years = useMemo(() => {
    const y = new Map<string, string[]>();
    for (const k of contentMonths) {
      const yr = k.slice(0, 4);
      y.set(yr, [...(y.get(yr) || []), k]);
    }
    return [...y.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [contentMonths]);

  return (
    <div className="page home">
      <div className="home-main">
        <div className="home-brand">
          <img src="/logo.svg" alt="" />
          <span className="wordmark">
            All<b>Noted</b>
          </span>
        </div>
      <section className="calendar card">
        <header className="cal-head">
          <button className="icon-btn" onClick={() => shift(-1)} disabled={cursor <= minMonth}>
            <ChevronLeft />
          </button>
          <h2 className="cal-title">{monthLabel}</h2>
          <button className="icon-btn" onClick={() => shift(1)} disabled={cursor >= maxMonth}>
            <ChevronRight />
          </button>
          <div className="spacer" />
          {cursor !== currentMonth && (
            <button
              className="btn ghost small"
              onClick={() => {
                setCursor(currentMonth);
                setSelected(today);
              }}
            >
              {t('today')}
            </button>
          )}
          {years.length > 0 && (
            <div className="dropdown">
              <button className="btn ghost small" onClick={() => setHistoryOpen((v) => !v)}>
                <History /> {t('history')}
              </button>
              {historyOpen && (
                <div className="dropdown-menu" onMouseLeave={() => setHistoryOpen(false)}>
                  {years.map(([yr, months]) => (
                    <div key={yr} className="hist-year">
                      <div className="hist-year-label">{yr}</div>
                      <div className="hist-months">
                        {months.map((k) => (
                          <button
                            key={k}
                            className={'chip' + (k === cursor ? ' active' : '')}
                            onClick={() => {
                              setCursor(k);
                              setHistoryOpen(false);
                            }}
                          >
                            {parseDate(k + '-01').toLocaleDateString(t.locale, { month: 'short' })}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </header>
        <div className="cal-grid" style={{ gridTemplateRows: `auto repeat(${cells.length / 7}, minmax(0, 1fr))` }}>
          {weekdays.map((w) => (
            <div key={w} className="cal-wd">
              {w}
            </div>
          ))}
          {cells.map((d) => {
            const k = dateStr(d);
            const info = byDay.get(k);
            const inMonth = monthKey(d) === cursor;
            const openDue = info?.tasksDue.filter((x) => !x.done).length || 0;
            return (
              <button
                key={k}
                className={['cal-day', inMonth ? '' : 'out', k === today ? 'today' : '', k === selected ? 'sel' : ''].join(' ')}
                onClick={() => {
                  setSelected(k);
                  // Phone: the calendar fills the screen; show the day's content below it.
                  if (window.matchMedia('(max-width: 760px)').matches)
                    requestAnimationFrame(() => document.querySelector('.day-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
                }}
              >
                <span className="cal-num">{d.getDate()}</span>
                {info && (
                  <span className="cal-dots">
                    {openDue > 0 && <i className={'dot task' + (k < today ? ' late' : '')} title={`${openDue}`} />}
                    {info.tasksDone.length > 0 && <i className="dot done" />}
                    {info.notes.length > 0 && <i className="dot note" />}
                    {info.meetings.length > 0 && <i className="dot meet" />}
                  </span>
                )}
                {info && <DayEvents info={info} day={k} today={today} untitled={t('untitled')} more={t('more').toLowerCase()} />}
              </button>
            );
          })}
        </div>
        <div className="cal-legend">
          <span>
            <i className="dot task" /> {t('tasks')}
          </span>
          <span>
            <i className="dot late" /> {t('overdue')}
          </span>
          <span>
            <i className="dot done" /> {t('done')}
          </span>
          <span>
            <i className="dot note" /> {t('notes')}
          </span>
          <span>
            <i className="dot meet" /> {t('meetings')}
          </span>
        </div>
      </section>
      <TodoStrip tasks={tasks} projectName={projectName} />

      </div>

      <section className="day-panel card">
        <div>
          <h2>{selected === today ? t('today') : cap(fmtDate(selected, t.locale, { weekday: 'long' }))}</h2>
          <div className="date-sub">{fmtDate(selected, t.locale, { day: 'numeric', month: 'long', year: 'numeric' })}</div>
        </div>
        {selected === today && overdue.length > 0 && (
          <div className="day-group">
            <div className="day-group-title late">{t('overdue')}</div>
            {overdue.map((x) => (
              <TaskRow key={x.id} task={x} projectName={projectName(x.projectId)} />
            ))}
          </div>
        )}
        {day.tasksDue.length > 0 && (
          <div className="day-group">
            <div className="day-group-title">{selected === today ? t('dueToday') : t('due')}</div>
            {day.tasksDue.map((x) => (
              <TaskRow key={x.id} task={x} projectName={projectName(x.projectId)} />
            ))}
          </div>
        )}
        {day.tasksDone.filter((x) => x.due !== selected).length > 0 && (
          <div className="day-group">
            <div className="day-group-title">{t('done')}</div>
            {day.tasksDone
              .filter((x) => x.due !== selected)
              .map((x) => (
                <TaskRow key={x.id} task={x} projectName={projectName(x.projectId)} />
              ))}
          </div>
        )}
        {day.meetings.length > 0 && (
          <div className="day-group">
            <div className="day-group-title">{t('meetings')}</div>
            {day.meetings.map((m) => (
              <button key={m.id} className="list-link" onClick={() => navigate('meetings/' + m.id)}>
                <Mic /> <span className="ellipsis">{m.title || t('untitled')}</span>
              </button>
            ))}
          </div>
        )}
        {day.notes.length > 0 && (
          <div className="day-group">
            <div className="day-group-title">{t('notes')}</div>
            {day.notes.map((n) => {
              const folder = db.get('folders', n.folderId);
              const project = folder && db.get('projects', folder.projectId);
              return (
                <button key={n.id} className="list-link" onClick={() => navigate(`notes/f/${n.folderId}/${n.id}`)}>
                  <FileText /> <span className="ellipsis">{n.title || t('untitled')}</span>
                  <span className="muted small ellipsis">{[project?.name, folder?.name].filter(Boolean).join(' / ')}</span>
                </button>
              );
            })}
          </div>
        )}
        {!day.tasksDue.length && !day.tasksDone.length && !day.meetings.length && !day.notes.length && !(selected === today && overdue.length) && (
          <div className="empty small">{t('noContent')}</div>
        )}
      </section>
    </div>
  );
}

const MAX_EVENTS = 3;

// Compact list of what happened on a day, shown inside the calendar cell (desktop).
function DayEvents({ info, day, today, untitled, more }: { info: DayInfo; day: string; today: string; untitled: string; more: string }) {
  const rows: { key: string; kind: string; title: string }[] = [];
  for (const m of info.meetings) rows.push({ key: 'm' + m.id, kind: 'meet', title: m.title });
  for (const x of info.tasksDue) rows.push({ key: 't' + x.id, kind: x.done ? 'done' : day < today ? 'late' : 'task', title: x.title });
  for (const x of info.tasksDone) if (x.due !== day) rows.push({ key: 'd' + x.id, kind: 'done', title: x.title });
  for (const n of info.notes) rows.push({ key: 'n' + n.id, kind: 'note', title: n.title });
  if (!rows.length) return null;
  const shown = rows.length > MAX_EVENTS ? rows.slice(0, MAX_EVENTS - 1) : rows;
  const rest = rows.length - shown.length;
  return (
    <span className="cal-evs">
      {shown.map(({ key, kind, title }) => (
        <span key={key} className={'cal-ev ' + kind}>
          <span className="ellipsis">{title || untitled}</span>
        </span>
      ))}
      {rest > 0 && (
        <span className="cal-more">
          +{rest} {more}
        </span>
      )}
    </span>
  );
}

const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);

// Phone only: open tasks as a horizontal strip between the calendar and the day panel.
function TodoStrip({ tasks, projectName }: { tasks: Doc[]; projectName: (id?: string) => string | undefined }) {
  const t = useT();
  const { open } = sortTasks(tasks, 'date');
  return (
    <section className="todo-strip">
      <div className="todo-strip-head">
        <span>{t('toDo')}</span>
        {open.length > 0 && <span className="count">{open.length}</span>}
      </div>
      {open.length === 0 ? (
        <div className="todo-empty">{t('nothingToDo')}</div>
      ) : (
        <div className="todo-scroll">
          {open.map((x) => (
            <div key={x.id} className="todo-card">
              <button className="check" onClick={() => toggleTask(x)} aria-label={t('done')} />
              <button className="todo-body" onClick={() => navigate('tasks')}>
                <span className="todo-title">{x.title || t('untitled')}</span>
                <span className="todo-meta">
                  <DueChip task={x} />
                  {projectName(x.projectId) && <span className="muted ellipsis">{projectName(x.projectId)}</span>}
                </span>
              </button>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
