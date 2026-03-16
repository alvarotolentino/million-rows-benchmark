# React Million Rows Benchmark

A benchmark application comparing three approaches to rendering massive datasets (10K to 2M+ rows × up to 50 columns) in React — **without pagination**.

> Companion repo for the blog post: *Rendering 1 Million Rows in React Without Pagination*

## Approaches

| # | Approach | How it works |
|---|---|---|
| 1 | **DOM Virtualization** | TanStack Virtual — dual-axis (rows + columns) virtualization with **columnar storage** (`Float64Array` / `string[]`). Only DOM nodes inside the visible viewport are rendered. Handles 2M×50 at ~1 GB. |
| 2 | **Canvas Blitting** | Web Worker holds data in **columnar arrays**, sorts via `Uint32Array` index, and renders directly to `OffscreenCanvas`. Main thread blits on scroll — zero DOM nodes for data. |
| 3 | **DOM + In-Memory DB** | TanStack Virtual for rendering + [SylvieJS](https://github.com/nicholasgasior/sylviejs) (LokiJS fork) as an in-memory database for sub-second sort/filter on millions of rows. Uses row-oriented storage (required by SylvieJS). Includes a **memory guard** that gracefully skips configurations exceeding ~3.5 GB. |

## Key Architecture Decisions

### Columnar Storage (DOM + Canvas)

At 2M rows × 50 columns, row-oriented objects (`Record<string, value>[]`) would allocate ~7.5 GB of heap — crashing Chrome. Both the Canvas worker and DOM Virtualized approach use **columnar storage** instead:

- **Numeric columns** → `Float64Array` (8 bytes per value, no GC pressure)
- **String columns** → `string[]` (interned by V8)
- **Sort/filter** → `Uint32Array` index of row indices, sorted in place — data stays untouched

This cuts memory by 4–6× compared to row-oriented objects for the same dataset.

### Scroll Height Compression (DOM + DOM + In-Memory DB)

At 35px per row, 2M rows need 70M pixels of scroll height. Chrome caps CSS height at ~33.5M pixels. Both DOM and DOM + In-Memory DB approaches automatically compress row heights when this limit is hit, then use a scroll-ratio mapping to render rows at full visual height inside a `position: sticky` container.

### DOM + In-Memory DB Memory Guard

SylvieJS requires full `Record<string, value>` objects per row — columnar storage is not an option. The DOM + In-Memory DB approach estimates heap usage (`rowCount × colCount × 80 bytes`) before generating data. If the estimate exceeds 3.5 GB, it skips data generation and shows a warning instead of crashing the browser.

## Benchmark Results

All benchmarks run on Chrome, same machine. Heap memory for Canvas shows main-thread + worker breakdown.

### 1M rows × 50 columns

| Metric | DOM Virtualized | Canvas | DOM + In-Memory DB |
|---|---|---|---|
| **Initial Render** | 1,282 ms | 1,380 ms | 4,446 ms |
| **Avg Scroll FPS** | 79.2 | 141.0 | 93.9 |
| **Min Scroll FPS** | 68.8 | 138.1 | 56.8 |
| **Heap Memory** | 524 MB | 587 MB (main: 4, worker: 584) | 2,233 MB |
| **Avg Sort Latency** | 282 ms | 140 ms | 151 ms |
| **Avg React Render** | 7.79 ms | N/A | 6.10 ms |

### 2M rows × 6 columns

| Metric | DOM Virtualized | Canvas | DOM + In-Memory DB |
|---|---|---|---|
| **Initial Render** | 717 ms | 560 ms | 2,406 ms |
| **Avg Scroll FPS** | 110.1 | 142.2 | 117.0 |
| **Min Scroll FPS** | 101.1 | 141.3 | 104.4 |
| **Heap Memory** | 373 MB | 498 MB (main: 3, worker: 496) | 632 MB |
| **Avg Sort Latency** | 542 ms | 725 ms | 229 ms |
| **Avg React Render** | 4.42 ms | N/A | 4.60 ms |

### 2M rows × 20 columns

| Metric | DOM Virtualized | Canvas | DOM + In-Memory DB |
|---|---|---|---|
| **Initial Render** | 1,226 ms | 1,144 ms | 5,948 ms |
| **Avg Scroll FPS** | 117.1 | 142.8 | 81.7 |
| **Min Scroll FPS** | 111.7 | 138.8 | 30.1 |
| **Heap Memory** | 587 MB | 713 MB (main: 3, worker: 710) | 2,626 MB |
| **Avg Sort Latency** | 633 ms | 404 ms | 368 ms |
| **Avg React Render** | 2.38 ms | N/A | 9.55 ms |

### 2M rows × 50 columns

| Metric | DOM Virtualized | Canvas | DOM + In-Memory DB |
|---|---|---|---|
| **Initial Render** | 2,671 ms | 2,723 ms | ⚠ Skipped |
| **Avg Scroll FPS** | 118.5 | 143.3 | — |
| **Min Scroll FPS** | 102.0 | 138.4 | — |
| **Heap Memory** | 1,045 MB | 1,171 MB (main: 4, worker: 1,167) | — |
| **Avg Sort Latency** | 496 ms | 738 ms | — |
| **Avg React Render** | 4.11 ms | N/A | — |

> **DOM + In-Memory DB at 2M×50**: SylvieJS row objects would require ~7.5 GB of heap — exceeding Chrome's ~4 GB per-tab limit. The memory guard shows a warning instead of crashing the browser.

### Key Observations

1. **Canvas delivers the highest scroll FPS** across every configuration (138–143 FPS), because it bypasses React's reconciliation entirely.
2. **DOM Virtualized has the lowest memory** at scale thanks to columnar `Float64Array` storage — beating Canvas which also uses columnar arrays but runs in a separate worker heap.
3. **DOM + In-Memory DB's sort is the fastest at lower column counts** (229 ms at 2M×6 vs Canvas 725 ms) because SylvieJS builds binary indices lazily — once indexed, lookups are O(log n).
4. **Canvas index-sort trades memory for speed** — sorting a `Uint32Array` of 2M indices by column value is slower than SylvieJS's binary index but uses zero extra memory beyond the index itself.
5. **DOM + In-Memory DB memory scales linearly with cells** — 2,626 MB at 2M×20 (40M cells) vs 632 MB at 2M×6 (12M cells). Row-oriented storage carries ~80 bytes of overhead per cell.
6. **Canvas sort latency increases with row count, not column count** — 140 ms at 1M×50 vs 738 ms at 2M×50. The `Uint32Array` index sort is row-count-bound.
7. **DOM scroll FPS improves at 2M rows** (102–119 FPS vs 69–79 at 1M×50) — height compression reduces the total DOM scroll range, resulting in fewer layout recalculations.
8. **DOM + In-Memory DB at 2M×20 drops to 30 FPS minimum** — SylvieJS result arrays (full row objects) cause GC pauses that the other approaches avoid with columnar or off-main-thread storage.

## Metrics Collected

| Metric | How it's measured |
|---|---|
| **Initial Render Time** | `performance.mark()` / `performance.measure()` from component mount to first paint |
| **Scroll FPS** | `requestAnimationFrame` delta loop during continuous scroll |
| **JS Heap Memory** | `performance.memory.usedJSHeapSize` (Chrome only). Canvas reports main + worker separately. |
| **Sort/Filter Latency** | `performance.now()` wrapping the operation |
| **React Render Duration** | React `<Profiler>` `actualDuration` (N/A for Canvas — no React reconciliation) |

## Quick Start

```bash
# Clone the repo
git clone https://github.com/alvarotolentino/million-rows-benchmark.git
cd million-rows-benchmark

# Install dependencies
npm install

# Start the dev server
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) in Chrome (recommended for heap memory metrics).

## Usage

1. Select an **approach** from the dropdown
2. Choose your **row count** (10K, 100K, 1M, 2M) and **column count** (6, 20, 50)
3. Click **Start Benchmark**
4. Scroll the table, sort columns, and type in the filter box — metrics update live
5. Click **Print to Console** to dump a formatted metrics summary to DevTools
6. Click **Reset** to try a different configuration

## Project Structure

```
src/
├── App.tsx                              # Main app — lazy-loads approaches
├── main.tsx                             # React entry point
├── approaches/
│   ├── virtualized/
│   │   └── VirtualizedTable.tsx         # Approach 1: DOM virtualization + columnar data
│   ├── canvas/
│   │   ├── CanvasTable.tsx              # Approach 2: Canvas blitting component
│   │   └── canvas.worker.ts            # Web Worker — columnar storage + index sort
│   ├── hybrid/
│   │   └── HybridTable.tsx              # Experimental: hybrid DOM + Canvas approach
│   └── indexed/
│       └── IndexedTable.tsx              # Approach 3: DOM + SylvieJS + memory guard
├── benchmark/
│   └── BenchmarkDashboard.tsx           # Config panel + metrics display
└── utils/
    ├── generateData.ts                  # Row-oriented + columnar data generators
    ├── metrics.ts                       # Full metrics infrastructure
    └── PerformanceTracker.tsx           # React Profiler wrapper
```

## Tech Stack

- **React 19** + TypeScript
- **Vite 6** (dev server + bundler + ES module workers)
- **@tanstack/react-virtual v3** — row + column virtualization
- **SylvieJS** — in-memory database with lazy binary indices
- **Canvas API** + `OffscreenCanvas` + `transferControlToOffscreen()` + Web Workers
- **Columnar storage** — `Float64Array` for numerics, `string[]` for text, `Uint32Array` index for sort/filter

## Browser Notes

- **Chrome** is recommended — `performance.memory` API is Chrome-only, so heap memory metrics won't appear in Firefox/Safari.
- **2M rows**: At 35px/row, 2M rows would need 70M pixels of scroll height. Chrome caps CSS height at ~33.5M pixels. Both DOM Virtualized and DOM + In-Memory DB approaches include automatic height compression with scroll-ratio mapping as a workaround.
- **DOM + In-Memory DB at 2M×50**: The memory guard prevents allocation of ~7.5 GB of row objects that would crash the tab. A warning UI is shown instead.

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start Vite dev server |
| `npm run build` | Production build |
| `npm run preview` | Preview production build locally |

## License

MIT
