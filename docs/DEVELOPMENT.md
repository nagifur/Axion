# Development and Content Guide

Technical reference for maintaining the Axion website and authoring its content.
For character submissions, start with the [content templates](../templates/README.md).

## Local Development

Install Node.js and npm. The deployment workflow uses Node.js 20.
From the repository root, run:

```sh
npm ci
npm run dev
```

The development server is usually available at [http://localhost:4321](http://localhost:4321).
Astro reports the exact URL in the terminal.

| Command | Description |
| --- | --- |
| `npm run dev` | Start the local development server with hot reload. |
| `npm run build` | Build the production site into `dist/`. |
| `npm run preview` | Preview the production build locally after building. |

Pushes to `main` trigger a production build and deployment to GitHub Pages through
[GitHub Actions](../.github/workflows/deploy.yml). The workflow can also be run manually.

Facility map links use trailing slashes before section anchors (for example,
`/Levels/3/#security`). GitHub Pages redirects slashless directory URLs; Astro's
client router replaces the destination with the redirect URL, losing the anchor.

### Font Loading

The shared head in [`src/components/header.astro`](../src/components/header.astro)
preloads the three site WOFF fonts with anonymous CORS so the CSS font requests
reuse them. Keep these URLs in sync with the `@font-face` sources in
[`public/style.css`](../public/style.css). These faces use `font-display: block`
to avoid briefly showing fallback typography on first load. The browser limits
the blocking period, so text remains readable if a font is slow or unavailable;
do not hide the page with a JavaScript font-loading gate.

### Interface Motion

Motion tokens live in [`public/style.css`](../public/style.css): `--dur-micro`
(180ms), `--dur-reveal` (480ms), `--dur-exit` (310ms), and `--ease-out`.
Motion confirms actions, reveals requested content, or identifies a facility
destination; there are no automatic page/scroll reveals. The home-page bulletin
marquee and the focused terminal caret are intentional loops that stop when motion is off.
Wrap every `:hover` rule in `@media (hover:hover)`; keep `:focus-visible` outside it.

Use interruptible transitions for interactive states and keyframes only for
one-off reveals. Animate transform/opacity, not position or dimensions; the
navigation drawer uses `grid-template-rows`. Reveal a database panel as one
unit, not staggered records. Live submission previews must not animate on edits.
Animations Off and system reduced motion disable animations, transitions, and
smooth scrolling. Keep focus indicators and no-JavaScript content visible.

Facility motion in [`public/script.js`](../public/script.js) shares helpers at
the top of the file: `motionEnabled()`, `motionMs(token)`, and
`flipLayout(elements, mutate, duration)`. Web Animations calls must check
`motionEnabled()` themselves, because the global CSS kill switch does not stop them.

- Window minimize/restore FLIPs the following siblings instead of animating height.
- The lightbox grows from its thumbnail and shrinks back to it on close.
- `.retrieval-bar` appears only when navigation takes longer than 150ms.
- The home boot log plays once per session: `data-boot` on `<html>` is set by
  the head script in `header.astro` and cleared once the final `help` hint
  finishes revealing. The terminal focuses only on an untouched desktop page
  load without a fragment, never after a client-side navigation. The caret
  stays solid during edits and with motion off, and is hollow when unfocused.
- The restricted access gate drops its shackle and then reveals its heading.
  `.is-locked` stops the reveal from replaying when the card is moved.
- Terminal replies (`.console-reply`) fade in; echoed commands appear instantly.
- Database tabs move a 2px `.db-tab-indicator` with transforms only.
  [`src/lib/databaseTabs.js`](../src/lib/databaseTabs.js), inlined in the head,
  restores the selected tab and legend filter before the first paint and before
  Astro document swaps (including Back/Forward). The URL is the source of truth:
  `?tab=<name>&filter=<category>` is rewritten with `history.replaceState`
  (keeping `history.state`, unrelated parameters and the hash) on every change, so
  returning from a record restores the selection without extra history entries.
  Valid `?tab=` values override the saved `db-active-tab`; invalid ones fall back
  to it. Filters are never stored, and missing or unknown filters show all records.
  Initialization does not animate or move focus.
- Legend filters dim the records that are leaving, FLIP the ones that remain,
  then fade restored records back in. A tab with no matches offers to clear the
  active filter. The instant filter pass (`applyDatabaseFilter`) lives in
  `databaseTabs.js` so pre-paint restoration and `script.js` share it.
- Database record rows (styles scoped to `.db-panels`) are fully clickable. An
  `a::after` layer behind the link widens its hit area and carries the hover
  and focus tint. Rows ignore pointer events so clicks on badges reach the
  link. Tree connectors are drawn per row, so the line stops at the last
  visible stub. Row padding comes from `--db-row-pad`, which is larger on
  coarse pointers.
- Facility map levels trace their rule in the level tint on hover or keyboard focus.
- A successful submission shows a "Received" button in `--ok` before the alert.

## Content Structure

Most database entries are Markdown files in [`src/content/`](../src/content/):

```text
src/content/
|-- articles/    # News and world-information articles
|-- entities/    # Captured entities and their profiles
|-- pages/       # Static Markdown pages
|-- personnel/   # Personnel profiles
`-- synthetics/  # Synthetic profiles
```

Each collection has a schema in [`src/content.config.ts`](../src/content.config.ts).
When adding or editing an entry, keep its frontmatter consistent with that schema.
Set `draft: true` on articles, personnel, entities, or synthetics that should not
appear in the published database. Draft files committed to this public repository
are still publicly readable; this is not a privacy setting.

The submit page requires a name (or entity number / report title) and author for
every file, plus an employee ID for personnel or a synthetic ID for synthetics.
These fields must be filled before submitting, downloading, or copying a file.
IDs can be edited below the profile image and are exported as strings to preserve
leading zeroes. An entity's ID is its filename slug, generated from its entity
number. When writing YAML manually, quote IDs with leading zeroes (for example,
`employeeID: "0001"`).

To mark a personnel, entity, or synthetic profile as hunted by Axion (fired and
wanted, escaped containment, etc.), add a `wanted` block to its frontmatter. The
profile then shows a red alert banner, a stamp over the profile image, a tag in
the database list, and a stamp on its social share image:

```yaml
wanted:
  status: Escaped # Headline text, e.g. Wanted or Escaped (defaults to Wanted)
  reason: Breached containment. Believed to be hiding in the city.
  instruction: If sighted, do not engage. Contact Axion Security immediately. # Optional; this is the default
```

Remove the block once the character is captured or cleared.

The home terminal's `watchlist` command lists these published records. The
homepage builds the list from its draft-filtered collections with
[`src/lib/watchlist.ts`](../src/lib/watchlist.ts) and passes only the ID,
display name, and status through the console's `data-watchlist` attribute.
Entities and synthetics show their designation and nickname, and personnel show
their name. Placeholder nicknames are skipped, and the status is shown as written,
in uppercase.

Images are stored in [`src/assets/images/`](../src/assets/images/), while files
that need to be served directly are stored in [`public/`](../public/).
Profile pages omit the Gallery window when no gallery entries are defined.
The database omits empty record groups, but unavailable records still count.

Profile stat grids display standalone `Unknown` values consistently, regardless
of case or surrounding hyphens. Artifact profiles omit Species, Gender, Height,
and Trophic Role when those values are blank or `None`. Redactions and tooltip
markup stay intact; these display rules do not change the Markdown records.

### Article Images

Place article images in `src/assets/images/<article-slug>/`, where the slug is
the Markdown filename without `.md`. For example, `magic-system.md` uses
`src/assets/images/magic-system/`.

Insert an image on its own line, separated from surrounding text by blank lines:

```markdown
::image{file="nagi-explaining-magic.gif" alt="Nagi explaining magic" caption="Nagi explaining magic" align="center"}
```

The folder is inferred from the article filename. To use another image folder,
add `folder="actual-folder-name"`; `folder="slug"` is a literal folder name, not
a placeholder. Alignment supports `full` (the default), `center`, `left`, and
`right`. Captions are optional.

Images are bundled with build-generated URLs without re-encoding, preserving
animated GIFs. Existing files in `public/images/articles/<article-slug>/` remain
supported, but assets take priority. Missing images cause an explicit rendering
error. Report submission ZIPs include images under `src/assets/images/`.

### Math Notation

Markdown bodies support LaTeX-style math, rendered locally with KaTeX (no external
rendering service). Use `$...$` inline:

```markdown
The density is $\rho_M \approx 1.2 \times 10^8 \,\mathrm{p}/\mathrm{m}^3$.
```

For a centered equation, place `$$` on separate lines:

```markdown
$$
\rho_M \approx \frac{1.2 \times 10^8 \,\mathrm{p}}{\mathrm{m}^3}
$$
```

Use `^` for exponents, `_` for subscripts, and braces for multiple characters
(`10^{-8}`, `x_{total}`). The submission body preview also supports inline math
and standalone `$$` blocks. Backtick code spans show math syntax literally.

## Project Layout

```text
src/
|-- components/  # Shared Astro components
|-- content/     # Markdown content entries
|-- lib/         # Markdown plugins and shared helpers
`-- pages/       # File-based Astro routes
public/          # Static files, fonts, icons, and site scripts/styles
scripts/         # Maintenance scripts
```

### Facility Map Art

The facility map art in [`public/facility/`](../public/facility/) is generated
from pixel-art PNGs with [`scripts/pixel-png-to-svg.mjs`](../scripts/pixel-png-to-svg.mjs).
For example, from the repository root:

```sh
node scripts/pixel-png-to-svg.mjs public/Level_0.png public/facility/level-0.svg
```
