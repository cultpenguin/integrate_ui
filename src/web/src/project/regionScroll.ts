// Bringing the region data panel into view (docs/design/data-browser.md "Finding the region data (2026-11-10)"):
// smooth unless the user asked for reduced motion; after a draw only when the panel's top is not already visible.

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

/** `"auto"` (instant) when `prefers-reduced-motion: reduce` matches, else `"smooth"`. */
export function scrollBehavior(): ScrollBehavior {
  const reduce = typeof globalThis.matchMedia === "function" && globalThis.matchMedia(REDUCED_MOTION).matches;
  return reduce ? "auto" : "smooth";
}

/** Whether the element's top edge lies inside the window's viewport. */
export function topInViewport(el: Element): boolean {
  const top = el.getBoundingClientRect().top;
  const height = globalThis.innerHeight || document.documentElement.clientHeight;
  return top >= 0 && top < height;
}

/** Scroll `el` into view (no-op where the browser lacks `scrollIntoView`, as jsdom). */
export function scrollToElement(el: Element, block: ScrollLogicalPosition): void {
  if (typeof el.scrollIntoView !== "function") return;
  el.scrollIntoView({ block, behavior: scrollBehavior() });
}

/** After a draw: the smallest scroll that shows the panel, none when its top is already in view. Focus is not moved. */
export function revealPanel(el: Element): boolean {
  if (topInViewport(el)) return false;
  scrollToElement(el, "nearest");
  return true;
}

/** The jump button: the panel's top to the top of the view, then keyboard focus to its title (the skip-link pattern). */
export function jumpToPanel(frame: Element, title: HTMLElement | null): void {
  scrollToElement(frame, "start");
  title?.focus({ preventScroll: true });
}
