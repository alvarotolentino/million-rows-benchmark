// Approach 1: DOM Virtualization with TanStack Virtual (rows + columns)
// Uses COLUMNAR storage: Float64Array for numeric columns, string[] for text.
// At 2M × 50 cols, this uses ~1.5GB vs ~6-8GB for row-oriented objects.
import { useRef, useMemo, useCallback, useState, useEffect } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  generateColumnarData,
  generateColumns,
  type ColumnarData,
  type ColumnDef,
} from '../../utils/generateData';
import {
  createMetricsStore,
  markRenderStart,
  markRenderEnd,
  ScrollFpsTracker,
  captureHeapMemory,
  measureLatency,
  type BenchmarkMetrics,
} from '../../utils/metrics';
import { PerformanceTracker } from '../../utils/PerformanceTracker';

interface Props {
  rowCount: number;
  colCount: number;
  onMetricsReady?: (metrics: BenchmarkMetrics) => void;
}

const ROW_HEIGHT = 35;
const HEADER_HEIGHT = 40;
const TABLE_HEIGHT = 600;
const TABLE_WIDTH = 1200;
const OVERSCAN_ROWS = 15;
const OVERSCAN_COLS = 5;
const MAX_SAFE_PIXELS = 33_554_432;

export function VirtualizedTable({ rowCount, colCount, onMetricsReady }: Props) {
  const parentRef = useRef<HTMLDivElement>(null);
  const metricsRef = useRef(createMetricsStore());
  const fpsTracker = useRef(new ScrollFpsTracker());
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const scrollTopRef = useRef(0);
  const [columns] = useState<ColumnDef[]>(() => generateColumns(colCount));

  // Columnar data: column arrays are immutable after generation.
  // Sort/filter only rearrange the INDEX ARRAY, never touch the column data.
  const [colData, setColData] = useState<ColumnarData | null>(null);
  const [displayIndices, setDisplayIndices] = useState<Uint32Array>(new Uint32Array(0));

  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [filter, setFilter] = useState('');

  // Generate columnar data on mount
  useEffect(() => {
    markRenderStart('virtualized');
    const generated = generateColumnarData(rowCount, columns);
    setColData(generated);
    // Identity index: [0, 1, 2, ..., N-1]
    const indices = new Uint32Array(generated.length);
    for (let i = 0; i < generated.length; i++) indices[i] = i;
    setDisplayIndices(indices);
  }, [rowCount, columns]);

  // Mark render end after data is set and painted
  useEffect(() => {
    if (displayIndices.length === 0) return;
    requestAnimationFrame(() => {
      metricsRef.current.initialRenderMs = markRenderEnd('virtualized');
      metricsRef.current.heapMemoryMB = captureHeapMemory();
      onMetricsReady?.(metricsRef.current);
    });
  }, [displayIndices.length, onMetricsReady]);

  // Apply filter + sort on INDEX ARRAY — never copies column data
  const applyFilterAndSort = useCallback(
    (
      data: ColumnarData,
      cols: ColumnDef[],
      sk: string | null,
      sd: 'asc' | 'desc',
      f: string,
    ): Uint32Array => {
      let indices: Uint32Array | number[];

      // Filter: scan all rows, check all columns for match
      if (f) {
        const lower = f.toLowerCase();
        const matches: number[] = [];
        for (let i = 0; i < data.length; i++) {
          let found = false;
          for (const col of cols) {
            const arr = data.columns.get(col.key);
            if (!arr) continue;
            if (String(arr[i]).toLowerCase().includes(lower)) {
              found = true;
              break;
            }
          }
          if (found) matches.push(i);
        }
        indices = matches;
      } else {
        // No filter: full identity index
        indices = new Uint32Array(data.length);
        for (let i = 0; i < data.length; i++) (indices as Uint32Array)[i] = i;
      }

      // Sort: sort the index array by comparing column values
      if (sk) {
        const colArr = data.columns.get(sk);
        if (colArr) {
          // Convert to Uint32Array for the sort if it's a plain array
          const sortable = indices instanceof Uint32Array
            ? new Uint32Array(indices) // copy so we don't mutate the identity
            : new Uint32Array(indices);
          sortable.sort((a, b) => {
            const aVal = colArr[a];
            const bVal = colArr[b];
            if (aVal < bVal) return sd === 'asc' ? -1 : 1;
            if (aVal > bVal) return sd === 'asc' ? 1 : -1;
            return 0;
          });
          return sortable;
        }
      }

      return indices instanceof Uint32Array ? indices : new Uint32Array(indices);
    },
    [],
  );

  const handleSort = useCallback(
    (key: string) => {
      if (!colData) return;
      const newDir = sortKey === key && sortDir === 'asc' ? 'desc' : 'asc';
      const { result, ms } = measureLatency(`sort-${key}`, () => {
        return applyFilterAndSort(colData, columns, key, newDir, filter);
      });
      setSortKey(key);
      setSortDir(newDir);
      setDisplayIndices(result);
      metricsRef.current.sortLatencyMs.push(ms);
    },
    [colData, columns, sortKey, sortDir, filter, applyFilterAndSort],
  );

  const handleFilter = useCallback(
    (value: string) => {
      if (!colData) return;
      const { result, ms } = measureLatency('filter', () => {
        return applyFilterAndSort(colData, columns, sortKey, sortDir, value);
      });
      setFilter(value);
      setDisplayIndices(result);
      metricsRef.current.sortLatencyMs.push(ms);
    },
    [colData, columns, sortKey, sortDir, applyFilterAndSort],
  );

  // Helper to read a cell value from columnar storage
  const getCell = useCallback(
    (physicalRow: number, colKey: string): string | number => {
      if (!colData) return '';
      const col = colData.columns.get(colKey);
      if (!col) return '';
      return col[physicalRow];
    },
    [colData],
  );

  // Pixel-limit compression: if total height exceeds browser max, shrink row height
  const effectiveRowHeight = useMemo(() => {
    const totalPx = displayIndices.length * ROW_HEIGHT;
    if (totalPx > MAX_SAFE_PIXELS) {
      return Math.max(1, Math.floor(MAX_SAFE_PIXELS / displayIndices.length));
    }
    return ROW_HEIGHT;
  }, [displayIndices.length]);

  const pixelLimitActive = effectiveRowHeight < ROW_HEIGHT;

  // Row virtualizer (vertical)
  const rowVirtualizer = useVirtualizer({
    count: displayIndices.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => effectiveRowHeight,
    overscan: OVERSCAN_ROWS,
  });

  // Column virtualizer (horizontal)
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => columns[index].width,
    overscan: OVERSCAN_COLS,
  });

  // Track scroll FPS + scroll position for real-height mapping
  const handleScroll = useCallback(() => {
    scrollTopRef.current = parentRef.current?.scrollTop ?? 0;
    fpsTracker.current.start();
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(() => {
      const fps = fpsTracker.current.stop();
      if (fps > 0) metricsRef.current.scrollFps.push(fps);
    }, 200);
  }, []);

  // When pixel compression is active, compute real content-space Y offset.
  // This lets us render cells at full ROW_HEIGHT while the scrollbar uses
  // compressed heights to stay under Chrome's ~33.5M pixel limit.
  // Same mapping technique as the Canvas worker's draw() function.
  const maxCompressedScrollTop = useMemo(
    () => Math.max(1, displayIndices.length * effectiveRowHeight - TABLE_HEIGHT),
    [displayIndices.length, effectiveRowHeight],
  );
  const maxRealContentY = useMemo(
    () => Math.max(0, displayIndices.length * ROW_HEIGHT - TABLE_HEIGHT),
    [displayIndices.length],
  );

  // Read scroll position during render (TanStack Virtual triggers re-renders
  // on scroll, and our handleScroll updates scrollTopRef before that re-render)
  const currentScrollTop = scrollTopRef.current;
  const scrollRatio = maxCompressedScrollTop > 0
    ? Math.min(currentScrollTop / maxCompressedScrollTop, 1)
    : 0;
  const realContentY = scrollRatio * maxRealContentY;
  const bodyHeight = TABLE_HEIGHT - HEADER_HEIGHT;

  return (
    <PerformanceTracker id="virtualized-table" metrics={metricsRef.current}>
      <div style={{ padding: 16 }}>
        <h2>Approach 1: DOM Virtualization (TanStack Virtual)</h2>
        <p style={{ color: '#666', marginBottom: 12 }}>
          {displayIndices.length.toLocaleString()} rows × {columns.length} columns
          {pixelLimitActive && (
            <span style={{ color: '#c0392b', marginLeft: 8 }}>
              ⚠ Pixel-limit compression active (effective row height: {effectiveRowHeight}px)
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

        {/* Scroll container — virtualizes BOTH axes */}
        <div
          ref={parentRef}
          onScroll={handleScroll}
          style={{
            height: TABLE_HEIGHT,
            width: TABLE_WIDTH,
            overflow: 'auto',
            border: '1px solid #ddd',
            position: 'relative',
          }}
        >
          {/* Fixed header row */}
          <div
            style={{
              position: 'sticky',
              top: 0,
              zIndex: 1,
              height: HEADER_HEIGHT,
              width: columnVirtualizer.getTotalSize(),
              background: '#f5f5f5',
              borderBottom: '2px solid #333',
            }}
          >
            {columnVirtualizer.getVirtualItems().map((virtualCol) => {
              const col = columns[virtualCol.index];
              return (
                <div
                  key={col.key}
                  onClick={() => handleSort(col.key)}
                  style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    width: virtualCol.size,
                    height: HEADER_HEIGHT,
                    transform: `translateX(${virtualCol.start}px)`,
                    padding: '8px 12px',
                    fontWeight: 600,
                    fontSize: 13,
                    cursor: 'pointer',
                    userSelect: 'none',
                    borderRight: '1px solid #ddd',
                    boxSizing: 'border-box',
                    display: 'flex',
                    alignItems: 'center',
                  }}
                >
                  {col.label}
                  {sortKey === col.key
                    ? sortDir === 'asc'
                      ? ' ↑'
                      : ' ↓'
                    : ''}
                </div>
              );
            })}
          </div>

          {/* Virtualized grid body */}
          <div
            style={{
              height: rowVirtualizer.getTotalSize(),
              width: columnVirtualizer.getTotalSize(),
              position: 'relative',
            }}
          >
            {pixelLimitActive ? (
              // When pixel compression is active, the virtualizer uses compressed
              // row heights (e.g. 16px) to keep scroll range under Chrome's pixel
              // limit. But rendering cells at 16px makes text invisible.
              //
              // Solution: a sticky container that stays in the viewport, with cells
              // positioned at full ROW_HEIGHT using Canvas-like scroll mapping.
              // The virtualizer still determines WHICH rows to render — it just
              // returns ~2× more than needed (compressed viewport fits more rows),
              // so we filter to those visible at real height.
              <div
                style={{
                  position: 'sticky',
                  top: HEADER_HEIGHT,
                  height: bodyHeight,
                  width: columnVirtualizer.getTotalSize(),
                  overflow: 'hidden',
                }}
              >
                {rowVirtualizer.getVirtualItems().map((virtualRow) => {
                  // Map this row to its real-height viewport position
                  const realRowY = virtualRow.index * ROW_HEIGHT - realContentY;
                  // Skip rows outside the visible area at real height
                  if (realRowY + ROW_HEIGHT < 0 || realRowY >= bodyHeight) return null;

                  const physicalRow = displayIndices[virtualRow.index];
                  if (physicalRow === undefined) return null;
                  return columnVirtualizer
                    .getVirtualItems()
                    .map((virtualCol) => {
                      const col = columns[virtualCol.index];
                      const value = getCell(physicalRow, col.key);
                      return (
                        <div
                          key={`${virtualRow.key}-${virtualCol.key}`}
                          style={{
                            position: 'absolute',
                            top: 0,
                            left: 0,
                            width: virtualCol.size,
                            height: ROW_HEIGHT,
                            transform: `translateX(${virtualCol.start}px) translateY(${realRowY}px)`,
                            padding: '8px 12px',
                            fontSize: 13,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                            borderRight: '1px solid #eee',
                            borderBottom: '1px solid #eee',
                            boxSizing: 'border-box',
                            background:
                              virtualRow.index % 2 === 0 ? '#fff' : '#fafafa',
                          }}
                        >
                          {col.key === 'salary'
                            ? `$${Number(value).toLocaleString()}`
                            : String(value)}
                        </div>
                      );
                    });
                })}
              </div>
            ) : (
              // Normal rendering — no pixel compression, use TanStack positioning
              rowVirtualizer.getVirtualItems().map((virtualRow) => {
                const physicalRow = displayIndices[virtualRow.index];
                if (physicalRow === undefined) return null;
                return columnVirtualizer
                  .getVirtualItems()
                  .map((virtualCol) => {
                    const col = columns[virtualCol.index];
                    const value = getCell(physicalRow, col.key);
                    return (
                      <div
                        key={`${virtualRow.key}-${virtualCol.key}`}
                        style={{
                          position: 'absolute',
                          top: 0,
                          left: 0,
                          width: virtualCol.size,
                          height: ROW_HEIGHT,
                          transform: `translateX(${virtualCol.start}px) translateY(${virtualRow.start + HEADER_HEIGHT}px)`,
                          padding: '8px 12px',
                          fontSize: 13,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          borderRight: '1px solid #eee',
                          borderBottom: '1px solid #eee',
                          boxSizing: 'border-box',
                          background:
                            virtualRow.index % 2 === 0 ? '#fff' : '#fafafa',
                        }}
                      >
                        {col.key === 'salary'
                          ? `$${Number(value).toLocaleString()}`
                          : String(value)}
                      </div>
                    );
                  });
              })
            )}
          </div>
        </div>
      </div>
    </PerformanceTracker>
  );
}
