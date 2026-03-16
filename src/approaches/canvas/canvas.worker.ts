// Canvas renderer worker — columnar storage + direct viewport rendering.
//
// Architecture:
// 1. Main thread transfers canvas control via transferControlToOffscreen()
// 2. Worker generates COLUMNAR data internally (zero structured-clone cost)
//    - Numeric columns → Float64Array (8 bytes/value, contiguous, no GC pressure)
//    - String columns → string[]
//    - At 2M rows × 50 cols: ~1.5GB vs ~6-8GB for row-oriented objects
// 3. Sort/filter operate on an INDEX ARRAY — no data copying or rearranging
// 4. On scroll, worker renders ONLY the visible rows (~17) directly onto the canvas
//
// Why columnar instead of row-oriented:
// At 2M rows × 50 columns, row-oriented storage creates 2M JS objects each with
// 50 string-keyed properties. V8 allocates ~3-4KB per object (hidden class, property
// backing store, value boxing) → 6-8GB total, crashing Chrome's ~4GB tab limit.
// Columnar storage uses 50 flat arrays with 2M elements each. Float64Array costs
// exactly 8 bytes/element with zero per-element GC overhead → ~1.5GB total.

interface ColumnDef {
  key: string;
  label: string;
  width: number;
  type: 'string' | 'number';
}

// ──────────── Columnar Data ────────────

/** Column key → typed array (Float64Array for numbers, string[] for text) */
type ColumnMap = Map<string, Float64Array | string[]>;

let allColumns: ColumnMap = new Map();
let allRowCount = 0;

// Active view: an index array mapping virtual row positions to physical row indices.
// After sort/filter, activeIndices[viewRow] → physicalRow in the column arrays.
// When unfiltered+unsorted, activeIndices = [0, 1, 2, ..., N-1].
let activeIndices: Uint32Array = new Uint32Array(0);
let activeRowCount = 0;

let columns: ColumnDef[] = [];
let rowHeight = 35;

let targetCanvas: OffscreenCanvas | null = null;
let targetCtx: OffscreenCanvasRenderingContext2D | null = null;
let viewportWidth = 1200;
let viewportHeight = 600;

function getTotalWidth(): number {
  return columns.reduce((sum, c) => sum + c.width, 0);
}

// ──────────── Data generation (columnar, inside worker) ────────────

const departments = [
  'Engineering', 'Marketing', 'Sales', 'Finance',
  'HR', 'Operations', 'Legal', 'Support',
];

function generateColumnarDataInWorker(rowCount: number, cols: ColumnDef[]): void {
  allColumns = new Map();
  allRowCount = rowCount;

  // Pre-allocate column arrays
  for (const col of cols) {
    allColumns.set(
      col.key,
      col.type === 'number' ? new Float64Array(rowCount) : new Array<string>(rowCount),
    );
  }

  // Fill row by row
  for (let i = 0; i < rowCount; i++) {
    for (const col of cols) {
      const arr = allColumns.get(col.key)!;
      switch (col.key) {
        case 'id':
          (arr as Float64Array)[i] = i + 1;
          break;
        case 'name':
          (arr as string[])[i] = `Employee ${i + 1}`;
          break;
        case 'email':
          (arr as string[])[i] = `emp${i + 1}@company.com`;
          break;
        case 'department':
          (arr as string[])[i] = departments[i % departments.length];
          break;
        case 'salary':
          (arr as Float64Array)[i] = 40000 + Math.floor(Math.random() * 160000);
          break;
        case 'startDate': {
          const y = 2015 + Math.floor(Math.random() * 11);
          const m = Math.floor(Math.random() * 12);
          const d = 1 + Math.floor(Math.random() * 28);
          (arr as string[])[i] = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          break;
        }
        default:
          (arr as Float64Array)[i] = Math.round(Math.random() * 10000) / 100;
      }
    }
  }

  // Identity index: activeIndices[i] = i (no sort/filter applied)
  activeIndices = new Uint32Array(rowCount);
  for (let i = 0; i < rowCount; i++) activeIndices[i] = i;
  activeRowCount = rowCount;
}

// ──────────── Helpers ────────────

function getCell(physicalRow: number, colKey: string): string | number {
  const col = allColumns.get(colKey);
  if (!col) return '';
  return col[physicalRow];
}

function formatValue(key: string, value: string | number): string {
  if (key === 'salary' && typeof value === 'number') {
    return `$${value.toLocaleString()}`;
  }
  return String(value);
}

// ──────────── Drawing (directly onto the transferred visible canvas) ────────────

/**
 * Draw the visible rows directly onto the target canvas.
 *
 * Only ~17 rows are visible at a time. We look up cell values from the columnar
 * arrays via activeIndices, which maps view-order row positions to physical
 * indices in the column arrays. This avoids any data copying during sort/filter.
 */
