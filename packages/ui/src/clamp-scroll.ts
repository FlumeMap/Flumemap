/**
 * Clamps an element's scrollTop to the valid range `[0, scrollHeight - clientHeight]`.
 * Works around WebKitGTK leaving a stale scrollTop and blank space after flex resizes.
 */
export function clampScrollTop(el: HTMLElement): void {
  const maxScrollTop = Math.max(0, el.scrollHeight - el.clientHeight);
  if (el.scrollTop > maxScrollTop) {
    el.scrollTop = maxScrollTop;
  }
}

/** Clamps scrollTop on all scrollable (`overflow-y-auto`) descendants of `root`. */
export function clampDescendantScrolls(root: HTMLElement): void {
  const containers = root.querySelectorAll<HTMLElement>(".overflow-y-auto");
  for (const el of containers) {
    clampScrollTop(el);
  }
}
