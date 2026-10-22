// One way to say "this is loading" without moving anything: the old content stays on screen, and only when
// the wait is longer than a blink an overlay badge appears in the corner of its container (position: absolute,
// so the layout never changes) together with a visually hidden live region for screen readers.
import { useEffect, useState } from "react";

/** Delay before a loading indicator is shown. */
export const LOADING_DELAY_MS = 400;

/** `active` turned into a flag that is true only once `active` has lasted `ms` (cleared on end and unmount). */
export function useDelayedFlag(active: boolean, ms: number = LOADING_DELAY_MS): boolean {
  const [flag, setFlag] = useState(false);
  useEffect(() => {
    if (!active) {
      setFlag(false);
      return;
    }
    const id = setTimeout(() => setFlag(true), ms);
    return () => clearTimeout(id);
  }, [active, ms]);
  return active && flag;
}

/**
 * Put it inside a container with `position: relative`. It always renders the same live region (empty until the
 * delay has passed, so nothing is announced for a fast load) and, after the delay, a badge that does not take part
 * in the layout.
 */
export function LoadingBadge({ active, label, ms = LOADING_DELAY_MS }: { active: boolean; label: string; ms?: number }) {
  const delayed = useDelayedFlag(active, ms);
  return (
    <>
      <span className="visually-hidden" aria-live="polite">
        {delayed ? label : ""}
      </span>
      {delayed && (
        <span className="loading-badge" aria-hidden="true">
          {label}
        </span>
      )}
    </>
  );
}
