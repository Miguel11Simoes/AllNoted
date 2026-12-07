import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { marked } from 'marked';
import hljs from 'highlight.js/lib/common';
import verilog from 'highlight.js/lib/languages/verilog';
import vhdl from 'highlight.js/lib/languages/vhdl';
import tcl from 'highlight.js/lib/languages/tcl';
import matlab from 'highlight.js/lib/languages/matlab';
import armasm from 'highlight.js/lib/languages/armasm';
import x86asm from 'highlight.js/lib/languages/x86asm';
import powershell from 'highlight.js/lib/languages/powershell';
import dos from 'highlight.js/lib/languages/dos';
import cmake from 'highlight.js/lib/languages/cmake';
import dockerfile from 'highlight.js/lib/languages/dockerfile';
import latex from 'highlight.js/lib/languages/latex';
import fortran from 'highlight.js/lib/languages/fortran';
import haskell from 'highlight.js/lib/languages/haskell';
import 'highlight.js/styles/github-dark.css';
import { Doc } from '../lib/sync';
import { loadPdf, renderPage } from './pdf';
import { fileIcon } from './importers';
import { ExternalLink, FileCode, Paperclip, Play, TriangleAlert, Video } from 'lucide-react';
import { useIsMobile } from '../components/ui';

for (const [name, lang] of Object.entries({ verilog, vhdl, tcl, matlab, armasm, x86asm, powershell, dos, cmake, dockerfile, latex, fortran, haskell })) {
  hljs.registerLanguage(name, lang);
}

export interface View {
  x: number;
  y: number;
  s: number;
  vw: number; // viewport size in screen px
  vh: number;
}

export const HL_COLORS = ['rgba(250,204,21,.28)', 'rgba(74,222,128,.25)', 'rgba(244,114,182,.28)', 'rgba(96,165,250,.28)'];

const textCache = new Map<string, Promise<string>>();
const fetchText = (url: string) => {
  let p = textCache.get(url);
  if (!p) {
    p = fetch(url).then((r) => (r.ok ? r.text() : Promise.reject(new Error(String(r.status)))));
    p.catch(() => textCache.delete(url));
    textCache.set(url, p);
  }
  return p;
};

export function sanitizeHtml(html: string) {
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
  doc.querySelectorAll('script,style,iframe,object,embed,link,meta').forEach((n) => n.remove());
  doc.querySelectorAll('*').forEach((el) => {
    for (const a of [...el.attributes]) if (/^on/i.test(a.name) || /javascript:/i.test(a.value)) el.removeAttribute(a.name);
  });
  return doc.body.firstElementChild!.innerHTML;
}

// ---------------------------------------------------------------------------

interface Props {
  item: Doc;
  geo?: Partial<Doc>;
  selected: boolean;
  editing: boolean;
  view?: View;
  onMeasure: (id: string, w: number, h: number) => void;
  onCommitText: (id: string, html: string) => void;
  onToggleLine: (id: string, line: number) => void;
}

export const ItemBox = memo(function ItemBox({ item: base, geo, selected, editing, view, onMeasure, onCommitText, onToggleLine }: Props) {
  const item = geo ? { ...base, ...geo } : base;
  const scaled = item.type === 'code' || item.type === 'md' || item.type === 'file';
  const innerRef = useRef<HTMLDivElement>(null);
  const [nat, setNat] = useState<{ w: number; h: number } | null>(null);

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setNat({ w: el.offsetWidth, h: el.offsetHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const scale = item.scale || 1;
  let w: number | undefined = item.w;
  let h: number | undefined = item.h;
  if (scaled && nat) {
    w = item.type === 'md' ? item.w : nat.w * scale;
    h = nat.h * scale;
  } else if (item.type === 'text' && nat) h = nat.h;

  useEffect(() => {
    if (w && h) onMeasure(item.id, w, h);
  }, [w, h, item.id, onMeasure]);

  const style: React.CSSProperties = { left: item.x, top: item.y, width: w, height: item.type === 'text' ? undefined : h, zIndex: item.z || 0 };

  return (
    <div className={'item item-' + item.type + (selected ? ' selected' : '') + (editing ? ' editing' : '')} data-item={item.id} style={style}>
      {item.type === 'text' && <TextContent item={item} editing={editing} innerRef={innerRef} onCommit={onCommitText} />}
      {item.type === 'image' && <img className="item-img" src={item.url} draggable={false} alt="" />}
      {item.type === 'page' && <PageContent item={item} view={view} />}
      {item.type === 'video' && <VideoContent item={item} />}
      {scaled && (
        <div ref={innerRef} className="scaled" style={{ transform: `scale(${scale})`, width: item.type === 'md' ? item.w / scale : undefined }}>
          {item.type === 'code' && <CodeContent item={item} onToggleLine={onToggleLine} />}
          {item.type === 'md' && <MarkdownContent md={item.md} card={item.card} />}
          {item.type === 'file' && <FileContent item={item} />}
        </div>
      )}
      {selected && item.src && (
        <a className="src-badge" href={item.src.url} target="_blank" rel="noreferrer" onPointerDown={(e) => e.stopPropagation()}>
          <Paperclip size={13} /> {item.src.name} <ExternalLink size={12} />
        </a>
      )}
      {selected && !editing && <div className="resize-handle" />}
    </div>
  );
});

/** Turn plain URLs in a text box into links that open in the browser (new tab of the active Chrome window). */
const URL_RE = /\b(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+\.[^\s<>"']+)/gi;
function linkify(root: HTMLElement) {
  root.querySelectorAll('a').forEach((a) => {
    a.target = '_blank';
    a.rel = 'noreferrer';
  });
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) if (!(n.parentElement?.closest('a')) && /https?:\/\/|www\./i.test(n.nodeValue || '')) nodes.push(n as Text);
  for (const node of nodes) {
    const text = node.nodeValue || '';
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(URL_RE)) {
      const url = m[0].replace(/[.,;:!?)\]]+$/, ''); // trailing punctuation is not part of the link
      const at = m.index!;
      if (at > last) frag.append(text.slice(last, at));
      const a = document.createElement('a');
      a.href = url.startsWith('www.') ? 'https://' + url : url;
      a.textContent = url;
      a.target = '_blank';
      a.rel = 'noreferrer';
      a.className = 'auto-link';
      frag.append(a);
      last = at + url.length;
    }
    if (last < text.length) frag.append(text.slice(last));
    node.replaceWith(frag);
  }
}

