// End-to-end checks against the REAL forum with the unpacked extension loaded.
// Two kinds of failures are expected over time:
//   - "contract" tests fail when the forum changes an endpoint/DOM the extension relies on;
//   - "extension" tests fail when the extension itself is broken.
const path = require('path');
const { test: base, expect, chromium } = require('@playwright/test');

const BASE = 'https://pathofexile2.com';
const EXTENSION_DIR = path.resolve(__dirname, '..');

const test = base.extend({
  // Extensions only load in a persistent context; headless works with the 'chromium' channel.
  context: async ({}, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: process.env.PW_CHANNEL || 'chromium', // e.g. PW_CHANNEL=msedge where Playwright's Chromium won't start
      headless: !process.env.PW_HEADED, // PW_HEADED=1 shows the browser window
      args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`],
    });
    await use(context);
    await context.close();
  },
});

/** Opens a topic-list page and waits for the extension to render rows. */
async function openList(page, route) {
  const logs = [];
  page.on('console', (m) => logs.push(`${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => logs.push(`pageerror: ${e.message}`));
  page.on('requestfinished', async (req) => {
    if (req.url().includes('/internal-api/')) logs.push(`api ${(await req.response())?.status()} ${req.url().replace(BASE, '')}`);
  });
  page.on('requestfailed', (req) => logs.push(`api failed ${req.url().replace(BASE, '')}`));
  await page.goto(BASE + route, { waitUntil: 'domcontentloaded' });
  try {
    await page.locator('#poe2x-root .poe2x-row').first().waitFor({ timeout: 45_000 });
  } catch (err) { // say why: forum not rendered, extension not mounted, or no rows
    const state = await page.evaluate(() => ({
      url: location.href,
      forumList: !!document.querySelector('.poe2-community .home'),
      root: document.querySelector('#poe2x-root')?.outerHTML.slice(0, 2000) ?? null,
      community: document.querySelector('.poe2-community')?.outerHTML.slice(0, 3000) ?? document.body.innerText.slice(0, 1500),
    }));
    throw new Error([err.message, JSON.stringify(state, null, 1), ...logs.slice(-30)].join('\n'));
  }
}

/** Same-origin JSON fetch from inside the page (normal browser headers and cookies). */
const getJson = (page, url) =>
  page.evaluate(async (u) => {
    const res = await fetch(u, { credentials: 'same-origin' });
    return { status: res.status, json: await res.json().catch(() => null) };
  }, url);

test.describe('forum contract (what the extension depends on)', () => {
  test('posts endpoint keeps its shape', async ({ page }) => {
    await page.goto(BASE + '/community', { waitUntil: 'domcontentloaded' });
    const { status, json } = await getJson(page, '/internal-api/community/posts?limit=5&offset=0&sort=');
    expect(status).toBe(200);
    expect(Array.isArray(json.data)).toBe(true);
    expect(json.data.length).toBeGreaterThan(0);
    expect(typeof json.meta.pagination.total).toBe('number');

    const p = json.data[0];
    expect(typeof p.id).toBe('number');
    expect(typeof p.title).toBe('string');
    expect(typeof p.author.name).toBe('string');
    expect(Number.isNaN(Date.parse(p.createTime))).toBe(false);
    expect(typeof p.commentCount).toBe('number');
    expect(typeof p.voteCount).toBe('number');
    expect(typeof p.pinned).toBe('boolean');
    expect(p.content).toBeTruthy();
    expect(Array.isArray(p.tags)).toBe(true);
    expect(typeof p.tags[0].id).toBe('string');
    expect(typeof p.tags[0].title).toBe('string');
  });

  // Enter in the filter box uses it.
  test('search finds words in titles and texts', async ({ page }) => {
    await page.goto(BASE + '/community', { waitUntil: 'domcontentloaded' });
    const { status, json } = await getJson(page, '/internal-api/community/posts?limit=5&offset=0&q=crash&tags[]=feedback');
    expect(status).toBe(200);
    expect(json.meta.pagination.total).toBeGreaterThan(0);
    for (const p of json.data) {
      expect((p.title + JSON.stringify(p.content)).toLowerCase()).toContain('crash');
      expect(p.tags.map((t) => t.id)).toContain('feedback');
    }
  });

  // Latest activity reads the newest page of each topic's replies.
  test('comments endpoint keeps its shape', async ({ page }) => {
    await page.goto(BASE + '/community', { waitUntil: 'domcontentloaded' });
    const posts = await getJson(page, '/internal-api/community/posts?limit=40&offset=0&sort=new');
    const withComments = [...posts.json.data].sort((a, b) => b.commentCount - a.commentCount).find((p) => p.commentCount > 0);
    test.skip(!withComments, 'no post with comments to check right now');

    const { status, json } = await getJson(page, `/internal-api/community/posts/${withComments.id}/comments?sort=new&offset=0`);
    expect(status).toBe(200);
    expect(Array.isArray(json.data)).toBe(true);
    expect(typeof json.meta.pagination.total).toBe('number'); // tells when there are more pages to read
    const times = json.data.map((c) => Date.parse(c.createTime));
    expect(times).toEqual([...times].sort((a, b) => b - a)); // newest first: page 1 holds the newest comments
    const c = json.data[0];
    expect(Number.isNaN(Date.parse(c.createTime))).toBe(false);
    expect(Array.isArray(c.comments)).toBe(true);
    expect(typeof c.deleted).toBe('boolean');
  });

  test('landing page still has the category cards', async ({ page }) => {
    await page.goto(BASE + '/community', { waitUntil: 'domcontentloaded' });
    const cards = page.locator('.poe2-community .home .category-overview a.category-link');
    await expect(cards.first()).toBeAttached({ timeout: 30_000 });
    await expect(cards.first().locator('.category-link__title')).not.toBeEmpty();
    expect(await cards.first().getAttribute('href')).toMatch(/^\/community\/[\w-]+$/);
  });

  test('thread page still has the expected structure', async ({ page }) => {
    await page.goto(BASE + '/community', { waitUntil: 'domcontentloaded' });
    const { json } = await getJson(page, '/internal-api/community/posts?limit=1&offset=0&sort=');
    await page.goto(`${BASE}/community/post/${json.data[0].id}`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.post .post-header__title')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.post .discussion-post')).toBeVisible();
  });
});

test.describe('extension', () => {
  test('landing page: category index and topic list', async ({ page }) => {
    await openList(page, '/community');
    await expect(page.locator('#poe2x-root .poe2x-cat').first()).toBeVisible();
    await expect(page.locator('#poe2x-root .poe2x-created').first()).toHaveText(/^(.+ ago|just now)$/);
    await expect(page.locator('#poe2x-root .poe2x-newthread')).toHaveAttribute('href', '/community/new-post');
    await expect(page.locator('.feed.home__content')).toBeHidden(); // native feed replaced
  });

  // Regression: the list once loaded the 300 OLDEST topics, so new topics without replies never showed.
  test('landing page includes the newest topic', async ({ page }) => {
    await openList(page, '/community');
    const { json } = await getJson(page, '/internal-api/community/posts?limit=1&offset=0&sort=new');
    await page.locator('.poe2x-tabs button[data-sort="new"]').click();
    await expect(page.locator(`#poe2x-root .poe2x-row[data-id="${json.data[0].id}"]`)).toBeVisible();
  });

  test('landing page: Bug Reports category, filter and bug-report button', async ({ page }) => {
    await openList(page, '/community');
    await expect(page.locator('#poe2x-root .poe2x-newbug')).toHaveAttribute('href', '/community/new-post');
    const bugRow = page.locator('#poe2x-root .poe2x-cat[data-cat="bugs"]');
    await expect(bugRow).toBeVisible();
    await bugRow.click();
    await expect(page.locator('[data-toggle="bugs"]')).toHaveClass(/active/);
    await expect(page.locator('#poe2x-root')).toBeVisible(); // filtering never navigates away
  });

  test('font setting changes the list font and is remembered', async ({ page }) => {
    await openList(page, '/community');
    // Found and read in one step: a row replaced by a redraw in between reads "" (CI).
    const titleFont = () => page.evaluate(() => getComputedStyle(document.querySelector('.poe2x-row .poe2x-title')).fontFamily);
    await page.locator('.poe2x-display summary').click(); // font lives in the Display menu
    await page.locator('.poe2x-font').selectOption('mono');
    expect(await titleFont()).toContain('Consolas');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('#poe2x-root .poe2x-row').first().waitFor({ timeout: 45_000 });
    expect(await titleFont()).toContain('Consolas'); // saved across page loads
    await page.locator('.poe2x-display summary').click(); // font lives in the Display menu
    await page.locator('.poe2x-font').selectOption('default');
    expect(await titleFont()).not.toContain('Consolas');
  });

  test('category page renders its own list', async ({ page }) => {
    await page.goto(BASE + '/community', { waitUntil: 'domcontentloaded' });
    const href = await page.locator('.category-overview a.category-link').first().getAttribute('href');
    await openList(page, href);
    await expect(page.locator('#poe2x-root .poe2x-title-h')).not.toBeEmpty();
  });

  // The forum serves every page under a language prefix too (/de/community, /jp/community, ...).
  test('a language-prefixed forum page gets the list and keeps its language in links', async ({ page }) => {
    await openList(page, '/de/community');
    await expect(page.locator('#poe2x-root .poe2x-row').first()).toHaveAttribute('href', /^\/de\/community\/post\/\d+$/);
    await expect(page.locator('#poe2x-root .poe2x-newthread')).toHaveAttribute('href', '/de/community/new-post');
    await expect(page.locator('#poe2x-root .poe2x-cat[data-cat="all"]')).toHaveAttribute('href', '/de/community');
    const cat = page.locator('#poe2x-root .poe2x-cat:not([data-cat])').first();
    await expect(cat).toHaveAttribute('href', /^\/de\/community\/[\w-]+$/);
    await expect(cat.locator('.poe2x-cat-count')).not.toBeEmpty(); // category id read correctly
    await cat.click();
    await expect(page).toHaveURL(/\/de\/community\/[\w-]+$/);
    await page.locator('#poe2x-root .poe2x-row').first().waitFor({ timeout: 45_000 });
    await expect(page.locator('#poe2x-root .poe2x-title-h')).not.toBeEmpty();
  });

  // Issue 1: each language has a forum of its own. The forum picks it by the request's language, not by the page's
  // address, so a Russian browser got the Russian forum on the English page. (The test browser is set to English.)
  test("a language-prefixed forum page lists that language's topics and categories", async ({ page }) => {
    const languages = new Set();
    page.on('response', (res) => { if (/\/internal-api\/community\/posts/.test(res.url())) languages.add(res.headers()['content-language']); });
    await openList(page, '/community');
    const name = page.locator('#poe2x-root .poe2x-cat[href$="/community/support"] .poe2x-cat-name');
    await expect(name).toHaveText('Support');
    await page.waitForLoadState('networkidle');
    expect([...languages]).toEqual(['en-US']);
    await openList(page, '/community/discussion'); // the browser caches some answers here, whatever their language
    await page.waitForLoadState('networkidle');
    languages.clear();
    await openList(page, '/ru/community/discussion');
    await expect(name).toHaveText('Поддержка');
    await page.waitForLoadState('networkidle');
    expect([...languages]).toEqual(['ru-RU']);
  });

  test('Top tab sorts by votes', async ({ page }) => {
    await openList(page, '/community');
    await page.locator('.poe2x-tabs button[data-sort="top"]').click();
    await expect(page.locator('.poe2x-tabs button[data-sort="top"]')).toHaveClass(/active/);
    const rows = await page.locator('.poe2x-row').evaluateAll((els) =>
      els.map((el) => ({ pinned: el.classList.contains('is-pinned'), votes: parseInt(el.querySelector('.poe2x-votes').textContent, 10) }))
    );
    const votes = rows.filter((r) => !r.pinned).map((r) => r.votes);
    expect(votes).toEqual([...votes].sort((a, b) => b - a));
  });

  // The forum's category page loads its Top list itself; Hot reads that answer from the browser's cache.
  test('Hot on a category page shows the forum\'s own Top list without another request', async ({ page }) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    const reads = []; // answers for the first page of the Top list: 'network' or 'cache'
    cdp.on('Network.responseReceived', ({ response }) => {
      if (/\/posts\?limit=40&offset=0&sort=top&tags\[\]=discussion$/.test(response.url)) reads.push(response.fromDiskCache ? 'cache' : 'network');
    });
    await openList(page, '/community/discussion');
    await page.waitForLoadState('networkidle');
    expect(reads, 'the page\'s own request').toContain('network');
    reads.length = 0;
    await page.locator('.poe2x-tabs button[data-sort="hot"]').click();
    await expect.poll(() => reads).toEqual(['cache']);
  });

  // Regression: the forum's "All" card links to its Top list, not to a category. It was listed as a category with
  // 0 topics, and the page it opens never got the extension's list.
  test('the forum\'s "All" page gets the list, and is not a category', async ({ page }) => {
    const asked = [];
    page.on('request', (req) => { if (/tags\[\]=top$/.test(req.url())) asked.push(req.url()); });
    await openList(page, '/community');
    const all = page.locator('#poe2x-root .poe2x-cat[href="/community/top"]');
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/discussion"] .poe2x-cat-count')).not.toBeEmpty();
    await expect(all).toHaveCount(0);
    // A list remembered by an earlier version still has it.
    await page.evaluate(() => localStorage.setItem('poe2x:cats', JSON.stringify([
      { href: '/community/discussion', title: 'Discussion', description: '' }, { href: '/community/top', title: 'All', description: '' }])));
    await openList(page, '/community/top');
    await expect(page.locator('.poe2x-tabs button[data-sort="hot"]')).toHaveClass(/active/);
    await expect(page.locator('.feed.home__content')).toBeHidden(); // the forum's own feed
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/discussion"]')).toHaveCount(1);
    await expect(all).toHaveCount(0);
    await page.waitForLoadState('networkidle');
    expect(asked).toEqual([]);
  });

  test('filter box narrows the list', async ({ page }) => {
    await openList(page, '/community');
    const first = page.locator('.poe2x-row').first();
    const id = await first.getAttribute('data-id');
    // Trimmed again after cutting, like the filter does: a cut ending in a space ("Can we have ") matches more.
    const q = (await first.locator('.poe2x-title-text').textContent()).trim().slice(0, 12).trim();
    expect(q).not.toBe('');
    await page.locator('.poe2x-search').fill(q);
    await expect(page.locator(`.poe2x-row[data-id="${id}"]`)).toBeVisible();
    // Every row left matches in its title, excerpt or author (what the filter searches).
    const rows = await page.locator('.poe2x-row').evaluateAll((els) => els.map((el) =>
      ['.poe2x-title-text', '.poe2x-excerpt', '.poe2x-author'].map((c) => el.querySelector(c).textContent).join(' ').toLowerCase()));
    expect(rows.filter((t) => !t.includes(q.toLowerCase())), `rows without "${q}"`).toEqual([]);
    await page.locator('.poe2x-search').fill('zzzz-no-such-topic-zzzz');
    await expect(page.locator('.poe2x-row')).toHaveCount(0);
  });

  test('scrolling to the bottom of a long category does not crash the page', async ({ page }) => {
    // The forum's own "load more" throws on page 2 (TypeError ... reading 'id') and replaces the view.
    await openList(page, '/community/discussion');
    for (let i = 0; i < 4; i++) {
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.waitForTimeout(1000);
    }
    await expect(page.locator('.error-section')).toHaveCount(0);
    await expect(page.locator('#poe2x-root .poe2x-row').first()).toBeVisible();
  });

  test('thread page: compact levels and toggle', async ({ page }) => {
    await openList(page, '/community');
    const href = await page.locator('.poe2x-row').first().getAttribute('href');
    await page.goto(BASE + href, { waitUntil: 'domcontentloaded' });
    const html = page.locator('html');
    const tc = /(^|\s)poe2x-tc(\s|$)/;
    const toggle = page.locator('#poe2x-tc-toggle');
    // Compact → extra compact → off → compact.
    await expect(html).toHaveClass(tc, { timeout: 15_000 });
    await expect(html).not.toHaveClass(/poe2x-tc2/);
    await expect(toggle).toHaveText('Compact view: on');
    await toggle.click();
    await expect(html).toHaveClass(tc);
    await expect(html).toHaveClass(/poe2x-tc2/);
    await expect(toggle).toHaveText('Compact view: extra');
    await toggle.click();
    await expect(html).not.toHaveClass(/poe2x-tc/);
    await expect(toggle).toHaveText('Compact view: off');
    await toggle.click();
    await expect(html).toHaveClass(tc);
    await expect(html).not.toHaveClass(/poe2x-tc2/);
    await expect(toggle).toHaveText('Compact view: on');
  });

  test('thread page: extra compact hides avatars and collapses replies', async ({ page }) => {
    await page.goto(BASE + '/community', { waitUntil: 'domcontentloaded' });
    const posts = await getJson(page, '/internal-api/community/posts?limit=40&offset=0&sort=');
    // The busiest thread is the likeliest to have replies to replies.
    const busiest = posts.json.data.reduce((a, b) => (b.commentCount > a.commentCount ? b : a));
    test.skip(busiest.commentCount < 2, 'no thread with replies right now');
    await page.goto(`${BASE}/community/post/${busiest.id}`, { waitUntil: 'domcontentloaded' });
    await page.locator('.comment').first().waitFor({ timeout: 15_000 });
    // A reply with text whose first answer has text too (deleted replies have neither text nor votes).
    const parent = page.locator('.comment:has(> .comment__content):has(> .comment__thread > .comment > .comment__content)').first();
    test.skip(!(await parent.count()), 'no reply to a reply in the busiest thread');
    // Pinned by id: once folded it has no replies left, and the selector above would move on to another one.
    const c = page.locator(`#${await parent.getAttribute('id')}`);

    await page.locator('#poe2x-tc-toggle').click();
    await expect(page.locator('html')).toHaveClass(/poe2x-tc2/);

    await expect(c.locator(':scope > .comment__avatar')).toBeHidden();
    const box = (l) => l.boundingBox();
    const content = await box(c.locator(':scope > .comment__content'));
    // Votes sit in the name line, above the text.
    expect((await box(c.locator(':scope > .comment__actions'))).y).toBeLessThan(content.y);
    // Each level of replies indents, by at most 20px, so long chains keep their width.
    const child = await box(c.locator(':scope > .comment__thread > .comment > .comment__content').first());
    expect(child.x - content.x).toBeGreaterThan(0);
    expect(child.x - content.x).toBeLessThanOrEqual(20);
    // Anything else the forum puts in a reply (its reply form, say) gets a row of its own, so the votes stay put.
    const votesX = (await box(c.locator(':scope > .comment__actions'))).x;
    await c.evaluate((el) => el.append(Object.assign(document.createElement('div'), { className: 'poe2x-probe', style: 'width: 800px; height: 1px' })));
    expect((await box(c.locator(':scope > .comment__actions'))).x).toBe(votesX);
    await c.locator(':scope > .poe2x-probe').evaluate((el) => el.remove());

    // The forum's own collapse: the strip folds the reply into one line, the expander opens it again.
    await c.locator(':scope > .comment__collapser').click();
    await expect(c).toHaveClass(/comment--collapsed/);
    expect((await box(c)).height).toBeLessThanOrEqual(28);
    await c.locator('.comment__expander').click();
    await expect(c).not.toHaveClass(/comment--collapsed/);
  });

  test('new-post page does not get the topic list', async ({ page }) => {
    await page.goto(BASE + '/community/new-post', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await expect(page.locator('#poe2x-root')).toHaveCount(0);
  });

  // Regression: counts once came from the loaded topics only (e.g. 126 instead of 223, News 0 instead of 2).
  test('category index shows each category\'s real topic count', async ({ page }) => {
    // What the forum answered to the extension's count requests, shown if a count is wrong.
    const answers = [];
    const tagOf = (url) => decodeURIComponent(url).match(/tags\[\]=([^&]+)/)?.[1];
    page.on('response', async (res) => {
      if (!/\/posts\?limit=1&/.test(res.url())) return;
      const total = await res.json().then((j) => j.meta?.pagination?.total, () => '?');
      answers.push(`${tagOf(res.url())} ${res.status()} total ${total}`);
    });
    page.on('requestfailed', (req) => { if (/\/posts\?limit=1&/.test(req.url())) answers.push(`${tagOf(req.url())} failed: ${req.failure()?.errorText}`); });
    // How often the extension built its list: more than once means the forum replaced the page under it.
    await page.addInitScript(() => {
      window.poe2xLists = 0;
      new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.id === 'poe2x-root') window.poe2xLists++; })
        .observe(document, { childList: true, subtree: true });
    });
    await openList(page, '/community');
    const rows = page.locator('#poe2x-root .poe2x-cat:not([data-cat])');
    await expect(rows.first()).toBeVisible();
    for (const href of await rows.evaluateAll((els) => els.map((el) => el.getAttribute('href')))) {
      const id = href.split('/')[2];
      // Asked outside the page, so it stays out of the extension's answers above.
      const json = await (await page.request.get(`${BASE}/internal-api/community/posts?limit=1&offset=0&sort=new&tags[]=${id}`)).json();
      const total = json.meta.pagination.total;
      // The extension asked a few seconds earlier, so a topic posted since leaves it one behind.
      try {
        await expect(page.locator(`#poe2x-root .poe2x-cat[href="${href}"] .poe2x-cat-count`))
          .toHaveText(new RegExp(`^(${total}|${total - 1})$`));
      } catch (err) {
        const lists = await page.evaluate(() => window.poe2xLists);
        throw new Error(`${err.message}\ncount answers: ${answers.join(', ')}\nlists built: ${lists}`);
      }
    }
  });
});

