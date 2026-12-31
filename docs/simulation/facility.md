# Facility Layout and Events

Reference for room assets, floor events, camera instances, and navigation maps.

## Room Types

Set a room's behavioral role in its `room.json`:

```json
{
  "name": "Offices",
  "roomType": "work",
  "level": 1
}
```

`roomType` is optional and accepts the following values. Unknown values fail the
asset build with the room's JSON path and the supported choices.

| Value | Effect |
| --- | --- |
| `entrance` | Strongly preferred for staff arrivals and normal departures, provided an actual usable exterior door or elevator exists. |
| `recreation` | Attracts staff during breaks, lunch, and free time; encourages chatting, resting, and getting refreshments. |
| `work` | Preferred workplace during each employee's work schedule. Numeric clearances favor the highest allowed floor with a work room; Admin staff may use any allowed work room. |
| `corridor` | Neutral passage space; the default for rooms without a type. |
| `restroom` | Encourages use of existing stalls and sinks rather than lingering or chatting. Existing prop trips prefer restroom fixtures; the type also supplies restroom privacy for remains disposal. |
| `dorm` | Personal room with owner-only entry unlocking. Attracts off-duty owners, especially at night, and encourages seated naps and sleeping even without seats. |

Room templates pass their type to every instance. The legacy `"restroom": true`
flag remains supported: without `roomType`, it selects restroom behavior; with an
explicit type, it still supplies restroom privacy. `containmentCell` remains an
independent flag, not a room type. Cells are excluded from routine destinations,
initial population, and workplace selection.

These are **preferences, not assignments**. Staff can still wander, socialize,
and visit facilities outside their usual schedule. Initial population uses the
same preferences; subsequent decisions favor routes to more suitable rooms.
Routes reuse door clearance, reachable floor areas, and connected elevators.
Rooms without reachable preferred destinations retain ordinary local behavior.
When no allowed room is marked `work`, the previous highest-allowed-floor policy
remains in effect.

Schedules are still per character, including night shifts and overrides; working
at night does not make someone seek a dorm. Night preference uses the existing
`World.isNight()` definition (before 06:00 local time). Changes take effect at the
next ordinary decision, not by interrupting an activity. Security duties, repairs,
escorts, and ongoing prop trips retain their existing priority. Impostors do not
follow staff room routines. Emergency departures keep the existing nearest-door
escape policy instead of detouring to a preferred entrance.

All type policies live in `ROOM_TYPES` in
[`roomTypes.ts`](../../src/lib/sim/rooms/roomTypes.ts): schedule-period appeal, night-time
appeal, arrival/departure preference, workplace and restroom flags, activity
multipliers keyed by `AGENT_ACTIVITIES` IDs, nap propensity, and fixture priority.
Add or tune a role there, then reference it from room JSON; no room-name or
character-ID checks are needed. Restroom behavior reuses existing voluntary
stall/handwashing tasks; this system does not add bladder, hygiene, or room-dirt
meters, or a new cleaning job.

### Personal room ownership

`ROOM_TYPES.dorm.personal` enables ownership; other room types can opt in using
the same policy. Every `Room` instance starts with `ownerId === null`, including
all personal-room template instances. Ownership is runtime-only and resets
when rooms are rebuilt; templates do not share an owner or assign one automatically.

Use the stable `SimCharacter.id`, not an `Agent` reference or employee badge:

```ts
room.assignOwner(character.id); // Assign or transfer ownership.
room.assignOwner(null);         // Return the room to its unassigned state.
```

`assignOwner` rejects non-personal rooms and empty IDs. It sets ownership directly;
use [`roomAssignments.ts`](../../src/lib/sim/rooms/roomAssignments.ts) for facility rules:
`ownedRoom(world, id)`, `vacantRoom(world, roomType)`, and `assignRoom(world, id,
roomType)`, which gives a character the first vacant room of a type in facility order
and enforces **one personal room per character**. `room.allowsEntry(character.id)`
checks the ownership policy for population and destination selection.

Linked passages consult the destination room's current owner before card,
security, or impostor clearance. Only the matching character identity can unlock
from outside, without needing a card; an unassigned room has no authorized entrant.
Anyone inside can unlock to leave. Existing routes use the same access checks,
and automatic population and arrivals exclude personal rooms belonging to others
or nobody. Explicit `World.spawn` remains available for scripted placement.

Ownership does not override damage or loss of power. As with other doors, anyone
may cross an already-open door, including one held open by an event; following
someone in does not grant ownership or unlocking permission. Dorms still need
normal physical door configuration for animated locking and opening.

### Checking in

Staff get a personal room by using a check-in desk. A prop type becomes a desk
with a `checkIn` entry in `PROP_TYPES` ([`propTypes.ts`](../../src/lib/sim/props/propTypes.ts)):

```ts
check_in: {
  asset: 'check_in', electric: true, interactionSide: 'bottom',
  checkIn: {
    activity: 'Checking in', seconds: { min: 2, max: 4 }, positions: [0.5],
    roomType: 'dorm',      // Personal room type it hands out.
    confirmSeconds: 3,     // How long the sheet's fourth row shows after success.
  },
},
```

