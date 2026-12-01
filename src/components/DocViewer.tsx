import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Maximize2, Minus, Plus, TriangleAlert } from 'lucide-react';
import './DocViewer.css';

/** How the studio shows a file: as the real thing where the browser can (PDF, Word, images), otherwise as its text. */
export type ViewKind = 'pdf' | 'docx' | 'image' | 'text';

export const ZOOM_STEPS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3];
const CSS_UNITS = 96 / 72; // PDF points to CSS pixels, so 100% matches the printed size

export function nextZoom(z: number, dir: 1 | -1) {
  if (dir > 0) return ZOOM_STEPS.find((s) => s > z + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1];
  return [...ZOOM_STEPS].reverse().find((s) => s < z - 0.001) ?? ZOOM_STEPS[0];
}

export function ZoomBar({ zoom, onZoom, onFit, extra }: { zoom: number; onZoom: (z: number) => void; onFit?: () => void; extra?: ReactNode }) {
  return (
    <div className="zoom-bar" role="toolbar" aria-label="Zoom">
      <button type="button" className="icon-btn" onClick={() => onZoom(nextZoom(zoom, -1))} aria-label="Zoom out" title="Zoom out" disabled={zoom <= ZOOM_STEPS[0]}>
        <Minus size={16} aria-hidden="true" />
      </button>
      <button type="button" className="zoom-level" onClick={() => onZoom(1)} title="Reset to 100%">
        {Math.round(zoom * 100)}%
      </button>
      <button
        type="button"
        className="icon-btn"
        onClick={() => onZoom(nextZoom(zoom, 1))}
        aria-label="Zoom in"
        title="Zoom in"
        disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]}
      >
        <Plus size={16} aria-hidden="true" />
      </button>
      {onFit && (
        <button type="button" className="btn btn-sm btn-quiet" onClick={onFit}>
          <Maximize2 size={14} aria-hidden="true" />
          Fit width
        </button>
      )}
      {extra && <span className="zoom-extra">{extra}</span>}
    </div>
  );
}

function ViewError({ children }: { children: ReactNode }) {
  return (
    <div className="notice is-error" role="alert">
      <TriangleAlert size={18} aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}

/* PDF: each page drawn on a canvas, with pdf.js's invisible text layer on top so text can be selected. */

type PdfModule = typeof import('pdfjs-dist');
type PdfDoc = Awaited<ReturnType<PdfModule['getDocument']>['promise']>;

export function PdfView({
  file,
  zoom,
  rootRef,
  onReady,
}: {
  file: File;
  zoom: number;
  rootRef: RefObject<HTMLDivElement | null>;
  /** Width of page 1 at 100%, for "fit width", and the page count. */
  onReady: (info: { pageWidth: number; pages: number }) => void;
}) {
  const [state, setState] = useState<{ lib: PdfModule; doc: PdfDoc } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let destroy: (() => void) | null = null;
    (async () => {
      try {
        const [lib, worker] = await Promise.all([import('pdfjs-dist'), import('pdfjs-dist/build/pdf.worker.min.mjs?url')]);
        lib.GlobalWorkerOptions.workerSrc = worker.default;
        const task = lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
        destroy = () => task.destroy();
        const doc = await task.promise;
        if (cancelled) return;
        const first = await doc.getPage(1);
        onReady({ pageWidth: first.getViewport({ scale: CSS_UNITS }).width, pages: doc.numPages });
        setState({ lib, doc });
      } catch (err) {
        if (cancelled) return;
        const name = (err as { name?: string })?.name;
        setError(
          name === 'PasswordException'
            ? 'This PDF is password-protected. Remove the password and open it again.'
            : 'This PDF couldn’t be opened. It may be damaged.',
        );
      }
    })();
    return () => {
      cancelled = true;
      destroy?.();
    };
    // onReady is a setter from the parent; reloading on its identity would re-open the file.
  }, [file]);

  if (error) return <ViewError>{error}</ViewError>;
  if (!state)
    return (
      <div className="view-loading" role="status">
        <span className="spinner" aria-hidden="true" /> Opening the PDF…
      </div>
    );

  return (
    <div className="pdf-pages" ref={rootRef}>
      {Array.from({ length: state.doc.numPages }, (_, i) => (
        <PdfPage key={i} lib={state.lib} doc={state.doc} n={i + 1} zoom={zoom} />
      ))}
    </div>
  );
}

/*
  Text selection across pdf.js text layers, after pdf.js's own TextLayerBuilder (web/pdf_viewer.mjs). Each layer
  ends with an .endOfContent div; while a selection is in a layer it stretches over the whole layer (CSS), so a drag
  across the gaps between lines stays put instead of snapping to text elsewhere in DOM order.
*/
const textLayers = new Map<HTMLElement, HTMLElement>();
let selectionWatch: AbortController | null = null;

