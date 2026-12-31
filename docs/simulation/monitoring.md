# Live Monitoring Simulation

How the in-browser facility simulation works, including actor behavior, controls, diagnostics, and extension points.

[`/monitoring`](../../src/pages/monitoring.astro) is a small in-browser simulation of the
facility, watched through security cameras. Every loaded room instance is a camera; all
rooms are simulated at once and people walk between connected rooms. Roster staff are
built at build time from non-draft personnel files:
height sets sprite size, `colorTint` colours the name tag, and traits such as *Sleepy*,
*Clumsy*, *Anti-Social*, or *Can phase through objects* change how they behave.
Wanted characters are left out. Entities with a *Shapeshifting* ability can sneak in
disguised as staff.

Staff and creatures share proportional height scaling: 1.90 m uses 85% of the base
sprite size, with a 50% minimum for readability and the existing 120% maximum so
giants cannot overwhelm a room. Unknown heights and generated staff use 85%.
This leaves more visible separation between very short and very tall profiles.

Double-click a sprite or name tag to follow that specific agent, security guard, or
creature between cameras. An actor inside a prop still has a visible, selectable name
tag, even in hover-only mode, although their sprite is hidden and they cannot be dragged.
Swallowed passengers' tags follow their carrier at the prop. The **Follow selected**
control also starts following; **Stop following**, double-clicking the same actor again, Esc, or manually
choosing a camera or floor stops it. Following waits on the last feed while the actor
is off camera (including elevator rides), then resumes when they return. It stops when
an agent leaves the facility, but not when they are absorbed: following tracks their
remains with the carrier, then the pile's current room after disposal. Selecting a pile
also allows starting to follow it. Camera switching is suspended while dragging an agent.