A desk is a standing-use prop: its `positions` are reservable slots on the
interaction side, and it reuses the same approach, facing, cancellation, and
cross-room trip handling as sinks. It only works while powered, switched on, and
unbroken. When the use finishes, `assignRoom` gives the agent the first vacant
room of `roomType`, the desk shows its confirmation, and the log records the
assignment. Impostors and agents who already own a room are refused, as is
everyone once no room is vacant; a refusal shows no confirmation.

Staff check in as part of their room routine. When the period's `roomPreference`
for a personal room type is higher than their current room's, an owner heads for
their own room; staff without one instead make a weighted check-in trip to a
working desk for that type, if a room is vacant. Afterwards the newly owned room
joins their ordinary routine. Working staff, impostors, and people avoiding the
dark do not check in. Ordinary prop trips never use desks. In the debug view,
dropping staff on a desk checks them in, or the drop label explains a refusal.

The Dorms room places the `check_in` desk for its personal rooms.

### Camera titles

Camera labels are automatic: omit `camera` from `room.json` to get
`CAM <level>-<number>` (for example, `CAM 1-01`). Numbering starts at 01 on each
floor, follows room folders in alphabetical load order, and expands templates
in their `instances` array order. It is independent of the camera map's spatial
order. Adding, removing or renaming folders, or reordering instances, can renumber
later cameras; door links and saved selections use room IDs, not camera labels.

To give a camera a custom label, set `"camera": "Reception"` on the room or
individual instance. Labels are trimmed, must be non-empty text, and must be
unique across the facility (case-insensitive). Automatic numbering skips labels
reserved by custom cameras, even those loaded later. Invalid or duplicate custom
labels stop the build with an explanatory error. A standalone `loadRoom()` load
numbers only that room, starting at 01, unless it has a custom label.

A room's `name` from `room.json` is its fixed identity. The monitoring UI shows
`roomTitle(world, room)` instead ([`roomTitles.ts`](../../src/lib/sim/rooms/roomTitles.ts)),
which follows whoever the room belongs to:

- An owned personal room uses its room type's `ownedTitle` template from
  `ROOM_TYPES`, with `{name}` replaced by the owner's name. The dorm template
  `"{name}'s Room"` turns "Room 03" into "Nagi's Room". The owner is looked up
  among staff on camera, then on the roster, so the title stays while they are
  off shift. Room types without `ownedTitle` keep their name.
- A containment cell with an assigned creature uses `ASSIGNED_CELL_TITLE`, with
  `{name}` replaced by the creature's display name (its nickname, as on its name tag).
- Anything else, including an owner who can't be found, falls back to `name`.

The camera heading, its accessible label, the map buttons, the drag-to-switch
hint, and the personnel file use the title. The map is server-rendered with plain
names, so the camera controls refresh titles alongside the on-camera counts.
The editor, incident steps, and log messages keep plain names.

## Character Sprite Sheet

[`characters/char_spritesheet.png`](../../src/sim_assets/characters/char_spritesheet.png)
uses untrimmed **96 × 96 pixel cells**, with one animation per row, top to bottom:

| Row | Animation | Frames |
| --- | --- | --- |
| 1 | Walking front | 4 |
| 2 | Walking back | 4 |
| 3 | Walking right | 4 |
| 4 | Idle right | 2 |
| 5 | Idle front | 2 |
| 6 | Idle back | 2 |
| 7 | Sitting right | 2 |
| 8 | Sitting front | 2 |
| 9 | Talking right | 2 |
| 10 | Tripped / fallen down right | 2 |
| 11 | Holding an item right | 2 |
| 12 | Using an item right | 6 |

Frames run left to right; unused cells remain transparent. Keep the ground baseline
at the cell's bottom and the body centered on x = 48. Left-facing animations mirror
the right-facing rows. Walking uses the dominant movement direction and advances
every 8 room pixels traveled; stationary frames advance every 0.6 simulation seconds.
Trips and landings use the prone frames throughout recovery. Standing agents carrying
an item use the holding frames, and item actions play the six-frame use sequence from
the beginning. Those poses have right-facing art only; they mirror for left and use
the right-facing art when the agent was facing front or back. Walking, sitting, and
talking retain their own poses while carrying an item. Characters sit only while using
a reserved chair or bench, including while napping there; the speaker in a conversation
uses the talking pose. Seated characters are drawn in front of their seat's prop.
There is no sitting-back or talking-front/back artwork, so those facings use idle frames
unless a standing character is holding an item.
Frame coordinates, cycles and hand anchors are defined in
[`characterSprites.ts`](../../src/lib/sim/rendering/characterSprites.ts).
The renderer crops each frame before scaling it, so neighboring animation rows cannot
bleed into characters or their highlight outlines at fractional sizes.
Expected character cells that are transparent or outside the image use
[`missing_texture.png`](../../src/sim_assets/missing_texture.png) at the same size and anchor.
Unused cells outside the listed animations are ignored.

