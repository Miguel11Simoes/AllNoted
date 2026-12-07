// Server-only configuration and secrets (never synced to clients).
import fs from 'node:fs';
import path from 'node:path';

export class Config {
  constructor(dir) {
    this.file = path.join(dir, 'config.json');
    this.data = {};
    try {
      this.data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      /* first run */
    }
  }
  get(key, fallback) {
    return this.data[key] ?? fallback;
  }
  set(fields) {
    Object.assign(this.data, fields);
    for (const [k, v] of Object.entries(this.data)) if (v === null || v === '') delete this.data[k];
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }
}

export function mask(key) {
  if (!key) return null;
  return key.length > 10 ? `${key.slice(0, 6)}…${key.slice(-4)}` : '••••';
}
