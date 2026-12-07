import * as pdfjs from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const docs = new Map<string, Promise<pdfjs.PDFDocumentProxy>>();

export function loadPdf(url: string) {
  let p = docs.get(url);
  if (!p) {
    p = pdfjs.getDocument({ url }).promise;
    p.catch(() => docs.delete(url));
    docs.set(url, p);
  }
  return p;
}

export function loadPdfData(data: ArrayBuffer) {
  return pdfjs.getDocument({ data }).promise;
}

/** Render a page (or a clipped region of it) to a canvas. `scale` is canvas pixels per PDF point. */
export async function renderPage(
  page: pdfjs.PDFPageProxy,
  canvas: HTMLCanvasElement,
  scale: number,
  clip?: { x: number; y: number; w: number; h: number },
) {
  const vp = page.getViewport({ scale, offsetX: clip ? -clip.x * scale : 0, offsetY: clip ? -clip.y * scale : 0 });
  canvas.width = Math.max(1, Math.round(clip ? clip.w * scale : vp.width));
  canvas.height = Math.max(1, Math.round(clip ? clip.h * scale : vp.height));
  const task = page.render({ canvas, viewport: vp, background: '#ffffff' });
  await task.promise;
  return task;
}

export type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
