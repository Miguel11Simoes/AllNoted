const pad = (n: number) => String(n).padStart(2, '0');

export const dateStr = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const todayStr = () => dateStr(new Date());
export const monthKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
export const tsToDateStr = (ts: number) => dateStr(new Date(ts));

export function parseDate(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

export function fmtDate(s: string | undefined, locale: string, opts: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' }) {
  if (!s) return '';
  return parseDate(s).toLocaleDateString(locale, opts);
}

export function daysBetween(a: string, b: string) {
  return Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / 864e5);
}

export function fmtDuration(sec: number) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

/** Calendar date for a task: done/late status helpers. */
export function taskState(t: { [k: string]: any }, today = todayStr()) {
  if (t.done) {
    if (!t.due) return 'onTime';
    return t.doneAt && tsToDateStr(t.doneAt) > t.due ? 'late' : 'onTime';
  }
  if (t.due && t.due < today) return 'missed';
  return 'open';
}
