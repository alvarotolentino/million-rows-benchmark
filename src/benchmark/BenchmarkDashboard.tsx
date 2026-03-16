import { useState, useCallback, useEffect } from 'react';
import { type BenchmarkMetrics, getMetricsSummary, printMetricsSummary } from '../utils/metrics';

type Approach = 'virtualized' | 'canvas' | 'indexed';

interface BenchmarkConfig {
  approach: Approach;
  rowCount: number;
  colCount: number;
}

const ROW_OPTIONS = [10_000, 100_000, 1_000_000, 2_000_000];
const COL_OPTIONS = [6, 20, 50];
const APPROACH_OPTIONS: { value: Approach; label: string }[] = [
  { value: 'virtualized', label: 'DOM Virtualization (TanStack Virtual)' },
  { value: 'canvas', label: 'Canvas Blitting (Web Worker)' },
  { value: 'indexed', label: 'DOM + In-Memory DB (TanStack Virtual + SylvieJS)' },
];

interface Props {
  onStart: (config: BenchmarkConfig) => void;
  onReset: () => void;
  metrics: BenchmarkMetrics | null;
  isRunning: boolean;
}

export function BenchmarkDashboard({ onStart, onReset, metrics, isRunning }: Props) {
  const [approach, setApproach] = useState<Approach>('virtualized');
  const [rowCount, setRowCount] = useState(10_000);
  const [colCount, setColCount] = useState(6);
  // Tick counter — incremented every 500ms when metrics exist, forces re-read
  const [, setTick] = useState(0);

  // Poll the mutable metrics object every 500ms so dashboard cards stay live
  useEffect(() => {
    if (!metrics) return;
    const id = setInterval(() => setTick((t) => t + 1), 500);
    return () => clearInterval(id);
  }, [metrics]);

  const handleStart = useCallback(() => {
    onStart({ approach, rowCount, colCount });
  }, [approach, rowCount, colCount, onStart]);

  const handlePrintMetrics = useCallback(() => {
    if (!metrics) return;
    printMetricsSummary(metrics);
  }, [metrics]);

  // Re-compute summary every render (tick forces re-renders)
  const summary = metrics ? getMetricsSummary(metrics) : null;

  return (
    <div style={{ padding: 24, fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif' }}>
      <h1 style={{ marginBottom: 4 }}>React Million Rows Benchmark</h1>
      <p style={{ color: '#666', marginTop: 0, marginBottom: 24 }}>
        Compare rendering approaches for massive datasets across configurable row and column counts.
      </p>

      {/* Config panel */}
      <div
        style={{
          display: 'flex',
          gap: 24,
          marginBottom: 24,
          padding: 20,
          background: '#f9f9f9',
          borderRadius: 8,
          border: '1px solid #e0e0e0',
          flexWrap: 'wrap',
          alignItems: 'flex-end',
        }}
      >
        {/* Approach selector */}
        <div>
          <label style={{ display: 'block', fontWeight: 600, marginBottom: 6, fontSize: 13 }}>
            Approach
          </label>
          <select
            value={approach}
            onChange={(e) => setApproach(e.target.value as Approach)}
            disabled={isRunning}
            style={{ padding: '8px 12px', fontSize: 14, borderRadius: 4, border: '1px solid #ccc', minWidth: 280 }}
          >
            {APPROACH_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        {/* Row count */}
        <div>
          <label style={{ display: 'block', fontWeight: 600, marginBottom: 6, fontSize: 13 }}>
            Row Count
          </label>
          <select
            value={rowCount}
            onChange={(e) => setRowCount(Number(e.target.value))}
            disabled={isRunning}
            style={{ padding: '8px 12px', fontSize: 14, borderRadius: 4, border: '1px solid #ccc', minWidth: 140 }}
          >
            {ROW_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n.toLocaleString()} rows
              </option>
            ))}
          </select>
        </div>

        {/* Column count */}
        <div>
          <label style={{ display: 'block', fontWeight: 600, marginBottom: 6, fontSize: 13 }}>
            Column Count
          </label>
          <select
            value={colCount}
            onChange={(e) => setColCount(Number(e.target.value))}
            disabled={isRunning}
            style={{ padding: '8px 12px', fontSize: 14, borderRadius: 4, border: '1px solid #ccc', minWidth: 120 }}
          >
            {COL_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n} columns
              </option>
            ))}
          </select>
        </div>

        {/* Buttons */}
        <div style={{ display: 'flex', gap: 8 }}>
          <button
            onClick={handleStart}
            disabled={isRunning}
            style={{
              padding: '8px 24px',
              fontSize: 14,
              fontWeight: 600,
              borderRadius: 4,
              border: 'none',
              background: isRunning ? '#ccc' : '#0066ff',
              color: '#fff',
              cursor: isRunning ? 'not-allowed' : 'pointer',
            }}
          >
            {isRunning ? 'Running...' : 'Start Benchmark'}
          </button>
          <button
            onClick={onReset}
            style={{
              padding: '8px 16px',
              fontSize: 14,
              borderRadius: 4,
              border: '1px solid #ccc',
              background: '#fff',
              cursor: 'pointer',
            }}
          >
            Reset
          </button>
        </div>
      </div>

      {/* Metrics display */}
      {summary && (
        <div
          style={{
            marginBottom: 24,
            padding: 20,
            background: '#f0f7ff',
            borderRadius: 8,
            border: '1px solid #b8d4f0',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
            <h3 style={{ margin: 0 }}>Performance Metrics</h3>
            <button
              onClick={handlePrintMetrics}
              style={{
                padding: '4px 12px',
                fontSize: 12,
                borderRadius: 4,
                border: '1px solid #999',
                background: '#fff',
                cursor: 'pointer',
              }}
            >
              Print to Console
            </button>
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: 16,
            }}
          >
            <MetricCard
              label="Initial Render"
              value={`${summary.initialRenderMs} ms`}
              description="Time from mount to first paint"
            />
            <MetricCard
              label="Scroll FPS (avg)"
              value={summary.totalFpsSamples > 0 ? `${summary.avgScrollFps} fps` : 'Scroll to measure'}
              description="Average frames per second during scroll"
            />
            <MetricCard
              label="JS Heap Memory"
              value={summary.heapMemoryMB !== 'N/A' ? `${summary.heapMemoryMB} MB` : 'N/A (Chrome only)'}
              description="JavaScript heap usage"
            />
            <MetricCard
              label="Sort/Filter Latency (avg)"
              value={
                summary.totalSortSamples > 0
                  ? `${summary.avgSortLatencyMs} ms`
                  : 'Sort/filter to measure'
              }
              description="Average time for sort/filter operations"
            />
            <MetricCard
              label="React Render (avg)"
              value={
                summary.avgReactRenderMs !== 'N/A'
                  ? `${summary.avgReactRenderMs} ms`
                  : 'N/A'
              }
              description="Average render + commit duration (useLayoutEffect timing)"
            />
          </div>
        </div>
      )}
    </div>
  );
}

function MetricCard({ label, value, description }: { label: string; value: string; description: string }) {
  return (
    <div
      style={{
        background: '#fff',
        padding: 16,
        borderRadius: 6,
        border: '1px solid #ddd',
      }}
    >
      <div style={{ fontSize: 12, color: '#666', marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: '#333' }}>{value}</div>
      <div style={{ fontSize: 11, color: '#999', marginTop: 4 }}>{description}</div>
    </div>
  );
}
