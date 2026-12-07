// Turning dropped files into canvas items ("printing" them into a note).
import { uploadFile, Uploaded } from '../lib/sync';
import { downscaleImage } from '../components/ui';
import { loadPdfData, renderPage } from './pdf';
import { marked } from 'marked';
import { File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, Presentation, type LucideIcon } from 'lucide-react';

export type Kind = 'pdf' | 'video' | 'image' | 'markdown' | 'code' | 'office' | 'other';
export type ImportMode = 'print' | 'overview' | 'attach';
export type NewItem = Record<string, any> & { type: string; x: number; y: number };

const CODE_LANGS: Record<string, string> = {
  v: 'verilog', vh: 'verilog', sv: 'verilog', svh: 'verilog', vhd: 'vhdl', vhdl: 'vhdl',
  c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp', hh: 'cpp', ino: 'cpp',
  py: 'python', js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'typescript', tsx: 'typescript',
  java: 'java', kt: 'kotlin', rs: 'rust', go: 'go', cs: 'csharp', swift: 'swift', rb: 'ruby', php: 'php', lua: 'lua', r: 'r',
  m: 'matlab', tcl: 'tcl', xdc: 'tcl', sdc: 'tcl', do: 'tcl', sh: 'bash', bash: 'bash', zsh: 'bash', ps1: 'powershell', bat: 'dos', cmd: 'dos',
  json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'ini', ini: 'ini', cfg: 'ini', xml: 'xml', html: 'xml', htm: 'xml', svg: 'xml',
  css: 'css', scss: 'scss', sql: 'sql', s: 'armasm', asm: 'x86asm', mk: 'makefile', cmake: 'cmake', dockerfile: 'dockerfile',
  tex: 'latex', txt: 'plaintext', log: 'plaintext', csv: 'plaintext', tsv: 'plaintext', ld: 'plaintext', f: 'fortran', f90: 'fortran', hs: 'haskell',
};
const OFFICE = new Set(['ppt', 'pptx', 'doc', 'docx', 'xls', 'xlsx', 'odt', 'odp', 'ods', 'rtf', 'key', 'pages']);

export const extOf = (name: string) => {
  const base = name.toLowerCase();
  if (base === 'makefile') return 'mk';
  if (base === 'dockerfile') return 'dockerfile';
  return base.includes('.') ? base.split('.').pop()! : '';
};

export function classify(name: string, mime = ''): { kind: Kind; lang?: string } {
  const ext = extOf(name);
  if (ext === 'pdf' || mime === 'application/pdf') return { kind: 'pdf' };
  if (mime.startsWith('video/') || ['mp4', 'webm', 'mov', 'm4v', 'ogv', 'mkv'].includes(ext)) return { kind: 'video' };
  if (mime.startsWith('image/') && ext !== 'svg') return { kind: 'image' };
  if (ext === 'md' || ext === 'markdown' || ext === 'mdx') return { kind: 'markdown' };
  if (OFFICE.has(ext)) return { kind: 'office' };
  if (CODE_LANGS[ext]) return { kind: 'code', lang: CODE_LANGS[ext] };
  if (mime.startsWith('text/')) return { kind: 'code', lang: 'plaintext' };
  return { kind: 'other' };
}

