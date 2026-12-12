(() => {
  'use strict';

  // ───────────────────────────── Config ─────────────────────────────
  const API = '/internal-api/community';
  // The forum also serves every page under a language prefix (/de/community, /jp/community, ...).
  // Routes are read without it; links the extension builds keep it.
  const LANG_RE = /^\/[a-z]{2}(?=\/community(?:\/|$))/;
  const lang = () => location.pathname.match(LANG_RE)?.[0] || '';
  const sitePath = () => location.pathname.slice(lang().length);
  const MAX_POSTS = 320;       // newest posts loaded per list
  const FETCH_PAGE = 40;       // posts per API request (the forum refuses more than 40)
  const PAGE_STEP = 50;        // rows shown per "Show more"
  const ACTIVITY_WORKERS = 4;  // parallel comment fetches
  const MAX_COMMENT_PAGES = 20; // 30 top-level comments per page
  const MAX_CACHED_TOPICS = 1000; // reply scans kept in localStorage
  const FRESH_MS = 6 * 3600e3; // "NEW" badge window
  const TOTALS_MS = 10 * 60e3; // how long a category's topic count is reused
  const TICK_MS = 400;         // SPA route polling interval
  const BUG_INTENT = 'poe2x:bugIntent'; // sessionStorage flag set by the "+ Bug report" button

  const SORTS = {
    activity: { label: 'Latest activity', cmp: (a, b) => b.activity - a.activity },
    new: { label: 'New', cmp: (a, b) => b.created - a.created },
    top: { label: 'Top', cmp: (a, b) => b.votes - a.votes || b.activity - a.activity },
    replies: { label: 'Most replies', cmp: (a, b) => b.comments - a.comments || b.activity - a.activity },
  };
  const RANGES = { all: ['All time', 0], day: ['Past 24h', 864e5], week: ['Past week', 6048e5], month: ['Past month', 2592e6] };
  // System fonts only (nothing is downloaded). "default" leaves the forum's own font untouched.
  const FONTS = {
    default: ['Forum default', ''],
    serif: ['Serif (Georgia)', 'Georgia, "Times New Roman", serif'],
    sans: ['Sans (Segoe UI)', '"Segoe UI", system-ui, -apple-system, Roboto, Arial, sans-serif'],
    verdana: ['Verdana', 'Verdana, Geneva, sans-serif'],
    mono: ['Monospace', 'Consolas, "Courier New", monospace'],
  };

  // ───────────────────── Persistent state (localStorage) ─────────────────────
  const store = {
    get: (k, d) => { try { return JSON.parse(localStorage.getItem('poe2x:' + k)) ?? d; } catch (_) { return d; } },
    set: (k, v) => localStorage.setItem('poe2x:' + k, JSON.stringify(v)),
  };
  let seen = store.get('seen', {});          // postId -> comment count when last opened
  let stars = new Set(store.get('stars', [])); // bookmarked post ids
  let bugs = new Set(store.get('bugs', []));   // posts you labeled as bug reports (local only)
  const prefs = { density: 'comfy', range: 'all', font: 'default', ...store.get('prefs', {}) };

  const savePref = (key, value) => { prefs[key] = value; store.set('prefs', prefs); };
  // Re-read before writing so changes made in another tab aren't overwritten.
  function markSeen(entries) {
    seen = store.get('seen', {});
    for (const [id, count] of entries) seen[id] = count;
    store.set('seen', seen);
  }
  function toggleStar(id) {
    stars = new Set(store.get('stars', []));
    if (!stars.delete(id)) stars.add(id);
    store.set('stars', [...stars]);
  }
  function toggleBug(id) {
    bugs = new Set(store.get('bugs', []));
    if (!bugs.delete(id)) bugs.add(id);
    store.set('bugs', [...bugs]);
  }
  // "Bug Reports" is a virtual category: the forum has no such tag, so it is built from a title
  // convention ("[Bug] ...", "[Bug Report] ...") plus the labels you add yourself.
  const BUG_TITLE = /^\s*[[(]\s*bugs?(?:\s*report)?\s*[\])]/i;
  const isBug = (p) => BUG_TITLE.test(p.title) || bugs.has(p.id);
  // Font setting: a class + CSS variable on <html>, applied by styles.css to the forum content only.
  function applyFont() {
    const stack = (FONTS[prefs.font] || FONTS.default)[1];
    const root = document.documentElement;
    root.classList.toggle('poe2x-custom-font', !!stack);
    if (stack) root.style.setProperty('--poe2x-font', stack);
    else root.style.removeProperty('--poe2x-font');
  }
  const fontOptions = () =>
    Object.entries(FONTS).map(([k, v]) => `<option value="${k}"${k === prefs.font ? ' selected' : ''}>${v[0]}</option>`).join('');
  const onFontChange = (e) => { savePref('font', e.target.value); applyFont(); };

  const readState = (p) => (seen[p.id] === undefined ? 'unread' : p.comments > seen[p.id] ? 'updated' : '');

  // ───────────────────────────── Helpers ─────────────────────────────
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  function ago(ms) {
    const s = Math.max(0, (Date.now() - ms) / 1000);
    for (const [unit, secs] of [['y', 31536000], ['mo', 2592000], ['d', 86400], ['h', 3600], ['m', 60]]) {
      if (s >= secs) return `${Math.floor(s / secs)}${unit} ago`;
    }
    return 'just now';
  }

  // ProseMirror JSON -> plain text.
  function plainText(node) {
    if (!node) return '';
    if (node.text) return node.text;
    if (node.type === 'hardBreak') return ' ';
    return (node.content || []).map(plainText).join(node.type === 'doc' ? ' ' : '');
  }

  // Newest non-deleted comment time (ms); collects commenter names into `authors`.
  function scanComments(list, authors) {
    let newest = 0;
    for (const c of list || []) {
      if (c.deleted) continue;
      if (c.author?.name) authors.add(c.author.name);
      newest = Math.max(newest, Date.parse(c.createTime) || 0, scanComments(c.comments, authors));
    }
    return newest;
  }

  // ───────────────────────────── "Me" ─────────────────────────────
  // Remembered name, else best effort from a profile link in the site header.
  function myName() {
    if (prefs.me) return prefs.me;
    const a = document.querySelector('header a[href*="view-profile/"], nav a[href*="view-profile/"]');
    const m = a && decodeURIComponent(a.getAttribute('href')).match(/view-profile\/([^/?#]+)/);
    return m ? m[1].replace(/-(\d{4})$/, '#$1') : '';
  }

  // Returns name => boolean. "Name#1234" matches exactly; plain "Name" matches any discriminator.
  function nameMatcher() {
    const me = myName().toLowerCase();
    if (!me) return () => false;
    return me.includes('#')
      ? (name) => String(name).toLowerCase() === me
      : (name) => String(name).toLowerCase().split('#')[0] === me;
  }

  function askName() {
    const v = prompt('Your forum name (e.g. Name#1234):', myName());
    if (!v || !v.trim()) return false;
    savePref('me', v.trim());
    return true;
  }

  // ───────────────────────────── Data ─────────────────────────────
  // Newest MAX_POSTS topics and the FETCH_PAGE most-voted ones, plus the real topic count (the list may be capped).
  async function fetchPosts(tag) {
    const page = async (offset, sort) => {
      const query = `limit=${FETCH_PAGE}&offset=${offset}&sort=${sort}` + (tag ? `&tags[]=${encodeURIComponent(tag)}` : '');
      const res = await fetch(`${API}/posts?${query}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
    const out = [];
    let total = 0;
    for (let offset = 0; offset < MAX_POSTS; offset += FETCH_PAGE) {
      // sort=new: the default order starts with the oldest topics, so the cap would drop the newest ones.
      const json = await page(offset, 'new');
      out.push(...json.data);
      total = json.meta?.pagination?.total ?? 0;
      if (offset + FETCH_PAGE >= total) break;
    }
    // The Top tab needs the most-voted topics, which can be older than the newest MAX_POSTS.
    if (total > out.length) {
      const have = new Set(out.map((p) => p.id));
      out.push(...(await page(0, 'top')).data.filter((p) => !have.has(p.id)));
    }
    return { posts: out.map(toPost), total };
  }

  function toPost(p) {
    const created = Date.parse(p.createTime) || 0;
    return {
      id: p.id,
      title: p.title || '(untitled)',
      excerpt: plainText(p.content).replace(/\s+/g, ' ').trim().slice(0, 140),
      author: p.author?.name || 'unknown',
      staff: !!p.author?.staff,
      avatar: p.author?.avatar,
      created,
      activity: created, // upgraded to the newest reply time by loadActivity()
      comments: p.commentCount || 0,
      votes: p.voteCount || 0,
      pinned: !!p.pinned,
      repliers: null,    // Set of commenter names, filled by loadActivity()
      tags: (p.tags || []).map((t) => ({ id: t.id, title: t.title })),
    };
  }

  // Real topic count per category: the list holds only part of each category.
  // Kept for TOTALS_MS, so moving between pages doesn't ask for every count again.
  async function loadCatInfo(s, ids) {
    const saved = store.get('totals', {});
    const fresh = (id) => saved[id] && Date.now() - saved[id].at < TOTALS_MS;
    for (const id of ids) if (fresh(id)) s.catInfo[id] = { total: saved[id].n };
    ids = ids.filter((id) => !fresh(id));
    const total = async (id) => {
      const res = await fetch(`${API}/posts?limit=1&offset=0&sort=new&tags[]=${encodeURIComponent(id)}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()).meta?.pagination?.total ?? 0;
    };
    await Promise.all(ids.map(async (id) => {
      try {
        // One retry a second later: all categories are asked at once and the forum sometimes refuses one.
        const n = await total(id).catch(() => new Promise((r) => setTimeout(r, 1000)).then(() => total(id)));
        s.catInfo[id] = { total: n };
        saved[id] = { n, at: Date.now() };
      } catch (_) { /* keep counting the loaded topics */ }
    }));
    try { store.set('totals', saved); } catch (_) { /* storage full: ask again next time */ }
    scheduleRender();
  }

  // Top-level comments come 30 per page (newest first); replies nest inside them.
  async function fetchAllComments(id) {
    const out = [];
    for (let offset = 0, page = 0; page < MAX_COMMENT_PAGES; page++) {
      const res = await fetch(`${API}/posts/${id}/comments?sort=new&offset=${offset}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const data = json.data || [];
      out.push(...data);
      offset += data.length;
      if (!data.length || offset >= (json.meta?.pagination?.total ?? 0)) break;
    }
    return out;
  }

  // The list API has no "last reply" field, so read each commented post's comments.
  // Scans are kept per browser and reused while the topic's reply count is unchanged.
  async function loadActivity(s) {
    const withComments = s.posts.filter((p) => p.comments > 0);
    const apply = (p, newest, names) => { p.activity = Math.max(p.created, newest); p.repliers = new Set(names); };

    for (const p of withComments) {
      const hit = store.get(`replies:${p.id}`, null);
      if (hit?.c === p.comments) apply(p, hit.t, hit.a);
    }

    const todo = withComments.filter((p) => !p.repliers);
    const worker = async () => {
      while (todo.length && state === s) {
        const p = todo.shift();
        try {
          const names = new Set();
          const newest = scanComments(await fetchAllComments(p.id), names);
          apply(p, newest, names);
          try {
            store.set(`replies:${p.id}`, { c: p.comments, t: newest, a: [...names], at: Date.now() });
          } catch (_) { /* storage full: the scan still counts for this page */ }
          scheduleRender();
        } catch (_) { /* leave activity = created */ }
      }
    };
    await Promise.all(Array.from({ length: ACTIVITY_WORKERS }, worker));
    s.scanned = true;
    scheduleRender();
    pruneReplyCache();
  }

  // Keep the MAX_CACHED_TOPICS most recently scanned topics.
  function pruneReplyCache() {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith('poe2x:replies:'));
    if (keys.length <= MAX_CACHED_TOPICS) return;
    keys
      .map((k) => [k, store.get(k.slice('poe2x:'.length), {}).at || 0])
      .sort((a, b) => b[1] - a[1])
      .slice(MAX_CACHED_TOPICS)
      .forEach(([k]) => localStorage.removeItem(k));
  }

  // ───────────────────────────── Topic list view ─────────────────────────────
  let state = null; // active list view: see build()
  let renderTimer = 0;

  // At most one redraw per 150 ms. Not pushed back by later calls: the reply scan calls this for every
  // topic, which would otherwise hold off every redraw until it ends.
  function scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = 0; render(); }, 150);
  }

  const ICON = {
    star: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"/></svg>',
    bug: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 5a2.5 2.5 0 015 0v5a2.5 2.5 0 01-5 0zM8 7.5v6M3 8h2.5M10.5 8H13M3.5 4.5L5.5 6M12.5 4.5L10.5 6M3.5 12L5.5 10.5M12.5 12L10.5 10.5"/></svg>',
    up: '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 8.5v-7M2 4.5l3-3 3 3"/></svg>',
  };

  // Category list in the side panel. The landing page has the site's own category cards;
  // other list pages use the copy remembered from the last landing-page visit.
  function siteCats() {
    const links = [...document.querySelectorAll('.category-overview a.category-link')];
    if (!links.length) return store.get('cats', []);
    const cats = links.map((a) => {
      const href = a.getAttribute('href').replace(LANG_RE, ''); // stored without the language prefix
      return {
        href,
        title: a.querySelector('.category-link__title')?.textContent || href.split('/')[2],
        description: a.querySelector('.category-link__description')?.textContent || '',
      };
    });
    store.set('cats', cats);
    return cats;
  }

  // Landing page never visited (no remembered list): use the categories of this list and of the newest topics.
  async function catsFromTags(own) {
    let recent = [];
    try {
      const res = await fetch(`${API}/posts?limit=${FETCH_PAGE}&offset=0&sort=new`, { credentials: 'same-origin' });
      if (res.ok) recent = (await res.json()).data.map(toPost);
    } catch (_) { /* this list's own categories only */ }
    const cats = new Map();
    for (const p of [...own, ...recent]) {
      for (const t of p.tags) if (!cats.has(t.id)) cats.set(t.id, { href: `/community/${t.id}`, title: t.title, description: '' });
    }
    return [...cats.values()];
  }

  function renderCats(s) {
    const html = s.catList
      .map((c) => {
        const id = c.href.split('/')[2];
        const inCat = s.posts.filter((p) => p.tags.some((t) => t.id === id));
        const info = s.catInfo[id];
        // Until the real totals arrive: the landing page counts its loaded topics; a category page
        // knows only its own total.
        const count = info ? info.total : !s.tag ? inCat.length : id === s.tag ? s.total ?? '' : '';
        return `<a class="poe2x-cat${id === s.tag ? ' active' : ''}" href="${esc(lang() + c.href)}" title="${esc(c.description)}">
          <span class="poe2x-cat-name">${esc(c.title)}</span><span class="poe2x-cat-count">${count}</span>
        </a>`;
      })
      .join('');
    const bugPosts = s.posts.filter(isBug);
    const allRow = `<a class="poe2x-cat${!s.tag && !s.bugsOnly ? ' active' : ''}" data-cat="all" data-toggle="all" href="${lang()}/community">
          <span class="poe2x-cat-name">All topics</span><span class="poe2x-cat-count">${s.tag ? '' : s.total ?? ''}</span>
        </a>`;
    // The forum can't search titles, so the count covers this list's loaded topics (what the filter shows).
    const bugRow = `<a class="poe2x-cat poe2x-cat-virtual${s.bugsOnly ? ' active' : ''}" data-cat="bugs" data-toggle="bugs" href="#" role="button" aria-pressed="${s.bugsOnly}"
          title="Topics titled [Bug] or labeled as a bug (added by this extension), among the ${s.posts.length} loaded topics of this list">
          <span class="poe2x-cat-name"><span class="poe2x-cat-glyph">${ICON.bug}</span>Bug Reports</span><span class="poe2x-cat-count">${bugPosts.length}</span>
        </a>`;
    const all = allRow + html + bugRow;
    if (s.cats.innerHTML !== all) s.cats.innerHTML = all;
  }

  function visiblePosts(s) {
    const q = s.query.trim().toLowerCase();
    const span = (RANGES[prefs.range] || RANGES.all)[1];
    const isMe = nameMatcher();
    const mine = (p) => isMe(p.author);
    const replied = (p) => !!p.repliers && [...p.repliers].some(isMe);
    const whoTest = { all: () => true, mine, replied, both: (p) => mine(p) || replied(p) }[s.who];

    return s.posts
      .filter((p) => !q || p.title.toLowerCase().includes(q) || p.excerpt.toLowerCase().includes(q) || p.author.toLowerCase().includes(q))
      .filter((p) => !span || Date.now() - p.activity < span)
      .filter(whoTest)
      .filter((p) => !s.unreadOnly || readState(p))
      .filter((p) => !s.starredOnly || stars.has(p.id))
      .filter((p) => !s.bugsOnly || isBug(p))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || SORTS[s.sort].cmp(a, b));
  }

  function rowHtml(p, now, scanned) {
    const read = readState(p);
    const starred = stars.has(p.id);
    const badges =
      (p.pinned ? '<i class="poe2x-pin">Pinned</i>' : '') +
      (isBug(p) && !BUG_TITLE.test(p.title) ? '<i class="poe2x-bugtag">Bug</i>' : '') + // titles already saying [Bug] need no label
      (now - p.created < FRESH_MS ? '<i class="poe2x-new">New</i>' : '');
    const tags = p.tags.map((t) => `<span class="poe2x-tag">${esc(t.title)}</span>`).join('');
    const avatar = p.avatar ? `<img class="poe2x-avatar" src="${esc(p.avatar)}" alt="">` : '';
    return `<a class="poe2x-row${p.pinned ? ' is-pinned' : ''}${read ? ' ' + read : ''}" data-id="${p.id}" data-c="${p.comments}" href="${lang()}/community/post/${p.id}">
      <span class="poe2x-dot" title="${read ? (read === 'updated' ? 'New replies' : 'Unread') : ''}"></span>
      <span class="poe2x-main">
        <span class="poe2x-title">${badges}<span class="poe2x-title-text">${esc(p.title)}</span><button type="button" class="poe2x-star${starred ? ' on' : ''}" title="Bookmark">${ICON.star}</button><button type="button" class="poe2x-bugbtn${bugs.has(p.id) ? ' on' : ''}" title="Label as bug report (only you see this label)">${ICON.bug}</button></span>
        <span class="poe2x-excerpt">${esc(p.excerpt)}</span>
        <span class="poe2x-meta"><span class="poe2x-votes${p.votes < 0 ? ' neg' : p.votes > 0 ? ' pos' : ''}" title="Votes">${ICON.up}${p.votes}</span>${tags}${avatar}<span class="poe2x-author${p.staff ? ' staff' : ''}">${esc(p.author)}</span><span class="poe2x-created" title="${esc(new Date(p.created).toLocaleString())}">created ${ago(p.created)}</span></span>
      </span>
      <span class="poe2x-act">
        <span class="poe2x-replies">${p.comments ? `${p.comments} repl${p.comments === 1 ? 'y' : 'ies'}` : 'No replies'}${read === 'updated' ? `<span class="poe2x-delta">+${p.comments - seen[p.id]}</span>` : ''}</span>
        ${p.comments && !p.repliers && !scanned // last reply time not known yet
          ? '<span class="poe2x-when" title="Checking replies">last reply …</span>'
          : `<span class="poe2x-when" title="${esc(new Date(p.activity).toLocaleString())}">${p.activity > p.created ? 'last reply' : 'posted'} ${ago(p.activity)}</span>`}
      </span>
    </a>`;
  }

  function render() {
    if (!state || !state.el.isConnected) return;
    const s = state;
    renderCats(s);
    s.who = s.mine && s.replied ? 'both' : s.mine ? 'mine' : s.replied ? 'replied' : 'all';

    const rows = visiblePosts(s);
    const now = Date.now();
    s.list.innerHTML =
      rows.slice(0, s.shown).map((p) => rowHtml(p, now, s.scanned)).join('') ||
      (s.loading
        ? '<span class="poe2x-skel"></span><span class="poe2x-skel"></span><span class="poe2x-skel"></span>'
        : `<div class="poe2x-empty"><b>No topics match</b>${s.posts.length ? 'Try loosening a filter.<br><button type="button" data-clear>Clear filters</button>' : 'Nothing here yet.'}</div>`);

    const left = rows.length - s.shown;
    s.more.hidden = left <= 0;
    s.more.textContent = `Show more (${left} left)`;
    const scanning = (s.who === 'replied' || s.who === 'both') && !s.scanned;
    s.count.textContent = `${rows.length} topic${rows.length === 1 ? '' : 's'}${scanning ? ' (scanning replies…)' : ''}`;

    s.el.classList.toggle('compact', prefs.density === 'compact');
    const unread = s.posts.filter(readState).length;
    const starred = s.posts.filter((p) => stars.has(p.id)).length;
    const n = (sel, v, hot) => { const e = s.el.querySelector(sel); e.textContent = v || ''; e.classList.toggle('hot', !!hot && v > 0); };
    n('[data-toggle="unread"] .poe2x-n', unread, true);
    n('[data-toggle="starred"] .poe2x-n', starred);
    for (const [key, on] of [['unread', s.unreadOnly], ['starred', s.starredOnly], ['mine', s.mine], ['replied', s.replied]]) {
      const b = s.el.querySelector(`[data-toggle="${key}"]`);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on);
    }
    s.el.querySelector('[data-toggle="density"]').textContent = prefs.density === 'compact' ? 'Comfortable' : 'Compact';
    s.tabs.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.sort === s.sort));
  }

  const listHtml = (r) => `
    <div class="poe2x-layout">
      <aside class="poe2x-rail">
        <a class="poe2x-newthread" href="${lang()}/community/new-post">+ New thread</a>
        <a class="poe2x-newbug" href="${lang()}/community/new-post">+ Bug report</a>
        <nav class="poe2x-nav">
          <div class="poe2x-cats"></div>
          <hr>
          <div class="poe2x-views">
            <button type="button" data-toggle="unread">Unread<span class="poe2x-n"></span></button>
            <button type="button" data-toggle="starred">Bookmarked<span class="poe2x-n"></span></button>
            <button type="button" data-toggle="mine">My posts</button>
            <button type="button" data-toggle="replied">Replied to</button>
          </div>
        </nav>
      </aside>
      <div class="poe2x-content">
        <div class="poe2x-heading">
          <h2 class="poe2x-title-h">${esc(r.tag ? r.tag.replace(/-/g, ' ') : 'Latest topics')}</h2>
          <span class="poe2x-count"></span>
        </div>
        <div class="poe2x-bar">
          <div class="poe2x-tabs">${Object.entries(SORTS).map(([k, v]) => `<button type="button" data-sort="${k}">${v.label}</button>`).join('')}</div>
          <span class="poe2x-tools">
            <select class="poe2x-range" title="Time range">${Object.entries(RANGES).map(([k, v]) => `<option value="${k}"${k === prefs.range ? ' selected' : ''}>${v[0]}</option>`).join('')}</select>
            <input class="poe2x-search" type="search" placeholder="Filter topics…" />
            <button type="button" data-toggle="markread" class="poe2x-markread">Mark all read</button>
            <details class="poe2x-display">
              <summary>Display</summary>
              <div class="poe2x-display-menu">
                <label>Font <select class="poe2x-font">${fontOptions()}</select></label>
                <button type="button" data-toggle="density">Compact</button>
              </div>
            </details>
          </span>
        </div>
        <div class="poe2x-head"><span></span><span>Topic</span><span>Activity</span></div>
        <div class="poe2x-list"></div>
        <button type="button" class="poe2x-more" hidden></button>
      </div>
    </div>`;

  function bindControls(s) {
    const { el } = s;
    const update = () => { s.shown = PAGE_STEP; render(); }; // any filter change restarts paging

    s.tabs.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) { s.sort = b.dataset.sort; update(); }
    });
    el.querySelector('.poe2x-search').addEventListener('input', (e) => { s.query = e.target.value; update(); });
    el.querySelector('.poe2x-font').addEventListener('change', onFontChange);
    const display = el.querySelector('.poe2x-display');
    el.addEventListener('click', (e) => { if (!display.contains(e.target)) display.open = false; });
    el.querySelector('.poe2x-range').addEventListener('change', (e) => { savePref('range', e.target.value); update(); });

    // Side-panel views, the virtual "Bug Reports" category and toolbar actions filter in place, never navigate.
    el.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-toggle]');
      if (!btn || !el.contains(btn)) return;
      const toggle = btn.dataset.toggle;
      if (toggle === 'unread') s.unreadOnly = !s.unreadOnly;
      else if (toggle === 'starred') s.starredOnly = !s.starredOnly;
      else if (toggle === 'bugs') { e.preventDefault(); s.bugsOnly = !s.bugsOnly; }
      else if (toggle === 'all') { // already on the full list: just leave Bug Reports instead of reloading
        if (s.tag) return;
        e.preventDefault();
        s.bugsOnly = false;
      }
      else if (toggle === 'mine' || toggle === 'replied') {
        if (!s[toggle] && !myName() && !askName()) return;
        s[toggle] = !s[toggle];
      }
      else if (toggle === 'density') savePref('density', prefs.density === 'compact' ? 'comfy' : 'compact');
      else if (toggle === 'markread') markSeen(s.posts.map((p) => [p.id, p.comments]));
      else return;
      update();
    });

    // "+ Bug report" opens the normal new-post form; remember the intent so the form gets "[Bug] ".
    el.querySelector('.poe2x-newbug').addEventListener('click', () => sessionStorage.setItem(BUG_INTENT, '1'));
    el.querySelector('.poe2x-newthread').addEventListener('click', () => sessionStorage.removeItem(BUG_INTENT));

    // Opening a topic marks it read; the star button toggles a bookmark instead of navigating.
    const onRowClick = (e) => {
      const row = e.target.closest('.poe2x-row');
      if (!row) return;
      if (e.target.closest('.poe2x-star')) {
        e.preventDefault();
        toggleStar(+row.dataset.id);
        render();
      } else if (e.target.closest('.poe2x-bugbtn')) {
        e.preventDefault();
        toggleBug(+row.dataset.id);
        render();
      } else if (e.type === 'click' || e.button === 1) { // left or middle click, not right
        markSeen([[row.dataset.id, +row.dataset.c]]);
      }
    };
    s.list.addEventListener('click', (e) => {
      if (!e.target.closest('[data-clear]')) return;
      Object.assign(s, { query: '', mine: false, replied: false, unreadOnly: false, starredOnly: false, bugsOnly: false });
      el.querySelector('.poe2x-search').value = '';
      savePref('range', 'all');
      el.querySelector('.poe2x-range').value = 'all';
      update();
    });
    s.list.addEventListener('click', onRowClick);
    s.list.addEventListener('auxclick', onRowClick);
    s.more.addEventListener('click', () => { s.shown += PAGE_STEP; render(); });
  }

  function build(r) {
    const el = document.createElement('section');
    el.id = 'poe2x-root';
    el.innerHTML = listHtml(r);
    const s = {
      key: location.pathname,
      tag: r.tag,
      sort: r.sort,
      posts: [],
      total: undefined, // real topic count of this list (posts holds only the newest and most-voted topics)
      catInfo: {}, // category id -> { total }
      catList: siteCats(),
      query: '',
      who: 'all',   // derived from mine/replied in render()
      mine: false,
      replied: false,
      unreadOnly: false,
      starredOnly: false,
      bugsOnly: false,
      shown: PAGE_STEP,
      loading: true,
      scanned: false,
      el,
      cats: el.querySelector('.poe2x-cats'),
      heading: el.querySelector('.poe2x-title-h'),
      list: el.querySelector('.poe2x-list'),
      more: el.querySelector('.poe2x-more'),
      count: el.querySelector('.poe2x-count'),
      tabs: el.querySelector('.poe2x-tabs'),
    };
    bindControls(s);
    return s;
  }

  function teardown() {
    state?.el.remove();
    state = null;
    document.documentElement.classList.remove('poe2x-on');
  }

  let failedPath = ''; // path whose load failed; not retried until the user navigates away

  async function mount(r) {
    const host = document.querySelector('.poe2-community .home');
    // SPA not rendered yet (the landing page also needs the category cards): retry next tick.
    if (!host || (!r.tag && !host.querySelector('.category-link'))) return;

    const s = build(r);
    state = s;
    // Landing page keeps the category index on top; category pages put the list first.
    if (r.tag) host.prepend(s.el);
    else host.append(s.el);
    document.documentElement.classList.add('poe2x-on');
    render();

    try {
      ({ posts: s.posts, total: s.total } = await fetchPosts(r.tag));
      s.loading = false;
      const title = r.tag && s.posts.flatMap((p) => p.tags).find((t) => t.id === r.tag)?.title;
      if (title) s.heading.textContent = title;
      render();
      if (!s.catList.length) s.catList = await catsFromTags(s.posts);
      loadCatInfo(s, s.catList.map((c) => c.href.split('/')[2]));
      loadActivity(s);
    } catch (err) {
      console.warn('[poe2x] failed, using native layout:', err);
      if (state === s) { failedPath = s.key; teardown(); } // fall back to the native feed
    }
  }

  // /community, /community/<category>, /community/top|new. Returns null for pages that aren't topic lists.
  function route() {
    const m = sitePath().match(/^\/community(?:\/([\w-]+))?\/?$/);
    if (!m) return null;
    const seg = m[1] || '';
    if (['post', 'search', 'new-post', 'edit-post'].includes(seg)) return null;
    if (seg === 'top' || seg === 'new') return { tag: '', sort: seg }; // the site's own sort routes
    return { tag: seg, sort: 'activity' };
  }

  // ───────────────────────────── Compact thread view ─────────────────────────────
  // A class on <html> (styled in styles.css) plus a floating toggle button.
  function syncThread() {
    const inThread = /^\/community\/post\/\d+\/?$/.test(sitePath());
    // threadCompact: false = off, 'extra' = extra compact, anything else (true, missing) = compact.
    const level = prefs.threadCompact === false ? 'off' : prefs.threadCompact === 'extra' ? 'extra' : 'on';
    const on = inThread && level !== 'off';
    document.documentElement.classList.toggle('poe2x-tc', on);
    document.documentElement.classList.toggle('poe2x-tc2', inThread && level === 'extra');

    let float = document.getElementById('poe2x-float');
    if (!inThread) { float?.remove(); return; }
    if (!float) {
      float = Object.assign(document.createElement('div'), { id: 'poe2x-float', className: 'poe2x-float' });
      float.innerHTML = `<select class="poe2x-font-floating" title="Font">${fontOptions()}</select>
        <button id="poe2x-tc-toggle" type="button" class="poe2x-tc-toggle"></button>`;
      float.querySelector('select').addEventListener('change', onFontChange);
      // Compact → extra → off → compact.
      float.querySelector('button').addEventListener('click', () => {
        const next = prefs.threadCompact === false ? true : prefs.threadCompact === 'extra' ? false : 'extra';
        savePref('threadCompact', next);
        syncThread();
      });
      document.body.append(float);
    }
    const btn = float.querySelector('button');
    btn.classList.toggle('on', on);
    btn.textContent = `Compact view: ${level}`;
  }

  // ───────────────────────────── Bug report starter ─────────────────────────────
  // Arriving from "+ Bug report": put "[Bug] " in the new-post title (once) and show a short hint.
  function syncNewPost() {
    if (!/^\/community\/new-post(?:\/.*)?$/.test(sitePath()) || !sessionStorage.getItem(BUG_INTENT)) return;
    const input = document.querySelector('.new-post-form__post-title input');
    if (!input) return; // form not rendered yet: try again next tick
    sessionStorage.removeItem(BUG_INTENT);
    if (!input.value) {
      // Use the native setter + an input event so the site's framework registers the change.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '[Bug] ');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    const note = Object.assign(document.createElement('div'), {
      className: 'poe2x-banner',
      textContent: 'Bug report: keep the "[Bug]" prefix in the title so it shows up under Bug Reports.',
    });
    document.body.append(note);
    setTimeout(() => note.remove(), 8000);
  }

  // ───────────────────────────── Router ─────────────────────────────
  // The site is a SPA, so poll the URL and (re)mount whichever view the current page needs.
  function tick() {
    syncThread();
    syncNewPost();
    const r = route();
    if (!r) { teardown(); return; }
    if (location.pathname === failedPath) return;
    if (state && state.key === location.pathname && state.el.isConnected) return;
    teardown();
    mount(r);
  }

  applyFont();
  setInterval(tick, TICK_MS);
  tick();
})();
