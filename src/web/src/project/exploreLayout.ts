// Which arrangement the Explore views are in (docs/design/explore-profile.md): the breakpoints live in app.css only
// (container queries); this reads the grid the CSS resolved instead of repeating them in script.
import { useEffect, useState } from "react";

/** Number of tracks in a computed `grid-template-columns` ("538px 754px 538px" -> 3); 0 for "none" or empty. */
export function gridTrackCount(template: string): number {
  const t = template.trim();
  if (t === "" || t === "none") return 0;
  // Resolved values are plain lengths; a repeat() or minmax() (an unresolved value) counts as one track each.
  let depth = 0;
  let count = 0;
  let inToken = false;
  for (const ch of t) {
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    if (depth === 0 && /\s/.test(ch)) {
      inToken = false;
    } else if (!inToken) {
      inToken = true;
      count++;
    }
  }
  return count;
}

/** True while `el`'s grid shows three columns (map | section | sounding side by side); false before it is measured. */
export function useThreeColumns(el: HTMLElement | null): boolean {
  const [three, setThree] = useState(false);
  useEffect(() => {
    if (el === null) {
      setThree(false);
      return;
    }
    const measure = (): void => setThree(gridTrackCount(globalThis.getComputedStyle(el).gridTemplateColumns) === 3);
    measure();
    // A container query flips when the width changes, and so does the element's size: re-read on every resize.
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    observer?.observe(el);
    return () => observer?.disconnect();
  }, [el]);
  return three;
}
