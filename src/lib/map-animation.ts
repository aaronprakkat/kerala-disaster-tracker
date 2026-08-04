import { useEffect, useRef } from "react";

/**
 * Runs `callback` on every animation frame while `enabled`, paused
 * automatically when the tab is backgrounded (and resyncing the elapsed-time
 * origin on resume, so the animation doesn't jump forward by however long
 * the tab was hidden). Callers gate `enabled` on whatever layer toggle
 * controls visibility — no point animating a layer nobody has turned on.
 *
 * `throttleMs`, if given, skips calling `callback` unless at least that much
 * time has passed since the last call — still ticks every rAF frame
 * internally (so the tab-visibility pause logic stays exact), just doesn't
 * do the (measured, real) expensive part that often. Added after directly
 * measuring frame timing with the full dataset animated: a multi-second sine
 * pulse doesn't need 60 evaluations a second to read as smooth, and cutting
 * the call rate materially matters at 830+ features (see paint-update
 * comments where this is used).
 */
export function useAnimationLoop(
  callback: (elapsedMs: number) => void,
  enabled: boolean,
  throttleMs = 0
): void {
  const callbackRef = useRef(callback);
  // Keep the ref current without mutating it during render (unsafe under
  // concurrent rendering) — updated in an effect that runs after every
  // render instead, same "latest ref" pattern, React-19-safe.
  useEffect(() => {
    callbackRef.current = callback;
  });

  useEffect(() => {
    if (!enabled) return;

    let rafId: number;
    let start: number | null = null;
    let lastCall = -Infinity;
    let paused = typeof document !== "undefined" && document.hidden;

    function tick(now: number) {
      if (!paused) {
        if (start === null) start = now;
        const elapsed = now - start;
        if (elapsed - lastCall >= throttleMs) {
          lastCall = elapsed;
          callbackRef.current(elapsed);
        }
      }
      rafId = requestAnimationFrame(tick);
    }

    function handleVisibility() {
      paused = document.hidden;
      if (!paused) start = null;
    }

    document.addEventListener("visibilitychange", handleVisibility);
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [enabled, throttleMs]);
}

/** Sine wave between `min` and `max` with the given period — used for the
 * flood-hazard-zone opacity pulse. */
export function pulseValue(elapsedMs: number, periodMs: number, min: number, max: number): number {
  const phase = (elapsedMs % periodMs) / periodMs;
  const wave = (Math.sin(phase * Math.PI * 2 - Math.PI / 2) + 1) / 2; // 0-1, starts at min
  return min + wave * (max - min);
}

/** Linear 0-1 ramp over `durationMs`, for fading a feature in/out around the
 * moment its `active`-type state flips, clamped at both ends. */
export function rampProgress(msSinceChange: number, durationMs: number): number {
  if (msSinceChange <= 0) return 0;
  if (msSinceChange >= durationMs) return 1;
  return msSinceChange / durationMs;
}
