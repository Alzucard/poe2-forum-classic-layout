# PoE2 Forum Classic Layout

[![Forum compatibility](https://img.shields.io/endpoint?style=for-the-badge&labelColor=333&cacheSeconds=300&url=https%3A%2F%2Fraw.githubusercontent.com%2FAlzucard%2Fpoe2-forum-classic-layout%2Fstatus%2Fstatus.json)](https://github.com/Alzucard/poe2-forum-classic-layout/actions/workflows/e2e.yml)

[![Downloads](https://img.shields.io/github/downloads/Alzucard/poe2-forum-classic-layout/total)](https://github.com/Alzucard/poe2-forum-classic-layout/releases)

A Chrome extension that turns the [Path of Exile 2 forum](https://pathofexile2.com/community) into a
compact, classic-style forum: a sortable topic list, a side panel with categories and views, and a quieter, more
coherent look across the whole forum.

> Unofficial. Not affiliated with or endorsed by Grinding Gear Games. See [Disclaimer](#disclaimer).

![Topic list with the side panel](docs/topic-list.jpg)

*Screenshots use mock data, not real forum posts.*

## Features

- **Topic list** with tabs: Latest activity, New, Top, Most replies. Pinned topics stay on top.
- **Side panel** with *+ New thread*, the forum's categories with topic counts, and views: *Unread*,
  *Bookmarked*, *My posts* and *Replied to* (combine them as you like).
- **Filters:** text filter and time range (24h / week / month) above the list.
- **Topic rows** show votes next to the author, and replies with the time of the last reply on the right.
- **Unread tracking and bookmarks** (stored in your browser only), plus *Mark all read*. Unread topics
  get a dot; the bookmark and bug buttons appear when you hover over a topic.
- **Font setting** (system fonts) for the forum content, on the list and on thread pages.
- **Compact mode** for the list (font and density live in the *Display* menu), and a **compact thread view** with a floating toggle that cycles compact, extra compact and off. Extra compact is as dense as old Reddit: no avatars, small text, votes next to the name, and a thin line down the left of each reply. Click the line to fold the reply and its answers into one row; *Click to expand* opens it again. Folding is the forum's own, and the forum remembers it.
- **+ New thread** opens the forum's own new-post page.
- **Bug Reports:** a virtual category (the forum has no bug tag), a filter, a bug label button on every
  topic, and a **+ Bug report** button that starts a new post with `[Bug] ` in the title. Bug topics are
  recognised by a `[Bug]` / `[Bug Report]` title prefix. Bug Reports exists only in browsers running
  this extension; posts themselves are filed under the forum's real *Feedback* tag.
- **Shared theme** for threads and the new/edit post forms so every forum page looks the same.

![Compact density](docs/topic-list-compact.jpg)

*Compact density (above), and the Bug Reports filter with the Monospace font setting (below).*

![Bug Reports filter and font setting](docs/bug-reports-font.jpg)

## Limits

Each list loads the 300 newest topics of that page plus its 100 most-voted topics, not the whole
forum. Category and *All topics* counts are the forum's real totals, but everything else works on the
loaded topics only:

- **Latest activity** only moves up loaded topics, so a new reply in an older topic that isn't
  loaded won't bring it to the top.
- **Most replies** can miss an older topic with many replies but few votes.
- **Top with a time range** (24h / week / month) ranks only the loaded topics from that period.
- **Text filter, Bug Reports, My posts and Replied to** only search the loaded topics. The forum
  itself can't search titles.
- **Last reply and Replied to** read up to 600 top-level replies per topic, so in very long threads
  older replies can be missed.

## Install

**From a release (recommended):**

1. Download the `poe2-forum-classic-layout-<version>.zip` file from the
   [latest release](https://github.com/Alzucard/poe2-forum-classic-layout/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.
4. Open <https://pathofexile2.com/community>.

**From source:** clone this repository and load the folder with **Load unpacked**. Only
`manifest.json`, `content.js`, `page-guard.js` and `styles.css` are needed by the extension.

Updating: download the new zip, replace the folder contents, then click the reload icon on the
extension's card in `chrome://extensions`.

## How it works

The forum's own feed has no "last reply" information. The extension reads the forum's
`/internal-api/community/...` endpoints (the same ones the site itself uses) to load posts and, for
posts that have comments, their replies, so it can order by latest activity and find your replies.
What it read is remembered per topic and only read again when the topic gets new replies.
Everything runs in your browser. Settings, read state, bookmarks and the remembered replies live in
`localStorage`; nothing is sent anywhere except to pathofexile2.com.

"My posts" needs your forum name (e.g. `Name#1234`). The extension tries to read it from the site
header and otherwise asks once.

## Disclaimer

This project is not made by or affiliated with Grinding Gear Games. It relies on undocumented
internal endpoints that can change or disappear without notice, and it makes extra requests to the
forum. GGG's [Terms of Use](https://www.pathofexile.com/legal/terms-of-use-and-privacy-policy)
restrict automated access and inspecting the site's communication protocols, so use it at your own
discretion.

## License

[MIT-0](LICENSE)
