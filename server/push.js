// Web Push notifications for task deadlines.
import fs from 'node:fs';
import path from 'node:path';
import * as webpush from 'web-push';
import { spawn } from 'node:child_process';

const pad = (n) => String(n).padStart(2, '0');
export const localDate = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

export class Push {
  constructor(dir, config, store) {
    this.store = store;
    this.subsFile = path.join(dir, 'push-subs.json');
    this.sentFile = path.join(dir, 'push-sent.json');
    this.subs = readJson(this.subsFile, {});
    this.sent = readJson(this.sentFile, {});

    let vapid = config.get('vapid');
    if (!vapid) {
      vapid = webpush.generateVAPIDKeys();
      config.set({ vapid });
    }
    this.publicKey = vapid.publicKey;
    webpush.setVapidDetails('mailto:notifications@allnoted.local', vapid.publicKey, vapid.privateKey);
  }

  subscribe(sub, device) {
    if (!sub?.endpoint) throw new Error('invalid subscription');
    this.subs[sub.endpoint] = { sub, device: device || 'device', at: Date.now() };
    fs.writeFileSync(this.subsFile, JSON.stringify(this.subs));
  }

  unsubscribe(endpoint) {
    delete this.subs[endpoint];
    fs.writeFileSync(this.subsFile, JSON.stringify(this.subs));
  }

  async sendAll(payload, skipDevice) {
    const body = JSON.stringify(payload);
    let ok = 0;
    for (const [endpoint, { sub, device }] of Object.entries(this.subs)) {
      if (skipDevice && device === skipDevice) continue; // the PC already gets the Windows notification
      try {
        await webpush.sendNotification(sub, body, { TTL: 6 * 3600 });
        ok++;
      } catch (e) {
        if (e.statusCode === 404 || e.statusCode === 410) this.unsubscribe(endpoint);
        else console.error('[push] send failed:', e.statusCode || e.message);
      }
    }
    return ok;
  }

  // Called every minute: each open task is notified once, 24 h before its deadline
  // (due date + due time; tasks without a time count as due at settings.notifyTime on that day).
  // The PC always gets a Windows notification from the server itself; subscribed phones/browsers get Web Push.
  async tick() {
    const settings = this.store.get('settings', 'main') || {};
    const pt = settings.lang === 'pt';
    const now = Date.now();
    const projects = Object.fromEntries(this.store.all('projects').map((p) => [p.id, p.name]));
    let dirty = false;
    for (const t of this.store.all('tasks')) {
      if (t.deleted || t.done || !t.due) continue;
      const due = deadlineOf(t, settings);
      if (!due) continue;
      const at = due.getTime() - 24 * 3600e3;
      const key = `24h:${t.due}T${t.dueTime || ''}`;
      if (now < at || this.sent[t.id] === key) continue;
      this.sent[t.id] = key;
      dirty = true;
      if (now > due.getTime()) continue; // already past its deadline (e.g. the server was off): don't notify late
      const whenTxt = `${t.due}${t.dueTime ? ` ${t.dueTime}` : ''}`;
      const title = pt ? `Prazo amanhã: ${whenTxt}` : `Due tomorrow: ${whenTxt}`;
      const body = `${t.title || ''}${t.projectId && projects[t.projectId] ? ` — ${projects[t.projectId]}` : ''}`;
      desktopToast(title, body, pt).catch((e) => console.error('[notify] windows toast failed:', e.message));
      await this.sendAll({ title, body, tag: `task-${t.id}`, url: '/#/tasks', requireInteraction: true }, 'pc');
    }
    if (dirty) fs.writeFileSync(this.sentFile, JSON.stringify(this.sent));
  }

  start() {
    const run = () => this.tick().catch((e) => console.error('[push] tick error', e));
    setTimeout(run, 5000);
    setInterval(run, 60_000);
  }
}

function readJson(f, fallback) {
  try {
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch {
    return fallback;
  }
}

/** The moment a task is due: due date + due time, or settings.notifyTime (default 09:00) on that day. */
export function deadlineOf(t, settings = {}) {
  if (!t.due) return null;
  const [y, mo, d] = t.due.split('-').map(Number);
  const [hh, mm] = (t.dueTime || settings.notifyTime || '09:00').split(':').map(Number);
  const dt = new Date(y, mo - 1, d, hh, mm);
  return isNaN(dt) ? null : dt;
}

const xmlEsc = (s) => String(s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' })[c]);

/** Windows toast shown by the server (it runs on the PC). "reminder" toasts stay on screen until clicked. */
export function desktopToast(title, body, pt) {
  if (process.platform !== 'win32') return Promise.resolve();
  const url = 'http://localhost:4280/#/tasks';
  const xml =
    `<toast scenario="reminder" activationType="protocol" launch="${url}">` +
    `<visual><binding template="ToastGeneric"><text>${xmlEsc(title)}</text><text>${xmlEsc(body)}</text><text placement="attribution">AllNoted</text></binding></visual>` +
    `<actions><action content="${pt ? 'Abrir' : 'Open'}" activationType="protocol" arguments="${url}"/>` +
    `<action content="${pt ? 'Dispensar' : 'Dismiss'}" activationType="system" arguments="dismiss"/></actions></toast>`;
  const ps = [
    '[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null',
    '[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null',
    '$x = New-Object Windows.Data.Xml.Dom.XmlDocument',
    `$x.LoadXml('${xml.replace(/'/g, "''")}')`,
    "$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe'",
    '[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($x))',
  ].join('\n');
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { windowsHide: true });
    let err = '';
    p.stderr.on('data', (d) => (err += d));
    p.on('error', reject);
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || 'exit ' + code))));
  });
}
