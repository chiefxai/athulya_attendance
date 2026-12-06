/** Scroll only in response to explicit mobile pagination controls. Automatic
 * query refreshes, filter changes and desktop pagination must not move the page.
 * Wait for the next animation frame so the newly selected rows are committed.
 */
export function scrollAfterMobilePagination(isMobile: boolean) {
  if (!isMobile) return;
  window.requestAnimationFrame(() => window.scrollTo({ top: 0, left: 0, behavior: "auto" }));
}
