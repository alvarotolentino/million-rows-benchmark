// Performance metrics collection and reporting

export interface BenchmarkMetrics {
  initialRenderMs: number | null;
  scrollFps: number[];
  heapMemoryMB: number | null;
  workerHeapMemoryMB: number | null; // for canvas approach (worker-side estimate)
  sortLatencyMs: number[];
  reactRenderMs: number[];
}

export function createMetricsStore(): BenchmarkMetrics {
  return {
    initialRenderMs: null,
    scrollFps: [],
    heapMemoryMB: null,
    workerHeapMemoryMB: null,
    sortLatencyMs: [],
    reactRenderMs: [],
  };
}

export function resetMetrics(metrics: BenchmarkMetrics) {
  metrics.initialRenderMs = null;
  metrics.scrollFps = [];
  metrics.heapMemoryMB = null;
  metrics.workerHeapMemoryMB = null;
  metrics.sortLatencyMs = [];
  metrics.reactRenderMs = [];
}

// --- Initial Render Time ---
export function markRenderStart(label: string) {
  performance.mark(`${label}-start`);
}

export function markRenderEnd(label: string): number {
  performance.mark(`${label}-end`);
  const measure = performance.measure(label, `${label}-start`, `${label}-end`);
  console.log(`[Initial Render] ${label}: ${measure.duration.toFixed(1)}ms`);
  return measure.duration;
}

// --- Scroll FPS Tracker ---
// Uses frame-count / elapsed-time for the average (not arithmetic mean of
// instantaneous 1000/delta, which inflates FPS due to short-delta outliers).
// Also tracks per-frame deltas for accurate min-FPS reporting.
export class ScrollFpsTracker {
  private frameCount = 0;
  private startTime = 0;
  private deltas: number[] = [];
  private lastTime = 0;
  private rafId = 0;
  private running = false;

  start() {
    if (this.running) return;
    this.running = true;
    this.startTime = performance.now();
    this.lastTime = this.startTime;
    this.frameCount = 0;
    this.deltas = [];
    this.tick();
  }

  private tick = () => {
    const now = performance.now();
    const delta = now - this.lastTime;
    if (delta > 0) {
      this.deltas.push(delta);
      this.frameCount++;
    }
    this.lastTime = now;
    if (this.running) {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  stop(): number {
    this.running = false;
    cancelAnimationFrame(this.rafId);
    if (this.frameCount < 2) return 0;

    // Average FPS = total frames / total elapsed seconds
    const totalTime = performance.now() - this.startTime;
    const avg = (this.frameCount / totalTime) * 1000;

    // Min FPS = 1000 / maxDelta (skip first frame which is often skewed)
    const samples = this.deltas.length > 2 ? this.deltas.slice(1) : this.deltas;
    const maxDelta = Math.max(...samples);
    const minFps = maxDelta > 0 ? 1000 / maxDelta : 0;
    const minDelta = Math.min(...samples);
    const maxFps = minDelta > 0 ? 1000 / minDelta : 0;

    console.log(
      `[Scroll FPS] avg=${avg.toFixed(1)} min=${minFps.toFixed(1)} max=${maxFps.toFixed(1)} frames=${this.frameCount} elapsed=${totalTime.toFixed(0)}ms`
    );

    this.frameCount = 0;
    this.deltas = [];
    return avg;
  }
}

// --- JS Heap Memory ---
export function captureHeapMemory(): number | null {
  const mem = (performance as any).memory;
  if (!mem) {
    console.warn('[Memory] performance.memory not available (Chrome-only)');
    return null;
  }
  const mb = mem.usedJSHeapSize / (1024 * 1024);
  console.log(`[Memory] JS Heap: ${mb.toFixed(1)}MB`);
  return mb;
}

// --- Sort/Filter Latency ---
export function measureLatency<T>(
  label: string,
  fn: () => T
): { result: T; ms: number } {
  const start = performance.now();
  const result = fn();
  const ms = performance.now() - start;
  console.log(`[Latency] ${label}: ${ms.toFixed(1)}ms`);
  return { result, ms };
}

// --- Summary ---
export interface MetricsSummary {
  initialRenderMs: string;
  avgScrollFps: string;
  minScrollFps: string;
  heapMemoryMB: string;
  workerHeapMemoryMB: string;
  avgSortLatencyMs: string;
  avgReactRenderMs: string;
  totalSortSamples: number;
  totalFpsSamples: number;
}

export function getMetricsSummary(metrics: BenchmarkMetrics): MetricsSummary {
  const avgFps =
    metrics.scrollFps.length > 0
      ? metrics.scrollFps.reduce((a, b) => a + b, 0) / metrics.scrollFps.length
      : null;
  const minFps =
    metrics.scrollFps.length > 0
      ? Math.min(...metrics.scrollFps)
      : null;
  const avgRender =
    metrics.reactRenderMs.length > 0
      ? metrics.reactRenderMs.reduce((a, b) => a + b, 0) /
        metrics.reactRenderMs.length
      : null;
  const avgSort =
    metrics.sortLatencyMs.length > 0
      ? metrics.sortLatencyMs.reduce((a, b) => a + b, 0) /
        metrics.sortLatencyMs.length
      : null;

  // For canvas approach, show combined memory (main + worker)
  let memoryDisplay: string;
  if (metrics.workerHeapMemoryMB != null && metrics.heapMemoryMB != null) {
    const total = metrics.heapMemoryMB + metrics.workerHeapMemoryMB;
    memoryDisplay = `${total.toFixed(1)} (main: ${metrics.heapMemoryMB.toFixed(1)}, worker: ${metrics.workerHeapMemoryMB.toFixed(1)})`;
  } else {
    memoryDisplay = metrics.heapMemoryMB?.toFixed(1) ?? 'N/A';
  }

  return {
    initialRenderMs: metrics.initialRenderMs?.toFixed(2) ?? 'N/A',
    avgScrollFps: avgFps?.toFixed(1) ?? 'N/A',
    minScrollFps: minFps?.toFixed(1) ?? 'N/A',
    heapMemoryMB: memoryDisplay,
    workerHeapMemoryMB: metrics.workerHeapMemoryMB?.toFixed(1) ?? 'N/A',
    avgSortLatencyMs: avgSort?.toFixed(1) ?? 'N/A',
    avgReactRenderMs: avgRender?.toFixed(2) ?? 'N/A',
    totalSortSamples: metrics.sortLatencyMs.length,
    totalFpsSamples: metrics.scrollFps.length,
  };
}

export function printMetricsSummary(metrics: BenchmarkMetrics) {
  const summary = getMetricsSummary(metrics);
  console.table(summary);
}
