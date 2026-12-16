/* Registers PiScope's root-scoped service worker once the page has loaded.
 * A no-op on browsers without service workers or on insecure origins. */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}
