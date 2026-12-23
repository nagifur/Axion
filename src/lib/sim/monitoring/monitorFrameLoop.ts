import { diagnosticError, type MonitorDiagnostics } from './monitorDiagnostics.ts';
import type { EventListeners } from './monitorDom.ts';

/** The longest simulated step one frame may take; a slow or resumed tab never jumps further (seconds). */
const MAX_FRAME_SECONDS = 0.1;
/** A gap between frames this long while visible is recorded as a freeze (ms). */
const FRAME_GAP_MS = 2000;
/** No completed frame for this long while visible counts as a stall (ms). */
const STALL_MS = 5000;
/** One frame taking this long to update and render counts as slow (ms). */
const SLOW_FRAME_MS = 1000;
/** How often the stall watchdog checks (ms). */
const WATCHDOG_INTERVAL_MS = 1000;

/** Schedules the feed, samples frame health and stops scheduling on failure or unmount. */
export function bindFrameLoop(
  listeners: EventListeners, diagnostics: MonitorDiagnostics, snapshot: () => Record<string, unknown>,
  notify: (message: string) => void, showFailure: () => void,
) {
  let draw: ((elapsed: number) => void) | null = null;
  let raf = 0;
  let last = performance.now();
  let lastFrameCompleted = last;
  let stalled = false;

  const resetClock = () => {
    last = performance.now();
    lastFrameCompleted = last;
    stalled = false;
  };
  listeners.listen(document, 'visibilitychange', resetClock);
  const watchdog = window.setInterval(() => {
    if (!draw || document.hidden || stalled) return;
    if (performance.now() - lastFrameCompleted > STALL_MS) {
      stalled = true;
      diagnostics.record('frame-stall', 'No completed animation frame for over 5 seconds while visible.');
      diagnostics.checkpoint(snapshot, true);
      notify('The camera frame loop appears stalled. Copy diagnostics to investigate.');
    }
  }, WATCHDOG_INTERVAL_MS);

  function fail(error: unknown) {
    draw = null;
    diagnostics.record('simulation-error', diagnosticError(error));
    diagnostics.checkpoint(snapshot, true);
    notify('Simulation stopped with an error. Copy diagnostics to investigate.');
    console.error('Simulation stopped', error);
    showFailure();
  }

  function frame(now: number) {
    if (!draw) return;
    const started = performance.now();
    try {
      if (!document.hidden && now - last > FRAME_GAP_MS) {
        diagnostics.record('frame-gap', `${Math.round(now - last)}ms between frames; may indicate a freeze or browser suspension.`);
      }
      diagnostics.phase('frame-start');
      diagnostics.checkpoint(snapshot);
      // rAF timestamps can be slightly older than the performance.now() taken at boot.
      const elapsed = Math.min(MAX_FRAME_SECONDS, Math.max(0, (now - last) / 1000));
      last = now;
      draw(elapsed);
      diagnostics.phase('frame-complete');
      lastFrameCompleted = performance.now();
      stalled = false;
      if (lastFrameCompleted - started > SLOW_FRAME_MS) {
        diagnostics.record('slow-frame', `${Math.round(lastFrameCompleted - started)}ms to update and render.`);
        diagnostics.checkpoint(snapshot, true);
      }
      raf = requestAnimationFrame(frame);
    } catch (error) {
      fail(error);
    }
  }

  return {
    start(drawFrame: (elapsed: number) => void) {
      draw = drawFrame;
      resetClock();
      diagnostics.phase('ready');
      diagnostics.checkpoint(snapshot, true);
      raf = requestAnimationFrame(frame);
    },
    fail,
    dispose() {
      draw = null;
      cancelAnimationFrame(raf);
      window.clearInterval(watchdog);
    },
  };
}
