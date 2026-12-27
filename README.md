<div align="center">

# PoE2 Forum Classic Layout

**A compact, classic-style layout for the [Path of Exile 2 forum](https://pathofexile2.com/community).**
Sortable topic list, a side panel with categories and views, and a thread view as dense as old Reddit.

[![Forum compatibility](https://img.shields.io/endpoint?style=for-the-badge&labelColor=333&cacheSeconds=300&url=https%3A%2F%2Fraw.githubusercontent.com%2FAlzucard%2Fpoe2-forum-classic-layout%2Fstatus%2Fstatus.json)](https://github.com/Alzucard/poe2-forum-classic-layout/actions/workflows/e2e.yml)

[![Latest release](https://img.shields.io/github/v/release/Alzucard/poe2-forum-classic-layout?label=release)](https://github.com/Alzucard/poe2-forum-classic-layout/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/Alzucard/poe2-forum-classic-layout/total)](https://github.com/Alzucard/poe2-forum-classic-layout/releases)
![Manifest V3](https://img.shields.io/badge/manifest-v3-4285F4)
![Chrome, Edge and Firefox](https://img.shields.io/badge/browser-Chrome%20%7C%20Edge%20%7C%20Firefox-555)
[![License: MIT-0](https://img.shields.io/badge/license-MIT--0-green)](LICENSE)

[Install](#install) · [Features](#features) · [Wiki](https://github.com/Alzucard/poe2-forum-classic-layout/wiki) · [Report a bug](https://github.com/Alzucard/poe2-forum-classic-layout/issues)

![Topic list with the side panel](docs/topic-list.jpg)

<sub>Screenshots use mock data, not real forum posts.</sub>

</div>

> [!NOTE]
> Unofficial. Not affiliated with or endorsed by Grinding Gear Games. See the [disclaimer](#disclaimer).

## Contents

- [Features](#features)
- [Install](#install)
- [Privacy](#privacy)
- [How it works](#how-it-works)
- [Limits](#limits)
- [Documentation](#documentation)
- [Development](#development)
- [Contributing](#contributing)
- [Disclaimer](#disclaimer)
- [License](#license)

## Features

It works on the English forum and its language versions (`/de/community`, `/fr/community`, …). Each language is a forum of its own with its own topics: the list shows the one whose page you're on, whatever your browser's language, and its links stay there.

### Topic list

- **Tabs:** *New*, *Latest activity* (newest reply first, with each topic's last reply time), *Hot* (the forum's own "Top" order, a mix of age and votes), *Top* (most votes) and *Most replies*. Pinned topics stay on top.
- **Saved topics:** every topic the extension loads is saved in your browser. *Top*, *Most replies*, *Bookmarked*, *My posts*, *Bug Reports* and the text filter also show the saved ones, without asking the forum again.
- **Read older topics once:** a button below the list, in a category, whenever saved topics are shown there. It reads and saves the category's older topics, at most 25 requests (1000 topics) per click, and each topic is read only once.
- **Table columns:** topic, author with posting time, votes and replies. *All topics* also has the category, *Latest activity* the last reply.
- **Search:** press Enter in the filter box to search the forum for those words, in the open category or everywhere on *All topics*. It finds whole words in titles and texts; put quotes around an exact phrase. Clear the box to get the list back.
- **Filters:** a text filter (as you type) and a time range (24h / week / month) above the list. On *Latest activity* the time range counts a topic's last reply.
- **Unread tracking and bookmarks**, stored in your browser only, plus *Mark all read*. Topics you've opened have a darker title, and *+3* after the replies means three new ones since you opened it. The bookmark and bug buttons appear when you hover over a topic.

### Side panel

- **New thread** opens the forum's own new-post page.
- **Categories** with the forum's real topic counts.
- **Views:** *Unread*, *Bookmarked* and *My posts*. Combine them as you like.

### Bug Reports

The forum has no bug tag, so the extension adds a virtual category:

- **Bug Reports** in the side panel, and a matching filter.
- **A bug label button** on every topic.
- **Bug report**, a button that starts a new post with `[Bug] ` in the title.

Bug topics are recognised by a `[Bug]` or `[Bug Report]` title prefix. Bug Reports only exists in browsers that run this extension; the posts themselves are filed under the forum's real *Feedback* tag.

### Thread view

A floating toggle on thread pages cycles through three levels:

| Level | What you get |
| --- | --- |
| **Compact** | Tighter spacing, small avatars and capped image heights. |
| **Extra compact** | As dense as old Reddit: no avatars, small text, votes next to the name, and a thin line down the left of each reply. |
| **Off** | The forum's own layout. |

In extra compact, click a reply's line to fold the reply and its answers into one row. *Click to expand* opens it again. Folding is the forum's own feature, and the forum remembers what you folded.

### Drafts

The forum forgets what you typed as soon as you leave the page or close the comment box, for example with the browser's Back button. The extension keeps it:

- **New posts** (title and text, one draft per post type), **comments on a thread** and **replies to a comment** (one draft each).
- Coming back to an empty form puts the draft back, formatting included, with a *Draft restored* note and a **Discard** button.
- A draft is deleted once it is posted. If posting fails it stays. Drafts you never come back to are dropped after 30 days.

### Look and feel

- **Display menu:** show or hide the topics' excerpts (hidden: one line per topic), and a font setting (system fonts) for the list and thread pages.
- **The site's own look:** the list uses the forum's own fonts and exact colours. Threads and the new/edit post forms keep theirs.

<table>
  <tr>
    <td><img src="docs/topic-list-compact.jpg" alt="Topic list without excerpts"></td>
    <td><img src="docs/bug-reports-font.jpg" alt="Bug Reports filter and Monospace font"></td>
  </tr>
  <tr>
    <td align="center"><sub>Without excerpts</sub></td>
    <td align="center"><sub>Bug Reports filter with the Monospace font</sub></td>
  </tr>
</table>

## Install

The extension isn't in the Chrome Web Store or on addons.mozilla.org; you install it from the [latest release](https://github.com/Alzucard/poe2-forum-classic-layout/releases/latest).

**Chrome and Edge** (loaded in Developer mode):

1. Download `poe2-forum-classic-layout-<version>-chrome.zip` from the [latest release](https://github.com/Alzucard/poe2-forum-classic-layout/releases/latest) and unzip it somewhere permanent.
2. Open `chrome://extensions` (Edge: `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked** and select the unzipped folder.
4. Open <https://pathofexile2.com/community>.

**Firefox** (128 or later): open `poe2-forum-classic-layout-<version>-firefox.xpi` from the latest release in Firefox and click **Add**. The file is signed by Mozilla, so it stays installed.

**Updating:** Chrome and Edge: download the new zip, replace the folder's contents, then click the reload icon on the extension's card. Firefox: open the new `.xpi`. Your settings, bookmarks and read state are kept.

**From source:** clone this repository and load the folder with **Load unpacked**. The extension only needs `manifest.json`, `content.js`, `page-guard.js` and `styles.css`.

## Privacy

- **No extension permissions**, no background script, and no analytics.
- **Nothing leaves your browser** except the normal requests to pathofexile2.com.
- **Settings, read state, bookmarks, last-reply times and drafts** live in the forum's `localStorage`, under keys starting with `poe2x:` (last-reply times are `poe2x:activity`, drafts `poe2x:drafts`). **Saved topics** live in the browser's database for the forum (IndexedDB, `poe2x`): about 0.5 KB per topic, so even the whole forum takes only some 10 MB. The wiki's [Settings and Data](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/Settings-and-Data) page describes the keys.

## How it works

The extension reads the forum's own `/internal-api/community/...` endpoints, the same ones the site uses, to load the topic list, 40 topics per request (the most the forum allows). A list asks for its first 40 newest topics when you open it, the next 40 each time you click *Show more*, and the forum's *Top* list only once you open *Hot* or *Top*, so opening a category costs one request instead of loading hundreds of topics up front. On most category pages the forum has just loaded its Top list itself, and the extension reads that answer from the browser's cache instead of asking again. Opening a list reads no replies. The forum's topic list has no "last reply" time and the forum offers no sort by activity, so *Latest activity* asks for the newest page of replies of each loaded topic that has replies: usually one request per topic, made only while that tab is open. A topic's last reply time is remembered until its reply count changes, so coming back only asks about topics with new replies. If a topic has new replies but its newest page shows nothing newer than last time, the new reply answers an older comment, so the next pages are read until it turns up (at most 10 pages). A topic whose replies can't be read shows *?* as its last reply and is asked again the next time.

"My posts" needs your forum name (e.g. `Name#1234`): the extension reads it from the site header, or asks once.

Details are in the wiki's [How It Works](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/How-It-Works) page.

## Limits

A list holds only the topics loaded so far: the 40 newest when you open it, 40 more with each *Show more*, and on *Hot* and *Top* the forum's Top list, 40 at a time. Category and *All topics* counts are the forum's real totals (a category's count can be up to 10 minutes old), but sorting, filters and views only see the loaded and saved topics. Click *Show more* or *Read older topics once* to look further back:

- **Latest activity** only re-orders the loaded topics: an older topic that just got a reply shows up only once *Show more* has loaded it. The first time a topic is read, a reply nested under an older comment of a topic with more than 30 comments can be missed.
- **Saved topics** show their votes and replies as last seen, and one deleted since stays in the list. A topic your browser never loaded is missing until *Read older topics once* reaches it. At most 200 saved topics are shown at a time; the count above the list says how many there are.
- **Text filter, Bug Reports, Bookmarked and My posts** only look through the loaded and saved topics. Press Enter in the filter box to search the whole forum: one request per search, 40 results at a time.

See [Limits](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/Limits) and [Forum Quirks](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/Forum-Quirks). One forum bug worth knowing: *Show more comments…* under some replies leads nowhere, with or without this extension.

## Documentation

The **[wiki](https://github.com/Alzucard/poe2-forum-classic-layout/wiki)** has the full manual:

| Page | Covers |
| --- | --- |
| [Installation](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/Installation) | Release or source install, updating, removing |
| [Features](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/Features) | Every part of the topic list and side panel |
| [Thread View](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/Thread-View) | The compact levels and folding replies |
| [Settings and Data](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/Settings-and-Data) | What is stored, and how to reset it |
| [How It Works](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/How-It-Works) | Endpoints, caching and requests |
| [Forum Quirks](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/Forum-Quirks) | Bugs in the forum itself and how the extension handles them |
| [Development and Testing](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/Development-and-Testing) | Project layout, tests, CI and releases |
| [FAQ](https://github.com/Alzucard/poe2-forum-classic-layout/wiki/FAQ) | Common questions and troubleshooting |

## Development

Plain JavaScript and CSS, with no build step and no runtime dependencies. Edit the files, then click reload on the extension's card.

```
npm install
npx playwright test                    # headless Chromium with the unpacked extension
npx playwright test -g "<test name>"   # a single test
PW_HEADED=1 npx playwright test        # watch it run
npm run package                        # release zips for Chrome and Firefox in dist/
```

The end-to-end tests run against the **real forum**, one worker and in order. Some use a mocked forum API for controlled data. CI runs them on every push to `main` and `dev`, on pull requests and daily; the runs on `main` set the **Forum compatibility** badge above. Please keep forum traffic low: run the suite or a single test, never in a loop.

## Contributing

Bug reports and pull requests are welcome.

- **Issues:** include the page URL, what you expected and what happened. A screenshot helps.
- **Pull requests:** keep changes small, add or update a test in `tests/e2e.spec.js`, and keep this README true when behaviour changes.
- **Screenshots** in `docs/` use mock data, never real forum posts.

## Disclaimer

This project is not made by or affiliated with Grinding Gear Games. It relies on undocumented internal endpoints that can change or disappear without notice, and it makes extra requests to the forum. GGG's [Terms of Use](https://www.pathofexile.com/legal/terms-of-use-and-privacy-policy) restrict automated access and inspecting the site's communication protocols, so use it at your own discretion.

## License

[MIT-0](LICENSE): do anything you like with it, no attribution required.
