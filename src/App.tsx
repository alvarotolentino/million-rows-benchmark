import { useState, useCallback, Suspense, lazy } from 'react';
import { BenchmarkDashboard } from './benchmark/BenchmarkDashboard';
import { type BenchmarkMetrics } from './utils/metrics';

// Lazy-load each approach so we don't parse all three upfront
const VirtualizedTable = lazy(() =>
  import('./approaches/virtualized/VirtualizedTable').then((m) => ({
    default: m.VirtualizedTable,
  }))
);
const CanvasTable = lazy(() =>
  import('./approaches/canvas/CanvasTable').then((m) => ({
    default: m.CanvasTable,
  }))
);
const IndexedTable = lazy(() =>
  import('./approaches/indexed/IndexedTable').then((m) => ({
    default: m.IndexedTable,
  }))
);

type Approach = 'virtualized' | 'canvas' | 'indexed';

interface BenchmarkConfig {
  approach: Approach;
  rowCount: number;
  colCount: number;
}

export default function App() {
  const [config, setConfig] = useState<BenchmarkConfig | null>(null);
  const [metrics, setMetrics] = useState<BenchmarkMetrics | null>(null);
  const [runKey, setRunKey] = useState(0);

  const handleStart = useCallback((cfg: BenchmarkConfig) => {
    setMetrics(null);
    setConfig(cfg);
    setRunKey((k) => k + 1); // Force remount of the table component
  }, []);

  const handleReset = useCallback(() => {
    setConfig(null);
    setMetrics(null);
  }, []);

  const handleMetrics = useCallback((m: BenchmarkMetrics) => {
    setMetrics(m);
  }, []);

  return (
    <div style={{ minHeight: '100vh', background: '#fff' }}>
      <BenchmarkDashboard
        onStart={handleStart}
        onReset={handleReset}
        metrics={metrics}
        isRunning={config !== null && metrics === null}
      />

      {config && (
        <div style={{ borderTop: '1px solid #e0e0e0' }}>
          <Suspense
            fallback={
              <div style={{ padding: 40, textAlign: 'center', color: '#666' }}>
                Loading {config.approach} approach...
              </div>
            }
          >
            {config.approach === 'virtualized' && (
              <VirtualizedTable
                key={runKey}
                rowCount={config.rowCount}
                colCount={config.colCount}
                onMetricsReady={handleMetrics}
              />
            )}
            {config.approach === 'canvas' && (
              <CanvasTable
                key={runKey}
                rowCount={config.rowCount}
                colCount={config.colCount}
                onMetricsReady={handleMetrics}
              />
            )}
            {config.approach === 'indexed' && (
              <IndexedTable
                key={runKey}
                rowCount={config.rowCount}
                colCount={config.colCount}
                onMetricsReady={handleMetrics}
              />
            )}
          </Suspense>
        </div>
      )}
    </div>
  );
}