function TextContent({ item, editing, innerRef, onCommit }: { item: Doc; editing: boolean; innerRef: React.RefObject<HTMLDivElement | null>; onCommit: (id: string, html: string) => void }) {
  useEffect(() => {
    const el = innerRef.current;
    if (el && !editing) {
      el.innerHTML = sanitizeHtml(item.html || '');
      linkify(el);
    }
  }, [item.html, editing, innerRef]);

  useEffect(() => {
    const el = innerRef.current;
    if (!el || !editing) return;
    const raf = requestAnimationFrame(() => {
    el.focus();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    });
    return () => cancelAnimationFrame(raf);
  }, [editing, innerRef]);

  return (
    <div
      ref={innerRef}
      className="text-content"
      contentEditable={editing}
      suppressContentEditableWarning
      style={{ fontSize: item.fontSize || 20, color: item.color && item.color !== '#e8e8ef' && item.color !== '#ffffff' ? item.color : undefined }}
      onBlur={(e) => onCommit(item.id, e.currentTarget.innerHTML)}
      onPaste={(e) => {
        if (e.clipboardData.files.length) return; // an image: the canvas adds it as its own item
        e.preventDefault();
        document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
      }}
    />
  );
}

function PageContent({ item, view }: { item: Doc; view?: View }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [clipBox, setClipBox] = useState<{ left: number; top: number; width: number; height: number } | null>(null);

  useEffect(() => {
    if (!view) return;
    const dpr = window.devicePixelRatio || 1;
    const screenW = item.w * view.s * dpr;
    if (screenW < 1500) {
      setClipBox(null);
      return;
    }
    // Visible part of the page, in PDF points.
    const k = item.pw / item.w;
    const vx0 = -view.x / view.s;
    const vy0 = -view.y / view.s;
    const vx1 = vx0 + view.vw / view.s;
    const vy1 = vy0 + view.vh / view.s;
    const padX = (vx1 - vx0) * 0.15;
    const padY = (vy1 - vy0) * 0.15;
    const x0 = Math.max(0, (vx0 - padX - item.x) * k);
    const y0 = Math.max(0, (vy0 - padY - item.y) * k);
    const x1 = Math.min(item.pw, (vx1 + padX - item.x) * k);
    const y1 = Math.min(item.ph, (vy1 + padY - item.y) * k);
    if (x1 <= x0 || y1 <= y0) return;
    let scale = screenW / item.pw;
    const maxPx = 4096;
    scale = Math.min(scale, maxPx / (x1 - x0), maxPx / (y1 - y0));
    const clip = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    const timer = setTimeout(async () => {
      try {
        const doc = await loadPdf(item.pdf);
        const page = await doc.getPage(item.page);
        if (cancelled) return;
        const off = document.createElement('canvas');
        const t = renderPage(page, off, scale, clip);
        task = { cancel: () => t.then((r) => r.cancel()).catch(() => {}) };
        await t;
        if (cancelled || !canvasRef.current) return;
        const c = canvasRef.current;
        c.width = off.width;
        c.height = off.height;
        c.getContext('2d')!.drawImage(off, 0, 0);
        off.width = off.height = 0;
        setClipBox({ left: x0 / k, top: y0 / k, width: (x1 - x0) / k, height: (y1 - y0) / k });
      } catch {
        /* offline or cancelled: keep the preview */
      }
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      task?.cancel();
    };
  }, [view, item.pdf, item.page, item.x, item.y, item.w, item.pw, item.ph]);

  return (
    <div className="page-content">
      <img className="item-img" src={item.preview} draggable={false} alt="" />
      <canvas ref={canvasRef} className="page-hires" style={clipBox ? { ...clipBox, display: 'block' } : { display: 'none' }} />
    </div>
  );
}

function CodeContent({ item, onToggleLine }: { item: Doc; onToggleLine: (id: string, line: number) => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [err, setErr] = useState(false);
  useEffect(() => {
    fetchText(item.url).then(setCode, () => setErr(true));
  }, [item.url]);
  const html = useMemo(() => {
    if (code == null) return '';
    const src = code.replace(/\t/g, '    ').replace(/\r\n/g, '\n');
    try {
      return item.lang && item.lang !== 'plaintext' && hljs.getLanguage(item.lang) ? hljs.highlight(src, { language: item.lang }).value : hljs.highlightAuto(src).value;
    } catch {
      return src.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]!);
    }
  }, [code, item.lang]);
  const lineCount = code == null ? 0 : code.split('\n').length;
  const hl: Record<string, number> = item.hl || {};
  return (
    <div className="code-item">
      <div className="code-head">
        <FileCode size={14} /> {item.name} <span className="lang">{item.lang}</span>
      </div>
      {err && (
        <div className="code-err">
          <TriangleAlert size={14} /> offline
        </div>
      )}
      <div className="code-body">
        <div className="code-gutter">
          {Array.from({ length: lineCount }, (_, i) => (
            <div
              key={i}
              className="ln"
              onPointerDown={(e) => {
                e.stopPropagation();
                onToggleLine(item.id, i);
              }}
            >
              {i + 1}
            </div>
          ))}
        </div>
        <div className="code-text">
          {Object.entries(hl).map(([line, c]) => (
            <div key={line} className="line-hl" style={{ top: Number(line) * 19, background: HL_COLORS[c % HL_COLORS.length] }} />
          ))}
          <pre>
            <code className="hljs" dangerouslySetInnerHTML={{ __html: html }} />
          </pre>
        </div>
      </div>
    </div>
  );
}

