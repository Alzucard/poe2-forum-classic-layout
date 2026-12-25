(() => {
  'use strict';

  // ───────────────────────────── Config ─────────────────────────────
  const API = '/internal-api/community';
  // The forum also serves every page under a language prefix (/de/community, /jp/community, ...).
  // Routes are read without it; links the extension builds keep it.
  const LANG_RE = /^\/[a-z]{2}(?=\/community(?:\/|$))/;
  const lang = () => location.pathname.match(LANG_RE)?.[0] || '';
  const sitePath = () => location.pathname.slice(lang().length);
  const FETCH_PAGE = 40;       // posts per API request and per "Show more" (the forum refuses more than 40)
  const FRESH_MS = 6 * 3600e3; // "NEW" badge window
  const TOTALS_MS = 10 * 60e3; // how long a category's topic count is reused
  const TICK_MS = 400;         // SPA route polling interval
  const BUG_INTENT = 'poe2x:bugIntent'; // sessionStorage flag set by the "+ Bug report" button
  const REPLY_WORKERS = 4;     // topics whose replies Latest activity reads at once
  const MAX_COMMENT_PAGES = 10; // pages of 30 top-level comments Latest activity reads at most for one topic
  const MAX_CACHED_TOPICS = 1000; // last-reply times kept in localStorage
  const KEEP_TOPICS = 100;     // topics remembered per category: this many by votes and as many by replies
  const OLDER_PAGES = 25;      // requests one click on "Read older topics" makes at most

  const SORTS = {
    new: { label: 'New', cmp: (a, b) => b.created - a.created },
    activity: { label: 'Latest activity', cmp: (a, b) => activity(b) - activity(a) },
    hot: { label: 'Hot', cmp: (a, b) => (a.hot ?? 1e9) - (b.hot ?? 1e9) || b.created - a.created }, // the forum's own "Top" order
    top: { label: 'Top', cmp: (a, b) => b.votes - a.votes || b.created - a.created },
    replies: { label: 'Most replies', cmp: (a, b) => b.comments - a.comments || b.created - a.created },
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
  // Replies were once read for every listed topic and cached here; drop what earlier versions left behind.
  for (const k of Object.keys(localStorage)) if (k.startsWith('poe2x:replies:')) localStorage.removeItem(k);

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
  // One page of a list: sort=new (newest first) or sort=top (the forum's mix of age and votes), plus the list's
  // real topic count. The forum has no other order. (Its default order starts with the oldest topics.)
  // With search words instead of a sort: the topics containing all of them.
  async function fetchPage(tag, sort, offset, words) {
    const query = `limit=${FETCH_PAGE}&offset=${offset}&${words ? `q=${encodeURIComponent(words)}` : `sort=${sort}`}` + (tag ? `&tags[]=${encodeURIComponent(tag)}` : '');
    const url = `${API}/posts?${query}`;
    // The forum's category page asks for the first top page itself: read that answer from the browser's cache.
    // Only one downloaded recently (transferSize is 0 for cache reads), or it could be days old.
    const recent = sort === 'top' && performance.getEntriesByName(new URL(url, location.href).href)
      .some((e) => e.transferSize && performance.now() - e.responseEnd < TOTALS_MS);
    const res = await fetch(url, { credentials: 'same-origin', cache: recent ? 'force-cache' : 'default' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    const posts = (json.data || []).map(toPost);
    remember(posts);
    return { posts, total: json.meta?.pagination?.total ?? 0 };
  }

  // The forum can't list the most-voted topics, so the best of every page ever loaded are kept in localStorage
  // for Top and Most replies. Votes and replies are as last seen.
  let topics = store.get('topics', {}); // topic id -> topic
  function remember(posts) {
    const all = { ...store.get('topics', {}) }; // re-read: another tab may have saved meanwhile
    for (const p of posts) all[p.id] = { ...p };
    const byCat = new Map();
    for (const p of Object.values(all)) {
      const cat = p.tags[0]?.id;
      if (!byCat.has(cat)) byCat.set(cat, []);
      byCat.get(cat).push(p);
    }
    topics = {};
    for (const list of byCat.values()) {
      for (const key of ['votes', 'comments']) {
        for (const p of list.filter((x) => x[key] > 0).sort((a, b) => b[key] - a[key]).slice(0, KEEP_TOPICS)) topics[p.id] = p;
      }
    }
    try { store.set('topics', topics); } catch (_) { /* storage full: remembered until the page closes */ }
  }

  // Remembered topics this list hasn't loaded (their pin may be long gone).
  function remembered(s) {
    const loaded = new Set(s.posts.map((p) => p.id));
    return Object.values(topics)
      .filter((p) => !loaded.has(p.id) && (!s.tag || p.tags.some((t) => t.id === s.tag)))
      .map((p) => ({ ...p, pinned: false }));
  }

  // How many of a category's oldest topics were never read. Kept in localStorage, so each is read once.
  const unreadOlder = (s) => Math.max(0, Math.min(store.get('older', {})[s.tag] ?? Infinity, (s.total ?? 0) - s.next.new));

  // "Read older topics": one page after the other, only when clicked, continuing where the last click stopped.
  async function readOlder(s) {
    if (s.older) return;
    let left = unreadOlder(s);
    const pages = Math.min(OLDER_PAGES, Math.ceil(left / FETCH_PAGE));
    try {
      for (let i = 1; i <= pages && state === s; i++) {
        s.older = `Reading older topics… ${i} of ${pages}`;
        render();
        const { total } = await fetchPage(s.tag, 'new', s.total - left);
        s.total = total; // topics posted meanwhile push the older ones back
        left = Math.max(0, left - FETCH_PAGE);
        store.set('older', { ...store.get('older', {}), [s.tag]: left });
      }
    } finally {
      s.older = '';
      render();
    }
  }

  // Enter in the filter box: the forum's own search (whole words in titles and texts), a page at a time.
  // Results stay out of s.posts, so they are gone with the words and Latest activity doesn't read their replies.
  const activeSearch = (s) => (s.search && s.search.words === s.query.trim() ? s.search : null);
  async function searchForum(s) {
    const words = s.query.trim();
    if (!words) return;
    const r = activeSearch(s) || (s.search = { words, posts: [], next: 0, total: 0, status: '' });
    if (r.status === 'searching the forum…') return;
    r.status = 'searching the forum…';
    render();
    try {
      const { posts, total } = await fetchPage(s.tag, '', r.next, words);
      r.posts.push(...posts.map((p) => ({ ...p, lastReply: 0 }))); // 0: no last-reply time shown
      r.next += FETCH_PAGE;
      r.total = total;
      r.status = `${total} found on the forum`;
    } catch (err) {
      console.warn('[poe2x] search failed:', err);
      r.status = 'forum search failed';
    }
    render();
  }

  // Next page of the newest topics or of the forum's Top list, added to the list. Top's pages can hold older topics.
  const pageKind = (s) => (s.sort === 'top' || s.sort === 'hot' ? 'top' : 'new');
  async function loadMore(s, kind) {
    if (s.fetching) return;
    s.fetching = true;
    try {
      const { posts, total } = await fetchPage(s.tag, kind, s.next[kind]);
      if (state !== s) return;
      const have = new Map(s.posts.map((p) => [p.id, p]));
      if (kind === 'top') posts.forEach((p, i) => { (have.get(p.id) || p).hot = s.next.top + i; });
      s.posts.push(...posts.filter((p) => !have.has(p.id)));
      s.next[kind] += FETCH_PAGE;
      s.total = total;
    } finally {
      s.fetching = false;
    }
    render();
    // A tab opened while this page was loading (Top, say) still needs its own first page.
    if (!s.next[pageKind(s)]) return loadMore(s, pageKind(s)).catch((err) => console.warn('[poe2x] could not load more topics:', err));
    if (s.sort === 'activity') readReplies(s);
  }

  // Time of a topic's newest reply, or of the topic itself while that isn't known (or it has none).
  const activity = (p) => Math.max(p.created, p.lastReply || 0);

  // Newest of a page of comments and the replies nested in them (a deleted comment's replies still count).
  function newestIn(list) {
    let t = 0;
    for (const c of list || []) t = Math.max(t, c.deleted ? 0 : Date.parse(c.createTime) || 0, newestIn(c.comments));
    return t;
  }

  // Newest reply of a topic. Page 1 holds the newest top-level comments, but a new reply to an older comment
  // sits on that comment's page: when the reply count went up and page 1 shows nothing newer than last time
  // (before), the next pages are read until the new reply turns up.
  async function newestReply(p, before) {
    const known = before && before.c < p.comments ? before.t : -1;
    let t = 0;
    for (let offset = 0, page = 0; page < MAX_COMMENT_PAGES; page++) {
      const res = await fetch(`${API}/posts/${p.id}/comments?sort=new&offset=${offset}`, { credentials: 'same-origin' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      const data = json.data || [];
      t = Math.max(t, newestIn(data));
      offset += data.length;
      if (t > known || !data.length || offset >= (json.meta?.pagination?.total ?? 0)) break;
    }
    return t;
  }

  // The forum's topic list has no "last reply" time, so Latest activity reads the newest page of replies
  // (usually one request) of each loaded topic that has replies, and only while that tab is open. An answer is
  // kept while the topic's reply count stays the same, so later visits only ask about topics with new replies.
  async function readReplies(s) {
    const saved = store.get('activity', {});
    for (const p of s.posts) {
      if (!p.comments || p.lastReply != null || p.queued) continue; // null: the last read failed, ask again
      if (saved[p.id]?.c === p.comments) p.lastReply = saved[p.id].t;
      else { p.queued = true; s.replyQueue.push(p); }
    }
    // Up to REPLY_WORKERS readers; those that stopped when the tab was left are replaced when it is opened again.
    const start = Math.min(REPLY_WORKERS - s.readers, s.replyQueue.length);
    if (start <= 0) return render();
    s.readers += start;
    render();
    const found = {};
    const worker = async () => {
      while (s.replyQueue.length && state === s && s.sort === 'activity') { // stops when the tab is left
        const p = s.replyQueue.shift();
        try {
          p.lastReply = await newestReply(p, saved[p.id]);
          found[p.id] = { c: p.comments, t: p.lastReply, at: Date.now() };
        } catch (_) {
          p.lastReply = null; // sorted by its posting time until a later read works
          p.queued = false;
        }
      }
      s.readers--;
    };
    await Promise.all(Array.from({ length: start }, worker));
    const all = { ...store.get('activity', {}), ...found }; // re-read: another tab may have saved meanwhile
    const ids = Object.keys(all);
    if (ids.length > MAX_CACHED_TOPICS) {
      ids.sort((a, b) => all[b].at - all[a].at).slice(MAX_CACHED_TOPICS).forEach((id) => delete all[id]);
    }
    try { store.set('activity', all); } catch (_) { /* storage full: asked again next time */ }
    if (!s.readers) render(); // one redraw at the end: redrawing during the reads could swallow a click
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
      comments: p.commentCount || 0,
      votes: p.voteCount || 0,
      pinned: !!p.pinned,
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
    render();
  }

  // ───────────────────────────── Topic list view ─────────────────────────────
  let state = null; // active list view: see build()

  const ICON = {
    star: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.8l1.9 3.9 4.3.6-3.1 3 .7 4.3L8 11.6l-3.8 2 .7-4.3-3.1-3 4.3-.6z"/></svg>',
    bug: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 5a2.5 2.5 0 015 0v5a2.5 2.5 0 01-5 0zM8 7.5v6M3 8h2.5M10.5 8H13M3.5 4.5L5.5 6M12.5 4.5L10.5 6M3.5 12L5.5 10.5M12.5 12L10.5 10.5"/></svg>',
    up: '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M5 8.5v-7M2 4.5l3-3 3 3"/></svg>',
  };

  // Category list in the side panel. The landing page has the site's own category cards;
  // other list pages use the copy remembered from the last landing-page visit.
  function siteCats() {
    // The forum's "All" card opens its Top list; it's no category.
    const isCat = (href) => !/^\/community\/(top|new)$/.test(href);
    const links = [...document.querySelectorAll('.category-overview a.category-link')]
      .filter((a) => isCat(a.getAttribute('href').replace(LANG_RE, '')));
    if (!links.length) return store.get('cats', []).filter((c) => isCat(c.href));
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
    // The forum can't list topics by title, so the count covers this list's loaded topics (what the filter shows).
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

    const search = activeSearch(s);
    const found = new Set(search?.posts.map((p) => p.id));
    const loaded = new Set(s.posts.map((p) => p.id));
    return [
      ...s.posts,
      ...(search?.posts || []).filter((p) => !loaded.has(p.id)),
      ...(s.sort === 'top' || s.sort === 'replies' ? remembered(s).filter((p) => !found.has(p.id)) : []),
    ]
      .filter((p) => !q || found.has(p.id) || p.title.toLowerCase().includes(q) || p.excerpt.toLowerCase().includes(q) || p.author.toLowerCase().includes(q))
      .filter((p) => !span || Date.now() - (s.sort === 'activity' ? activity(p) : p.created) < span)
      .filter((p) => !s.mine || isMe(p.author))
      .filter((p) => !s.unreadOnly || readState(p))
      .filter((p) => !s.starredOnly || stars.has(p.id))
      .filter((p) => !s.bugsOnly || isBug(p))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || SORTS[s.sort].cmp(a, b));
  }

  function rowHtml(p, now, lastReply) {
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
        ${!lastReply || !p.comments ? '' : p.lastReply === undefined
          ? '<span class="poe2x-when" title="Reading replies">last reply …</span>'
          : p.lastReply === null ? '<span class="poe2x-when" title="Could not read the replies; asked again next time">last reply ?</span>'
          : p.lastReply ?`<span class="poe2x-when" title="${esc(new Date(p.lastReply).toLocaleString())}">last reply ${ago(p.lastReply)}</span>` : ''}
      </span>
    </a>`;
  }

  function render() {
    if (!state || !state.el.isConnected) return;
    const s = state;
    renderCats(s);

    const rows = visiblePosts(s);
    const now = Date.now();
    s.list.innerHTML =
      rows.map((p) => rowHtml(p, now, s.sort === 'activity')).join('') ||
      (s.loading
        ? '<span class="poe2x-skel"></span><span class="poe2x-skel"></span><span class="poe2x-skel"></span>'
        : `<div class="poe2x-empty"><b>No topics match</b>${s.posts.length ? 'Try loosening a filter, or press Enter in the filter box to search the forum.<br><button type="button" data-clear>Clear filters</button>' : 'Nothing here yet.'}</div>`);

    const search = activeSearch(s);
    const left = search ? search.total - search.next : (s.total ?? 0) - s.next[pageKind(s)];
    s.more.hidden = s.loading || left <= 0;
    s.more.textContent = `Show more (${left} left)`;
    const older = unreadOlder(s);
    const pages = Math.min(OLDER_PAGES, Math.ceil(older / FETCH_PAGE));
    s.olderBtn.hidden = s.loading || !s.tag || !older || (s.sort !== 'top' && s.sort !== 'replies');
    s.olderBtn.disabled = !!s.older;
    s.olderBtn.textContent = s.older
      || `Read ${Math.min(older, pages * FETCH_PAGE)} older topics once (${pages} request${pages === 1 ? '' : 's'})`;
    s.count.textContent = `${rows.length} topic${rows.length === 1 ? '' : 's'}${s.readers ? ' · reading replies…' : ''}${search ? ` · ${search.status}` : ''}`;

    s.el.classList.toggle('compact', prefs.density === 'compact');
    const unread = s.posts.filter(readState).length;
    const starred = s.posts.filter((p) => stars.has(p.id)).length;
    const n = (sel, v, hot) => { const e = s.el.querySelector(sel); e.textContent = v || ''; e.classList.toggle('hot', !!hot && v > 0); };
    n('[data-toggle="unread"] .poe2x-n', unread, true);
    n('[data-toggle="starred"] .poe2x-n', starred);
    for (const [key, on] of [['unread', s.unreadOnly], ['starred', s.starredOnly], ['mine', s.mine]]) {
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
            <input class="poe2x-search" type="search" placeholder="Filter, Enter to search" title="Filters the loaded topics as you type. Enter searches ${r.tag ? 'this category' : 'the whole forum'} for whole words; use quotes for an exact phrase." />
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
        <div class="poe2x-head"><span></span><span>Topic</span><span>Replies</span></div>
        <div class="poe2x-list"></div>
        <button type="button" class="poe2x-more" hidden></button>
        <button type="button" class="poe2x-older" title="Finds older topics with many votes or replies and remembers them in this browser" hidden></button>
      </div>
    </div>`;

  function bindControls(s) {
    const { el } = s;
    const update = () => render();
    const nextPage = () => loadMore(s, pageKind(s)).catch((err) => console.warn('[poe2x] could not load more topics:', err));

    s.tabs.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      s.sort = b.dataset.sort;
      update();
      if (!s.loading && !s.next[pageKind(s)]) nextPage(); // the forum's Top list is only asked for when Hot or Top is opened
      if (!s.loading && s.sort === 'activity') readReplies(s);
    });
    el.querySelector('.poe2x-search').addEventListener('input', (e) => { s.query = e.target.value; update(); });
    el.querySelector('.poe2x-search').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !activeSearch(s)?.next) searchForum(s); // next: these words were already searched
    });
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
      else if (toggle === 'mine') {
        if (!s.mine && !myName() && !askName()) return;
        s.mine = !s.mine;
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
      Object.assign(s, { query: '', mine: false, unreadOnly: false, starredOnly: false, bugsOnly: false });
      el.querySelector('.poe2x-search').value = '';
      savePref('range', 'all');
      el.querySelector('.poe2x-range').value = 'all';
      update();
    });
    s.list.addEventListener('click', onRowClick);
    s.list.addEventListener('auxclick', onRowClick);
    s.more.addEventListener('click', () => (activeSearch(s) ? searchForum(s) : nextPage()));
    s.olderBtn.addEventListener('click', () => readOlder(s).catch((err) => console.warn('[poe2x] could not read older topics:', err)));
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
      total: undefined, // real topic count of this list (posts holds only the pages loaded so far)
      catInfo: {}, // category id -> { total }
      catList: siteCats(),
      query: '',
      search: null,           // forum search: { words, posts, next, total, status }
      mine: false,
      unreadOnly: false,
      starredOnly: false,
      bugsOnly: false,
      next: { new: 0, top: 0 }, // offset of the next page to load, per sort=new / sort=top
      fetching: false,
      older: '',              // progress text while older topics are being read
      replyQueue: [],         // topics whose newest reply Latest activity still has to read
      readers: 0,             // Latest activity readers running
      loading: true,
      el,
      cats: el.querySelector('.poe2x-cats'),
      heading: el.querySelector('.poe2x-title-h'),
      list: el.querySelector('.poe2x-list'),
      more: el.querySelector('.poe2x-more'),
      olderBtn: el.querySelector('.poe2x-older'),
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
    const landing = /^\/community\/?$/.test(sitePath());
    if (!host || (landing && !host.querySelector('.category-link'))) return;

    const s = build(r);
    state = s;
    // Landing page keeps the category index on top; category pages put the list first.
    if (r.tag) host.prepend(s.el);
    else host.append(s.el);
    document.documentElement.classList.add('poe2x-on');
    render();

    try {
      await loadMore(s, pageKind(s));
      s.loading = false;
      const title = r.tag && s.posts.flatMap((p) => p.tags).find((t) => t.id === r.tag)?.title;
      if (title) s.heading.textContent = title;
      render();
      if (!s.catList.length) s.catList = await catsFromTags(s.posts);
      loadCatInfo(s, s.catList.map((c) => c.href.split('/')[2]));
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
    if (seg === 'top' || seg === 'new') return { tag: '', sort: seg === 'top' ? 'hot' : seg }; // the site's own sort routes
    return { tag: seg, sort: 'new' };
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

  // Use the native setter + an input event so the site's framework registers the change.
  function setInput(input, value) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }

  // ───────────────────────────── Drafts ─────────────────────────────
  // The forum forgets a half-written post or comment as soon as you leave its page or close the comment box.
  // Keep what was typed (one draft per new-post type, per thread and per comment replied to), put it back
  // into the empty form next time, and forget it once it is posted.
  const DRAFT_DAYS = 30;
  let draft = null;              // the form being kept: { key, editor, title, last }
  let posted = null;             // key of the draft whose form was just submitted
  const judged = new WeakSet();  // editors already looked at
  function saveDraft(key, d) {
    const all = store.get('drafts', {});
    if (d) all[key] = { ...d, at: Date.now() }; else if (key in all) delete all[key]; else return;
    store.set('drafts', all);
  }
  {
    const all = store.get('drafts', {});
    const old = Object.keys(all).filter((k) => Date.now() - all[k].at > DRAFT_DAYS * 864e5);
    old.forEach((k) => delete all[k]);
    if (old.length) store.set('drafts', all);
  }
  const isBlank = (editor) => !editor.textContent.trim() && !editor.querySelector('img');

  function draftForm() {
    // The forum shows the form at /community/new-post too, with no type in the address.
    let m = sitePath().match(/^\/community\/new-post(?:\/([^/]+))?\/?$/);
    if (m) {
      const form = document.querySelector('.new-post-form__form');
      return form && { key: 'post:' + (m[1] || ''), form, title: form.querySelector('.new-post-form__post-title input') };
    }
    m = sitePath().match(/^\/community\/post\/(\d+)/);
    const form = m && document.querySelector('.comment-form__form');
    if (!form) return null;
    const replyTo = document.querySelector('.comment-form__reply-to-comment')?.id.match(/\d+/)?.[0];
    return { key: `comment:${m[1]}` + (replyTo ? ':' + replyTo : ''), form };
  }

  function syncDraft() {
    // The form went away after a submit (the new post opened, the comment box closed): it was posted.
    if (posted && !document.querySelector('.new-post-form__form, .comment-form__form')) {
      if (posted.startsWith('comment:') || /^\/community\/post\/\d+/.test(sitePath())) saveDraft(posted, null);
      posted = null;
    }
    const f = draftForm();
    const editor = f?.form.querySelector('.ProseMirror');
    if (!editor) { draft = null; return; }
    if (draft?.editor !== editor) {
      draft = null;
      if (judged.has(editor)) return;
      judged.add(editor);
      const filled = !isBlank(editor) || !!f.title?.value;
      if (filled && !f.title) return; // a comment box that opens filled is editing a comment: not a draft
      draft = { key: f.key, editor, title: f.title, last: '' };
      const saved = store.get('drafts', {})[f.key];
      if (saved && !filled) restoreDraft(draft, saved);
    }
    const d = { title: draft.title?.value || '', html: draft.editor.innerHTML };
    const json = JSON.stringify(d);
    if (json === draft.last) return;
    draft.last = json;
    saveDraft(draft.key, isBlank(draft.editor) ? null : d);
  }

  function restoreDraft(d, saved) {
    if (d.title && saved.title) setInput(d.title, saved.title);
    // Hand the text to the editor as a paste, so it keeps its formatting and the forum's form sees it.
    const data = new DataTransfer();
    data.setData('text/html', saved.html);
    d.editor.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));

    document.querySelector('.poe2x-draft-note')?.remove();
    const note = Object.assign(document.createElement('div'), { className: 'poe2x-banner poe2x-draft-note' });
    note.innerHTML = 'Draft restored. <button type="button">Discard</button>';
    note.querySelector('button').addEventListener('click', () => {
      d.editor.focus();
      getSelection().selectAllChildren(d.editor);
      document.execCommand('delete');
      if (d.title) setInput(d.title, '');
      saveDraft(d.key, null);
      note.remove();
    });
    document.body.append(note);
    setTimeout(() => note.remove(), 10000);
  }

  document.addEventListener('input', () => { if (draft) syncDraft(); }, true); // save each keystroke, not just every tick
  document.addEventListener('submit', () => { if (draft) posted = draft.key; }, true);
  document.addEventListener('click', (e) => {
    if (e.target.closest?.('.comment-form__actions button[type=button]')) posted = null; // Cancel
  }, true);

  // ───────────────────────────── Bug report starter ─────────────────────────────
  // Arriving from "+ Bug report": put "[Bug] " in the new-post title (once) and show a short hint.
  function syncNewPost() {
    if (!/^\/community\/new-post(?:\/.*)?$/.test(sitePath()) || !sessionStorage.getItem(BUG_INTENT)) return;
    const input = document.querySelector('.new-post-form__post-title input');
    if (!input) return; // form not rendered yet: try again next tick
    sessionStorage.removeItem(BUG_INTENT);
    if (!input.value) setInput(input, '[Bug] ');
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
    syncDraft(); // before syncNewPost, so a "[Bug] " title alone doesn't count as something already typed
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
