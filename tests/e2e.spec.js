// End-to-end checks against the REAL forum with the unpacked extension loaded.
// Two kinds of failures are expected over time:
//   - "contract" tests fail when the forum changes an endpoint/DOM the extension relies on;
//   - "extension" tests fail when the extension itself is broken.
const path = require('path');
const { test: base, expect, chromium } = require('@playwright/test');

const BASE = 'https://pathofexile2.com';
const EXTENSION_DIR = path.resolve(__dirname, '..');

const test = base.extend({
  // Extensions only load in a persistent context (headed; CI runs this under xvfb).
  context: async ({}, use) => {
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      headless: false,
      args: [`--disable-extensions-except=${EXTENSION_DIR}`, `--load-extension=${EXTENSION_DIR}`],
    });
    await use(context);
    await context.close();
  },
});

/** Opens a topic-list page and waits for the extension to render rows. */
async function openList(page, route) {
  await page.goto(BASE + route, { waitUntil: 'domcontentloaded' });
  await page.locator('#poe2x-root .poe2x-row').first().waitFor({ timeout: 45_000 });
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

  test('comments endpoint keeps its shape', async ({ page }) => {
    await page.goto(BASE + '/community', { waitUntil: 'domcontentloaded' });
    const posts = await getJson(page, '/internal-api/community/posts?limit=100&offset=0&sort=');
    const withComments = posts.json.data.find((p) => p.commentCount > 0);
    test.skip(!withComments, 'no post with comments to check right now');

    const { status, json } = await getJson(page, `/internal-api/community/posts/${withComments.id}/comments?sort=new`);
    expect(status).toBe(200);
    expect(Array.isArray(json.data)).toBe(true);
    const c = json.data[0];
    expect(Number.isNaN(Date.parse(c.createTime))).toBe(false);
    expect(typeof c.author.name).toBe('string');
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
    await expect(page.locator('#poe2x-root .poe2x-created').first()).toContainText(/created .+ ago|created just now/);
    await expect(page.locator('#poe2x-root .poe2x-newthread')).toHaveAttribute('href', '/community/new-post');
    await expect(page.locator('.feed.home__content')).toBeHidden(); // native feed replaced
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
    const titleFont = () => page.locator('.poe2x-row .poe2x-title').first().evaluate((el) => getComputedStyle(el).fontFamily);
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

  test('filter box narrows the list', async ({ page }) => {
    await openList(page, '/community');
    // Title text only: the row also holds the bookmark/bug buttons and PINNED/NEW/BUG badges.
    const title = await page
      .locator('.poe2x-row .poe2x-title')
      .first()
      .evaluate((el) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join('').trim());
    await page.locator('.poe2x-search').fill(title.slice(0, 12));
    await expect(page.locator('.poe2x-row').first()).toBeVisible();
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

  test('thread page: compact view and toggle', async ({ page }) => {
    await openList(page, '/community');
    const href = await page.locator('.poe2x-row').first().getAttribute('href');
    await page.goto(BASE + href, { waitUntil: 'domcontentloaded' });
    const html = page.locator('html');
    await expect(html).toHaveClass(/poe2x-tc/, { timeout: 15_000 });
    const toggle = page.locator('#poe2x-tc-toggle');
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(html).not.toHaveClass(/poe2x-tc/);
    await toggle.click();
    await expect(html).toHaveClass(/poe2x-tc/);
  });

  test('new-post page does not get the topic list', async ({ page }) => {
    await page.goto(BASE + '/community/new-post', { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(2000);
    await expect(page.locator('#poe2x-root')).toHaveCount(0);
  });
});