export function fileIcon(name: string): LucideIcon {
  const ext = extOf(name);
  if (ext === 'pdf') return FileText;
  if (['ppt', 'pptx', 'odp', 'key'].includes(ext)) return Presentation;
  if (['xls', 'xlsx', 'ods', 'csv'].includes(ext)) return FileSpreadsheet;
  if (['doc', 'docx', 'odt', 'rtf', 'pages', 'md', 'txt'].includes(ext)) return FileText;
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return FileArchive;
  if (['mp3', 'wav', 'm4a', 'ogg', 'flac'].includes(ext)) return FileAudio;
  if (['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(ext)) return FileVideo;
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic'].includes(ext)) return FileImage;
  if (CODE_LANGS[ext]) return FileCode;
  return File;
}

interface Ctx {
  at: { x: number; y: number };
  k: number; // world units per screen pixel at the current zoom
  onProgress: (msg: string) => void;
  officeMissing: () => void;
}

export async function importFile(file: File, mode: ImportMode, ctx: Ctx): Promise<NewItem[]> {
  const { kind, lang } = classify(file.name, file.type);
  ctx.onProgress(file.name);
  const up = await uploadFile(file, file.name);
  const src = { url: up.url, name: up.name };
  if (kind === 'video') return [videoItem({ url: up.url, name: up.name }, ctx)];
  if (mode === 'attach' || kind === 'other') return [attachItem(up, ctx)];

  switch (kind) {
    case 'pdf':
      return printPdf(await file.arrayBuffer(), up.url, src, ctx);
    case 'office': {
      const res = await fetch(`/api/convert/${up.file}`, { method: 'POST' });
      if (!res.ok) {
        ctx.officeMissing();
        return [attachItem(up, ctx)];
      }
      const conv = (await res.json()) as { url: string };
      const data = await (await fetch(conv.url)).arrayBuffer();
      return printPdf(data, conv.url, src, ctx);
    }
    case 'image':
      return [await printImage(file, up, ctx)];
    case 'markdown': {
      const md = await file.text();
      return mode === 'overview' ? printMarkdownOverview(md, src, ctx) : [{ type: 'md', md, x: ctx.at.x, y: ctx.at.y, w: 760 * ctx.k, scale: ctx.k, src }];
    }
    case 'code': {
      const text = await file.text();
      const lines = text.split('\n');
      const cols = Math.max(20, ...lines.slice(0, 5000).map((l) => l.replace(/\t/g, '    ').length));
      return [
        {
          type: 'code',
          url: up.url,
          lang,
          name: up.name,
          x: ctx.at.x,
          y: ctx.at.y,
          scale: ctx.k,
          w: (Math.min(cols, 220) * 7.8 + 80) * ctx.k,
          h: (lines.length * 19 + 48) * ctx.k,
          hl: {},
          src,
        },
      ];
    }
  }
  return [attachItem(up, ctx)];
}

/** YouTube video id from a pasted link (watch, youtu.be, shorts, embed, live), or null. */
export function youtubeId(text: string): string | null {
  const s = text.trim();
  if (/\s/.test(s)) return null;
  const m = /^https?:\/\/(?:www\.|m\.|music\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|shorts\/|embed\/|live\/)|youtu\.be\/)([\w-]{11})/.exec(s);
  return m ? m[1] : null;
}

/** A video on the canvas: an uploaded file ({url}) or a YouTube video ({yt}). 16:9 frame plus a header bar. */
export function videoItem(v: { url?: string; yt?: string; name: string }, ctx: { at: { x: number; y: number }; k: number }): NewItem {
  return { type: 'video', ...v, x: ctx.at.x, y: ctx.at.y, w: 640 * ctx.k, h: (360 + 32) * ctx.k };
}

function attachItem(up: Uploaded, ctx: Ctx): NewItem {
  return { type: 'file', url: up.url, name: up.name, size: up.size, mime: up.type, x: ctx.at.x, y: ctx.at.y, w: 300 * ctx.k, h: 80 * ctx.k, scale: ctx.k };
}

async function printImage(file: File, up: Uploaded, ctx: Ctx): Promise<NewItem> {
  let url = up.url;
  const bmp = await createImageBitmap(file).catch(() => null);
  const nw = bmp?.width || 800;
  const nh = bmp?.height || 600;
  if (bmp && Math.max(nw, nh) > 2600) url = (await uploadFile(await downscaleImage(file, 2600), file.name + '.jpg')).url;
  const fit = Math.min(1, 900 / Math.max(nw, nh));
  return { type: 'image', url, x: ctx.at.x, y: ctx.at.y, w: nw * fit * ctx.k, h: nh * fit * ctx.k, src: { url: up.url, name: up.name } };
}

async function printPdf(data: ArrayBuffer, pdfUrl: string, src: { url: string; name: string }, ctx: Ctx): Promise<NewItem[]> {
  const doc = await loadPdfData(data);
  const items: NewItem[] = [];
  const first = await doc.getPage(1);
  const v1 = first.getViewport({ scale: 1 });
  const landscape = v1.width > v1.height;
  const cols = landscape && doc.numPages > 1 ? Math.min(3, doc.numPages) : 1;
  const gap = 28 * ctx.k;
  const colY = new Array(cols).fill(ctx.at.y);
  for (let i = 1; i <= doc.numPages; i++) {
    ctx.onProgress(`${src.name} — ${i}/${doc.numPages}`);
    const page = i === 1 ? first : await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const canvas = document.createElement('canvas');
    await renderPage(page, canvas, Math.min(3, 1400 / vp.width));
    const blob = await new Promise<Blob>((res) => canvas.toBlob((b) => res(b!), 'image/jpeg', 0.85));
    const preview = (await uploadFile(blob, `page-${i}.jpg`)).url;
    const col = (i - 1) % cols;
    const w = vp.width * ctx.k;
    const h = vp.height * ctx.k;
    items.push({ type: 'page', pdf: pdfUrl, page: i, pages: doc.numPages, preview, pw: vp.width, ph: vp.height, x: ctx.at.x + col * (w + gap), y: colY[col], w, h, src });
    colY[col] += h + gap;
    canvas.width = canvas.height = 0;
  }
  doc.cleanup();
  return items;
}

/** Split a Markdown document into section cards laid out as a masonry overview. */
function printMarkdownOverview(md: string, src: { url: string; name: string }, ctx: Ctx): NewItem[] {
  const lines = md.split('\n');
  const count = (level: number) => {
    let inFence = false;
    let n = 0;
    for (const l of lines) {
      if (/^\s*(```|~~~)/.test(l)) inFence = !inFence;
      else if (!inFence && new RegExp(`^#{${level}}\\s`).test(l)) n++;
    }
    return n;
  };
  const level = count(2) >= 2 ? 2 : count(1) >= 2 ? 1 : count(3) >= 2 ? 3 : 0;
  const sections: string[] = [];
  let cur: string[] = [];
  let inFence = false;
  for (const l of lines) {
    if (/^\s*(```|~~~)/.test(l)) inFence = !inFence;
    if (level && !inFence && new RegExp(`^#{${level}}\\s`).test(l) && cur.join('').trim()) {
      sections.push(cur.join('\n'));
      cur = [];
    }
    cur.push(l);
  }
  if (cur.join('').trim()) sections.push(cur.join('\n'));

  const cardW = 470;
  const gap = 32;
  const cols = Math.min(sections.length, sections.length > 6 ? 4 : 3);
  const colY = new Array(cols).fill(0);
  const items: NewItem[] = [];
  const title = src.name.replace(/\.\w+$/, '');
  items.push({ type: 'text', html: `<b>${escapeHtml(title)}</b>`, fontSize: 40 * ctx.k, color: null, x: ctx.at.x, y: ctx.at.y, w: (cardW * cols + gap * (cols - 1)) * ctx.k, src });
  const top = ctx.at.y + 80 * ctx.k;
  for (const sec of sections) {
    const col = colY.indexOf(Math.min(...colY));
    const h = measureMarkdown(sec, cardW);
    items.push({ type: 'md', md: sec, card: true, x: ctx.at.x + col * (cardW + gap) * ctx.k, y: top + colY[col] * ctx.k, w: cardW * ctx.k, scale: ctx.k });
    colY[col] += h + gap;
  }
  return items;
}

function measureMarkdown(md: string, width: number) {
  const el = document.createElement('div');
  el.className = 'md-body md-card';
  el.style.cssText = `position:absolute;visibility:hidden;left:-99999px;top:0;width:${width}px`;
  el.innerHTML = marked.parse(md, { async: false }) as string;
  document.body.appendChild(el);
  const h = el.offsetHeight;
  el.remove();
  return h;
}

export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
