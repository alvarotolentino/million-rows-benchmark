// Measures React render + commit duration into BenchmarkMetrics.
// Uses useLayoutEffect + performance.now() instead of React.Profiler
// because <Profiler> callbacks are no-ops in production builds.
import { useRef, useLayoutEffect, type ReactNode } from 'react';
import type { BenchmarkMetrics } from './metrics';

interface PerformanceTrackerProps {
  id: string;
  metrics: BenchmarkMetrics;
  children: ReactNode;
}

export function PerformanceTracker({
  id: _id,
  metrics,
  children,
}: PerformanceTrackerProps) {
  const renderStartRef = useRef(0);

  // Runs during the render phase (component function body) — capture start time
  renderStartRef.current = performance.now();

  // Runs synchronously after DOM mutations (commit phase) on every render
  useLayoutEffect(() => {
    const duration = performance.now() - renderStartRef.current;
    // Only record meaningful renders (> 0.05 ms filters out no-op re-renders)
    if (duration > 0.05 && duration < 10_000) {
      metrics.reactRenderMs.push(duration);
    }
  });

  return <>{children}</>;
}
