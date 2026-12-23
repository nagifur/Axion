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

The simulation reference is split by topic:

- [Monitoring and simulation behavior](simulation/monitoring.md)
- [Facility rooms, events, and navigation maps](simulation/facility.md)
- [Props, status effects, and creature behavior](simulation/behavior.md)
- [Artwork, items, editor, doors, and elevators](simulation/assets.md)

### Working on the Simulation

The simulation is a small game loop: a single `World` advances every room, not
just the room being watched. Start with the [browser lifecycle](#simulation-lifecycle)
and the [world update order](#world-update-order).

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
at the root as the simulation coordinator and shared random source;
[`worldStatuses.ts`](../src/lib/sim/worldStatuses.ts) holds the per-step status upkeep
that `World.update` delegates to.

#### Simulation lifecycle

1. **Build the configuration.** [`monitoring.astro`](../src/pages/monitoring.astro)
   calls [`loadMonitorPage`](../src/lib/monitorPage.ts), which loads the linked
   facility and converts content profiles into rosters. The page sends room data,
   rosters, asset URLs and measured item crops as JSON and renders its markup from
   the components in [`src/components/monitoring/`](../src/components/monitoring/);
   [`cameraMap.ts`](../src/lib/sim/monitoring/cameraMap.ts) lays out the camera buttons.
2. **Mount the browser world.** [`initMonitor`](../src/lib/sim/monitoring/monitor.ts)
   registers item crops before constructing `Room` objects. `World` assigns cell
   occupants and constructs the facility events, floor state, elevator stops and
   shared physical passages. Assemble topology before constructing a `World`,
   including in fixtures; props, items and live door state can change afterward.
   The monitor binds its controls and hooks, loads images, creates the renderer,
   calls `world.populate()` to seed staff and guards, then starts the loop.
3. **Run one variable step per animation frame.**
   [`bindFrameLoop`](../src/lib/sim/monitoring/monitorFrameLoop.ts) converts the
   difference between frame timestamps from milliseconds to seconds and clamps
   it to `0`–`0.1`. The monitor multiplies this by the speed (`1×`, or `4×` in
   debug), so the simulation step can reach `0.4` seconds at `4×`. There is no
   fixed-step accumulator or catch-up loop.
4. **Update, then present.** The monitor calls `world.update(dt)` and then
   [`FacilityEventDirector.update`](../src/lib/sim/events/facilityEvents.ts) with
   the same `dt`. The director schedules announcements and impostor arrivals,
   and handles disguise flashes and expiry. It is separate from the event
   registries ticked inside `World`. The monitor then tracks the selection and
   camera, draws the feed or overview, and refreshes the panels from live state.

**Pause** skips both simulation updates, not the frame callback, input handlers
or wall-clock polling. Feedback uses the unscaled frame delta; overview motion
uses `performance.now()` in milliseconds. Visibility changes reset the frame
baseline and watchdog so time away isn't replayed; they do not toggle pause or
explicitly stop the loop. The browser may suspend or throttle background frames.
Unmounting before an Astro page swap cancels the loop and disposes listeners and timers.

`world.time` accumulates simulated seconds for movement, tasks, statuses, events
and trips. `world.now()` is a separate wall clock (offsettable in debug); the staff
schedule, population targets and on-screen clock use it, so they do not speed up
or stop with `world.time`. See the [clock and schedule notes](simulation/monitoring.md#data-driven-behavior).

#### World update order

[`World.update(dt)`](../src/lib/sim/world.ts) accepts a finite, non-negative
timestep in seconds. The browser clamp and speed multiplier are caller policy,
not part of `World`. A zero step can still run task starts and other transitions,
so it is not a substitute for pause. Preserve these handoffs when changing the loop:

1. **Advance existing particles and room-owned remains.** Particles emitted
   later in this update are not aged here until the following step.
2. **Advance the world clock and events.** Tick facility events first, then each
   floor's active events, power timers and optional floor hook. Their changes to
   power, passages and actors are visible to the later phases.
3. **Tick items, statuses, needs and satisfaction.** Settle pending agent deaths and
   update items. Refresh darkness, tick statuses, then update staff and creature needs and moods and
   settle any newly dead agents. Each item and status collection ticks once,
   including those on held, riding or swallowed staff and on shared doors and
   panels. Capture action-blocked time before statuses expire so actor execution
   gets only the unblocked portion of the step.
4. **Validate prop occupancy, then advance swallowing.** End hidden prop use
   if the prop, occupancy or actor state is no longer valid. `world.vore` then
   updates ingestions, remains and hunts; it can change who is on camera before
   transport and actor updates.
5. **Advance transport.** Update local elevators, then the shared passage doors,
   then deliver due off-camera rides. Actor tasks can use the resulting car and
   door state; arrivals can execute their arrival task in the same world step.
6. **Check population and prepare crowd movement.** At simulated arrival
   intervals, population may add staff to meet the current target. Then the
   crowd system buckets actors by room for local avoidance.
7. **Update agents.** Iterate a snapshot of on-camera staff and recheck
   eligibility before each turn. Skip held, removed, dead and swallowed staff,
   and escorted staff being moved by their leader outside lift travel. Drop
   invalid seats, run applicable creature and trespass reactions, execute the
   agent's tasks, then check electrical exposure along movement in the same room.
8. **Sync staff escorts, update creatures, then finish the crowd step.** Staff
   escort followers catch up to their leaders. Creatures sync to their escorts
   where applicable and run eligible actions. After both actor passes, recheck
   room and eligibility before applying deferred crowd trips.
9. **Update room effects and synchronize.** Recalculate occupancy-controlled lights
   from the resulting room occupancy, advance prop effects, and emit debris and
   sparks. Sync swallowed actors to their carriers, then refresh staff darkness
   from the final room, lighting and inventory state.

#### System interactions and invariants

- **Live state and actor lifecycle.** Actors own their stats and actions; rooms
  hold geometry and contents; props own their state. Definitions are shared
  tuning, not instance state. `world.agents` is camera membership, not the full
  staff population: `world.everyone()` adds elevator riders and swallowed agents.
  Camera membership changes do not perform departure cleanup. Use `World.remove`
  for staff departures so tasks, rides and relationships are cleaned up and the
  removal hook fires. Absorption and remains transformations handle their own
  cleanup and call `World.notifyAgentRemoved` to notify observers afterward.
  Death stops activity and releases agent tasks but is not departure; even a dead
  rider can still arrive. See
  [swallowed actor lifecycle](simulation/behavior.md#working-with-vore-in-code).
- **Events and effects.** `world.events` and `LevelState` own active events at
  their respective scopes. Each scope's event revision changes on start and end,
  including expiration. The debug picker checks these revisions and the viewed
  floor rather than relying on activity logs to refresh its options.
  [`FloorPower`](../src/lib/sim/facility/floorPower.ts)
  owns room power; ordinary loads read their room's supply and linked passage
  panels read both endpoints. Events can change the environment or redirect
  actors. Per-target status collections own durations, action blocking and damage
  flags such as `broken`. Staff movement and planning read the darkness status's
  trip and room-avoidance modifiers rather than the renderer's dimming. See
  [floor events and power](simulation/facility.md#floor-events-and-variables) and
  [status effects](simulation/behavior.md#status-effects).
- **Planning and execution.** [`planning.ts`](../src/lib/sim/actors/planning.ts)
  can replace an interruptible staff plan for a priority action; it builds a new
  `Task[]` when no active or queued task remains, drawing ordinary activities from
  the weighted `AGENT_ACTIVITIES` in [`agentActivities.ts`](../src/lib/sim/actors/agentActivities.ts).
  The [`Agent`](../src/lib/sim/actors/agent.ts) runs one task at a time; `Task.update` returns `true` when it finishes. Keep activity
  weights side-effect-free and reserve only for the chosen plan.
  [`Creature`](../src/lib/sim/actors/creature.ts) executes its own action records,
  with helpers from [`creaturePlanning.ts`](../src/lib/sim/actors/creaturePlanning.ts)
  and [`creatureMotion.ts`](../src/lib/sim/actors/creatureMotion.ts) (movement and chases),
  rather than using the staff task runner. [Creature care](simulation/behavior.md#creature-care)
  uses the staff runner for caretaker duties and creature action records for feeding.
- **Interruption and reservations.** `interrupt` (such as a trip) suspends the
  current task without cleaning it up; `start` runs again on resume and must not
  duplicate a claim or one-time effect. `setPlan` replaces the plan: `end` cleans
  up the active task and `cancel` cleans up queued or suspended tasks. On normal
  completion the runner only ends the task that actually ran, clearing it before
  `end` so cleanup can install a new plan. The runner checks `reservationValid`
  on active and queued tasks before the action-blocked early return.
  Claims have different lifetimes: seats can be reserved when chosen, standing
  slots on approach, and hidden prop occupancy on entry. See
  [prop interactions](simulation/behavior.md#prop-state).
- **Navigation and transport.** [`routing.ts`](../src/lib/sim/facility/routing.ts)
  finds the first door or lift hop using live access rules and reachable floor
  areas. Routine destinations share one search per decision; keep authored room
  order for weighted choices. Use a point-specific route for a standing target.
  Use `Room.canReach` or `Room.canRoute` for reachability (the latter handles
  seat approaches), and `Room.route` for actual waypoints. The
  [`transport.ts`](../src/lib/sim/facility/transport.ts) tasks approach and cross
  doorways or coordinate with a local elevator's request queue; `World` performs
  the room transfer and its [`ElevatorRides`](../src/lib/sim/facility/elevatorRides.ts)
  own the off-camera ride. Planning a route does not
  guarantee a crossing: tasks check live doors and wait on the car.
- **Presentation and input.** Draw the state that the world produced; don't
  advance gameplay because a camera is visible or a tile is redrawn. Player
  input is a separate path that can change the same live state, even while
  paused. See [monitoring state, input and progress](simulation/monitoring.md#simulation-and-interface-boundary).

Use [`random.ts`](../src/lib/sim/random.ts) rather than `Math.random()` for
simulation rolls. The source is shared across worlds and subsystems. For
reproducible tests, control the seed, `world.now()`, initial state, inputs and
timestep sequence; a seed alone does not make different frame rates equivalent.
Runtime modules must use erasable TypeScript because tests import them directly
with Node's type stripping (for example, declare constructor fields explicitly
instead of using parameter properties).

#### Runtime dependency boundaries

Avoid circular runtime imports: they make module initialization order significant
and can expose partially initialized values. The dependency regression test scans
simulation modules using in-memory TypeScript compiler output; it does not execute
browser-specific code and reports a circular chain when one is introduced.

Use `import type` and `export type` for dependencies that are only used by the
type checker. Value imports and re-exports create runtime edges; type-only imports
do not. Keep shared constants and configuration in a small, dependency-free
module rather than importing a full implementation just to access one value.
Agents and creatures are distinguished by their readonly `actorKind` discriminant
(`'agent'` or `'creature'`), which preserves TypeScript narrowing without importing
the actor implementation at runtime.

Keep filesystem and `sharp` loading in the build-side
[`roomLoader.ts`](../src/lib/sim/rooms/roomLoader.ts),
[`roomPlacements.ts`](../src/lib/sim/rooms/roomPlacements.ts) and
[`roomAssets.ts`](../src/lib/sim/rooms/roomAssets.ts); the browser uses the
serialized config and [`renderAssets.ts`](../src/lib/sim/rendering/renderAssets.ts).
The world can run headlessly without browser rendering. Shared sprite data and
crop helpers can be imported without either loader; prefer their owning modules
over the [`sprites.ts` compatibility barrel](../src/lib/sim/rendering/sprites.ts).

Run the focused check with `node --test tests/sim-dependencies.test.mjs`; it is
also part of `npm run test:sim` and the simulation GitHub Actions check. A reported
chain lists modules in import order and ends at the starting module. Resolve a new
cycle by moving shared data or types to a lower-level owner, converting type-only
edges to `import type`, or narrowing imports to the module that owns the value.
Do not hide cycles with dynamic imports or a permissive allowlist.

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

Run one test file directly with
`node --import ./tests/support/sim-item-art.mjs --test tests/sim-navmap.test.mjs`, or pass
several test file paths to the same command. The preload measures the real item
artwork so `Item.create` (including every agent's starting access card) can size
items without first calling `loadFacility`. `test:sim:unit` currently covers the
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

#### Long-running stability tests

The headless soak runner checks the actual `loadFacility()`, `Room`, `World`,
population, creature, and facility event implementations. It does not construct
a renderer or browser DOM. The production frame order is kept: `world.update(dt)`
then `FacilityEventDirector.update(world, dt)`. The CLI entry point is
[`scripts/sim-stress.mjs`](../scripts/sim-stress.mjs); the pieces live beside it:
[`stress/options.mjs`](../scripts/stress/options.mjs) (arguments and presets),
[`stress/rosters.mjs`](../scripts/stress/rosters.mjs),
[`stress/disruptions.mjs`](../scripts/stress/disruptions.mjs) (the scheduled
interventions), [`stress/runner.mjs`](../scripts/stress/runner.mjs) (the fixed-step
loop), [`stress/diagnostics.mjs`](../scripts/stress/diagnostics.mjs) (warnings and
failure reports), [`stress/report.mjs`](../scripts/stress/report.mjs) and the
invariants in [`sim-stress-invariants.mjs`](../scripts/sim-stress-invariants.mjs).
The default scenario uses a
deterministic representative roster converted with the production roster
converters; it is not the website's Astro-loaded content collection. Its
positions and traits must match what production rules recognize: repairs need
the exact position `Maintenance`, breaker resets also accept `Security` or
`Security guard`, and creature care uses `Caretaker`. Traits are parsed by
`BEHAVIOR_RULES` in `roster.ts`.
`tests/stress/runner.test.mjs` checks that the roster's maintenance staff can
complete a repair.

##### Stress test execution policy

These rules apply to developers and coding agents:

- Regular automated tests (`test:sim`, `test:sim:unit`, `check:sim`, and
  `test:sim:stress:unit`) can run during development.
- Use `npm run benchmark:sim` for performance comparisons, not soak runs.
- Run `test:sim:stress:quick` only when the change is relevant to long-running
  simulation stability, the soak runner, or its invariants.
- Run the standard (`test:sim:stress`) and `test:sim:stress:extended` presets
  only when a developer explicitly requests them.
- Never run long-running stress tests automatically after ordinary edits,
  commits, pushes, or builds.
- Keep stress tests out of the normal GitHub Actions workflows.
- Do not silently weaken, remove, or downgrade invariants to make a run pass;
  fix the simulation or explain and document the change.

Soak tests are separate from `test:sim`, `test:sim:unit`, `check:sim`, and the
website build. They are also not part of the normal GitHub Actions workflow.
Run the smaller invariant unit tests with:

```sh
npm run test:sim:stress:unit
```

Available long-running modes use sequential seeds and the 0.1-second fixed
timestep:

```sh
npm run test:sim:stress:quick       # 15 simulated minutes × 3 seeds
npm run test:sim:stress             # 2 simulated hours × 5 seeds
npm run test:sim:stress:extended    # 24 simulated hours × 3 seeds
```

On the development machine used for this implementation, the three-seed quick
mode completed 45 simulated minutes in 11.4 seconds. The five-seed standard
mode completed 10 simulated hours in 205 seconds (about 3 minutes 25 seconds).
Its measured throughput ranged from 100 to 364 simulated seconds per real
second, averaging about 175. Scaling that rate predicts about 25 minutes for
the extended preset; the measured three-seed extended preset completed 72
simulated hours in 541 seconds (about 9 minutes 1 second). Its throughput
ranged from 418 to 542 simulated seconds per real second. Hardware, OS load,
invariant-check frequency, and roster activity affect these measurements.

The measured quick/standard/extended runs reported approximately 54–178 MiB
heap and 349–469 MiB RSS at completion; transient garbage-collection variation
is expected. Two standard seeds and all three extended seeds reported sustained
particle-count growth warnings, with five-sample trends between 7→29 and
34→58. The pool is capped at 300 and particles expire, so these are bounded
trend signals to inspect, not evidence of an unbounded memory leak. Heap and RSS
are sampled alongside collection counts; a separate memory warning requires
both memory measures and at least one collection to rise monotonically across
five samples. Memory values are Node.js heap and RSS only; they do not measure
browser rendering, canvas, or DOM memory.

The CLI accepts a single seed and one duration unit to make a run easy to
reproduce. Durations must be exact multiples of the selected timestep.
`--timestep=1/60` provides higher-fidelity, slower updates; `--initial-time`
must include a timezone and defaults to a fixed UTC date. The runner temporarily
uses UTC for `world.now()` schedule decisions and restores the process timezone
when finished.

```sh
npm run test:sim:stress -- --seed=42 --hours=4
npm run test:sim:stress -- --seed=42 --minutes=15 --timestep=1/60
npm run test:sim:stress -- --scenario=disruptions --seed=42 --hours=4
npm run test:sim:stress -- --scenario=disruptions --seed=42 --hours=4 --report=tmp/soak.json
```

Full relationship checks default to every 300 simulated seconds and can be
adjusted with `--invariant-interval=N`; finite actor state is still checked
every update. A run that completes without failures always ends with a full
check, including durations shorter than, or not a multiple of, the interval; it
is not repeated when the last update already ran a periodic check. Runs that
fail early keep their original diagnostic and skip the final check. Its time is
included in the reported invariant-check total. The 24-hour three-seed preset completed in 541 seconds (9 minutes
1 second) with the default 300-second full-check interval.

`normal` is the default autonomous scenario. `disruptions` makes deterministic,
scheduled calls to existing event, prop, impostor, and containment-door APIs;
the report distinguishes triggered and skipped actions with reasons. The
containment-door failure breaks the intact passage door of a containment cell,
preferring a cell whose creature is inside. Cell rooms reach the corridor
through a linked door whose corridor side carries the `cell` flag, so the
lookup follows the link and uses `world.passageDoorFor()`. A broken door does
not imply an escape; existing door and creature mechanics decide what follows.
Select
one scenario per invocation, so a requested duration is never multiplied by
scenario count. The soak runner has cheap actor state checks every update and
checks seats, prop occupancy, item/remains ownership, swallowing and escort
relationships, room/door links, event/incident timing, and resource ranges at
the configured full-check interval. Stale task targets are warnings.
Non-finite actor state is checked every update. Confirmed invariant violations
and uncaught simulation exceptions fail the command. Collection growth is a
warning by default; `--strict` promotes sustained collection-growth warnings to
failures. A warning is a signal to investigate, not proof of a leak. Heap
measurements fluctuate due to garbage collection, so interpret them with the
bounded collection snapshots and trends together.

When a run fails, its output includes the scenario, seed, simulated clock,
update, timestep, actor context where available, recent meaningful events, and
an exact reproduction command. Optional JSON reports are written only when
`--report=PATH` is supplied; generated reports should not be committed.

Add a new invariant in `scripts/sim-stress-invariants.mjs` only when the current
simulation model makes the rule demonstrable. Keep transient or ambiguous
conditions as warnings, add a focused fixture under `tests/stress/`, and allow
legitimate states such as elevator rides, swallowed actors, nested swallowing,
or stationary tasks. Add deterministic interventions to the disruption
scenario through existing APIs and document skipped operations where no
supported API exists. This headless runner cannot validate visual/rendering
memory, DOM lifecycles, or every private queue (including internal elevator
queues). It also cannot reliably inspect private task destinations to decide
whether movement is stuck, and deliberately does not run extra route searches
for assertions. Headless particle emission does not use the renderer's
visible-pixel sampler. Use browser testing for visual, UI, and rendering-memory
concerns. Soak tests complement, but do not replace, the update-only performance
benchmark.

GitHub Actions runs `npm run check:sim` on pushes to `main` and `AxionSim` and on
pull requests.
