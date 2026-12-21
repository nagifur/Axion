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

Keep the direct `sharp` dependency compatible with Astro's `sharp` dependency
so npm installs a single version. Loading different native versions in the same
process can break image processing on Windows with
`colourspace: parameter space not set`. After dependency changes, restart the
development server so it loads the updated native libraries.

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
marquee is the one intentional loop (a story element) and stops when motion is off.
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
  the head script in `header.astro` and cleared once the reveal finishes.
- The restricted access gate drops its shackle and then reveals its heading.
  `.is-locked` stops the reveal from replaying when the card is moved.
- Terminal replies (`.console-reply`) fade in; echoed commands appear instantly.
- Database tabs move a 2px `.db-tab-indicator` with transforms only.
  [`src/lib/databaseTabs.js`](../src/lib/databaseTabs.js), inlined in the head,
  restores the selected tab before the first paint and before Astro document swaps.
  Valid `?tab=` deep links override the saved `db-active-tab`; initialization does
  not animate or move focus.
- Legend filters dim the records that are leaving, FLIP the ones that remain,
  then fade restored records back in.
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

Images are stored in [`src/assets/images/`](../src/assets/images/), while files
that need to be served directly are stored in [`public/`](../public/).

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

### Room Level Palettes

Room art is painted once in grey key colours and recoloured per level at build
time from [`palettes.json`](../src/sim_assets/rooms/palettes.json). Rooms can opt
out with `"palette": "own"`. See
[Level Palettes](simulation/facility.md#level-palettes) for the painting guide and
the `npm run palettes` tool (report, preview, convert).

## Monitoring Simulation

Assemble rooms, door links, and elevator openings before creating a `World`, including
in test fixtures. The world builds its level, elevator, and physical passage indexes
at construction. Props, items, and live door state remain editable.

Routine trips share one route search per planning decision. Keep the authored
room order for weighted choices; use point-specific routes for tasks that need
to reach a particular spot inside a room.

The simulation reference is split by topic:

- [Monitoring and simulation behavior](simulation/monitoring.md)
- [Facility rooms, events, and navigation maps](simulation/facility.md)
- [Props, status effects, and creature behavior](simulation/behavior.md)
- [Artwork, items, editor, doors, and elevators](simulation/assets.md)

### Working on the Simulation

The simulation is a small game loop, not an entity-component framework. Start with
[`World.update`](../src/lib/sim/world.ts): facility events and statuses tick before
actors act; escorts, room effects and carried prey are synchronized afterwards.
Keep that order explicit when adding mechanics.

| Folder under [`src/lib/sim/`](../src/lib/sim/) | What lives there |
| --- | --- |
| [`actors/`](../src/lib/sim/actors/) | Agents, creatures, rosters, planning, schedules, needs, and status effects. |
| [`rooms/`](../src/lib/sim/rooms/) | Room loading and layout, level palettes for room art, navigation geometry, pathfinding, and room effects. |
| [`facility/`](../src/lib/sim/facility/) | Doors, elevators, between-room travel, security, and maintenance. |
| [`events/`](../src/lib/sim/events/) | Facility and floor events, incidents, and earthquakes. |
| [`props/`](../src/lib/sim/props/) and [`items/`](../src/lib/sim/items/) | Prop definitions, collisions and interaction; item definitions and tasks. |
| [`vore/`](../src/lib/sim/vore/) | Swallowing mechanics and the remains lifecycle. |
| [`rendering/`](../src/lib/sim/rendering/) | Feed drawing, sprite frames, and image loading. |
| [`monitoring/`](../src/lib/sim/monitoring/) | The monitoring page, camera feed, and HUD; [`overview/`](../src/lib/sim/monitoring/overview/) owns the floor plan and camera transitions. |
| [`editor/`](../src/lib/sim/editor/) | The debug layout and collision editors; [`server/`](../src/lib/sim/editor/server/) owns the dev-only save endpoints. |

[`world.ts`](../src/lib/sim/world.ts) and [`random.ts`](../src/lib/sim/random.ts) stay
at the root as the simulation coordinator and shared random source.

Use these boundaries when deciding where a change belongs:

- **State:** `Agent`, `Creature`, `Room` and `Prop` hold live game objects. Shared
  tuning and behavior definitions are data, not storage for an individual actor.
- **Decisions:** [`planning.ts`](../src/lib/sim/actors/planning.ts) chooses staff plans;
  [`creaturePlanning.ts`](../src/lib/sim/actors/creaturePlanning.ts) chooses creature actions.
  Weight calculations must be side-effect-free; only the chosen plan may reserve resources.
- **Actions:** staff plans are ordered `Task[]` values. A task's `update` returns
  `true` when it finishes. `start` can run again after an interruption, so it must
  not duplicate reservations or one-time effects. `end` releases the current task;
  `cancel` releases queued or suspended tasks when a plan is replaced. Completion
  clears the current task before calling `end`, allowing it to schedule a new plan.
- **Presentation:** rendering and monitor input read the game state. Do not put
  gameplay timers or decisions in drawing code. Simulation time is measured in
  seconds; overview animation time is measured in milliseconds. The staff schedule
  deliberately uses `world.now()` rather than accelerated simulation time.

Use [`random.ts`](../src/lib/sim/random.ts) for simulation randomness. A fixed
random source and fixed `world.now()` make behavior reproducible in tests.
Runtime modules must use erasable TypeScript because tests import them directly
with Node's type stripping (for example, declare constructor fields explicitly
instead of using parameter properties).

#### Simulation testing

Run the full simulation suite, the focused unit subset, or TypeScript validation
from the repository root with Node.js 24:

```sh
npm run test:sim
npm run test:sim:unit
npm run typecheck
npm run check:sim
npm run build
```

Run one test file directly with `node --test tests/sim-navmap.test.mjs`, or pass
several test file paths to the same command. `test:sim:unit` currently covers the
randomness and live-stats unit tests; the full suite includes integration and
real-facility validation. `typecheck` runs `astro sync` before TypeScript so a
fresh checkout does not need a prior build or dev-server run.

Test individual mechanics with minimal synthetic rooms and controlled actors.
Use small connected synthetic facilities when a test needs multiple systems to
interact, such as room transitions or elevators. Use `loadFacility()` and
production assets for real-facility checks: room configuration, authored assets,
connectivity, and intended facility-wide behavior. Keep the scenario setup
visible; add a small helper under `tests/helpers/` only when it removes repeated
setup without hiding the mechanic under test.

Use `seededRandom(seed)` with `setRandomSource()` for reproducible simulation
randomness, and restore the source with a test cleanup hook such as
`t.after(() => setRandomSource(null))`. Prefer Node's test-context mocks
(`t.mock.method`) for other globals; they restore automatically. Restore any
mutable registries or shared definitions in cleanup hooks too. Advance
simulation time with `world.update(dt)` instead of waiting in real time, and
bound loops with useful failure context (for example, the seed, room, agent, or
simulated time).

Avoid selecting production rooms or entrances by incidental array position,
using arbitrary random values to force a target, or requiring autonomous agents
to visit every eligible room within a fixed duration. Query by stable IDs or
mechanics, and assert meaningful outcomes. Keep exact checks when they protect
an intentional facility, camera-ordering, serialization, or asset contract.
GitHub Actions runs `npm run check:sim` on pushes to `main` and `AxionSim` and on
pull requests.