function MarkdownContent({ md, card }: { md: string; card?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => sanitizeHtml(marked.parse(md || '', { async: false }) as string), [md]);
  useEffect(() => {
    ref.current?.querySelectorAll('pre code').forEach((el) => {
      const lang = /language-(\w+)/.exec(el.className)?.[1];
      if (lang && !hljs.getLanguage(lang)) el.className = '';
      hljs.highlightElement(el as HTMLElement);
    });
    ref.current?.querySelectorAll('a').forEach((a) => {
      a.target = '_blank';
      a.rel = 'noreferrer';
    });
  }, [html]);
  return <div ref={ref} className={'md-body' + (card ? ' md-card' : '')} dangerouslySetInnerHTML={{ __html: html }} />;
}

function FileContent({ item }: { item: Doc }) {
  const Icon = fileIcon(item.name);
  const size = item.size > 1e6 ? (item.size / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round((item.size || 0) / 1e3)) + ' KB';
  return (
    <div className="file-card">
      <span className="file-icon">
        <Icon size={18} />
      </span>
      <div className="file-meta">
        <div className="file-name">{item.name}</div>
        <div className="muted small">{size}</div>
      </div>
      <a className="icon-btn" href={item.url} target="_blank" rel="noreferrer" onPointerDown={(e) => e.stopPropagation()} title="Open">
        <ExternalLink size={16} />
      </a>
    </div>
  );
}

/** Video on the canvas. The header bar moves the item; the player itself takes clicks. On the phone: a still card only. */
function VideoContent({ item }: { item: Doc }) {
  const mobile = useIsMobile();
  const link = item.yt ? `https://www.youtube.com/watch?v=${item.yt}` : item.url;
  return (
    <div className="video-item" style={{ fontSize: (13 * (item.h || 392)) / 392 }}>
      <div className="video-head">
        <Video size={14} />
        <span className="video-name">{item.name}</span>
        {!mobile && (
          <a className="icon-btn tiny" href={link} target="_blank" rel="noreferrer" onPointerDown={(e) => e.stopPropagation()} title="Open">
            <ExternalLink size={13} />
          </a>
        )}
      </div>
      <div className="video-body" onPointerDown={mobile ? undefined : (e) => e.stopPropagation()}>
        {mobile ? (
          <div className="video-still">
            {item.yt && <img className="item-img" src={`https://i.ytimg.com/vi/${item.yt}/hqdefault.jpg`} draggable={false} alt="" />}
            <Play size={28} />
          </div>
        ) : item.yt ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${item.yt}?rel=0`}
            title={item.name}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
            allowFullScreen
          />
        ) : (
          <video src={item.url} controls preload="metadata" />
        )}
      </div>
    </div>
  );
}