function draw(scrollTop: number, scrollLeft: number, maxScrollTop: number) {
  if (!targetCtx) return;

  const ctx = targetCtx;
  ctx.clearRect(0, 0, viewportWidth, viewportHeight);
  if (activeRowCount === 0) return;

  // Map compressed scroll position → true content-space Y coordinate
  const contentHeight = activeRowCount * rowHeight;
  const maxContentY = Math.max(0, contentHeight - viewportHeight);
  const ratio =
    maxScrollTop > 0 ? Math.min(scrollTop / maxScrollTop, 1) : 0;
  const contentY = ratio * maxContentY;

  // Which rows are visible in the viewport?
  const firstRow = Math.max(0, Math.floor(contentY / rowHeight));
  const lastRow = Math.min(
    Math.ceil((contentY + viewportHeight) / rowHeight),
    activeRowCount - 1,
  );

  ctx.font = '13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';

  for (let viewRow = firstRow; viewRow <= lastRow; viewRow++) {
    const physicalRow = activeIndices[viewRow];

    // Y position of this row in the viewport
    const rowY = viewRow * rowHeight - contentY;

    // Alternate row striping
    if (viewRow % 2 !== 0) {
      ctx.fillStyle = '#fafafa';
      ctx.fillRect(0, rowY, viewportWidth, rowHeight);
    }

    // Horizontal row border
    ctx.strokeStyle = '#eee';
    ctx.beginPath();
    ctx.moveTo(0, rowY + rowHeight);
    ctx.lineTo(viewportWidth, rowY + rowHeight);
    ctx.stroke();

    // Cell content + vertical borders
    let x = -scrollLeft;
    for (const col of columns) {
      const colRight = x + col.width;
      // Skip off-screen columns (horizontal scroll)
      if (colRight > 0 && x < viewportWidth) {
        const value = getCell(physicalRow, col.key);
        if (value !== undefined && value !== '') {
          ctx.fillStyle = '#333';
          ctx.save();
          ctx.beginPath();
          ctx.rect(Math.max(0, x), rowY, col.width - 1, rowHeight);
          ctx.clip();
          ctx.fillText(
            formatValue(col.key, value),
            Math.max(0, x) + 8,
            rowY + rowHeight / 2,
          );
          ctx.restore();
        }
        // Vertical border
        ctx.strokeStyle = '#eee';
        ctx.beginPath();
        ctx.moveTo(colRight, rowY);
        ctx.lineTo(colRight, rowY + rowHeight);
        ctx.stroke();
      }
      x += col.width;
    }
  }
}

// ──────────── Worker memory estimation ────────────

/**
 * Estimate the worker's JS heap usage for columnar data.
 *
 * Float64Array: 8 bytes/element (contiguous, no per-element overhead)
 * string[]: ~60 bytes/element average (string object + chars)
 * Uint32Array indices: 4 bytes/element
 */
function estimateWorkerHeapMB(): number {
  let bytes = 0;
  for (const col of columns) {
    if (col.type === 'number') {
      bytes += allRowCount * 8; // Float64Array
    } else {
      bytes += allRowCount * 60; // string[] estimate
    }
  }
  // Index array (activeIndices)
  bytes += activeRowCount * 4;
  return bytes / (1024 * 1024);
}

// ──────────── Message handler ────────────

self.onmessage = (e: MessageEvent) => {
  const msg = e.data;

  switch (msg.type) {
    case 'init': {
      columns = msg.columns;
      rowHeight = msg.rowHeight;
      viewportWidth = msg.viewportWidth;
      viewportHeight = msg.viewportHeight;
      targetCanvas = msg.targetCanvas as OffscreenCanvas;
      targetCtx = targetCanvas.getContext('2d');

      // Generate columnar data inside the worker — zero structured-clone cost
      generateColumnarDataInWorker(msg.rowCount, columns);

      // Draw initial frame (top of table)
      draw(0, 0, 0);

      self.postMessage({
        type: 'init-complete',
        rowCount: activeRowCount,
        totalWidth: getTotalWidth(),
        workerHeapMB: estimateWorkerHeapMB(),
      });
      break;
    }

    case 'scroll': {
      draw(msg.scrollTop, msg.scrollLeft, msg.maxScrollTop);
      break;
    }

    case 'sort': {
      const key = msg.key;
      const desc = msg.direction === 'desc';
      const colArr = allColumns.get(key);

      const sortStart = performance.now();

      // Sort the index array by comparing column values — no data copying
      const indices = new Uint32Array(activeIndices);
      if (colArr) {
        // TypedArray.prototype.sort uses a comparison function that operates
        // on the physical row indices, looking up values from the column array.
        indices.sort((a, b) => {
          const aVal = colArr[a];
          const bVal = colArr[b];
          if (aVal < bVal) return desc ? 1 : -1;
          if (aVal > bVal) return desc ? -1 : 1;
          return 0;
        });
      }
      activeIndices = indices;

      const sortMs = performance.now() - sortStart;
      draw(0, 0, 0); // Reset to top after sort

      self.postMessage({
        type: 'data-updated',
        rowCount: activeRowCount,
        totalWidth: getTotalWidth(),
        sortMs,
      });
      break;
    }

    case 'filter': {
      const filterStart = performance.now();
      if (!msg.query) {
        // Reset to full dataset
        activeIndices = new Uint32Array(allRowCount);
        for (let i = 0; i < allRowCount; i++) activeIndices[i] = i;
        activeRowCount = allRowCount;
      } else {
        const lower = msg.query.toLowerCase();

        // Scan all rows, check all columns for a match
        // Build matching indices into a temporary array, then compact
        const matches: number[] = [];
        for (let i = 0; i < allRowCount; i++) {
          let found = false;
          for (const col of columns) {
            const val = getCell(i, col.key);
            if (String(val).toLowerCase().includes(lower)) {
              found = true;
              break;
            }
          }
          if (found) matches.push(i);
        }

        activeIndices = new Uint32Array(matches);
        activeRowCount = matches.length;
      }
      const filterMs = performance.now() - filterStart;
      draw(0, 0, 0); // Reset to top after filter

      self.postMessage({
        type: 'data-updated',
        rowCount: activeRowCount,
        totalWidth: getTotalWidth(),
        sortMs: filterMs,
      });
      break;
    }
  }
};