## Floor Events and Variables

Register floor-specific rules in `LEVEL_DEFINITIONS` in [`levelEvents.ts`](../../src/lib/sim/events/levelEvents.ts),
keyed by the numeric `level` from `room.json`. Every room on that floor reads the same
state through `world.level(room.level)`. Even floors without rules have their own
state; floors with no loaded rooms return `undefined`. Variables are
booleans, numbers, strings, or `null`, and each world gets a fresh copy of the
defaults. Floor state is not saved on reload.

Facility-wide events are registered in `FACILITY_EVENTS` in
[`facilityEvents.ts`](../../src/lib/sim/events/facilityEvents.ts) and run through `world.events`.
They use the same lifecycle as floor events, extracted into
[`eventState.ts`](../../src/lib/sim/events/eventState.ts), but receive `(world, world, dt)`
rather than `(level, world, dt)` in their update hooks. Add an entry with a label,
optional duration, and start/update/end hooks; no world-loop or debug UI edits are
needed. `WorldOptions.events` can override or add definitions for a particular world.
An event can also set `alert: { text, priority }` to show a top-right HUD alert while
active. Only facility alerts and alerts for the viewed floor are considered; the
highest priority wins (active incident: 100, duplicate badge: 50). Events without
alert metadata do not change the HUD.
`FacilityEventDirector` still schedules announcements and impostor arrivals separately.

`LEVEL_EVENTS` defines events available on every floor. Floor-specific event
definitions override shared events with the same ID. `level.availableEvents`
lists the IDs and labels for the debug picker. For example, this entry defines
a Level 2 power test without changing the lights:

```ts
2: {
  variables: { powerOnline: true },
  events: {
    'power-test': {
      duration: 30,
      onStart: (level) => { level.variables.set('powerOnline', false); },
      onEnd: (level) => { level.variables.set('powerOnline', true); },
    },
  },
},
```

Start it from simulation logic with `world.level(2)?.startEvent('power-test')`.
Use `level.hasEvent('power-test')` to check it, `level.activeEvents` to inspect its
timing, and `level.stopEvent('power-test')` to end it early. An event can only have
one active instance per floor; a second start does not refresh it. Different
events can overlap. You can override the duration with a second argument to
`startEvent`; without any duration, the event lasts until stopped.

