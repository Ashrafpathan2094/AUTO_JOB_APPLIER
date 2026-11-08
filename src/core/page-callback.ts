/**
 * Makes a callback that defines named functions safe to run in a page. tsx compiles with esbuild's keepNames, which turns
 * `const textOf = (el) => ...` inside a callback into `const textOf = __name((el) => ..., "textOf")`, and a page has no
 * `__name`, so the callback throws there (`ReferenceError`), and readers that catch errors come back empty. The copy this
 * returns declares its own `__name` around the callback, so the helper exists only in the code the page runs, never as a
 * global a page could find. A callback with no named functions inside needs none of this.
 *
 * Pass the result to `page.evaluate` (or `locator.evaluate`) in place of the callback; it takes the same arguments. With
 * `page.evaluate` the callback's argument takes its type from the value passed; with `locator.evaluate` the element and
 * the argument need types written out, or they stay `unknown`.
 * The only text put into the new function is the callback's own source, which is code from this project, never data from
 * a page or a setting; the arguments still travel separately, through Playwright. Node never calls the result: Playwright
 * sends its source to the page, as it does with any callback.
 */
export function withNameHelper<A extends unknown[], R>(callback: (...args: A) => R): (...args: A) => R {
  return new Function('...args', `const __name = (f) => f;\nreturn (${callback.toString()})(...args);`) as (...args: A) => R;
}
