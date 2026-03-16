// Approach 2: Canvas Blitting with Web Workers
//
// Architecture (based on https://github.com/keyurparalkar/render-million-rows):
// 1. transferControlToOffscreen() gives the worker DIRECT access to the visible canvas
// 2. Worker generates data internally (zero structured-clone cost)
// 3. Worker pre-renders OffscreenCanvas slices and blits directly — NO ImageBitmap
// 4. On scroll, main thread sends just { scrollTop, scrollLeft } — worker redraws
// 5. Zero main-thread rendering, zero GPU memory pressure, zero bitmap transfer
import { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import { generateColumns, type ColumnDef } from '../../utils/generateData';
import {
  createMetricsStore,
  markRenderStart,
  markRenderEnd,
  ScrollFpsTracker,
  captureHeapMemory,
  type BenchmarkMetrics,
} from '../../utils/metrics';

interface Props {
  rowCount: number;
  colCount: number;
  onMetricsReady?: (metrics: BenchmarkMetrics) => void;
}

const ROW_HEIGHT = 35;
const HEADER_HEIGHT = 40;
const TABLE_HEIGHT = 600;
const TABLE_WIDTH = 1200;
const MAX_SAFE_PIXELS = 33_554_432;

export function CanvasTable({ rowCount, colCount, onMetricsReady }: Props) {
  const headerCanvasRef = useRef<HTMLCanvasElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const canvasOverlayRef = useRef<HTMLDivElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const metricsRef = useRef(createMetricsStore());
  const fpsTracker = useRef(new ScrollFpsTracker());
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const rafIdRef = useRef(0);

  const [columns] = useState<ColumnDef[]>(() => generateColumns(colCount));
  const [totalRows, setTotalRows] = useState(0);
  const [totalWidth, setTotalWidth] = useState(0);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [filter, setFilter] = useState('');
  const [ready, setReady] = useState(false);

  // Pixel-limit compression for scrollbar (same strategy as other approaches)
  const effectiveRowHeight = useMemo(() => {
    const totalNative = rowCount * ROW_HEIGHT;
    if (totalNative <= MAX_SAFE_PIXELS) return ROW_HEIGHT;
    return Math.max(1, Math.floor(MAX_SAFE_PIXELS / rowCount));
  }, [rowCount]);

  // Virtual height for scrollbar (clamped to browser limit)
  const totalHeight = Math.min(totalRows * effectiveRowHeight, MAX_SAFE_PIXELS);
  const maxScrollTop = useMemo(
    () => Math.max(1, totalHeight - TABLE_HEIGHT),
    [totalHeight],
  );

  // Draw header onto the header canvas (main thread — lightweight)
  const drawHeader = useCallback(() => {
    const canvas = headerCanvasRef.current;
    const container = scrollContainerRef.current;
    if (!canvas || !container) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const scrollLeft = container.scrollLeft;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#f5f5f5';
    ctx.fillRect(0, 0, canvas.width, HEADER_HEIGHT);

    ctx.font =
      'bold 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#333';

    let x = -scrollLeft;
    for (const col of columns) {
      if (x + col.width > 0 && x < TABLE_WIDTH) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(Math.max(0, x), 0, col.width, HEADER_HEIGHT);
        ctx.clip();
        ctx.fillText(
          col.label +
            (sortKey === col.key
              ? sortDir === 'asc'
                ? ' ↑'
                : ' ↓'
              : ''),
          Math.max(0, x) + 8,
          HEADER_HEIGHT / 2,
        );
        ctx.restore();

        ctx.strokeStyle = '#ddd';
        ctx.beginPath();
        ctx.moveTo(x + col.width, 0);
        ctx.lineTo(x + col.width, HEADER_HEIGHT);
        ctx.stroke();
      }
      x += col.width;
    }

    ctx.strokeStyle = '#333';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, HEADER_HEIGHT - 1);
    ctx.lineTo(canvas.width, HEADER_HEIGHT - 1);
    ctx.stroke();
    ctx.lineWidth = 1;
  }, [columns, sortKey, sortDir]);

  // Initialize worker — create canvas imperatively, transfer to worker
  // Imperative canvas creation avoids React strict-mode double-mount issues
  // with transferControlToOffscreen() (can only be called once per element)
  useEffect(() => {
    markRenderStart('canvas');

    const overlay = canvasOverlayRef.current;
    if (!overlay) return;

    // Create the target canvas imperatively and append to the overlay
    // (NOT inside the scroll container — avoids position:sticky issues)
    const canvas = document.createElement('canvas');
    canvas.width = TABLE_WIDTH;
    canvas.height = TABLE_HEIGHT;
    canvas.style.display = 'block';
    overlay.appendChild(canvas);

    // Transfer rendering control to the worker — main thread can no longer
    // draw on this canvas, but the worker can draw directly onto it
    const offscreen = canvas.transferControlToOffscreen();

    const worker = new Worker(
      new URL('./canvas.worker.ts', import.meta.url),
      { type: 'module' },
    );
    workerRef.current = worker;

    worker.onmessage = (e) => {
      const msg = e.data;
      switch (msg.type) {
        case 'init-complete':
          setTotalRows(msg.rowCount);
          setTotalWidth(msg.totalWidth);
          setReady(true);
          // Capture worker memory estimate (main-thread performance.memory
          // can't see worker heap — the worker estimates its own usage)
          if (msg.workerHeapMB != null) {
            metricsRef.current.workerHeapMemoryMB = msg.workerHeapMB;
          }
          requestAnimationFrame(() => {
            metricsRef.current.initialRenderMs = markRenderEnd('canvas');
            metricsRef.current.heapMemoryMB = captureHeapMemory();
            onMetricsReady?.(metricsRef.current);
          });
          break;

        case 'data-updated':
          setTotalRows(msg.rowCount);
          setTotalWidth(msg.totalWidth);
          // Capture real sort/filter latency measured inside the worker
          if (msg.sortMs != null) {
            metricsRef.current.sortLatencyMs.push(msg.sortMs);
          }
          // Scroll to top after sort/filter
          if (scrollContainerRef.current) scrollContainerRef.current.scrollTop = 0;
          break;
      }
    };

    // Send config + the OffscreenCanvas (transferred, not cloned)
    const cols = generateColumns(colCount);
    worker.postMessage(
      {
        type: 'init',
        rowCount,
        columns: cols,
        rowHeight: ROW_HEIGHT,
        viewportWidth: TABLE_WIDTH,
        viewportHeight: TABLE_HEIGHT,
        targetCanvas: offscreen,
      },
      [offscreen], // Transferable — canvas control moves to worker
    );

    return () => {
      worker.terminate();
      workerRef.current = null;
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = 0;
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
    };
  }, [rowCount, colCount, onMetricsReady]);

  // Scroll handler — throttled to one worker message per animation frame.
  // Without throttling, fast scrolling floods the worker with 100+ messages/sec,
  // each triggering synchronous slice renders that overwhelm the worker at 100K+ rows.
  // Single-rAF throttling coalesces all scroll events within one frame into a single
  // worker update — this handles both smooth scrolling and keyboard jumps (CTRL+END).
  const handleScroll = useCallback(() => {
    // FPS tracking runs on every scroll event (unthrottled) for accuracy
    fpsTracker.current.start();
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(() => {
      const fps = fpsTracker.current.stop();
      if (fps > 0) metricsRef.current.scrollFps.push(fps);
    }, 200);

    const container = scrollContainerRef.current;
    if (!container) return;

    // Cancel any pending rAF — we always want the latest position
    if (rafIdRef.current) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = 0;
    }

    // Throttle to one worker message per animation frame.
    // requestAnimationFrame naturally coalesces rapid scroll events (including
    // CTRL+END animated jumps) — only the final scrollTop within each ~16ms
    // frame is sent to the worker.
    rafIdRef.current = requestAnimationFrame(() => {
      rafIdRef.current = 0;
      const c = scrollContainerRef.current;
      if (!c) return;
      workerRef.current?.postMessage({
        type: 'scroll',
        scrollTop: c.scrollTop,
        scrollLeft: c.scrollLeft,
        maxScrollTop,
      });
      drawHeader();
    });
  }, [drawHeader, maxScrollTop]);

  // Header click for sorting
  const handleHeaderClick = useCallback(
    (e: React.MouseEvent<HTMLCanvasElement>) => {
      const rect = headerCanvasRef.current?.getBoundingClientRect();
      const container = scrollContainerRef.current;
      if (!rect || !container) return;

      const clickX = e.clientX - rect.left + container.scrollLeft;
      let x = 0;
      for (const col of columns) {
        if (clickX >= x && clickX < x + col.width) {
          const newDir =
            sortKey === col.key && sortDir === 'asc' ? 'desc' : 'asc';
          setSortKey(col.key);
          setSortDir(newDir);
          // Sort latency is measured inside the worker and reported back
          // via the 'data-updated' message — no need to time dispatch here
          workerRef.current?.postMessage({
            type: 'sort',
            key: col.key,
            direction: newDir,
          });
          break;
        }
        x += col.width;
      }
    },
    [columns, sortKey, sortDir],
  );

  const handleFilter = useCallback((value: string) => {
    setFilter(value);
    // Filter latency is measured inside the worker and reported back
    workerRef.current?.postMessage({ type: 'filter', query: value });
  }, []);

  useEffect(() => {
    if (ready) drawHeader();
  }, [ready, drawHeader]);

  return (
    <div style={{ padding: 16 }}>
      <h2>Approach 2: Canvas Blitting (Web Worker)</h2>
      <p style={{ color: '#666', marginBottom: 12 }}>
        {totalRows.toLocaleString()} rows × {columns.length} columns
        {!ready && ' — Loading...'}
        {effectiveRowHeight < ROW_HEIGHT && (
          <span style={{ color: '#c00', marginLeft: 8 }}>
            ⚠ Height compressed to {effectiveRowHeight}px/row (pixel limit)
          </span>
        )}
      </p>
      <input
        type="text"
        placeholder="Filter any column..."
        value={filter}
        onChange={(e) => handleFilter(e.target.value)}
        style={{
          width: '100%',
          padding: '8px 12px',
          marginBottom: 12,
          fontSize: 14,
          border: '1px solid #ddd',
          borderRadius: 4,
        }}
      />

      <canvas
        ref={headerCanvasRef}
        width={TABLE_WIDTH}
        height={HEADER_HEIGHT}
        onClick={handleHeaderClick}
        style={{
          display: 'block',
          cursor: 'pointer',
          border: '1px solid #ddd',
          borderBottom: 'none',
        }}
      />

      {/* Wrapper — canvas behind, scroll container on top for visible scrollbar */}
      <div style={{ position: 'relative', width: TABLE_WIDTH, height: TABLE_HEIGHT, border: '1px solid #ddd' }}>
        {/* Canvas layer — sits behind the scroll container.
            The canvas is appended here imperatively by the useEffect. */}
        <div
          ref={canvasOverlayRef}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: TABLE_WIDTH,
            height: TABLE_HEIGHT,
            pointerEvents: 'none',
          }}
        />
        {/* Scroll container — on top so native scrollbar is visible and interactive.
            Background is transparent so the canvas shows through. */}
        <div
          ref={scrollContainerRef}
          onScroll={handleScroll}
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: '100%',
            height: '100%',
            overflow: 'auto',
          }}
        >
          {/* Spacer — clamped to MAX_SAFE_PIXELS so scrollbar works at any scale */}
          <div
            style={{
              width: totalWidth,
              height: totalHeight,
            }}
          />
        </div>
      </div>
    </div>
  );
}