An event can use `onStart`, `onUpdate`, and `onEnd` to apply, sustain, and clean up
its effects. `onEnd` receives `'stopped'` or `'expired'`. A floor can use its own
`onUpdate` hook to decide when to trigger events. All floors advance with the
simulation clock, even off-camera. Each floor ticks its active events, then power
timers, then its optional hook, before the world ticks statuses or actors (see
[world update order](../DEVELOPMENT.md#world-update-order)). No automatic floor
trigger hooks are enabled by default.

### Containment failure

Open `/monitoring?debug`, switch to the floor you want, and use the **Event**
picker with **Trigger event** or **End event**. Floor entries target the current
camera's floor, even if no agents are on camera. Entries marked **facility-wide**
target the entire facility regardless of the selected camera.

### Earthquake

Select **Earthquake (facility-wide)** in that picker, or call
`world.events.startEvent('earthquake')`. It lasts **20 simulation seconds** by
default; a second duration argument overrides this, and
`world.events.stopEvent('earthquake')` ends it early. Like floor events, it has no
automatic random trigger. `hasEvent`, `activeEvents`, and `availableEvents` work
on `world.events` too. Pause freezes its duration, debris emission and display shake.

All earthquake tuning lives in `EARTHQUAKE` in
[`earthquake.ts`](../../src/lib/sim/events/earthquake.ts):

| Setting | Default |
| --- | --- |
| `cameraShake` | At most 2 display pixels per axis, at speed 32 radians/second |
| `alert` | “Earthquake” in the monitoring HUD at priority 80 |
| `tripRate` | 0.65 per eligible agent/second |
| `propBreakRate` | 0.015 per intact breakable prop/second |
| `doorOpenRate` | 0.035 per closed, intact physical passage/second |
| `doorHoldSeconds` | 2-5 seconds |
| `debris` | A `rock` burst per room every 0.4-1.2 seconds, from ceiling y=0 |

Rates use `1 - exp(-rate * dt)`, so probability scales with simulation time.
Standing and walking staff, including impostors, can lose their footing regardless
of clumsiness. Seated, sleeping, already tripping, incapacitated, held, swallowed,
ghost, escorted, conversing and in-transit agents are excluded. Trips reuse normal
recovery, achievements, and nearby-prop impact behavior.

Damage uses normal prop breakage, debris, sparks, interrupted usage and repair
behavior. Linked door endpoints are rolled only once. Selected doors slide open
at normal speed and temporarily bypass panels and power; they are not damaged or
repaired. Earthquake holds have their own owner, so ending them never cancels another
event's door override. Broken doors are not selected. Ending the quake releases
its holds but leaves prop damage for repairs and existing particles to fade out.

The `rock` set in [`particles.ts`](../../src/lib/sim/rooms/particles.ts) uses the three
`rock_*.png` sprites with gravity, spin, bounce, and fading. Rocks fall onto the
painted floor; bursts occur off-camera too and obey the global particle limit.
Long frames emit at most one burst per room instead of replaying missed bursts.
Display shake is generic event data (`cameraShake`); the scene and name tags move
together, preserving pointer coordinates. Reduced-motion preferences disable only
the visual shake, not the simulation effects.

The shared **Containment failure** event (`containment-failure`) slides cell
doors on that floor open one at a time, in room and door order. Each door finishes
opening at its normal speed (0.7 simulation seconds, or 2 seconds for big doors)
before the next starts, and stays open, including empty cells and unlinked cell
doors. A door already open is held open immediately when its turn arrives.
Every resident present in its cell actively tries to escape, regardless of its
normal containment-class escape chance. Residents away in disguise remain
pending until they return and can escape. Already-loose residents are included;
creatures that had already fled the facility or been absorbed by a predator are not.

Capturing a creature does not release its door: security must escort it home.
`World.recontain(creature)` releases that cell's door immediately, or skips it if
it is still waiting to open; other cells remain queued or held open. A creature
that flees the facility does not release its door early: it remains queued or
held open until the event ends. The event ends automatically when every affected
resident has been returned home, fled, or been absorbed, or manually through **End event**.
Ending the event cancels any doors still waiting to open. An empty affected
roster ends immediately. There is no random trigger or default
time limit. Holding doors open bypasses clearance, broken panels, blackouts, and
broken doors: a broken cell door is forced open without being repaired, and drops
shut again (still broken) once released. Ending the event restores normal door
behavior, including existing damage, power outages, and doorway occupancy safety.

### Blackout and backup power

The shared **Blackout** event trips the floor's `circuit_breaker` to **OFF**,
immediately cutting mains power to lights, door panels and electrical equipment.
After **10 simulation seconds**, backup generation restores door panels and
forces working lights on in red emergency mode, including empty rooms. Rooms
with emergency lights keep the dark-room dimming and get a red `color`-blend
tint, which replaces hue but keeps each pixel's brightness, so floors of any
palette turn equally red (multiply crushed blue floors to near black). The
emergency lights are then redrawn above the tint at full brightness with a red
halo (`EMERGENCY_GLOW`), and door panel glows draw on top. This is visual only: emergency-lit rooms count
as lit for gameplay darkness. Vending
machines stay unusable. Pausing freezes the delay; debug speed accelerates it.

There is no random blackout trigger. On a floor with a breaker, neither the
event timer nor **End event** can restore mains. Maintenance or security takes a
work order, walks to the breaker and resets it to **ON**. The same order goes out
for any intact breaker that is off, including one switched off by hand with no
blackout event running. Posted guards respond
after containment calls. A broken breaker cuts mains even if its switch reads
**ON**; only maintenance can repair it. Repair preserves the switch position,
so a broken and tripped breaker needs both actions. Every installed breaker
must be intact and on. Floors without breaker props support manual blackout
testing via the event controls.

Each `electrical_transformer` feeds a fixed share of the rooms on its own floor,
including the power room. [`FloorPower`](../../src/lib/sim/facility/floorPower.ts)
assigns rooms in room ID order, round-robin across transformers in room/prop order.
Branch sizes differ by at most one room. One of two transformers supplies about
half the floor; one of three supplies about a third. A broken or switched-off
transformer immediately cuts power to its branch. After the same **10 simulation
seconds** as a full blackout, backup power comes online for that branch if the
transformer is still offline. Maintenance repairs
broken units but leaves intact, intentionally switched-off units alone. A full
blackout takes precedence, and resetting the breaker does not restore branches
whose transformers are still offline. Floors without transformers use direct mains.

`room.power` is `'normal'`, `'off'`, or `'backup'`. Ordinary electrical props
inherit their room's supply, including props edited mid-event, without changing
their switches or damage. When a room regains mains, door panels recover
immediately and each electrical load returns at its own moment within
`BLACKOUT_RESTORE_SECONDS` (5 simulation seconds). Transformers draw from floor
mains, not from their own room: they shut down during a full blackout and stay
off on backup power. Resetting the breaker brings intact, switched-on
transformers back online without changing their switch settings. The floor grid
wires the breaker upstream of the mains it disconnects, so the breaker remains
operable in the dark.
Emergency lights cannot be manually switched, and a vending interaction already
in progress cannot dispense while its supply is down. Unpowered electrical props
do not spark or shock. Unpowered door panels cannot open doors; doors freeze in
place, so doors at least half open remain passable. Linked camera views share the same
door power state (an unpowered endpoint cuts its supply). Backup power
does not bypass clearance or repair broken doors/panels.

## Incident Feed

The **Incidents** panel on `/monitoring` groups related simulation steps (escape →
dispatch → capture → recontainment) into one entry with camera links. Active
incidents stay pinned at the top and drive the status banner; resolved ones keep
their outcome and duration. Routine lines still go to the **Activity log**.
Incidents live in memory only and reset on reload.

Everything shown is data in [`incidents.ts`](../../src/lib/sim/events/incidents.ts):

- `INCIDENT_TYPES` — one entry per kind of incident: `title(context)`, the banner
  `status`, and an optional `collects(incident, context)` rule that lets an active
  incident absorb steps that would otherwise open a new one (a containment failure
  collects new escapees from its floor only while its event is running).
- `INCIDENT_STEPS` — one entry per reportable step: `tone`, `text(context)`, and flags:
  - `opens: type` starts an incident unless the creature already belongs to one.
  - `joins: type` attaches a creature-less step to the active incident of that type on
    the same floor.
  - `settles` marks the creature as no longer needing a response; `outcome` is shown
    once the incident resolves (latest wins).
  - `holds` / `releases` keep an incident open with no unsettled creatures (e.g. while
    a floor event runs).
  - `latestOnly` replaces the creature's earlier step of the same kind, so repeated
    sightings don't flood the entry.

Each containment failure event links its end step to the incident it opened.
Ending the event releases that incident's hold, but it stays active until its
pending creatures settle. It still tracks its existing subjects without collecting
unrelated escapees.

An incident resolves when it isn't held and every creature in it has settled. Steps
that neither open nor match an active incident are normally ignored.
An explicitly linked follow-up can add to a resolved incident
without changing its outcome or duration, as long as it's still in the feed.
Up to `INCIDENT_HISTORY` resolved incidents and `INCIDENT_MAX_STEPS` steps per incident
are kept (the opening step always stays).

When an escapee absorbs someone, its incident gets a timeline step without settling
the escapee, even if it has already been returned to its cell. If the prey is also
an escapee, absorption settles the prey. A shared incident gets only the prey's step.
The predator's follow-up goes to the incident linked at swallowing, not a newer breach.

Simulation code only reports step IDs:

```ts
world.incidents.record('captured', { creature, other: guard, room });
```

To add an incident kind, add it to `INCIDENT_TYPES`. For each new step, add its
entry to `INCIDENT_STEPS` and define its required context in `IncidentContexts`,
then call `record` where it happens. If the step ID is chosen at runtime, supply
the context required by every possible ID. Rendering lives in
[`monitorIncidents.ts`](../../src/lib/sim/monitoring/monitorIncidents.ts).

## Adding a Room

Each room is a folder in [`src/sim_assets/rooms/`](../../src/sim_assets/rooms/).
Name room folders with lowercase kebab-case. The folder name is the room ID used
by `exits` unless the folder defines [room instances](#reusing-a-room-on-multiple-floors).
In that case, use the individual instance IDs in `exits`.

```text
rooms/level-1-offices/
|-- room.png        # The room art. Leave the elevator opening transparent.
|                   # Paint level-coloured parts in key colours (see Level Palettes).
|-- nav_map.png      # Same size as room.png, painted with the colours below.
|-- room.json       # Name, optional custom camera label, and where props are placed.
|-- fg_ceiling.png  # Optional foreground layer; same canvas size as room.png.
`-- prototype.png   # Optional mockup; not used by the site.
```

## Level Palettes

Every level has its own colour scheme, but room art does not need to be repainted
per level. Paint the parts that follow the level colour in grey **key colours**;
the build swaps each key for the matching slot of the room's palette. The keys and
palettes live in [`palettes.json`](../../src/sim_assets/rooms/palettes.json):

| Slot        | Key colour | Typical use                              |
| ----------- | ---------- | ---------------------------------------- |
| `highlight` | `#e8e8e8`  | Brightest edges, light strips            |
| `light`     | `#b8b8b8`  | Lit wall faces                           |
| `base`      | `#888888`  | Main wall and floor colour               |
| `shade`     | `#606060`  | Floor bands, recessed panels             |
| `dark`      | `#383838`  | Trims, deep shadow, wall bases           |
| `glow`      | `#ff00ff`  | Emissive accents (glowing strips, signs) |

Everything that is not exactly a key colour is left alone, so black outlines,
screens, signs, windows, and pipes keep their hand-painted colours. Key colours
work in `room.png` and every `fg_*.png` layer. Props are not recoloured.

### Choosing a palette

A room uses `level-<n>` for its `level` by default. Set `"palette"` in
`room.json` to change that:

```json
{ "name": "Dorms", "level": 1, "palette": "own" }
```

- Omit `"palette"` to follow the room's level. This is the right choice for most rooms.
- Use `"own"` for rooms with bespoke colours, such as dorms, personal rooms, and
  restrooms. Their art is drawn as painted and is never checked for key colours.
- Use a palette name such as `"level-4"` to borrow another level's scheme.

Instances share the source art, not necessarily the colours. By default, keyed art
takes each instance's floor colours. If the template explicitly sets `"palette"`,
that choice applies to every instance, including `"own"`.

### Palettes

Only `base` is required. Missing slots are derived from it on the OKLCH ramp
the existing art uses: lighter tones drift toward warm hues, darker tones toward
cool hues, and greys stay grey. Pin any slot to override derivation, for example
when a level's floor shade was hand-picked:

```json
"level-6": { "base": "#7a5cff", "dark": "#2b1d66", "glow": "#ffe14d" }
```

Level 1 pins `glow` to the navy wall trim used in its existing room art, so
rooms painted with the magenta key get the same blue strips.

To add a level, add a `level-<n>` palette. Rooms on a level with key colours but
no palette fail to load with an error naming the missing palette.

### Painting tips and checks

- Pick key colours from the swatches with the colour picker. Never type them by eye.
- Export plain sRGB PNGs without an embedded colour profile, and with no
  anti-aliasing or blending on key-coloured edges. A profile shifts every colour
  slightly, so keys stop matching.
- Room loading rejects pixels within a few RGB steps of a key
  (for example, `#898888` instead of `#888888`). Those would silently stay grey in
  game. The error names the file, colour, and first pixel position. Repaint the
  pixels, or set `"palette": "own"` if the colour is intentional.
- Recolouring happens at build time in
  [`roomArt.ts`](../../src/lib/sim/rooms/roomArt.ts). Pages request painted
  layers from `/sim-art/<room>/<palette>/<layer>.png` (served by
  [`[layer].png.ts`](../../src/pages/sim-art/[room]/[palette]/[layer].png.ts)), with a
  content hash for caching. Rooms without key colours keep their original image
  URL. The colour maths and `palettes.json` validation are in
  [`roomPalettes.ts`](../../src/lib/sim/rooms/roomPalettes.ts) and have no
  dependencies, so tools and browser code can share them.

### Palette tool

[`scripts/room-palettes.mjs`](../../scripts/room-palettes.mjs) (`npm run palettes -- <command>`)
helps with migration and review:

```sh
npm run palettes -- report                       # palette per room, % key-coloured, convertible colours
npm run palettes -- preview --out sheet.png      # every keyed room in every palette, side by side
npm run palettes -- preview level-2-lobby        # specific rooms, keyed or not
npm run palettes -- convert level-1-offices      # dry run: mapping + before/after image
npm run palettes -- convert level-1-offices --write
```

`convert` maps a hand-painted colour to a key only when it is within
`--max-delta` (OKLab ΔE, default 0.015, which is invisible) of the palette slot
it would become. It never merges separately painted shades into one slot,
because that would flatten the shading. Colours just outside the threshold are
listed by `report` as "close". Repaint those, or retry with a larger
`--max-delta` after checking the dry-run image. Use `--to level-4` to convert a
room into another level's palette, then set `"palette"` to match.

## Reusing a Room on Multiple Floors

Use `instances` when rooms share artwork, a nav map, and starting props and items.
The folder becomes a template: only the entries in `instances` are placed. Leave
out `cameraGroup` for ordinary floor-plan rooms such as restrooms, utility rooms,
or corridors. For example, [Power Room](../../src/sim_assets/rooms/power-room/room.json)
has one placement per floor. Here are the Level 1 and Level 2 entries:

```json
{
  "name": "Power Room",
  "level": 1,
  "roomType": "work",
  "instances": [
    { "id": "level-1-power-room", "exits": { "east": "level-1-offices" } },
    { "id": "level-2-power-room", "level": 2, "exits": { "west": "level-2-lobby" } }
  ]
}
```

- Give each placement a unique kebab-case `id`. If you change an existing room's
  ID when converting it to an instance, update links to use the new ID.
- An instance inherits the template's `name` and `level` unless it overrides them.
  Camera labels are automatic by floor unless the instance sets `camera`; the
  template's `camera` label is not inherited.
- Put `exits` on the instances, not the template. A room's `west` exit linking
  to the lobby's `east` door puts the room to the right of the lobby on the map.
  The link is two-way even though it's only written once. Leave a door unlinked
  only if it should lead off camera.

Each instance has independent runtime props, items, and doors. The prop editor
saves placements to the shared template, so its changes apply to every instance
on reload.

### Grouping cameras

Add `cameraGroup` only when you want the instance feeds listed separately below the
floor plan, as with dorm rooms and containment cells:

```json
{
  "name": "Heavy Containment Cell",
  "level": 3,
  "cameraGroup": "Heavy Containment Cells",
  "containmentCell": true,
  "instances": [
    {
      "id": "level-3-heavy-cell-01",
      "name": "Cell 01",
      "exits": {
        "south": { "room": "level-3-heavy-containment-room", "door": "north-1" }
      }
    }
  ]
}
```

The group appears while its connecting room or one of its own feeds is being watched.
Each group shows its feed count and clickable **Connected to** room labels:
Personal Rooms connect to Dorms, and Heavy Containment Cells connect to Heavy
Containment. Matching group labels and feed counts appear on those floor-plan
buttons. Connections come from the resolved door links on the same floor, not
room names; groups can show multiple connecting rooms. Templates with the same
group name on the same floor share a group. A group without a floor-plan
connection is explicitly labelled as such and always stays visible.
Each linked door has one shared state across its two views, but a separate state
from the other cells.

`containmentCell` gives each runtime room its own `cell.creatureId`, initially
`null`. When a monitoring session starts, it shuffles the cells and the published
entity profiles with `type: Creature`, excluding `containmentClass: Ally` (Class A).
Each creature gets its own cell; if there are too few cells, a random subset is
housed that session. Assignments are not written to JSON or saved across reloads.
A shapeshifter's cell stays reserved but empty while it is posing as staff,
including during elevator rides. It returns to that cell when the event agent leaves.

Residents [pace, watch, and rest](../../src/lib/sim/actors/creature.ts) on their cell's
walkable floor, even off camera. They count for lights and camera occupancy;
select their sprites or name tags to see their activity and entity database link.
Creature (and unmasked shapeshifter) name tags and file headings show the entity's
nickname, falling back to its ID (e.g. `C-331`) when it has none; the file kicker
reads `Entity file · ID …` like staff badges, with containment state under Status.
They cannot be dragged, take staff jobs, or use elevators. Cells do not
count towards staff population or serve as initial spawn or work rooms, though
staff can still visit through linked doors.

Creatures watch their cell's physical doors. Each time one swings fully open
(cleared staff walking past, or stuck open after a power cut), the resident rolls
once to dash for it: `ESCAPE_CHANCE` gives Maximum Containment (M) creatures a 40%
chance, Containment (C, also used for unknown classes such as Unassigned) 6%, and
Safe (S) 3%. The creature's [satisfaction](behavior.md#satisfaction) lowers or raises
these odds. A door that is still at least half open can be squeezed through, and a
creature in the doorway keeps it from closing; if it shuts first, the creature gives
up after two seconds. Once out, a loose creature keeps its cell reservation and roams
any room on camera through passable doors (open archways, or doors at least half
open), never entering a cell. Leaving through an off-camera exit makes it
`escaped`: it is on no camera and only `World.recontain(creature)` brings it back.
Security responds while a creature is still physically in the facility. One
available guard on the same floor claims the call if there is a reachable route
to the creature's floor area. The guard follows through linked doors and must
get within 14 room pixels to catch it. The creature then moves with the guard
through the actual doors and elevators to its reserved cell, even from a floor
without cells. The creature shares the guard's car position, is off camera during
the ride, and steps out with the guard. Capturing a creature grants its guard
temporary access up to the home floor, retained through delivery and the return
to post; the guard's normal badge is unchanged. The guard waits rather than
crossing a blocked passage. `World.recontain` completes delivery inside the cell
and the guard returns to the elevator. Disguised residents and off-camera
escapees are not dispatch targets. A loose or escorted shapeshifter is not
chosen for impostor events.

Creatures can randomly attack staff or security in the same room, including visitors
to their cell. `ATTACK_CHANCE` in [`creatureTuning.ts`](../../src/lib/sim/actors/creatureTuning.ts) gives
the chance to start an attack per simulation second: Safe (S) 0.5%, Containment (C,
also the fallback for unknown classes) 2.5%, and Maximum Containment (M) 8%.
[Satisfied](behavior.md#satisfaction) creatures attack far less.
Rolls scale with elapsed time, not frame count, and select one reachable, living
target on the room floor. Held agents, ghosts, impostors and doorway fades are
excluded. The creature approaches for up to ten seconds and strikes within 14 room
pixels, dealing 10 HP damage with normal death handling; survivors recover for
three seconds. A hit or escort breakaway that lowers the target's HP emits one
`blood` particle burst from the injured person in their room. The drops fall to
the floor and fade out. Hits and abandoned pursuits have a five-second cooldown.
Attacks do not interrupt escapes, fleeing or escorts (escort resistance remains separate).
Target eligibility is shared between selection and pursuit; hunger and proximity
triggers are not implemented yet.

Staff react to a loose creature in their room
([`creatureReactions.ts`](../../src/lib/sim/actors/creatureReactions.ts)) once per sighting;
the sighting resets when either of them leaves the room. Impostors and agents that
are leaving or held don't react; napping agents, those in transport, and those
busy with a non-interruptible task react once they're free. `CREATURE_REACTIONS` weights the choice:

- **Scared** (65%): the agent gets the `scared` status, shouts `!`, and flees
  through the reachable linked door farthest from the creature. If the creature is
  closer to that door, or there is none, they run for the facility exit instead;
  with no way out, they cower in the corner farthest from it.
- **Look** (20%): they creep to about 36 room pixels away and watch it for a few
  seconds. A quarter of the time (`LOOK_STARTLE_CHANCE`) it startles them anyway.
- **Pet** (15%): they walk right up, the creature holds still
  (`Creature.hold`), and `PET_CHANCE` decides by class (M 20%, C 45%, S 70%).
  Success logs a petting and shows `♥`; failure means it snapped at them, and
  they get scared.

Curious agents follow a moving creature, give up after 20 seconds, and stop at
the closest point they can reach when it's on another floor area of the room.

[`creature_spritesheet.png`](../../src/sim_assets/creatures/creature_spritesheet.png)
uses the same 96×96, bottom-centred frame grid as the staff sheet. Empty movement
or back-facing frames use the available idle art (side poses are mirrored for
left). Filling in the corresponding walk or idle cells enables them automatically.
[`security_spritesheet.png`](../../src/sim_assets/characters/security_spritesheet.png)
uses the same grid and idle fallback for missing poses.

## Painting a Navigation Map

Paint the nav map with a hard pencil at 100% opacity, anti-aliasing off, and save
it as PNG. Keep it as a layer in the same art file as the room so it stays aligned.

| Colour | Hex | Meaning |
| --- | --- | --- |
| Green | `#05FF00` | Floor: where feet can stand (not where bodies are). |
| Blue | `#0074FF` | Passage, with or without a physical door. Must touch the floor; named by its wall (see below). |
| Pink | `#FF00E7` | Elevator opening (at most one per room). Must touch the floor. |
| Red or transparent | `#FF0000` | Blocked. |

Don't paint furniture on the nav map. Place props in `room.json` instead; each prop
type brings its own seats ([`propTypes.ts`](../../src/lib/sim/props/propTypes.ts)) and blocked floor
([`collisions.json`](../../src/sim_assets/props/collisions.json), drawn in the editor; see
[Drawing Prop Collision](assets.md#drawing-prop-collision)):

```json
{
  "name": "Offices",
  "level": 1,
  "props": [
    { "type": "bench", "x": 62, "y": 114 },
    { "type": "chair", "x": 403, "y": 105, "flip": true }
  ]
}
```

Prop `x`/`y` is the displayed frame's top-left corner in room pixels. Explicitly
cropped sprites use their configured crop; automatic sheets include cell padding.
The editor and interactions use the visible artwork's tighter bounds without
changing those coordinates. Everything painted in
`room.png` is drawn behind characters. Use a prop for depth-sorted objects
(a railing or pillar that people can walk in front of and behind), or a foreground
layer for artwork that covers occupants (optionally with its own floor depth).

For an individual prop that must sit above the room's foreground artwork (such
as a lunch deposit mounted on a cafeteria counter), add `"layer": "foreground"`
to its placement. The debug editor's **Draw layer** selector applies this to a
new prop or all selected props; copying, pasting and resetting preserve it.
These props draw above all room foregrounds, south doors and occupants, but
below room lighting effects, sorted amongst themselves by floor depth. Their
collision, seats and interaction positions do not change. Omit `layer` (or use
`"scene"`) for normal floor-depth sorting, including props behind dorm ceilings.
The setting belongs to the placement, not the prop type. Copy the editor's
updated lists into `room.json` to persist edits.

### Foreground Walls and Ceilings

For walls or ceilings that should cover the occupants and become see-through,
export separate `fg_*.png` files in the room folder, such as `fg_ceiling.png`.
They are discovered automatically; no `room.json` entry is needed.

Each PNG must have the same dimensions and alignment as `room.png`, with
transparent pixels outside its artwork. Paint the interior underneath in
`room.png`, rather than leaving a duplicate opaque wall there. Keep `nav_map.png`
independent: revealing a ceiling does not change where people can walk.

Foreground layers draw above occupants and doors, before the room's lighting
effects, in filename order. Each layer stays at its exported opacity normally
and drops to 20% opacity while the pointer is over its painted pixels or it covers
the selected or followed actor's painted sprite pixels. Selection and following
still work through the layer, including via name tags. It returns to its normal
opacity when neither trigger applies. Export sections as separate PNGs if they
should reveal independently. Room instances share their template's layers.

For a counter or railing that characters can walk both behind and in front of,
opt its layer into scene depth sorting in `room.json`:

```json
{
  "foregroundDepths": {
    "fg_counter.png": 243
  }
}
```

The value is the layer's floor-contact Y in room pixels, between 0 and the room
height (inclusive), not the top of the artwork. Actors at that floor depth or
nearer the camera draw in front; props, loose items, remains and particles share
the same sorting pass. Seated actors retain their seat's existing draw depth.
Selection/following only reveals a depth-sorted layer when the actor is behind it;
hover still reveals its painted pixels. Unlisted layers, including existing
ceilings, keep drawing above the scene. Configuration names must match discovered
`fg_*.png` files and are shared by template instances.

Each layer has one horizontal depth line. Split artwork into separate layers (or
use a prop with a sloped `depthLine`) for shapes needing different floor depths.
The Power Room's two fence panels share a floor line, so they use one
depth-sorted layer across all Power Room instances.
This only changes drawing: keep blocked counter collisions in `nav_map.png`.

Images in [`src/sim_assets/props/`](../../src/sim_assets/props/) can be placed by file
name (`plant.png` → `"type": "plant"`) as plain decoration, except for the reserved
elevator and passage-door artwork. To give a prop seats or floor that people walk
around, add it to `PROP_TYPES` in [`propTypes.ts`](../../src/lib/sim/props/propTypes.ts).