function resetTextLayer(end: HTMLElement, layer: HTMLElement) {
  layer.append(end);
  end.style.width = '';
  end.style.height = '';
  end.style.userSelect = '';
  layer.classList.remove('selecting');
}

/** Firefox and Chromium 148+ select across absolutely placed text well; older Chromium and Safari need endOfContent moved next to the selection's end. */
function selectsWell() {
  if (/Firefox\//.test(navigator.userAgent)) return true;
  const brands = (navigator as Navigator & { userAgentData?: { brands: { brand: string; version: string }[] } }).userAgentData?.brands;
  const version = brands ? brands.find((b) => b.brand === 'Chromium')?.version : /\bChrome\/(\d+)\b/.exec(navigator.userAgent)?.[1];
  return !!version && parseInt(version, 10) >= 148;
}

function watchSelection() {
  if (selectionWatch) return;
  selectionWatch = new AbortController();
  const { signal } = selectionWatch;
  const resetAll = () => textLayers.forEach(resetTextLayer);
  const modern = selectsWell();
  let pointerDown = false;
  let prevRange: Range | null = null;
  document.addEventListener('pointerdown', () => (pointerDown = true), { signal });
  document.addEventListener(
    'pointerup',
    () => {
      pointerDown = false;
      resetAll();
    },
    { signal },
  );
  window.addEventListener(
    'blur',
    () => {
      pointerDown = false;
      resetAll();
    },
    { signal },
  );
  document.addEventListener('keyup', () => !pointerDown && resetAll(), { signal });
  document.addEventListener(
    'selectionchange',
    () => {
      const sel = document.getSelection();
      if (!sel || sel.rangeCount === 0) return resetAll();
      const active = new Set<HTMLElement>();
      for (let i = 0; i < sel.rangeCount; i++) {
        const range = sel.getRangeAt(i);
        for (const layer of textLayers.keys()) if (range.intersectsNode(layer)) active.add(layer);
      }
      for (const [layer, end] of textLayers) {
        if (active.has(layer)) layer.classList.add('selecting');
        else resetTextLayer(end, layer);
      }
      if (modern) return;

      const range = sel.getRangeAt(0);
      const modifyStart =
        !!prevRange &&
        (range.compareBoundaryPoints(Range.END_TO_END, prevRange) === 0 || range.compareBoundaryPoints(Range.START_TO_END, prevRange) === 0);
      let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
      if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
      if (anchor && !modifyStart && range.endOffset === 0) {
        do {
          while (anchor && !anchor.previousSibling) anchor = anchor.parentNode;
          anchor = anchor?.previousSibling ?? null;
        } while (anchor && !anchor.childNodes.length);
      }
      const layer = anchor?.parentElement?.closest<HTMLElement>('.textLayer');
      const end = layer && textLayers.get(layer);
      if (anchor && end) {
        end.style.userSelect = 'text';
        anchor.parentElement!.insertBefore(end, modifyStart ? anchor : anchor.nextSibling);
      }
      prevRange = range.cloneRange();
    },
    { signal },
  );
}

function unwatchTextLayer(layer: HTMLElement) {
  textLayers.delete(layer);
  if (textLayers.size === 0) {
    selectionWatch?.abort();
    selectionWatch = null;
  }
}

function PdfPage({ lib, doc, n, zoom }: { lib: PdfModule; doc: PdfDoc; n: number; zoom: number }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [base, setBase] = useState<{ w: number; h: number } | null>(null);
  /** Near the screen: the canvas is drawn. Far away it is emptied to free its memory, and redrawn on return. */
  const [near, setNear] = useState(n <= 2);
  /** Once seen, the text layer stays, so a selection can run across pages. */
  const [seen, setSeen] = useState(n <= 2);

  useEffect(() => {
    doc.getPage(n).then((p) => {
      const vp = p.getViewport({ scale: 1 });
      setBase({ w: vp.width, h: vp.height });
    });
  }, [doc, n]);

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const io = new IntersectionObserver(
      ([e]) => {
        setNear(e.isIntersecting);
        if (e.isIntersecting) setSeen(true);
      },
      // The pages scroll inside the studio pane, so the margin only pre-draws when that pane is the root.
      { root: el.closest('.studio-doc'), rootMargin: '1200px 0px' },
    );
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const layer = textRef.current;
    if (!layer) return;
    const start = () => layer.classList.add('selecting');
    layer.addEventListener('mousedown', start);
    return () => {
      layer.removeEventListener('mousedown', start);
      unwatchTextLayer(layer);
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !base) return;
    if (!near) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    let cancelled = false;
    let renderTask: { cancel: () => void } | null = null;
    doc.getPage(n).then((page) => {
      if (cancelled) return;
      const dpr = window.devicePixelRatio || 1;
      const vp = page.getViewport({ scale: zoom * CSS_UNITS });
      canvas.width = Math.floor(vp.width * dpr);
      canvas.height = Math.floor(vp.height * dpr);
      const task = page.render({
        canvas,
        canvasContext: canvas.getContext('2d')!,
        viewport: vp,
        transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
      });
      renderTask = task;
      task.promise.catch(() => {});
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [near, base, zoom, doc, n]);

  useEffect(() => {
    if (!seen || !base) return;
    let cancelled = false;
    let textLayer: { cancel: () => void } | null = null;
    doc.getPage(n).then((page) => {
      const container = textRef.current;
      if (cancelled || !container) return;
      const scale = zoom * CSS_UNITS;
      const vp = page.getViewport({ scale });
      unwatchTextLayer(container);
      container.replaceChildren();
      container.style.setProperty('--total-scale-factor', String(scale));
      container.style.setProperty('--scale-factor', String(scale));
      // Marked content keeps tagged PDFs' text in reading order. pdf.js's normalization stays on so the text sent to a card has no ligature glyphs.
      const tl = new lib.TextLayer({ textContentSource: page.streamTextContent({ includeMarkedContent: true }), container, viewport: vp });
      textLayer = tl;
      tl.render()
        .then(() => {
          if (cancelled) return;
          const end = document.createElement('div');
          end.className = 'endOfContent';
          container.append(end);
          textLayers.set(container, end);
          watchSelection();
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
      textLayer?.cancel();
    };
  }, [seen, base, zoom, doc, n, lib]);

  const scale = zoom * CSS_UNITS;
  return (
    <div
      ref={boxRef}
      className="pdf-page"
      style={base ? { width: base.w * scale, height: base.h * scale } : { width: 612 * scale, height: 792 * scale }}
      aria-label={`Page ${n}`}
    >
      <canvas ref={canvasRef} style={base ? { width: base.w * scale, height: base.h * scale } : undefined} aria-hidden="true" />
      <div ref={textRef} className="textLayer" />
    </div>
  );
}

/* Word: rendered as the document itself by docx-preview, then scaled. */

export function DocxView({
  file,
  zoom,
  rootRef,
  onFail,
  onPageWidth,
}: {
  file: File;
  zoom: number;
  rootRef: RefObject<HTMLDivElement | null>;
  onFail?: () => void;
  /** Width of the first page at 100%, for "fit width". */
  onPageWidth?: (w: number) => void;
}) {
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let cancelled = false;
    setStatus('loading');
    el.replaceChildren();
    import('docx-preview')
      .then(({ renderAsync }) =>
        renderAsync(file, el, undefined, { className: 'docx', inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true, experimental: true }),
      )
      .then(() => {
        if (cancelled) return;
        setStatus('ready');
        const page = el.querySelector<HTMLElement>('section.docx');
        if (page) onPageWidth?.(page.offsetWidth + 32);
      })
      .catch(() => {
        if (cancelled) return;
        setStatus('error');
        onFail?.();
      });
    return () => {
      cancelled = true;
    };
    // onFail is a callback from the parent; re-rendering the file when it changes identity isn't wanted.
  }, [file, rootRef]);

  return (
    <>
      {status === 'loading' && (
        <div className="view-loading" role="status">
          <span className="spinner" aria-hidden="true" /> Opening the document…
        </div>
      )}
      {status === 'error' && <ViewError>This Word file couldn’t be shown. It may be damaged, or an older .doc saved with a .docx name.</ViewError>}
      <div
        className="docx-view"
        ref={rootRef}
        style={{ zoom }}
        onClick={(e) => {
          // Links in the document must not navigate this tab (an empty href reloads it and loses the open files).
          const link = (e.target as Element).closest('a');
          if (!link) return;
          const href = link.getAttribute('href') ?? '';
          if (/^(https?:|mailto:)/i.test(href)) {
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            return;
          }
          e.preventDefault();
          if (href.startsWith('#') && href.length > 1) rootRef.current?.querySelector(`[id="${CSS.escape(href.slice(1))}"]`)?.scrollIntoView();
        }}
      />
    </>
  );
}

/* Images */

export function ImageView({ url, alt, zoom, onNatural }: { url: string; alt: string; zoom: number; onNatural: (w: number) => void }) {
  const [w, setW] = useState<number | null>(null);
  return (
    <div className="image-view">
      <img
        src={url}
        alt={alt}
        style={w ? { width: w * zoom } : undefined}
        onLoad={(e) => {
          setW(e.currentTarget.naturalWidth);
          onNatural(e.currentTarget.naturalWidth);
        }}
      />
    </div>
  );
}