// Same extension, but the forum's topic/comment API is replaced with fixed data, so features
// can be checked exactly (the real forum's content changes all the time).
test.describe('extension with a mocked forum API', () => {
  const ago = (min) => new Date(Date.now() - min * 60e3).toISOString();
  const doc = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
  const post = (id, title, tag, { min = 60, comments = 0, votes = 0, author = 'Someone#0001' } = {}) => ({
    id, title, author: { name: author, staff: false }, commentCount: comments, voteCount: votes,
    createTime: ago(min), pinned: false, content: doc(`Body of ${title}`), tags: [{ id: tag, title: tag }],
  });
  const comment = (id, author, min, replies = []) => ({ id, author: { name: author }, createTime: ago(min), deleted: false, comments: replies });

  // Built per test, so "5m ago" stays 5 minutes old however long the earlier tests took.
  function mockData() {
    const POSTS = [
      post(1, 'Long thread with an old reply of mine', 'discussion', { min: 600, comments: 41, votes: 5 }),
      post(2, 'Fresh topic without replies', 'feedback', { min: 5 }),
      post(3, 'Patch thoughts', 'feedback', { min: 300, comments: 2, votes: 9 }),
    ];
    return { POSTS };
  }
  const TOTALS = { discussion: 7, feedback: 12 }; // the "real" category sizes, larger than what is loaded

  // olderTop: topics only the forum's top list returns (older than the newest-topics pages).
  async function mockForum(page, storage = {}, olderTop = []) {
    const { POSTS } = mockData();
    await page.addInitScript((items) => {
      if (sessionStorage.getItem('mock-seeded')) return; // seed once, keep changes across reloads
      sessionStorage.setItem('mock-seeded', '1');
      for (const [k, v] of Object.entries(items)) localStorage.setItem(k, JSON.stringify(v));
    }, storage);
    // The forum's category pages ask for sort=top (since December 2026), exactly like the extension's Top tab.
    // Blank the sort in the page's own requests to tell them apart; the extension fetches from its isolated world.
    await page.addInitScript(() => {
      const realFetch = window.fetch;
      window.fetch = (input, init) => {
        const url = String(input?.url || input);
        if (!/\/internal-api\/community\/posts\?.*\bsort=top\b/.test(url)) return realFetch(input, init);
        const blank = url.replace('sort=top', 'sort=');
        return realFetch(input instanceof Request ? new Request(blank, input) : blank, init);
      };
    });
    await page.route(/\/internal-api\/community\/posts/, (route) => {
      const url = new URL(route.request().url());
      const offset = +(url.searchParams.get('offset') || 0);
      // The forum's own feed (sort blanked above) gets real data: with mocked posts its category page shows
      // "Unsupported template type" instead of a list. The extension's requests use sort=new or sort=top.
      const sort = url.searchParams.get('sort');
      if (sort !== 'new' && sort !== 'top') return route.continue();
      const tag = url.searchParams.get('tags[]');
      const feed = sort === 'top' ? [...POSTS, ...olderTop].sort((a, b) => b.voteCount - a.voteCount) : POSTS;
      const list = tag ? feed.filter((p) => p.tags[0].id === tag) : feed;
      const limit = +(url.searchParams.get('limit') || 40);
      // Like the real forum (since December 2026): at most 40 topics per request.
      if (limit > 40) return route.fulfill({ status: 400, json: { error: { code: 2, message: 'Invalid query' } } });
      const total = tag ? TOTALS[tag] ?? list.length : list.length;
      return route.fulfill({ json: { data: list.slice(offset, offset + limit), meta: { pagination: { total } } } });
    });
  }

  const row = (page, id) => page.locator(`#poe2x-root .poe2x-row[data-id="${id}"]`);

  // Replies are read only when a topic is opened: the list asking for every topic's comments was too many requests.
  test('topic lists ask for no comments', async ({ page }) => {
    await mockForum(page);
    let commentRequests = 0;
    await page.route(/\/comments\?/, (route) => { commentRequests++; return route.fallback(); });
    for (const path of ['/community', '/community/discussion']) {
      await openList(page, path);
      await expect(row(page, 1).locator('.poe2x-replies')).toHaveText('41');
      await page.waitForLoadState('networkidle'); // a reply scan would have started by now
    }
    expect(commentRequests).toBe(0);
  });

  // The forum's topic list has no "last reply" time, so Latest activity reads each loaded topic's newest replies.
  test('Latest activity reads replies only when opened and puts the newest reply first', async ({ page }) => {
    await mockForum(page);
    // Topic 1: its newest reply (2 minutes old) is nested under an old comment. Topic 2 has no replies.
    const COMMENTS = { 1: [comment(100, 'A#0001', 500, [comment(101, 'B#0001', 2)])], 3: [comment(200, 'C#0001', 250)] };
    const asked = [];
    await page.route(/\/posts\/\d+\/comments\?/, (route) => {
      const id = route.request().url().match(/posts\/(\d+)\/comments/)[1];
      asked.push(id);
      const all = COMMENTS[id] || [];
      return route.fulfill({ json: { data: all, meta: { pagination: { total: all.length } } } });
    });
    await openList(page, '/community');
    await page.waitForLoadState('networkidle');
    expect(asked).toEqual([]);

    const ids = () => page.locator('#poe2x-root .poe2x-row').evaluateAll((els) => els.map((el) => el.dataset.id));
    await page.locator('.poe2x-tabs button[data-sort="activity"]').click();
    await expect(row(page, 1).locator('.poe2x-when')).toHaveText('2m ago');
    await expect(row(page, 3).locator('.poe2x-when')).toHaveText('4h ago');
    expect(await ids()).toEqual(['1', '2', '3']); // topic 2: posted 5 minutes ago, no replies
    expect(asked.sort()).toEqual(['1', '3']);

    // Same reply counts after a reload: the answers are reused, nothing is asked again.
    await openList(page, '/community');
    await page.waitForLoadState('networkidle'); // the forum can replace the page once on load, which rebuilds the list
    await page.locator('.poe2x-tabs button[data-sort="activity"]').click();
    await expect(row(page, 1).locator('.poe2x-when')).toHaveText('2m ago');
    expect(await ids()).toEqual(['1', '2', '3']);
    expect(asked.sort()).toEqual(['1', '3']);
  });

  // Regression: on Latest activity the time range went by posting time, hiding older topics with new replies.
  test('the time range on Latest activity counts the last reply', async ({ page }) => {
    await mockForum(page, { 'poe2x:prefs': { range: 'day' } });
    const OLD = post(5, 'Old topic with a fresh reply', 'feedback', { min: 3 * 1440, comments: 1 });
    await page.route(/\/posts\?limit=40&offset=0&sort=new$/, (route) =>
      route.fulfill({ json: { data: [post(2, 'Fresh topic without replies', 'feedback', { min: 5 }), OLD], meta: { pagination: { total: 2 } } } }));
    await page.route(/\/posts\/5\/comments\?/, (route) => route.fulfill({ json: { data: [comment(300, 'D#0001', 5)], meta: { pagination: { total: 1 } } } }));
    await openList(page, '/community');
    await expect(row(page, 5)).toHaveCount(0); // New: posted 3 days ago, outside the past 24h
    await page.locator('.poe2x-tabs button[data-sort="activity"]').click();
    await expect(row(page, 5).locator('.poe2x-when')).toHaveText('5m ago');
  });

  // Regression: only the first page of 30 comments was read, so a new reply to an older comment went unseen.
  test('Latest activity finds a new reply on a later comment page, and asks again after a failed read', async ({ page }) => {
    // Last visit topic 1 had 40 replies, the newest 300 minutes old. Now it has 41: the new one answers a comment on page 2.
    await mockForum(page, { 'poe2x:activity': { 1: { c: 40, t: Date.now() - 300 * 60e3, at: Date.now() } } });
    const PAGE1 = Array.from({ length: 30 }, (_, i) => comment(100 + i, 'A#0001', 400 + i));
    const PAGE2 = [comment(200, 'B#0001', 700, [comment(201, 'C#0001', 2)])];
    let failTopic3 = true; // the first read of topic 3 fails
    await page.route(/\/posts\/\d+\/comments\?/, (route) => {
      const url = new URL(route.request().url());
      const id = url.pathname.match(/posts\/(\d+)\/comments/)[1];
      if (id === '3' && failTopic3) { failTopic3 = false; return route.fulfill({ status: 500, json: {} }); }
      const all = id === '1' ? [...PAGE1, ...PAGE2] : [comment(300, 'D#0001', 250)];
      const offset = +url.searchParams.get('offset');
      return route.fulfill({ json: { data: all.slice(offset, offset + 30), meta: { pagination: { total: all.length } } } });
    });
    await openList(page, '/community');
    const tab = (sort) => page.locator(`.poe2x-tabs button[data-sort="${sort}"]`).click();
    await tab('activity');
    await expect(row(page, 1).locator('.poe2x-when')).toHaveText('2m ago');
    await expect(row(page, 3).locator('.poe2x-when')).toHaveText('?');
    await tab('new');
    await tab('activity');
    await expect(row(page, 3).locator('.poe2x-when')).toHaveText('4h ago');
  });

  // 100 Feedback topics, newest first (Topic 0 is the newest); counts the extension's topic requests.
  async function manyTopics(page, many = Array.from({ length: 100 }, (_, i) => post(1000 + i, `Topic ${i}`, 'feedback', { min: 60 + i, votes: i }))) {
    const asked = [];
    await page.route(/\/posts\?limit=\d+&offset=\d+&sort=(new|top)&tags\[\]=feedback$/, (route) => {
      const q = new URL(route.request().url()).searchParams;
      const key = `${q.get('sort')} ${q.get('offset')}`;
      // Every list build starts with this; the forum can replace the page once on load, which builds the list again.
      if (key === 'new 0') asked.length = 0;
      asked.push(key);
      const list = q.get('sort') === 'top' ? [...many].reverse() : many;
      const offset = +q.get('offset');
      return route.fulfill({ json: { data: list.slice(offset, offset + +q.get('limit')), meta: { pagination: { total: list.length } } } });
    });
    return () => [...asked]; // this list build's requests, repeats included
  }

  // Loading a whole list up front took 9 requests per category; now each page of 40 is asked for when needed.
  test('a category loads 40 topics, and Show more the next 40', async ({ page }) => {
    await mockForum(page);
    const asked = await manyTopics(page);
    await openList(page, '/community/feedback');
    await expect(page.locator('#poe2x-root .poe2x-row')).toHaveCount(40);
    expect(asked()).toEqual(['new 0']);
    const more = page.locator('#poe2x-root .poe2x-more');
    await expect(more).toHaveText('Show more (60 left)');
    await more.click();
    await expect(page.locator('#poe2x-root .poe2x-row')).toHaveCount(80);
    await more.click();
    await expect(page.locator('#poe2x-root .poe2x-row')).toHaveCount(100);
    await expect(more).toBeHidden();
    expect(asked()).toEqual(['new 0', 'new 40', 'new 80']);
  });

  test('Top asks for the most-voted topics only when opened, and Show more pages through them', async ({ page }) => {
    await mockForum(page);
    const asked = await manyTopics(page);
    await openList(page, '/community/feedback');
    await page.locator('.poe2x-tabs button[data-sort="top"]').click();
    await expect(row(page, 1099)).toBeVisible(); // the most-voted topic, not among the newest 40
    await page.locator('#poe2x-root .poe2x-more').click();
    await expect(row(page, 1040)).toBeVisible();
    expect(asked()).toEqual(['new 0', 'top 0', 'top 40']);
  });

  // The forum's Top list mixes age and votes (since December 2026): Hot keeps its order, Top sorts by votes.
  test('Hot keeps the forum\'s order, and Top reuses its topics', async ({ page }) => {
    await mockForum(page);
    let asked = 0;
    const hot = [post(2, 'Fresh', 'feedback', { min: 5 }), post(4, 'Older, more votes', 'feedback', { min: 900, votes: 7 }), post(3, 'Most votes', 'feedback', { min: 300, votes: 9 })];
    await page.route(/\/posts\?limit=40&offset=0&sort=top&tags\[\]=feedback$/, (route) => {
      asked++;
      return route.fulfill({ json: { data: hot, meta: { pagination: { total: 3 } } } });
    });
    await openList(page, '/community/feedback');
    const ids = () => page.locator('#poe2x-root .poe2x-row').evaluateAll((els) => els.map((el) => el.dataset.id));
    await page.locator('.poe2x-tabs button[data-sort="hot"]').click();
    await expect.poll(ids).toEqual(['2', '4', '3']);
    await page.locator('.poe2x-tabs button[data-sort="top"]').click();
    await expect.poll(ids).toEqual(['3', '4', '2']);
    expect(asked).toBe(1);
  });

  test('Top and Most replies remember topics from earlier visits', async ({ page }) => {
    await mockForum(page, {}, [post(4, 'Old favourite', 'feedback', { min: 9000, votes: 491, comments: 300 })]);
    await openList(page, '/community/feedback');
    await page.locator('.poe2x-tabs button[data-sort="top"]').click();
    await expect(row(page, 4)).toBeVisible();
    // Next visit: the forum's Top list no longer has the topic.
    await page.route(/&sort=top&tags/, (route) => route.fulfill({ json: { data: [], meta: { pagination: { total: 2 } } } }));
    await openList(page, '/community/feedback');
    await expect(row(page, 4)).toHaveCount(0); // New lists only what was loaded now
    for (const sort of ['top', 'replies']) {
      await page.locator(`.poe2x-tabs button[data-sort="${sort}"]`).click();
      await expect(page.locator('#poe2x-root .poe2x-row').first()).toHaveAttribute('data-id', '4');
    }
    await openList(page, '/community/discussion'); // another category doesn't show it
    await page.locator('.poe2x-tabs button[data-sort="top"]').click();
    await expect(row(page, 1)).toBeVisible();
    await expect(row(page, 4)).toHaveCount(0);
  });

  test('older topics are read once, on request, and remembered', async ({ page }) => {
    await mockForum(page);
    const asked = await manyTopics(page);
    await page.route(/&sort=top&tags/, (route) => route.fulfill({ json: { data: [], meta: { pagination: { total: 100 } } } }));
    const older = page.locator('#poe2x-root .poe2x-older');
    const top = page.locator('.poe2x-tabs button[data-sort="top"]');
    const first = page.locator('#poe2x-root .poe2x-row').first();
    await openList(page, '/community/feedback');
    await expect(older).toBeHidden();
    await top.click();
    await expect(first).toHaveAttribute('data-id', '1039'); // the most votes among the newest 40
    await expect(older).toHaveText('Read 60 older topics once (2 requests)');
    await older.click();
    await expect(first).toHaveAttribute('data-id', '1099');
    await expect(older).toBeHidden();
    expect(asked()).toEqual(['new 0', 'new 40', 'new 80']);
    await openList(page, '/community/feedback');
    await top.click();
    await expect(first).toHaveAttribute('data-id', '1099');
    await expect(older).toBeHidden();
    expect(asked()).toEqual(['new 0']);
  });

  // Reads all of Feedback's older topics with the button under Top.
  async function readAllOlder(page) {
    await openList(page, '/community/feedback');
    await page.locator('.poe2x-tabs button[data-sort="top"]').click();
    const older = page.locator('#poe2x-root .poe2x-older');
    await older.click();
    await expect(older).toBeHidden();
  }

  // Everything read is saved, not only the topics with the most votes or replies.
  test('the views and the filter cover topics of earlier visits', async ({ page }) => {
    await mockForum(page, { 'poe2x:prefs': { me: 'Me#0001' }, 'poe2x:stars': [1080] });
    const many = Array.from({ length: 100 }, (_, i) => post(1000 + i, `Topic ${i}`, 'feedback', { min: 60 + i }));
    many[70] = post(1070, '[Bug] Old crash', 'feedback', { min: 130, author: 'Me#0001' });
    const asked = await manyTopics(page, many);
    const rows = page.locator('#poe2x-root .poe2x-row');
    await readAllOlder(page);
    await openList(page, '/community/feedback');
    await expect(rows).toHaveCount(40); // New lists only what was loaded now
    const toggle = (name) => page.locator(`#poe2x-root [data-toggle="${name}"]`);
    await expect(toggle('bugs').locator('.poe2x-cat-count')).toHaveText('1');
    await expect(toggle('starred').locator('.poe2x-n')).toHaveText('1');
    for (const [name, id] of [['bugs', 1070], ['mine', 1070], ['starred', 1080]]) {
      await toggle(name).click();
      await expect(rows, name).toHaveCount(1);
      await expect(row(page, id), name).toBeVisible();
      await toggle(name).click();
    }
    await page.locator('.poe2x-search').fill('old cra'); // part of a word: the forum's search can't
    await expect(rows).toHaveCount(1);
    await page.locator('.poe2x-tabs button[data-sort="activity"]').click();
    await expect(row(page, 1070).locator('.poe2x-when')).toHaveCount(0); // its replies aren't read
    expect(asked()).toEqual(['new 0']);
  });

  test('topics posted since the last visit are offered as older topics, without reading the rest again', async ({ page }) => {
    await mockForum(page);
    const many = Array.from({ length: 100 }, (_, i) => post(1000 + i, `Topic ${i}`, 'feedback', { min: 9000 + i }));
    const asked = await manyTopics(page, many);
    await readAllOlder(page);
    many.unshift(...Array.from({ length: 60 }, (_, i) => post(3000 + i, `Newer ${i}`, 'feedback', { min: 60 + i })));
    await openList(page, '/community/feedback');
    await page.locator('.poe2x-tabs button[data-sort="replies"]').click();
    const older = page.locator('#poe2x-root .poe2x-older');
    await expect(older).toHaveText('Read 20 older topics once (1 request)');
    await older.click();
    await expect(older).toBeHidden();
    expect(asked()).toEqual(['new 0', 'new 40']);
  });

  test('many saved topics are not all put on the page', async ({ page }) => {
    await mockForum(page);
    await manyTopics(page, Array.from({ length: 400 }, (_, i) => post(1000 + i, `Topic ${i}`, 'feedback', { min: 60 + i })));
    await readAllOlder(page);
    await openList(page, '/community/feedback');
    await page.locator('.poe2x-search').fill('topic');
    await expect(page.locator('#poe2x-root .poe2x-row')).toHaveCount(240); // 40 loaded, 200 saved
    await expect(page.locator('.poe2x-count')).toHaveText('240 of 400 topics');
  });

  // 1.1.0.0 kept only the best topics, in localStorage, and counted the rest as read.
  test('topics remembered by 1.1.0.0 are kept, and the others can be read again', async ({ page }) => {
    await mockForum(page, {
      'poe2x:topics': { 77: { id: 77, title: 'From 1.1.0.0', excerpt: '', author: 'A#1', created: Date.now() - 1e9, comments: 2, votes: 900, pinned: false, tags: [{ id: 'feedback', title: 'Feedback' }] } },
      'poe2x:older': { feedback: 0 },
    });
    await manyTopics(page);
    for (let visit = 1; visit <= 2; visit++) {
      await openList(page, '/community/feedback');
      await page.locator('.poe2x-tabs button[data-sort="replies"]').click();
      await expect(row(page, 77), `visit ${visit}`).toBeVisible();
      expect(await page.evaluate(() => localStorage.getItem('poe2x:topics'))).toBe(null);
    }
    await expect(page.locator('#poe2x-root .poe2x-older')).toHaveText('Read 60 older topics once (2 requests)');
  });

  // Issue 1: what is stored has to stay apart too. 77 was saved by a version that didn't note the language.
  test("another language's topics, counts and older topics are kept apart", async ({ page }) => {
    await mockForum(page, {
      'poe2x:topics': { 77: { id: 77, title: 'From 1.1.0.0', excerpt: '', author: 'A#1', created: Date.now() - 1e9, comments: 2, votes: 900, pinned: false, tags: [{ id: 'feedback', title: 'Feedback' }] } },
    });
    await manyTopics(page);
    const russian = Array.from({ length: 50 }, (_, i) => ({ ...post(5000 + i, `Тема ${i}`, 'feedback', { min: 60 + i, votes: 1 }), locale: 'ru_RU' }));
    await page.route(/\/internal-api\/community\/posts\?.*sort=(new|top)/, (route) => {
      if (!/^ru/.test(route.request().headers()['accept-language'])) return route.fallback();
      const offset = +new URL(route.request().url()).searchParams.get('offset');
      return route.fulfill({ json: { data: russian.slice(offset, offset + 40), meta: { pagination: { total: russian.length } } } });
    });
    const count = page.locator('#poe2x-root .poe2x-cat.active .poe2x-cat-count');
    const older = page.locator('#poe2x-root .poe2x-older');
    const rows = page.locator('#poe2x-root .poe2x-row');
    await readAllOlder(page);
    await expect(row(page, 77)).toBeVisible(); // the browser is set to English, so that's what it was
    await expect(count).toHaveText('100');

    await openList(page, '/ru/community/feedback');
    await page.locator('.poe2x-tabs button[data-sort="replies"]').click();
    await expect(rows).toHaveCount(40);
    await expect(row(page, 77)).toHaveCount(0);
    await expect(count).toHaveText('50');
    await expect(older).toHaveText('Read 10 older topics once (1 request)');
    await older.click();
    await expect(rows).toHaveCount(50);

    await openList(page, '/community/feedback');
    await page.locator('.poe2x-tabs button[data-sort="replies"]').click();
    await expect(rows).toHaveCount(101); // 100 topics and 77
    await expect(row(page, 5000)).toHaveCount(0);
    await expect(count).toHaveText('100');
    await expect(older).toBeHidden();
  });

  // 1.2.0.0 used the same keys for all languages. What it had read of a category was in the browser's language, and
  // the category names were those of the last landing page, here the Russian one.
  for (const [language, offered] of [['en-US', '10 older topics once (1 request)'], ['ru-RU', '60 older topics once (2 requests)']]) {
    test(`the English forum only takes over what 1.2.0.0 stored about it (${language} browser)`, async ({ page }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Emulation.setUserAgentOverride', { userAgent: await page.evaluate(() => navigator.userAgent), acceptLanguage: language });
      await mockForum(page, {
        'poe2x:older': { feedback: { total: 50, left: [] } }, // all 50 topics there were
        'poe2x:cats': [{ href: '/community/feedback', title: 'Отзывы', description: '' }],
      });
      await manyTopics(page);
      for (let visit = 1; visit <= 2; visit++) {
        await openList(page, '/community/feedback');
        expect(await page.evaluate(() => navigator.languages[0])).toBe(language);
        await page.locator('.poe2x-tabs button[data-sort="replies"]').click();
        await expect(page.locator('#poe2x-root .poe2x-older'), `visit ${visit}`).toHaveText(`Read ${offered}`);
        await expect(page.locator('#poe2x-root .poe2x-cat.active'), `visit ${visit}`).toContainText('Feedback');
      }
    });
  }

  // Regression: Top opened while another page was loading never asked for the most-voted topics.
  test('Top opened while Show more is loading still gets the most-voted topics', async ({ page }) => {
    await mockForum(page);
    const asked = await manyTopics(page);
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route(/offset=40&sort=new&tags\[\]=feedback$/, async (route) => { await held; return route.fallback(); });
    await openList(page, '/community/feedback');
    await page.locator('#poe2x-root .poe2x-more').click();
    await page.locator('.poe2x-tabs button[data-sort="top"]').click();
    release();
    await expect(row(page, 1099)).toBeVisible(); // the most-voted topic, not among the newest 80
    expect(asked()).toEqual(['new 0', 'new 40', 'top 0']);
  });

  // Regression: Top only ranked the newest topics, so older topics with the most votes were missing.
  test('Top includes most-voted topics older than the newest ones', async ({ page }) => {
    await mockForum(page, {}, [post(4, 'Old topic with the most votes', 'feedback', { min: 9000, votes: 491 })]);
    await openList(page, '/community/feedback');
    await page.locator('.poe2x-tabs button[data-sort="top"]').click();
    await expect(page.locator('#poe2x-root .poe2x-row').first()).toHaveAttribute('data-id', '4');
  });

  // Regression: a long title pushed the bookmark and bug buttons out of sight.
  test('a long title still shows the bookmark and bug buttons', async ({ page }) => {
    const long = 'A very long topic title that keeps going '.repeat(8).trim();
    await mockForum(page, {}, [post(4, long, 'feedback', { min: 9000, votes: 1 })]);
    await openList(page, '/community/feedback');
    await page.locator('.poe2x-tabs button[data-sort="top"]').click(); // the topic is only on the Top list
    const r = row(page, 4);
    await r.hover();
    const title = await r.locator('.poe2x-title').boundingBox();
    for (const btn of ['.poe2x-star', '.poe2x-bugbtn']) {
      const box = await r.locator(btn).boundingBox();
      expect(box.x + box.width, btn).toBeLessThanOrEqual(title.x + title.width + 0.5);
    }
    // the title text itself is cut short
    expect(await r.locator('.poe2x-title-text').evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  });

  test('category index uses real totals', async ({ page }) => {
    await mockForum(page);
    await openList(page, '/community');
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/feedback"] .poe2x-cat-count')).toHaveText('12');
  });

  // Regression: one failed total request left the count of loaded topics in place (CI showed 5 instead of 7).
  test('a failed category total is asked for again', async ({ page }) => {
    await mockForum(page);
    let failed = false;
    await page.route(/\/posts\?limit=1&.*tags\[\]=feedback/, (route) => {
      if (failed) return route.fallback();
      failed = true;
      return route.fulfill({ status: 500, body: '' });
    });
    await openList(page, '/community');
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/feedback"] .poe2x-cat-count')).toHaveText('12');
  });

  test('category totals are reused for 10 minutes', async ({ page }) => {
    const asked = [];
    page.on('request', (req) => { if (/\/posts\?limit=1&/.test(req.url())) asked.push(req.url()); });
    // feedback was counted a minute ago, discussion 11 minutes ago.
    await mockForum(page, { 'poe2x:totals:en-US': { feedback: { n: 99, at: Date.now() - 60e3 }, discussion: { n: 98, at: Date.now() - 11 * 60e3 } } });
    await openList(page, '/community');
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/feedback"] .poe2x-cat-count')).toHaveText('99');
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/discussion"] .poe2x-cat-count')).toHaveText('7');
    expect(asked.filter((u) => u.includes('tags[]=feedback'))).toHaveLength(0);
    // A reload asks for nothing: discussion's new total is remembered now.
    const before = asked.length;
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/discussion"] .poe2x-cat-count')).toHaveText('7');
    expect(asked.length).toBe(before);
  });

  // Regression: on a category page the side panel counted only the loaded topics of that category.
  test('side panel on a category page shows real totals for every category', async ({ page }) => {
    const cats = [{ href: '/community/feedback', title: 'Feedback', description: '' }, { href: '/community/discussion', title: 'Discussion', description: '' }];
    await mockForum(page, { 'poe2x:cats:en-US': cats }); // the list remembered from the landing page
    await openList(page, '/community/discussion');
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/discussion"]')).toHaveClass(/active/);
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/discussion"] .poe2x-cat-count')).toHaveText('7');
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/feedback"] .poe2x-cat-count')).toHaveText('12');
  });

  // Regression: without a landing-page visit the side panel had no categories at all.
  test('category page lists categories without a landing-page visit', async ({ page }) => {
    await mockForum(page);
    await openList(page, '/community/discussion');
    await expect(page.locator('#poe2x-root .poe2x-cat[href="/community/feedback"] .poe2x-cat-count')).toHaveText('12');
  });

  // Regression: "All topics" reloaded the landing page instead of leaving Bug Reports.
  test('All topics leaves Bug Reports in place', async ({ page }) => {
    await mockForum(page);
    await openList(page, '/community');
    await page.evaluate(() => { window.noReload = true; });
    await page.locator('[data-toggle="bugs"]').click();
    await expect(page.locator('[data-toggle="bugs"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#poe2x-root [data-cat="all"]').click();
    await expect(page.locator('[data-toggle="bugs"]')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('#poe2x-root .poe2x-row')).toHaveCount(3);
    expect(await page.evaluate(() => window.noReload)).toBe(true);
  });

  test('bookmarks: toggle, filter and remember', async ({ page }) => {
    await mockForum(page);
    await openList(page, '/community');
    await row(page, 3).hover();
    await row(page, 3).locator('.poe2x-star').click();
    await expect(row(page, 3).locator('.poe2x-star')).toHaveClass(/on/);
    await expect(page).toHaveURL(/\/community$/); // the button does not open the topic
    await page.locator('[data-toggle="starred"]').click();
    await expect(page.locator('#poe2x-root .poe2x-row')).toHaveCount(1);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(row(page, 3).locator('.poe2x-star')).toHaveClass(/on/, { timeout: 45_000 });
  });

  test('bug label adds a topic to Bug reports', async ({ page }) => {
    await mockForum(page);
    await openList(page, '/community');
    await page.locator('[data-toggle="bugs"]').click();
    await expect(page.locator('#poe2x-root .poe2x-empty')).toContainText('No topics match');
    await page.locator('[data-toggle="bugs"]').click();
    await row(page, 2).hover();
    await row(page, 2).locator('.poe2x-bugbtn').click();
    await page.locator('[data-toggle="bugs"]').click();
    await expect(page.locator('#poe2x-root .poe2x-row')).toHaveCount(1);
    await expect(row(page, 2).locator('.poe2x-bugtag')).toHaveText('Bug');
  });

  test('unread markers, new-reply count and Mark all read', async ({ page }) => {
    await mockForum(page, { 'poe2x:seen': { 3: 1 } }); // post 3 seen with 1 reply, now has 2
    await openList(page, '/community');
    await expect(row(page, 2)).toHaveClass(/unread/);
    await expect(row(page, 3)).toHaveClass(/updated/);
    await expect(row(page, 3).locator('.poe2x-delta')).toHaveText('+1');
    await page.locator('[data-toggle="markread"]').click();
    await expect(page.locator('#poe2x-root .poe2x-row.unread, #poe2x-root .poe2x-row.updated')).toHaveCount(0);
  });

  // The new-post form needs a signed-in user; answering its tags request is enough to make the forum show it.
  async function openNewPost(page, where = '/community/new-post/discussion') {
    await page.route(/\/internal-api\/community\/tags\/assignable-to\//, (r) => r.fulfill({ json: { data: [] } }));
    await page.goto(BASE + where, { waitUntil: 'domcontentloaded' });
    await page.locator('.new-post-form .ProseMirror').waitFor({ timeout: 30_000 });
  }
  async function writeDraft(page) {
    await page.locator('.new-post-form__post-title input').fill('Half-written idea');
    await page.locator('.new-post-form .ProseMirror').click();
    await page.keyboard.type('Plain and ');
    await page.keyboard.press('Control+b');
    await page.keyboard.type('bold');
  }
  // Leaves through the forum's own link (the site stays loaded) and comes back with the browser's Back button.
  async function leaveAndComeBack(page) {
    await page.getByRole('link', { name: 'Back to Forum' }).click();
    await expect(page).toHaveURL(/\/community$/);
    await page.goBack();
    await page.locator('.new-post-form .ProseMirror').waitFor();
  }

  test('a half-written new post comes back after leaving the page', async ({ page }) => {
    await openNewPost(page);
    await writeDraft(page);
    await leaveAndComeBack(page);
    await expect(page.locator('.new-post-form__post-title input')).toHaveValue('Half-written idea');
    await expect(page.locator('.new-post-form .ProseMirror')).toHaveText('Plain and bold');
    await expect(page.locator('.new-post-form .ProseMirror strong')).toHaveText('bold');
    await expect(page.locator('.poe2x-banner')).toContainText('Draft restored');
  });

  // Regression: the forum also shows the form at /community/new-post, with no type in the address, and nothing was saved there.
  test('a new post without a type in its address comes back too', async ({ page }) => {
    await openNewPost(page, '/community/new-post');
    await writeDraft(page);
    await leaveAndComeBack(page);
    await expect(page.locator('.new-post-form__post-title input')).toHaveValue('Half-written idea');
    await expect(page.locator('.new-post-form .ProseMirror strong')).toHaveText('bold');
  });

  test('Discard empties the restored draft for good', async ({ page }) => {
    await openNewPost(page);
    await writeDraft(page);
    await leaveAndComeBack(page);
    await page.locator('.poe2x-banner button').click();
    await expect(page.locator('.new-post-form__post-title input')).toHaveValue('');
    await expect(page.locator('.new-post-form .ProseMirror')).toHaveText('');
    await page.reload();
    await page.locator('.new-post-form .ProseMirror').waitFor({ timeout: 30_000 });
    await page.waitForTimeout(1500);
    await expect(page.locator('.new-post-form__post-title input')).toHaveValue('');
    await expect(page.locator('.poe2x-banner')).toHaveCount(0);
  });

  test('a draft outlives a refused submit and goes once the post is published', async ({ page }) => {
    const drafts = () => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('poe2x:drafts') || '{}')));
    await openNewPost(page);
    await writeDraft(page);
    await expect.poll(drafts).toEqual(['post:discussion']);
    // Signed out, the forum refuses the post (nothing is published) and stays on the form.
    await page.locator('.new-post-form input[type=submit]').click();
    await expect(page.locator('body')).toContainText('An error occurred');
    await page.waitForTimeout(1000);
    expect(await drafts()).toEqual(['post:discussion']);
    // After a successful submit the forum opens the new post; do what its router does.
    await page.locator('.new-post-form input[type=submit]').click();
    await page.evaluate(() => { history.pushState(null, '', '/community/post/999999999'); dispatchEvent(new PopStateEvent('popstate')); });
    await expect.poll(drafts).toEqual([]);
  });

  test('Enter in the filter box searches the forum', async ({ page }) => {
    await mockForum(page);
    // The words are in none of the titles or excerpts: the forum also searches the rest of a topic's text.
    const found = Array.from({ length: 45 }, (_, i) => post(2000 + i, `Found ${i}`, 'feedback', { min: 9000 + i, comments: 3 }));
    const asked = [];
    await page.route(/\/posts\?.*&q=/, (route) => {
      const q = new URL(route.request().url()).searchParams;
      asked.push(`${q.get('q')} ${q.get('offset')} ${q.get('tags[]')}`);
      return route.fulfill({ json: { data: found.slice(+q.get('offset'), +q.get('offset') + 40), meta: { pagination: { total: 45 } } } });
    });
    let commentReads = 0;
    await page.route(/\/posts\/\d+\/comments\?/, (route) => {
      if (/\/posts\/2\d{3}\//.test(route.request().url())) commentReads++;
      return route.fulfill({ json: { data: [], meta: { pagination: { total: 0 } } } });
    });
    await openList(page, '/community/feedback');
    const rows = page.locator('#poe2x-root .poe2x-row');
    const box = page.locator('.poe2x-search');
    await box.fill('crash & burn');
    await expect(rows).toHaveCount(0);
    expect(asked).toEqual([]); // typing only filters
    await box.press('Enter');
    await expect(rows).toHaveCount(40);
    await box.press('Enter'); // the same words again ask for nothing
    // Opening Top during a search loads the forum's Top list, not more results.
    const topList = page.waitForRequest(/&sort=top&tags/, { timeout: 5000 });
    await page.locator('.poe2x-tabs button[data-sort="top"]').click();
    await topList;
    await expect(rows).toHaveCount(40);
    const more = page.locator('#poe2x-root .poe2x-more');
    await expect(more).toHaveText('Show more (5 left)');
    await more.click();
    await expect(rows).toHaveCount(45);
    await expect(more).toBeHidden();
    expect(asked).toEqual(['crash & burn 0 feedback', 'crash & burn 40 feedback']);
    // Latest activity doesn't read the replies of everything found.
    await page.locator('.poe2x-tabs button[data-sort="activity"]').click();
    await expect(rows).toHaveCount(45);
    await page.waitForLoadState('networkidle');
    expect(commentReads).toBe(0);
    await expect(row(page, 2000).locator('.poe2x-when')).toHaveCount(0);
    await box.fill('');
    await expect(rows).toHaveCount(2); // back to the category's own topics
  });

  test('a failed forum search says so and can be repeated', async ({ page }) => {
    await mockForum(page);
    let fail = true;
    await page.route(/\/posts\?.*&q=/, (route) => (fail
      ? route.fulfill({ status: 500, json: {} })
      : route.fulfill({ json: { data: [post(9, 'Found', 'feedback')], meta: { pagination: { total: 1 } } } })));
    await openList(page, '/community/feedback');
    await page.locator('.poe2x-search').fill('something else');
    await page.locator('.poe2x-search').press('Enter');
    await expect(page.locator('.poe2x-count')).toHaveText('0 topics · forum search failed');
    fail = false;
    await page.locator('.poe2x-search').press('Enter');
    await expect(row(page, 9)).toBeVisible();
  });

  test('Clear filters brings the topics back', async ({ page }) => {
    await mockForum(page);
    await openList(page, '/community');
    await page.locator('.poe2x-search').fill('zzzz-no-such-topic');
    await expect(page.locator('#poe2x-root .poe2x-row')).toHaveCount(0);
    await page.locator('#poe2x-root [data-clear]').click();
    await expect(page.locator('#poe2x-root .poe2x-row')).toHaveCount(3);
    await expect(page.locator('.poe2x-search')).toHaveValue('');
  });
});
