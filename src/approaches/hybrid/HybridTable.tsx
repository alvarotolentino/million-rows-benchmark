// Approach 3: DOM + In-Memory DB — TanStack Virtual + SylvieJS in-memory DB
// Key fix: Lazy indexing — indices are built on-demand per column at first sort,
// NOT on all columns at insert time. This drops init from ~55s to <2s for 1M rows.
import { useRef, useMemo, useCallback, useState, useEffect } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import Sylvie from 'sylviejs';
import {
  generateData,
  generateColumns,
  type RowData,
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

export function IndexedTable({ rowCount, colCount, onMetricsReady }: Props) {
  // SylvieJS requires row-oriented objects (Record<string, string | number>[]).
  // At high row × column counts, this creates too many heap-allocated properties
  // and crashes the browser. Guard against configurations that exceed ~4GB heap.
  // Rough heuristic: each cell ≈ 80 bytes (key ref + value + object overhead).
  const estimatedGB = (rowCount * colCount * 80) / (1024 ** 3);
  const tooLarge = estimatedGB > 3.5;

  const parentRef = useRef<HTMLDivElement>(null);
  const metricsRef = useRef(createMetricsStore());
  const fpsTracker = useRef(new ScrollFpsTracker());
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const dbRef = useRef<Sylvie | null>(null);
  const collectionRef = useRef<any>(null);
  // Track which columns already have a binary index built
  const indexedColumns = useRef<Set<string>>(new Set());

  const [columns] = useState<ColumnDef[]>(() => generateColumns(colCount));
  const [data, setData] = useState<RowData[]>([]);
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [filter, setFilter] = useState('');
  const [dbReady, setDbReady] = useState(false);

  // Compute a safe row height to avoid exceeding browser pixel limits
  const effectiveRowHeight = useMemo(() => {
    const totalNative = rowCount * ROW_HEIGHT;
    if (totalNative <= MAX_SAFE_PIXELS) return ROW_HEIGHT;
    return Math.max(1, Math.floor(MAX_SAFE_PIXELS / rowCount));
  }, [rowCount]);

  // Initialize SylvieJS database and load data — NO indices at insert time
  useEffect(() => {
    if (tooLarge) return;          // skip — would exceed browser heap limit
    markRenderStart('indexed');

    const db = new Sylvie('benchmark.db');
    dbRef.current = db;

    // Create collection WITHOUT indices — insert is O(n), not O(n × cols × log n)
    const collection = db.addCollection('rows');
    collectionRef.current = collection;
    indexedColumns.current.clear();

    // Generate and insert data
    const generated = generateData(rowCount, columns);
    collection.insert(generated);

    setData(generated);
    setDbReady(true);

    return () => {
      db.close(() => {});
      dbRef.current = null;
      collectionRef.current = null;
      indexedColumns.current.clear();
    };
  }, [rowCount, columns, tooLarge]);

  // Once DB is ready and data is rendered, capture metrics
  useEffect(() => {
    if (!dbReady || data.length === 0) return;
    requestAnimationFrame(() => {
      metricsRef.current.initialRenderMs = markRenderEnd('indexed');
      metricsRef.current.heapMemoryMB = captureHeapMemory();
      onMetricsReady?.(metricsRef.current);
    });
  }, [dbReady, data.length, onMetricsReady]);

  // Sort/filter using SylvieJS — lazy index build on first sort per column
  const queryData = useCallback(
    (sortK: string | null, sortD: 'asc' | 'desc', filterQ: string) => {
      const collection = collectionRef.current;
      if (!collection) return;

      // Build binary index lazily — only for the column being sorted
      if (sortK && !indexedColumns.current.has(sortK)) {
        console.log(`[SylvieJS] Building index for "${sortK}"...`);
        collection.ensureIndex(sortK);
        indexedColumns.current.add(sortK);
        console.log(`[SylvieJS] Index for "${sortK}" ready.`);
      }

      let chain = collection.chain();

      // Filter
      if (filterQ) {
        const lower = filterQ.toLowerCase();
        chain = chain.where((row: RowData) =>
          Object.values(row).some((v) =>
            String(v).toLowerCase().includes(lower)
          )
        );
      }

      // Sort
      if (sortK) {
        chain = chain.simplesort(sortK as keyof RowData, { desc: sortD === 'desc' });
      }

      const result = chain.data();
      setData(result);
    },
    []
  );

  const handleSort = useCallback(
    (key: string) => {
      const newDir = sortKey === key && sortDir === 'asc' ? 'desc' : 'asc';
      const newKey = key;

      const { ms } = measureLatency(`sort-${key}`, () => {
        setSortKey(newKey);
        setSortDir(newDir);
        queryData(newKey, newDir, filter);
      });
      metricsRef.current.sortLatencyMs.push(ms);
    },
    [sortKey, sortDir, filter, queryData]
  );

  const handleFilter = useCallback(
    (value: string) => {
      const { ms } = measureLatency('filter', () => {
        setFilter(value);
        queryData(sortKey, sortDir, value);
      });
      metricsRef.current.sortLatencyMs.push(ms);
    },
    [sortKey, sortDir, queryData]
  );

  // Row virtualizer
  const rowVirtualizer = useVirtualizer({
    count: data.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => effectiveRowHeight,
    overscan: OVERSCAN_ROWS,
  });

  // Column virtualizer
  const columnVirtualizer = useVirtualizer({
    horizontal: true,
    count: columns.length,
    getScrollElement: () => parentRef.current,
    estimateSize: (index) => columns[index].width,
    overscan: OVERSCAN_COLS,
  });

  // Track scroll FPS
  const handleScroll = useCallback(() => {
    fpsTracker.current.start();
    if (scrollTimerRef.current) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(() => {
      const fps = fpsTracker.current.stop();
      if (fps > 0) metricsRef.current.scrollFps.push(fps);
    }, 200);
  }, []);

  if (tooLarge) {
    return (
      <div style={{ padding: 32, maxWidth: 720 }}>
        <h2>Approach 3: DOM + In-Memory DB (TanStack Virtual + SylvieJS)</h2>
        <div
          style={{
            padding: '24px 32px',
            background: '#fff3cd',
            border: '1px solid #ffc107',
            borderRadius: 8,
            marginTop: 16,
            lineHeight: 1.6,
          }}
        >
          <strong style={{ fontSize: 16 }}>⚠ Configuration Skipped</strong>
          <p style={{ margin: '12px 0 0' }}>
            <strong>{rowCount.toLocaleString()}</strong> rows ×{' '}
            <strong>{colCount}</strong> columns would allocate ~
            <strong>{estimatedGB.toFixed(1)} GB</strong> of row-oriented objects
            — exceeding Chrome's ~4 GB per-tab heap limit.
          </p>
          <p style={{ margin: '12px 0 0' }}>
            SylvieJS requires full <code>Record&lt;string, value&gt;</code>{' '}
            objects per row, so columnar storage is not an option here.
            Use the <strong>Canvas</strong> or <strong>DOM Virtualized</strong>{' '}
            approaches for this workload — both use columnar arrays and handle it
            comfortably.
          </p>
        </div>
      </div>
    );
  }

  return (
    <PerformanceTracker id="indexed-table" metrics={metricsRef.current}>
      <div style={{ padding: 16 }}>
        <h2>Approach 3: DOM + In-Memory DB (TanStack Virtual + SylvieJS)</h2>
        <p style={{ color: '#666', marginBottom: 12 }}>
          {data.length.toLocaleString()} rows × {columns.length} columns
          {!dbReady && ' — Initializing database...'}
          {effectiveRowHeight < ROW_HEIGHT && (
            <span style={{ color: '#c00', marginLeft: 8 }}>
              ⚠ Height compressed to {effectiveRowHeight}px/row (pixel limit)
            </span>
          )}
        </p>
        <input
          type="text"
          placeholder="Filter any column (powered by SylvieJS)..."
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

        {/* Scroll container — dual-axis virtualization */}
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
          {/* Sticky header */}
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
                  {sortKey === col.key ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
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
            {rowVirtualizer.getVirtualItems().map((virtualRow) => {
              const row = data[virtualRow.index];
              if (!row) return null;
              return columnVirtualizer
                .getVirtualItems()
                .map((virtualCol) => {
                  const col = columns[virtualCol.index];
                  const value = row[col.key];
                  return (
                    <div
                      key={`${virtualRow.key}-${virtualCol.key}`}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: virtualCol.size,
                        height: effectiveRowHeight,
                        transform: `translateX(${virtualCol.start}px) translateY(${virtualRow.start + HEADER_HEIGHT}px)`,
                        padding:
                          effectiveRowHeight >= 20
                            ? '8px 12px'
                            : '0 12px',
                        fontSize: effectiveRowHeight >= 15 ? 13 : 10,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        borderRight: '1px solid #eee',
                        borderBottom: '1px solid #eee',
                        boxSizing: 'border-box',
                        background:
                          virtualRow.index % 2 === 0 ? '#fff' : '#fafafa',
                        lineHeight: `${effectiveRowHeight}px`,
                      }}
                    >
                      {col.key === 'salary'
                        ? `$${Number(value).toLocaleString()}`
                        : String(value ?? '')}
                    </div>
                  );
                });
            })}
          </div>
        </div>
      </div>
    </PerformanceTracker>
  );
}
