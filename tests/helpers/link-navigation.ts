/**
 * Clicking a real `<a href>` in a jsdom test.
 *
 * jsdom answers the click by starting a navigation to the link's document,
 * which it does not implement, and reports that on the console from a timer
 * that can fire after the test that clicked has ended. Cancelling the click
 * on `document`, in the bubble phase, stops that attempt and nothing else:
 * React's listeners live on the render root, so every handler under test has
 * had the event by the time it reaches this one.
 */

function cancelIfInsideLink(event: MouseEvent): void {
  if (event.target instanceof Element && event.target.closest("a[href]")) {
    event.preventDefault();
  }
}

/**
 * Cancel the navigation of every click inside a link until the returned
 * teardown runs. Shaped for `beforeEach(cancelLinkNavigation)`, which runs the
 * teardown after each test.
 */
export function cancelLinkNavigation(): () => void {
  document.addEventListener("click", cancelIfInsideLink);
  return () => document.removeEventListener("click", cancelIfInsideLink);
}
