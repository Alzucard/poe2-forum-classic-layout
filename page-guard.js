// Runs in the forum page's own JS world (manifest: "world": "MAIN"), before the site's scripts.
//
// Bug it works around: the forum's native "load more" crashes on page 2 of a category
// ("TypeError: Cannot read properties of undefined (reading 'id')") and replaces the whole view
// with an error. Scrolling to the bottom of the extension's topic list triggers it too, because
// the site's scroll handler is still running behind our list.
//
// While the extension's list is on screen (html.poe2x-on) the extension loads every post itself,
// so the site's own page-2 request is not needed: leave it pending instead of letting it crash.
// The extension's own requests run in its isolated world and are not affected.
(() => {
  const realFetch = window.fetch;
  const PAGE_TWO = /\/internal-api\/community\/posts\?[^#]*\boffset=(?!0(?:&|$))\d+/;

  window.fetch = function (input, ...rest) {
    const url = String((input && input.url) || input);
    if (document.documentElement.classList.contains('poe2x-on') && PAGE_TWO.test(url)) {
      return new Promise(() => {}); // never settles
    }
    return realFetch.call(this, input, ...rest);
  };
})();