Character frontmatter supports optional `stats` capacity overrides; see the
[stats authoring reference](../../templates/README.md#optional-simulation-stats).
[`stats.ts`](../../src/lib/sim/actors/stats.ts) defines the defaults: HP and stamina 100,
magic 0 (disabled), hunger, thirst and satisfaction 100. Each spawned agent and creature gets its own
`stats` pools (`LiveStats`) with `current` and `max`; all pools start full, including
hunger/thirst (100 by default). Zero hunger/thirst means depleted.
`hasMagic` is true only with a positive magic capacity.
Stats are shared by composition: `Agent` and `Creature` each own a `LiveStats` value
rather than inheriting from a common base class, so code that only needs stats can
accept any `{ stats: LiveStats }`.
Impostors use their entity profile's stats, not the copied staff profile's.
Contained creatures use the same entity profile's stats.
The selected-agent or creature panel updates live values without rebuilding the file.
The same values drive the [vitals HUD](#selected-actor-vitals-hud) on the feed.

### Character data outages

Every placed prop marked `characterDataServer` contributes one equal share of monitoring
capacity across the facility. Only operating racks count as online: broken, unpowered
(including backup power), and switched-off racks are offline. Existing power and
maintenance systems restore capacity when racks operate again. Layouts without any
data servers keep the full readout.

[`characterData.ts`](../../src/lib/sim/monitoring/characterData.ts) rounds the offline share
to the nearest of the six profile stats (half of eight racks hides exactly three).
Each character record has a stable field order, independent of camera, render time,
and simulation randomness. Losing more capacity hides more of that order; restoring it
reveals the same fields in reverse. The profile replaces unavailable values with `???`,
and the matching [HUD bar](#selected-actor-vitals-hud) is hatched instead of showing a stale level.
Camera navigation, identity, live activity, and status effects remain available. The
file panel reports the online rack count during an outage, even without a selection.

The outage only affects presentation: the simulation continues to update all six pools.

### Stat behavior

Stamina drains while running: agents moving faster than walking pace (fleeing, chasing,
stalking, hurrying out) and creatures dashing (escapes, attacks, hunts, fleeing) spend
`STAMINA_DRAIN_PER_SECOND`, and recover `STAMINA_RECOVERY_PER_SECOND` whenever they are
not running. At zero they get the [`exhausted`](behavior.md#exhausted) status and move at walking
(agents) or pacing (creatures) speed until it wears off. Use `spendStamina`/`recoverStamina`
from `stats.ts` rather than editing the pool.
Staff and creature hunger/thirst drain through the shared [needs system](behavior.md#hunger-and-thirst).
Creatures eat and drink at dedicated stations [serviced by caretakers](behavior.md#creature-care);
staff still use their own provisions. Magic is unchanged. Creature attacks, swallowing acid
and depleted needs lower HP, absorbing prey restores it, and zero HP
is fatal (see [Status Effects](behavior.md#status-effects) and [The Vore System](behavior.md#the-vore-system)).
Values last only for that agent or creature instance, not across spawns or reloads.
All three character collections validate optional stat blocks, including
synthetics that do not yet spawn in monitoring.

## Simulation and interface boundary

See the [simulation lifecycle](../DEVELOPMENT.md#simulation-lifecycle) for boot,
timing and frame order. [`monitor.ts`](../../src/lib/sim/monitoring/monitor.ts) connects
the live world to the canvas renderer, camera tags, selected file and vitals.
Those views read rooms, actors and status snapshots; they do not own gameplay state.
`World` exposes log, achievement and removal hooks for the monitor to bind.
Structured [incidents](facility.md#incident-feed) are recorded in the world and
read by the incidents panel, rather than reconstructed from activity log text.

Input is not just presentation. [`monitorSelection.ts`](../../src/lib/sim/monitoring/monitorSelection.ts)
distinguishes inspection (used by the finder) from a staff camera ping that calls
`world.interact`. A ping can wake a napper or reveal an impostor and give them a departure
plan. [`monitorInput.ts`](../../src/lib/sim/monitoring/monitorInput.ts) handles pointer
gestures; [`agentDrag.ts`](../../src/lib/sim/monitoring/agentDrag.ts) resolves and applies
valid drops using existing task, placement and containment APIs. Invalid drops leave
the previous plan and position intact.

Gameplay reports achievement IDs through `world.achieve`; camera visits and
identification also award progress in the monitor.
[`monitorAchievements.ts`](../../src/lib/sim/monitoring/monitorAchievements.ts)
deduplicates awards and only accepts a room-scoped award when that room is being
watched. [`monitorProgress.ts`](../../src/lib/sim/monitoring/monitorProgress.ts)
persists achievements, identified profiles, visited cameras and the last camera
in `localStorage`, not the live simulation.

To add an achievement, append one entry to `ACHIEVEMENTS` in
[`facilityEvents.ts`](../../src/lib/sim/events/facilityEvents.ts). The `AchievementId`
type is derived from that catalog, so the new ID is immediately accepted by
`world.achieve` and the monitor callbacks, and a misspelled ID fails `npm run typecheck`.
Never rename or remove a shipped ID: saved progress stores the raw strings, which
stay typed as `string[]` because old saves can contain IDs no longer in the catalog.

## Camera screen and console layout

The feed screen keeps one size on every camera, so switching rooms never resizes the page.
Its aspect ratio comes from `feedAspect()` in [`feedFrame.ts`](../../src/lib/sim/monitoring/feedFrame.ts)
at build time: the room shape that leaves the least empty space on average across the distinct
room layouts (instances of one template count once), kept between 16:9 and 12:5. Its width
follows the column, capped so the HUD, screen and controls fit in the viewport height.

Each room starts fitted inside the screen without cropping. **Zoom in** and **Zoom out**
step through 100%, 150%, 200%, 300%, and 400% of that fitted view; **Fit room** resets to 100%.
Zoom is kept when switching cameras, while manual pan resets to the room's center.
Drag empty space to pan, or focus the feed and use arrow keys. Panning stops following;
dragging sprites and tags still picks up actors. Zoom controls are disabled during
pickups and prop editing.

While following and zoomed in, the camera centers on the actor's sprite (or their
occupied prop). Swallowed actors and carried remains track their carrier; disposed
remains track the pile, including its airborne position. Off-camera travel holds the
last view until they return. Near room edges, following may reveal the backdrop so the
subject stays centered rather than being pushed to the screen edge.
[`monitorViewport.ts`](../../src/lib/sim/monitoring/monitorViewport.ts) owns fit-relative geometry and
zoom controls. It sizes and positions the whole stage, without scaling its DOM text,
so tags remain readable and existing pointer, doorway, pickup and editor coordinates
continue to use the canvas's on-screen box. Any strip
left over glows with a blurred copy of the live feed
([`monitorBackdrop.ts`](../../src/lib/sim/monitoring/monitorBackdrop.ts)) instead of showing flat black.

Move the pointer near a linked doorway to reveal a yellow arrow on the floor. Click it
to view the connected room, using the same camera navigation (and stopping following)
as the camera map. Only links to another on-camera room get arrows; door locks, damage
and clearance do not restrict viewing. Positions and directions come from the room's
existing door data, with no extra room configuration. Only the door nearest the pointer
shows its arrow, so packed rows of doors (like the dorms) stay readable.
Arrows use `src/sim_assets/icons/arrow.png` (north doors) and `arrow_side.png` (west doors
on a west-sloping wall), drawn at native size in room pixels. Other doors mirror these: the
opposite wall flips horizontally (south flips vertically), and a side door whose `artSide`
gives its wall the other slope also flips vertically.
[`monitorDoors.ts`](../../src/lib/sim/monitoring/monitorDoors.ts) owns the overlay and updates destination
titles as room ownership changes. Arrows also appear on keyboard focus, stay visible on
touch devices, and respect reduced-motion preferences. They are hidden during actor
dragging and prop editing so they do not interfere with those controls.

The camera map sits below the screen, so floors with large maps or linked camera groups only
grow the page below the feed. On wide screens the selected file, incidents and activity log
share a sticky sidebar with a fixed, viewport-based height; each panel scrolls on its own.
Below 1080px the sidebar panels stack under the feed.

### Floor overview

Pressing **Zoom out** at 100% pulls the camera back into a
live overview of the whole level: every camera on the floor drawn as its own feed, laid out
where its doors lead. The watched feed shrinks into its place while the rest of the floor
fades in around it. While it is open the zoom label reads **Floor**, **Fit floor** refits the
plan, and the heading reads `Level N · Floor overview · K cameras`.

- **Scroll** zooms about the pointer; **drag** pans; arrow keys pan, `+`/`-` zoom, `0`/Home refits.
- **Click a feed** to dive into that camera. The tile grows until it exactly covers the feed,
  then the normal camera takes over with no static burst. Scrolling in past a room's own
  scale dives too, so zoom works as one continuous ladder from the floor down to 400%.
- **Click someone** to select them (file, vitals and a pin on the plan); **double-click** to
  follow them and dive into their camera. **Esc** dives back into the watched camera; Enter
  opens the focused or hovered feed.
- The **floor rail** (right edge), the camera's floor buttons and PageUp/PageDown ride the lift to
  another level (see [Riding the lift](#riding-the-lift)). PageUp moves to the next level
  number and PageDown to the previous one, as before.
- Each tile shows its camera code, title, head count and chips (Lift, power, breach). Labels
  drop detail as tiles shrink (`OVERVIEW_LABELS` in `monitorOverviewDeck.ts`). The HUD (top right, with the door legend)
  sums who is on camera on the level. The controls hint stays up until the first scroll, drag
  or key press.
- A fitted floor stays clear of its corner overlays: if the HUD or the vitals panel
  (`OverviewOptions.overlays`) would cover a tile, the plan refits below them, and it animates
  back when they go away.
- Connectors are coloured by the live door state (`LINK_STATES` in
  [`overviewView.ts`](../../src/lib/sim/monitoring/overview/overviewView.ts): broken → unpowered → open → closed,
  first match wins). Short pulses travel along a connector when someone walks between rooms.

**Find on map.** Open the search dock in the floor overview, or press **F** while viewing it.
Search all floors by personnel name, profile ID or badge ID; creature nickname or entity ID;
room title, room ID or camera code; or level (for example `L3` or `floor 3`). Use the type
filters and select a result, or move through results with **↑ / ↓** and press **Enter**.
**Esc** closes search and returns keyboard focus to the map.

Personnel and creature results select and follow the live actor at a closer zoom, without
interacting with them. The directory shows their current camera, or **Off camera** while
tracking waits for a visible feed. A room dives into its feed; a level keeps the overview
open and takes you to its floor plan. The dock has its own space and scrolling results,
so opening it does not cover map tiles, the floor rail, or vitals.

**Layout.** [`floorPlan.ts`](../../src/lib/sim/monitoring/overview/floorPlan.ts) turns `RoomData` into a `FloorPlan`
with no hand placement. Rooms keep their real pixel size and are placed breadth-first from the
best-connected room, next to the wall each door is on, nudged sideways before being pushed
further out, and never overlapping (`resolvePlacement`). Rows of rooms hanging off one wall of
a hub (containment cells, personal rooms) are detected from their doors and stacked as rigid
**banks**. Doors at two depths along that wall give a bank two lanes (front and back cells).
Connectors are orthogonal and routed through channels with keep-out regions so they never cut
through a room. Doors leading off-level become short stubs. Parts of a level that no door
connects sit side by side. Every spacing value lives in `FLOOR_PLAN_STYLE`.
`planFacility(rooms)` returns one plan per level. It is pure and deterministic, and is
covered by `tests/sim-floor-plan.test.mjs`. `floorPlan.ts` is the entry point (`planFloor`,
`planFacility`); the pieces sit beside it: `floorPlanTypes.ts` (the plan's shapes and
`FLOOR_PLAN_STYLE`), `floorPlanGeometry.ts` (wall coordinates, door ports, `resolvePlacement`),
`floorPlanLayout.ts` (`LevelLayout`: placement, banks and connector routing) and
`floorPlanJoins.ts` (`dockOffset` and `stackFloors`, for glides).

**Runtime.** [`monitorOverview.ts`](../../src/lib/sim/monitoring/overview/monitorOverview.ts) (`FloorOverview`)
sequences opening, closing, floor changes and landing. Its collaborators have
separate ownership:

- [`monitorOverviewCamera.ts`](../../src/lib/sim/monitoring/overview/monitorOverviewCamera.ts) owns the
  view over the plane: fitting a floor around the page's chrome, clamping, eased moves and the plane's transform.
- [`monitorOverviewGlide.ts`](../../src/lib/sim/monitoring/overview/monitorOverviewGlide.ts) starts a
  camera glide (docked doorway, fly over the plan, or lift ride) and steps the camera along it.
- [`monitorOverviewFeeds.ts`](../../src/lib/sim/monitoring/overview/monitorOverviewFeeds.ts) redraws the
  tiles through the shared `Renderer`, in `scheduleTiles` priority order and within the `DrawBudget`.
- [`monitorOverviewHud.ts`](../../src/lib/sim/monitoring/overview/monitorOverviewHud.ts) owns the heading,
  head count, door legend, controls hint and the lift's floor indicator.
- [`monitorOverviewScene.ts`](../../src/lib/sim/monitoring/overview/monitorOverviewScene.ts) owns the
  transformed plane, floor decks, doorway docking and lift stacking/cleanup.
  Use `tileOf` and `placed` for tiles on any deck, not just the home floor.
- [`monitorOverviewDeck.ts`](../../src/lib/sim/monitoring/overview/monitorOverviewDeck.ts) builds a
  floor's feeds and connectors and refreshes its live labels.
- [`monitorOverviewInput.ts`](../../src/lib/sim/monitoring/overview/monitorOverviewInput.ts) owns
  pointer capture, hover, tooltips and keyboard controls. Closing resets the
  gesture even if no pointer-up event arrives.
- [`monitorOverviewMarkers.ts`](../../src/lib/sim/monitoring/overview/monitorOverviewMarkers.ts) owns
  selected/followed actor pins and short-lived connector pulses.
- [`monitorOverviewRail.ts`](../../src/lib/sim/monitoring/overview/monitorOverviewRail.ts) owns floor
  buttons and their moving lift indicator.

Labels, pins, HUD and tooltips stay in screen space so text remains crisp at any zoom.
The overview uses one dedicated `Renderer` retargeted per tile with `Renderer.attach(canvas, room, scale)`,
sharing the loaded assets with the main feed. Tiles are redrawn by a budgeted scheduler
(`scheduleTiles` + `DrawBudget`): unseen tiles first, then by age weighted for the watched,
hovered and occupied feeds. The per-frame budget backs off when frames run long. Camera
math (`fitView`, `frameView`, `zoomAbout`, `interpolateView`) is pure and tested in
`tests/sim-overview-view.test.mjs`; transition, docking, cleanup and reduced-motion
integration is covered by `tests/sim-monitor-overview.test.mjs`.
Motion timings (`OVERVIEW_MOTION`) and zoom limits (`OVERVIEW_ZOOM`) are both in
`overviewView.ts`. With `prefers-reduced-motion` or the site's animation toggle off,
transitions jump straight to their end.

`monitorViewport.ts` exposes the overview as an optional `FloorZoom` delegate (`setFloor`):
zooming out at 100% calls `enter()`, and while it is active the zoom buttons, label and reset
button route to it. `monitor.ts` skips drawing the main feed while the overview is open.
The selected file, vitals, incidents, achievements and simulation all keep running. The
overview closes when prop editing starts and is unavailable while an actor is being dragged.

### Camera glides

Moving between cameras on the same floor flies the view across the floor plan instead of
cutting with static. This applies to door arrows, camera buttons and follow mode.
`monitor.ts` routes these moves through `moveCamera(room)`, which asks
`FloorOverview.glideTo(room, commit)` first. The overview runs in a chrome-less `is-glide`
mode (no labels, HUD or pointer events) and commits the switch immediately and quietly, so the
heading, file, doors and achievements update at once while only the picture travels.
Neighbouring rooms stay live during the flight.

The path is a van Wijk–Nuij smooth zoom-and-pan (`glidePath` in `overviewView.ts`): short hops
barely pull back, while distant rooms rise high enough to keep both ends in view. The duration
scales with path length (`glideDuration`). Tuning is in `CAMERA_GLIDE`: `rho` sets how far it
pulls back, `msPerUnit`, `min` and `max` set the timing, and `fade` sets the cross-fade back to
the live feed. The landing target is re-read from `viewport.frame` every frame, so a glide
lands exactly on the zoomed or follow-panned feed even while its subject moves. A new move
mid-glide continues from the current view.

#### Sliding through doors

Following the map layout made moves through a door slide diagonally, because the floor plan
does not put doorways next to each other. When the two rooms share a door, the glide docks
instead:

- **Docking.** The destination tile is moved (CSS `translate`) so the two rooms touch at that
  door, and the camera slides straight through it (`slidePath`, which pulls back slightly by
  `CAMERA_GLIDE.slidePullBack`). `planFloor` records every shared doorway as a `PlanDock` on
  `FloorPlan.docks` (`OverviewScene.dockBetween` looks them up).
- **Placement.** `dockOffset` lines up the door floor points (`exit.base`) along the wall. It
  then presses the rooms together across the wall until their painted art touches, plus
  `FLOOR_PLAN_STYLE.dockGap`. Offsets in the two directions are exact inverses.
- **What is shown.** During a slide only the docked chain is visible; connectors and pulses are
  hidden. A tile that leaves the chain is reset with `undock`.
- **Other moves.** Jumps between rooms that are not adjacent still fly over the map. A jump to a
  room that cannot dock, made in the middle of a slide, cuts with static.

Room silhouettes (`roomShape.ts`) make the press work for art drawn inside black void, such
as the diagonal Dorms:

- `roomLoader` measures `RoomData.shape` from `room.png` at build time. `measureShape`
  flood-fills from the image border over near-black or transparent pixels (`ROOM_SHAPE_STYLE`)
  and stores the painted span of every 8px row and column band.
- `dockOffset` uses these spans (`spanAt`) to find where the two rooms meet.
- Docked tiles are clipped to their `outline` with `clip-path`, so one room's void never covers
  its neighbour.
- Rooms without a shape act as full rectangles.

`glideTo` returns `false`, and the old static cut is used, in these cases:

- the overview is open
- motion is reduced
- the overview is unavailable (prop editing, dragging)

Hold-to-switch while dragging also always cuts.

#### Riding the lift

Floors dock at their lift shafts the way rooms dock at doors. Moving to a camera on another
level (a lift exit arrow, a floor button, following someone who took the lift) rides the
elevator instead of cutting:

- **Stacking.** `stackFloors(floors, home, gap)` in `floorPlanJoins.ts` places each floor's plan
  above or below the home floor so the chosen lift shaft lines up vertically, `LIFT_RIDE.gap`
  apart, deeper levels lower. It is pure and tested. `shaftBetween` picks the shaft: the lift in
  the rooms being left and entered first, then any shaft that stops on both floors.
- **Decks.** `OverviewScene` holds one *deck* per floor on screen: its plan, tiles, labels and
  offset on the shared plane. Normally there is one; a ride adds the floors it passes and
  removes them when it lands (`stackLift` / `landLift`). Cancellation lands on the home
  deck instead. `landLift` returns the old deck offset so `FloorOverview` can rebase its
  view without a visual jump. Tile lookups go through `tileOf` and `placed`, which include
  the deck offset.
- **Room rides** (`rideTo`, from `glideTo`): only the lift rooms of the floors in between are
  shown, joined by a lit shaft. The camera pulls back from the feed, travels down or up the
  shaft and settles into the destination feed.
- **Whole-floor rides** (`changeFloor`, in the open overview): every floor in between is shown
  and the camera travels from one fitted floor to the next fitted floor.
- **Timing.** `liftPath` and `liftDuration` in `overviewView.ts` shape the ride. `levelAt`
  turns the camera's height into the level it is passing, which drives the floor numbers beside
  the shaft, the lift's LED panel (▲/▼ and the level) and the rail's car. All tuning is in
  `LIFT_RIDE`: `gap`, `pullBack`, `base`/`perLevel`/`max` for timing and `shaftWidth`.
- **Input.** Labels, pins, HUD and hint hide during a ride (`is-riding`), and pointer input
  waits for it to land (`busy`). A floor asked for mid-ride is ridden to after landing. Esc
  lands at once and dives. With reduced motion the floor is swapped instantly.

The overview's **floor rail** (`monitorOverviewRail.ts`, `FloorRail`) lists every level with
its head count (`peopleOnLevel`) and status dots. A car marker slides to the current floor, and
▲/▼ step one floor. Dots are data-driven: each `FLOOR_FLAGS` entry has an `id`, a `label` and a
`test(world, level)`, and is styled by `.is-<id>`. To add a flag, add an entry and a colour.
Fitted floors leave room for the rail (the `right` inset of `fitView`). Picking a floor calls
`OverviewOptions.changeLevel(level)`. The monitor switches to that level's camera, and the
overview rides there when it sees the level change. The rail is hidden on single-level
facilities.

Following someone through a lift rides when they step out on the new floor: while they are in
the car they have no camera, so the move starts when they reach one.

## Interaction feedback

Clicking, following, picking up and dropping actors on the camera feed all get juice: lock-on
reticles, floor rings, pixel sparks, squash-and-stretch, a carried-actor sway and floating
popups. The feature lives in [`monitoring/feedback/`](../../src/lib/sim/monitoring/feedback/):

| File | Role |
| --- | --- |
| [`feedbackTuning.ts`](../../src/lib/sim/monitoring/feedback/feedbackTuning.ts) | **Data only.** Palette, easings, `FEEDBACK_CUES`, `RETICLES`, `CARRY_FEEL`, the popup, spark, mark and tether `*_FEEL` numbers, `FEEDBACK_LIMITS`. Tune here. |
| [`feedback.ts`](../../src/lib/sim/monitoring/feedback/feedback.ts) | `InteractionFeedback`: the runtime that owns the clock and live cues and hands each effect to the modules below. |
| [`feedbackCues.ts`](../../src/lib/sim/monitoring/feedback/feedbackCues.ts) | `LiveCue`, `dropCue` (maps a drop result to a cue id), colour and text helpers, and the renderer/scene interfaces the effects share. |
| [`feedbackReticles.ts`](../../src/lib/sim/monitoring/feedback/feedbackReticles.ts) | `Reticles`: hover, selection and follow brackets. |
| [`feedbackCarry.ts`](../../src/lib/sim/monitoring/feedback/feedbackCarry.ts) | The carried actor's swing pose and landing preview. |
| [`feedbackSparks.ts`](../../src/lib/sim/monitoring/feedback/feedbackSparks.ts) | `SparkField`: pixel debris. |
| [`feedbackPopups.ts`](../../src/lib/sim/monitoring/feedback/feedbackPopups.ts) | `PopupLayer`: the floating DOM text. |
| [`feedbackDraw.ts`](../../src/lib/sim/monitoring/feedback/feedbackDraw.ts) | Pixel-grid canvas primitives (rings, brackets, marks, dotted tethers, sparks). |

- **Cues** are one-shot reactions keyed by id (`select`, `follow`, `pickup`, `refused`,
  `drop:seat`, `drop:prop-hazard`, `drop:invalid`, `snap-back`, `drop:recontained`, …). Each
  entry composes optional parts: `ring`, `sparks`, `wobble`, `hop`, `shake`, `flash` (outline
  blink), `mark` (cross/check), `tether` (dotted link to a partner) and `popup` (text template with `{name}`, `{prop}`, `{partner}`,
  `{state}`, `{reason}`). `cooldown` stops click-spam from stacking the same cue on one actor.
- **Adding a cue:** add an entry to `FEEDBACK_CUES`, then call
  `feedback.cue('my-cue', actor, { prop: 'locker' })`. Drop outcomes are picked in `dropCue`, so a
  new drop target only needs a case there.
- **Reticles** are corner brackets drawn around `renderer.actorBounds(actor)` (the actor's
  tight painted box). Hover brackets stay under the pointer. Selection and follow brackets
  snap in on interaction, then fade with the follow scan line in under a second. A camera
  switch doesn't restart them, and the actor's outline stays after they fade.
- **Carry feel** (`CARRY_FEEL`) lifts, bobs, stretches and swings the held actor like a pendulum
  against the drag velocity, and shows a preview ring, guide line or red cross at the drop target.
- **Hooks:** the main `Renderer` exposes `pose(actor)` (an `ActorPose` of scale, rotation, lift
  and offset applied in `drawAgent`) and `underlay(ctx, room)` (drawn after the room art,
  under actors, for floor rings). Only the live camera renderer sets them, not the floor
  overview. `monitorSelection` reports changes through its `onChange` callback, and
  `monitorInput` calls `pickedUp`, `refused`, `dropped` and `carry`.
- **Popups** are DOM text in `[data-monitor-fx]`, positioned each frame by `syncPopups` and
  clamped inside the visible camera. Selecting someone also pings their name tag
  (`.monitor-tag.is-pinged`).
- Feedback runs on its own clock, so it keeps animating while the feed is paused. With
  reduced motion (`prefers-reduced-motion` or the site animation toggle) there are no poses
  or sparks, rings and reticles appear without moving, flashes stay steady and popups only
  fade.

## Selected-Actor Vitals HUD

Selecting an agent or creature slides a HUD into the feed's top-left corner
([`monitorVitals.ts`](../../src/lib/sim/monitoring/monitorVitals.ts), styled in
[`monitoring.css`](../../src/styles/monitoring.css) under `.monitor-vitals`). It shows the
name (same name and tint as the name tag, via `actorIdentity` in `monitorTags.ts`), the
camera they are on when it isn't the one being watched, a health bar, thin stamina
and mana lines, and one row per status effect. Esc clears the selection
and slides it away.

- **Bars** come from `VITAL_BARS`: each entry names a `LiveStats` pool, a `label`, a
  `size` (`major` thick bar or `minor` line), colour `tiers` (the first tier whose
  `from` fraction the pool reaches wins; `critical` pulses), and an optional
  `shownFor(actor)` filter. Health goes green (60%+) → orange (30%+) → red, and
  mana only shows for actors with magic capacity. Stamina appears as soon as it
  drops below full and hides once it has fully recharged.
  [Satisfaction](behavior.md#satisfaction) has no bar; the file panel lists its value and mood.
  During a [data outage](#character-data-outages) a masked bar keeps its size and place but
  shows a neutral hatch (`.is-unavailable`) with no fill, trail or text. Outages never add
  bars: `shownFor` still decides which ones appear.
  Lost HP leaves a pale trail that
  holds for `TRAIL_HOLD_MS`, then catches up (`trailFraction`).
- **Status rows** list `statusBadges(actor.statuses.active)`: the effect's popup icon
  (or a diamond in its popup colour), a +, − or ring sign coloured by its
  [polarity](behavior.md#status-effects), the label, and a thin timer for timed effects. Rows
  slide in when an effect starts and out when it ends; an effect reapplied while
  sliding out slides straight back. Effects hidden by `hidesPopups` are skipped here too.
  **Unhappy** also appears here. Hunger and thirst appear here as [need statuses](behavior.md#hunger-and-thirst)
  once they become urgent, not as bars.
- **Permanent effects** (any `permanent` effect, such as **Dead** or a
  [remains status](behavior.md#remains-statuses) like **Bones**) get their own group above the
  passing ones: a band in the polarity colour, a framed icon, a **Permanent** tag and a
  slow sheen, with no timer. Permanent neutral or positive effects get the same
  treatment in their own polarity colour.
- The HUD ignores pointer input, hides in the prop editor, and turns its animations
  off with the site's animation toggle or `prefers-reduced-motion`.

## Simulation performance benchmark

Run `npm run benchmark:sim` with Node 24 to compare `World.update` at 1x, 2x,
and 4x the checked-in facility size. Each scenario uses 3.5 synthetic staff per
room, a fixed 1/60-second timestep, a 30-second warmup, and three 30-second
measurement samples. The report includes mean and p95 update time, estimated
simulation updates per second, and p95 time as a share of the 16.67 ms 60 Hz
frame budget. It measures simulation updates only, not rendering or browser
frame rate; use it for before/after comparisons rather than as an end-to-end FPS
claim.

## Crash and freeze diagnostics

Open `/monitoring?debug` and use **Copy diagnostics** below the activity log to copy a
JSON report for troubleshooting. Diagnostics are recorded even without debug mode.
If the browser is locked up, open `/monitoring?debug` first, then copy the report: it
includes the previous session's last saved checkpoint as well as the new session. A
read-only text box supports manual copying when clipboard access is denied.

[`monitorDiagnostics.ts`](../../src/lib/sim/monitoring/monitorDiagnostics.ts) keeps the last 100 entries
(each limited to 2,000 characters), including incidents, camera/pause changes, browser
errors, unhandled rejections, resource failures, frame gaps over two seconds, and frames
taking over one second. Update/render exceptions stop the feed with an explicit message
and record the stack and failing phase. A visible-page watchdog reports when no frame
has completed for over five seconds; hidden tabs are excluded.

State checkpoints are saved locally every five seconds and immediately on caught simulation
errors. They include the camera, speed, simulation clock, active floor/facility events, counts, and
the first 100 agents/creatures with their locations and activities. `snapshotAt` identifies
the state sample's age; `savedAt` identifies the last storage write. Reports include browser
and viewport information but are not uploaded automatically. Storage failures are shown
explicitly. An in-memory report remains copyable in debug mode before reloading.

A fully blocked main thread cannot execute a watchdog or write its exact failing phase;
the previous checkpoint is evidence from before the lockup, not a guaranteed crash stack.
Only the immediately preceding session is retained, so copy it after the first reload.

Drag a sprite or name tag to physically pick up an agent. Dropping on open floor
repositions them, on a free chair or bench seat starts the usual seated activity,
and on another agent starts a conversation. Lights can be toggled; other unseated
props are inspected. Dropping on a cell door or its panel places the agent at its
threshold and intentionally opens that specific door without entering the cell.
This works from either camera view, including unlinked cell doors. The agent needs
the usual access card; broken doors/panels, unpowered doors, and blocked thresholds
reject the drop. Opening uses normal animation and break-on-use checks, then the
usual hold timer lets the door close even if the agent remains nearby.
The held agent's tasks pause while the rest of the facility continues;
their statuses and needs still tick.
Dropping above non-green nav-map pixels makes the agent fall straight down with
gravity and land at a randomly chosen depth of 0-24 pixels into the first continuous
green floor below, then play the usual trip reaction. The depth is chosen once per
fall and limited by that floor's edge, so thin floor strips are never skipped.
If there is no green below, they fall fully out of view and respawn on
nearby walkable floor. Falling agents cannot be picked up or pulled into chats.
Creature reactions wait until the fall and trip recovery finish, including when
the fall is queued but has not started yet.

Broken or occupied props, blocked floor, and drops outside the feed are rejected
without changing the original task or position. Hold over a floor or camera button for
450ms to switch feeds while carrying an agent, then drop into the new room.
Floor buttons use the same remembered-camera/elevator-shaft selection as normal
clicks. The agent stays in their original room until a valid drop, which transfers
them and releases their old seat/conversation. Player transfers can cross floors
regardless of clearance, like other explicit scripted moves. A carrying label
follows the cursor outside the feed. Physical transfers update motion-sensor
lighting immediately, even while paused. Esc, pointer cancellation, or losing focus
cancels a pickup and leaves the agent in their original room.
Agents approaching a door or elevator, including those leaving the facility, can
be picked up. Waiting elevator riders can also be grabbed: holding pauses their
boarding, so the car may wait until they are released. A valid drop cancels the
pending trip and elevator request; cancelling the drag or making an invalid drop
resumes the original trip. Once doorway crossing or elevator boarding starts,
pickup is blocked, as it is during arrivals.
Paused feeds accept drops, with tasks starting when the feed resumes.
Player drops do not trigger the file-selection ping (or reveal disguised entities);
ordinary clicks still do. Drop resolution lives in
[`agentDrag.ts`](../../src/lib/sim/monitoring/agentDrag.ts).

Creatures use the same sprite/tag pickup, camera switching, floor placement and
air-drop physics as agents. Holding a creature pauses its plan and prevents hunts,
staff reactions and capture. Cancelling resumes the original plan. Props, door
panels and conversations are staff-only targets. Moving a creature out of its
assigned cell records a breach; dropping it back home restores containment at
the chosen point. Escorted, transitioning, incapacitated and off-camera creatures
cannot be picked up.

Room routes use the painted floor and a coarse A* grid, with checked connections
from standing points to grid cells. Ordinary destinations must be walkable, and
segments must avoid even thin furniture blockers; ghosts still go straight through.
Seat routes approach on standing floor before the final step into their own prop.
Seat selection checks that same approach against the room's cached navigation
components. Only the chosen walking task builds a route when it starts.
Falls and interrupted arrivals may start outside standing clearance; these routes
first return to the nearest standing point before following checked segments.
`nearestWalkable` and `randomFloorPoint` throw with the room ID when no standing
space exists, rather than returning a blocked fallback position.
Random walking destinations stay in the actor's reachable standing-floor component,
including when furniture or clearance margins split an otherwise connected green
nav map. This prevents impossible walking plans; it does not make narrow passages
traversable. Keep floor connections wide enough for the 8 px horizontal and 3 px
vertical standing margins, especially around foreground door openings.
Walking, door/elevator approaches, and wall phasing share `Agent.moveAlongPath`,
which carries leftover frame time across waypoints. Reaching a door or elevator
threshold still leaves fading or boarding to a later update.
The `ElevatorOpening` type in [`room.ts`](../../src/lib/sim/rooms/room.ts) describes
room geometry; the `Elevator` class in [`elevator.ts`](../../src/lib/sim/facility/elevator.ts)
owns the car's requests and animation state.
`World` owns off-camera journeys between cars through
[`ElevatorRides`](../../src/lib/sim/facility/elevatorRides.ts). Removing an agent cancels its pending
journey as well as its camera membership, so a later arrival cannot restore a removed
passenger. Death alone does not cancel a journey; the body still arrives.

By default, staff placement, arrivals and room choices use floors at or below the profile's
`accessLevel`. `Admin` can visit every floor; unknown or redacted clearances use
level 1. This applies to connected doors, elevators, and ghost arrivals.
Security and maintenance trips can use extra duty clearance, and wandering staff
can slip through a stuck-open passage beyond their normal clearance.
Clearance-0 doors allow everyone without a card. Restricted physical passage
doors check the best access card in an agent's hand or personal
inventory, rather than their profile, before opening or allowing a crossing.
Arrivals check the starting loadout; live work routes use the agent's actual cards.
Impostors ignore clearance limits. Departure routes check the agent's actual cards
at every door, including the final off-camera exit; wanting to leave does not
unlock restricted doors, though agents may slip through a door already open. Agents wait if no permitted exit route is available.
Waiting for an exit is not an active departure and does not prevent pickup.
If a crossing loses access or its door breaks, the agent returns fully visible to
the inside threshold, cancels the queued departure, and can be picked up again.
Explicit player transfers remain
unrestricted.

### Data-driven behavior

Simulation definitions are TypeScript data tables, separate from per-actor state. The
main extension points are:

| Definition | Purpose |
| --- | --- |
| `DEFAULT_BEHAVIOR`, `BEHAVIOR_RULES` in [`roster.ts`](../../src/lib/sim/actors/roster.ts) | Baseline staff behavior and ordered trait/species matches. Matching rules merge `values`; later matches win. Behavior fields include speed, nap chance, clumsiness, sociability, ghosting and `meow` (the idle meow weight; cats/felines get `1`). |
| `SIM_OVERRIDES` in [`roster.ts`](../../src/lib/sim/actors/roster.ts) | Per-profile behavior, starting items, vore settings and trespass responses, keyed by profile slug. Behavior overrides apply after trait rules. |
| `AGENT_ACTIVITIES` in [`agentActivities.ts`](../../src/lib/sim/actors/agentActivities.ts) | Named ordinary activities with `weight(context)` and `build(context)`. Add or replace entries without editing the planner. |
| `CREATURE_TUNING` in [`creatureTuning.ts`](../../src/lib/sim/actors/creatureTuning.ts) | Movement, attack damage/reach/timing, roaming and door behavior. Existing containment-class chance tables remain independently configurable. |
| `VORE_PROFILE_RULES`, `VORE_STAFF_RULES`, `VORE_TUNING` in [`vore.ts`](../../src/lib/sim/vore/vore.ts); `VORE_TYPES` in [`voreTypes.ts`](../../src/lib/sim/vore/voreTypes.ts) | Size/capacity defaults, staff restrictions, type definitions and lifecycle tuning. |

For example, an activity can be appended at initialization:

```ts
AGENT_ACTIVITIES.push({
  id: 'check-instruments',
  weight: ({ working }) => working ? 2 : 0,
  build: () => [wait(8, 'Checking instruments')],
});
```

Activity context shares the room, schedule, candidates and route queries for one
decision. Weight callbacks should be side-effect-free; only the selected activity is
built. Dynamic choices such as item actions use `options(context)` to join the same
weighted draw, preserving each action's relative probability. Escorts, assigned
security duty and repairs retain priority over ordinary activities.

Definitions are shared across worlds; configure them before starting a simulation
rather than storing actor state in them. Built profiles own copies of behavior, vore
weights and trespass policies. New mechanics still need TypeScript handlers; these
tables are extension seams, not a runtime mod loader or an API for executing untrusted
mods.

Staff follow the viewer's local clock (simulation speed does not speed up the day).
Edit [`schedule.ts`](../../src/lib/sim/actors/schedule.ts) to change `DEFAULT_SCHEDULE`:
work is 08:00-17:00, lunch 12:00-13:00, and short breaks 10:00-10:15 and
15:00-15:15. Unmatched times are free time. The first matching block wins,
so keep lunch and breaks before the work block. Times use `HH:MM`, starts
are inclusive, ends exclusive, and a block can cross midnight. Invalid
times or zero-duration blocks throw an error.

`SCHEDULE_OVERRIDES` uses personnel filename slugs and replaces the entire
default routine for that character. For example, to give Sypher a night shift:

```ts
export const SCHEDULE_OVERRIDES: Record<string, readonly ScheduleBlock[]> = {
  sypher: [
    { start: '02:00', end: '02:15', period: 'break' },
    { start: '22:00', end: '06:00', period: 'work' },
  ],
};
```

During work, staff favor the highest accessible floor with authored work rooms
(or with any eligible rooms if there are no authored workplaces they can enter).
Admin is not limited to one floor. Initial placement and arrivals favor work
rooms, and staff elsewhere prefer clearance-safe routes back to work. They
prioritize free, reachable [workstations](behavior.md#workstations) over ordinary
seated or standing work. Lunch and breaks favor resting/socializing; free
time allows more wandering. Traits still apply, including occasional naps.
The personnel panel shows the current schedule period separately from the
current activity. New periods take effect as plans finish, rather than
interrupting doorways, elevator rides, or conversations. Darkness and emergency
exits still take priority; impostors are not compelled to follow staff work floors.
Schedules do not change the existing time-based population targets.

Every non-cell elevator room also gets a security post on reachable floor beside
the lift. Generated guards work separate 06:00–18:00 and 18:00–06:00 watches.
Their clearance is their post's level, raised to the lowest floor whose dispensers
cover every need (`provisionLevel`), so guards posted below the cafeteria can eat.
They stay at their post unless responding to a breach or moved by the player.
Breach calls outrank the walk back: a guard returning to post (or due for
handover) takes the next unclaimed loose creature on their floor wherever they are.
Reachable creatures in the guard's current room take priority, nearest first.
Before continuing a pursuit into another room, guards take any available local
call instead; an ongoing local pursuit or escort is completed without switching.
On open floor, escorted creatures can break the guard's grasp: the chance per
simulation second is 4% for Maximum Containment, 1.5% for Containment, and 0.5%
for Safe. A successful break deals 10 HP damage (clamped at zero), clears the
guard's claim and escort route, and gives the guard three seconds to recover.
The creature dashes toward a passable non-cell door, or away across reachable
floor when no door is available; guards can pursue it again after recovering.
Resistance pauses during doorway fades and stops once the creature reaches home.
Initial guards start at their posts when the cameras are populated. At shift
change the guard finishes any escort, returns to post, calls in a replacement,
and leaves by elevator. The replacement queues an elevator arrival, steps out,
and walks to the post, including after debug clock changes. If a guard dies or
is swallowed, a replacement is called without waiting for shift change.
Replacing a dead guard does not remove their body. Guards who return or are
revived after being replaced leave instead of taking up the post again.
Guards count on camera, but not towards the staff population target,
duplicate-badge events, or roster identification.
Select a guard to see their badge, shift, assigned post, traits and live stats;
there is no database page.

[`generateNpc`](../../src/lib/sim/actors/npc.ts) takes a session-unique badge number and a
job (position, clearance and optional schedule). It builds a feline `SimCharacter`
with a random name, traits, behavior and stat capacities. Guards and receptionists
use the same generator, which does not assign job-specific AI.

Reef, the head of security, and on-duty guards notice reachable staff on their
camera who are above their profile clearance. They escort trespassers to the
nearest reachable non-cell floor within the trespasser's clearance; if no route
is open, they wait and retry. At an elevator, each person requests a place and
waits for the other, so single-person cars take separate trips. If the escorting
staff member or trespasser dies or leaves, the escort ends. When Reef can swallow
the trespasser, he instead chooses that response 10% of the time; the other 90%
are escorted. He cannot swallow someone taller than himself, and normal physical
availability, capacity and cooldown still apply.

With `?debug`, the **Time** button cycles the clock through Live, 09:00 work,
10:05 break, 12:30 lunch, 18:00 free time, and 02:00 night. The overridden
clock keeps running from the chosen time and affects schedules, population, and
the on-screen clock. Idle staff re-plan immediately. Overridden time does not
unlock the night-shift directive.

Rooms expose a live `darkness` value: 0 on Level 0 or with at least one working,
switched-on light (including emergency lights), otherwise 1. Unlit underground
cameras are dimmed by 55%, including props and people. Agents in pure darkness
receive the visible, negative `darkness` status. Its definition in `STATUS_EFFECTS`
adds a 1.2% trip chance per walking second on top of the clumsy trait's 0.6% and
sets `avoidsRoom`, making agents more likely to move rooms or leave without the usual
minimum stay. Walking and planning read these status modifiers, not room darkness.
Impostors still do not trip. Clearance rules and motion-sensor lighting are unchanged.
An active light item in the agent's hand prevents this debuff and all of its
penalties; stored or nearby dropped lights do not. Personal lights do not change
room darkness or help other actors. The debuff synchronizes with room changes,
item transfers, burnout and lighting updates; it is absent on dead, removed,
swallowed and inside-elevator agents.

Every lit light on mains power also has a small chance per second (`LIGHT_FLICKER`
in [`lightFlicker.ts`](../../src/lib/sim/props/lightFlicker.ts)) to flicker like an old fluorescent tube:
for 0.5–2 seconds it strobes between its on and off artwork in irregular
0.04–0.16 second phases. When a room's last bright light is mid-dark-phase the
camera dims through `room.visualDarkness`, but the effect is visual only —
gameplay `darkness`, trips, and planning never see it, and emergency lights
never flicker.

| File | Purpose |
| --- | --- |
| [`src/sim_assets/`](../../src/sim_assets/) | Pixel art: `characters/`, `props/` (shared), `remains/` (what predators leave behind), and one folder per room in `rooms/`. |
| [`characterSprites.ts`](../../src/lib/sim/rendering/characterSprites.ts) and [`itemSprites.ts`](../../src/lib/sim/rendering/itemSprites.ts) | Character frames, animation cycles and hand anchors; measured item crops and their registry. |
| [`propSprites.ts`](../../src/lib/sim/props/propSprites.ts), [`propTypes.ts`](../../src/lib/sim/props/propTypes.ts) and [`propCollisions.ts`](../../src/lib/sim/props/propCollisions.ts) | Prop artwork frames, capabilities and seats, and collision areas edited by [`propCollisionEditor.ts`](../../src/lib/sim/editor/propCollisionEditor.ts). |
| [`src/lib/sim/props/prop.ts`](../../src/lib/sim/props/prop.ts) | Placed props and their live state (on/off, broken). [`propGeometry.ts`](../../src/lib/sim/props/propGeometry.ts) places their frame, artwork and floor edge in the room, [`propInteraction.ts`](../../src/lib/sim/props/propInteraction.ts) finds where to stand, [`propStock.ts`](../../src/lib/sim/props/propStock.ts) checks dispenser capacity and [`lightFlicker.ts`](../../src/lib/sim/props/lightFlicker.ts) is the light flicker. |
| [`src/lib/sim/actors/statusEffects.ts`](../../src/lib/sim/actors/statusEffects.ts) | Per-target effect instances: apply, refresh, tick, remove, and query. [`statusDefinitions.ts`](../../src/lib/sim/actors/statusDefinitions.ts) owns the effect catalog, eligibility, and hooks. |
| [`src/lib/sim/props/electrical.ts`](../../src/lib/sim/props/electrical.ts) | Broken electrical prop exposure, shock chances, and recovery grace. |
| [`src/lib/sim/rooms/navMap.ts`](../../src/lib/sim/rooms/navMap.ts) | Reads and checks nav maps at build time. |
| [`src/lib/sim/rooms/roomLoader.ts`](../../src/lib/sim/rooms/roomLoader.ts) | Reads room folders and expands instances at build time. [`roomJson.ts`](../../src/lib/sim/rooms/roomJson.ts) validates the plain-data parts of `room.json` (camera, exits, doors, elevator, instances); [`roomPlacements.ts`](../../src/lib/sim/rooms/roomPlacements.ts) reads and checks its props and items; [`roomAssets.ts`](../../src/lib/sim/rooms/roomAssets.ts) reads and checks artwork; [`facilityLayout.ts`](../../src/lib/sim/rooms/facilityLayout.ts) links doors, checks shafts, and lays out the camera map without filesystem access. |
| [`src/lib/sim/rooms/room.ts`](../../src/lib/sim/rooms/room.ts) | Room geometry: walkable floor, exits, seats, and path finding. |
| [`src/lib/sim/actors/roster.ts`](../../src/lib/sim/actors/roster.ts) | Profile → character conversion, trait rules, and per-character overrides. |
| [`src/lib/sim/actors/schedule.ts`](../../src/lib/sim/actors/schedule.ts) | Editable daily routine, breaks, and per-character schedule overrides. |
| [`src/lib/sim/actors/agent.ts`](../../src/lib/sim/actors/agent.ts) | Staff state and task execution. [`agentMotion.ts`](../../src/lib/sim/actors/agentMotion.ts) walks paths and spends stamina on running; [`agentInventory.ts`](../../src/lib/sim/actors/agentInventory.ts) manages transfers between hand, storage, and floor. |
| [`src/lib/sim/actors/creature.ts`](../../src/lib/sim/actors/creature.ts) | Creature state and action execution. [`creaturePlanning.ts`](../../src/lib/sim/actors/creaturePlanning.ts) chooses plans; [`creatureMotion.ts`](../../src/lib/sim/actors/creatureMotion.ts) moves and animates the actor; [`creatureTuning.ts`](../../src/lib/sim/actors/creatureTuning.ts) holds its tuning tables. |
| [`src/lib/sim/actors/planning.ts`](../../src/lib/sim/actors/planning.ts) | Decision making: new staff plans (`planNext`) and priority replacements (`planInterrupt`). [`agentActivities.ts`](../../src/lib/sim/actors/agentActivities.ts) holds the weighted ordinary activities and [`planningContext.ts`](../../src/lib/sim/actors/planningContext.ts) the room and route queries they share. |
| [`src/lib/sim/facility/security.ts`](../../src/lib/sim/facility/security.ts) | Elevator watch, breach response, and escorts back to assigned cells. |
| [`src/lib/sim/facility/trespass.ts`](../../src/lib/sim/facility/trespass.ts) | Reef's and guards' trespass response and staff escorts between floors. |
| [`src/lib/sim/actors/tasks.ts`](../../src/lib/sim/actors/tasks.ts) | Basic tasks: walking, waiting, resting, falling, tripping, and prop breakage. |
| [`src/lib/sim/facility/repairs.ts`](../../src/lib/sim/facility/repairs.ts) | Maintenance staff noticing, claiming, and repairing damaged equipment. |
| [`src/lib/sim/items/itemTasks.ts`](../../src/lib/sim/items/itemTasks.ts) | Item tasks: using, picking up, setting down, and getting items from dispensers. |
| [`src/lib/sim/actors/conversation.ts`](../../src/lib/sim/actors/conversation.ts) | Chats between two agents: meeting points, turns, and speech bubbles. |
| [`src/lib/sim/vore/vore.ts`](../../src/lib/sim/vore/vore.ts) | Vore profiles and tuning: roles from `vorePreference`, size and staff rules, hunt rates. [`voreTypes.ts`](../../src/lib/sim/vore/voreTypes.ts) is the table of ways of swallowing; [`voreEligibility.ts`](../../src/lib/sim/vore/voreEligibility.ts) decides who may swallow whom right now; [`voreState.ts`](../../src/lib/sim/vore/voreState.ts) is each character's `VoreState` and what prey do inside. |
| [`src/lib/sim/vore/voreSystem.ts`](../../src/lib/sim/vore/voreSystem.ts) | `world.vore`: hunts, swallowing, absorption, and release. [`remainsLifecycle.ts`](../../src/lib/sim/vore/remainsLifecycle.ts) tracks pile ownership, disposal, and restoration. |
| [`src/lib/sim/vore/voreTasks.ts`](../../src/lib/sim/vore/voreTasks.ts) | The `stalk` task an agent runs while closing in on prey. |
| [`src/lib/sim/vore/remains.ts`](../../src/lib/sim/vore/remains.ts) | `Remains`: what is left of absorbed prey until its predator drops it on the floor. |
| [`src/lib/sim/facility/transport.ts`](../../src/lib/sim/facility/transport.ts) | Leaving and entering rooms through doors and elevators, and leaving the facility. |
| [`src/lib/sim/world.ts`](../../src/lib/sim/world.ts) | Coordinates rooms, actors, transfers, and per-frame update order. [`worldStatuses.ts`](../../src/lib/sim/worldStatuses.ts) ticks items, statuses, needs, and moods; [`worldPopulation.ts`](../../src/lib/sim/actors/worldPopulation.ts) handles staffing and arrivals; [`roomEffects.ts`](../../src/lib/sim/rooms/roomEffects.ts) handles lighting, debris, and sparks. |
| [`src/lib/sim/facility/arrivals.ts`](../../src/lib/sim/facility/arrivals.ts) | Spawning an agent and starting its arrival by elevator, door, or through the wall. |
| [`src/lib/sim/facility/elevatorRides.ts`](../../src/lib/sim/facility/elevatorRides.ts) | `ElevatorRides`: people in transit between floors on camera, and delivering them on arrival. |
| [`src/lib/sim/facility/passageAccess.ts`](../../src/lib/sim/facility/passageAccess.ts) | Who may use, pry, or slip through a passage door: cards, duty clearance, and personal-room ownership. |
| [`src/lib/sim/facility/routing.ts`](../../src/lib/sim/facility/routing.ts) | Which rooms an agent may visit and which door or floor leads toward work or the exit. |
| [`src/lib/sim/facility/elevator.ts`](../../src/lib/sim/facility/elevator.ts) | Elevator cars: requests, door timing, and passenger layout. |
| [`src/lib/sim/facility/passages.ts`](../../src/lib/sim/facility/passages.ts) | Live state of passage doors between rooms (locks, panels, who is passing). |
| [`src/lib/sim/random.ts`](../../src/lib/sim/random.ts) | The single source of randomness (`random`, `chance`, `pick`, ...). Use it instead of `Math.random`; `setRandomSource` swaps in a seeded generator. |
| [`src/lib/sim/events/facilityEvents.ts`](../../src/lib/sim/events/facilityEvents.ts) | Facility event registry, timed impostor arrivals and A1 announcements, plus achievement definitions. |
| [`src/lib/sim/events/earthquake.ts`](../../src/lib/sim/events/earthquake.ts) | Earthquake tuning and effects across all rooms. |
| [`src/lib/sim/events/eventState.ts`](../../src/lib/sim/events/eventState.ts) | Shared floor/facility event lifecycle and display shake. |
| [`src/lib/sim/events/levelEvents.ts`](../../src/lib/sim/events/levelEvents.ts) | Floor event definitions and floor-specific simulation rules. |
| [`src/lib/sim/events/levelState.ts`](../../src/lib/sim/events/levelState.ts) | Per-floor state and event lifecycle. |
| [`src/lib/sim/rendering/render.ts`](../../src/lib/sim/rendering/render.ts) | Composes the feed in draw order. [`renderAssets.ts`](../../src/lib/sim/rendering/renderAssets.ts) loads images and builds pixel masks; [`renderSprites.ts`](../../src/lib/sim/rendering/renderSprites.ts) draws props, items, and particles; [`renderActors.ts`](../../src/lib/sim/rendering/renderActors.ts) draws and hit-tests actors and remains. |
| [`src/lib/sim/monitoring/monitor.ts`](../../src/lib/sim/monitoring/monitor.ts) | Mounts the monitoring page and connects its panels to [camera navigation](../../src/lib/sim/monitoring/monitorCameras.ts), [selection and following](../../src/lib/sim/monitoring/monitorSelection.ts), [pointer input](../../src/lib/sim/monitoring/monitorInput.ts), [achievement notifications](../../src/lib/sim/monitoring/monitorAchievements.ts), and the [frame loop](../../src/lib/sim/monitoring/monitorFrameLoop.ts). |
| [`src/lib/sim/monitoring/overview/monitorOverview.ts`](../../src/lib/sim/monitoring/overview/monitorOverview.ts) | Floor overview and camera transition controller; [camera](../../src/lib/sim/monitoring/overview/monitorOverviewCamera.ts), [glide](../../src/lib/sim/monitoring/overview/monitorOverviewGlide.ts), [feeds](../../src/lib/sim/monitoring/overview/monitorOverviewFeeds.ts), [HUD](../../src/lib/sim/monitoring/overview/monitorOverviewHud.ts), [scene](../../src/lib/sim/monitoring/overview/monitorOverviewScene.ts), [deck](../../src/lib/sim/monitoring/overview/monitorOverviewDeck.ts), [input](../../src/lib/sim/monitoring/overview/monitorOverviewInput.ts) and [markers](../../src/lib/sim/monitoring/overview/monitorOverviewMarkers.ts) own their respective state. |
| [`src/lib/sim/monitoring/overview/floorPlan.ts`](../../src/lib/sim/monitoring/overview/floorPlan.ts) | Pure floor-plan layout (`planFloor`, `planFacility`); [types and style](../../src/lib/sim/monitoring/overview/floorPlanTypes.ts), [geometry](../../src/lib/sim/monitoring/overview/floorPlanGeometry.ts), [level layout and routing](../../src/lib/sim/monitoring/overview/floorPlanLayout.ts) and [glide joins](../../src/lib/sim/monitoring/overview/floorPlanJoins.ts) sit beside it. |
| [`src/lib/sim/editor/propEditor.ts`](../../src/lib/sim/editor/propEditor.ts) | Authored layout changes, gestures and save snapshots. [`propEditorDraw.ts`](../../src/lib/sim/editor/propEditorDraw.ts) draws overlays from live geometry without editing the layout. |

Add `?debug` to the URL to show buttons that trigger events, speed up simulation time, and open
the prop editor (see [Placing Props and Items With the Editor](assets.md#placing-props-and-items-with-the-editor)).
The **Selected** row applies or removes any agent/creature status effect on the selected
actor (permanent ones are marked but can still be removed; **Dead** kills and **Bones**
turns them into a pile). Removing **Dead** restores full HP; removing a remains form
restores the original actor, who stays dead unless **Dead** is removed too. The row
also has a **Hurt −20 HP** button, for previewing the
[vitals HUD](#selected-actor-vitals-hud) and [remains statuses](behavior.md#remains-statuses).
**Hunger −20**, **Thirst −20** and **Satisfaction −20** lower the selected agent or creature's corresponding
pool, clamped at zero. Depletion applies **Starving** or **Dehydrated** immediately,
including while paused; health damage waits for simulation updates.
A satisfaction change shows its mood on the next update.
