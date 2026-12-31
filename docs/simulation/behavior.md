# Simulation State and Creature Behavior

Reference for props, status effects, damage, vore, and remains in the simulation.

## Prop State

While the simulation runs, every placed prop is a `Prop` object
([`prop.ts`](../../src/lib/sim/props/prop.ts)) with state that can change. What a prop can do comes
from its `PROP_TYPES` entry, or automatically detected power-off and broken artwork:

| Flag | Meaning |
| --- | --- |
| `switchable` | Can be switched on or off manually, including through the editor. |
| `electric` | Electrical equipment: emits recurring sparks while broken and powered, even when switched off. Defaults to false; lights and vending machines opt in. This does not enable switching or breakage by itself. |
| `automaticPowerOff` | Opts a switchable prop into occupancy-controlled power: on when someone enters, off after the room has been empty for `LIGHTS_OFF_SECONDS` in [`room.ts`](../../src/lib/sim/rooms/room.ts). Defaults to false; only lights enable it currently. Set `automaticPowerOff: true` in the prop's `PROP_TYPES` entry to opt in another type. |
| `lighting` | Lights the room: keeps working on backup power as emergency lighting, and flickers while lit on mains power (see [Monitoring](monitoring.md)). Defaults to false; only lights enable it currently. |
| `breakable` | Can break. Nobody picks a seat on a broken prop, and anyone sitting on it or walking to it gives up. |
| `impactArea` | Optional frame-relative rectangle used to measure distance from a tripping agent; defaults to the visible artwork's bounding box and is mirrored for flipped props. |
| `dispenses` | Item type agents can get from the prop while it is stocked and working (see [Dispensers](assets.md#dispensers)). |
| `creatureProvision` | Need, fraction of capacity restored, seconds and optional satisfaction per serving for a [creature-only station](#creature-care). |
| `stockCapacity` | Number of successful handoffs before a dispenser needs refilling. Defaults to 12. |
| `occupancy` | Allows one actor inside, hiding them until they leave; defines an activity, duration range, optional `flushRemains`, and optional `statuses` to refresh during use. Stalls and bathtubs opt in. |
| `standingUse` | Visible staff use: an activity, duration range, normalized `positions` along the interaction side, and optional `statuses` to refresh during use. Each position is one reserved slot. Set `purpose: 'work'` for scheduled workstation use rather than leisure. |
| `breakParticles` | One or more particle sets and optional artwork-relative emission area to use when the prop breaks (see [Breakage Particles](assets.md#breakage-particles)). |

`room.json` can set how a prop starts. Only props whose type allows it may use these:

```json
{ "type": "light", "x": 83, "y": 34, "on": false },
{ "type": "chair", "x": 297, "y": 105, "broken": true }
```

Code changes state with `prop.setOn()`, `prop.break()` and `prop.repair()`.

Breakable props have a 1% chance to break per use in both autonomous and drag-and-drop
interactions, or 4% when the user is [unhappy](#satisfaction). [`StatusEffects.breakOnUse()`](../../src/lib/sim/actors/statusEffects.ts)
handles the same roll for props, passage doors, and their panels.
The roll happens when seated use starts, when a valid dispenser attempt finishes,
or when a manual switch/inspection starts, never on every simulation tick or preview.
When an agent trips or lands after a fall, there is also a 10% chance to break the
nearest intact breakable prop whose impact area is within 12 room pixels of their
feet (`TRIP_PROP_BREAK_CHANCE` and `TRIP_PROP_REACH` in [`tasks.ts`](../../src/lib/sim/actors/tasks.ts)).
Only one prop is considered per trip, and the roll happens once on impact, not
while falling or on every recovery tick. Glass panes, chairs and vending machines
use `impactArea` to exclude transparent padding.
Chairs, benches, tables, lights, vending machines, and props with broken artwork
(such as glass panes) are breakable; decorations without it are not unless their type
opts in. Breakage logs a warning and shows an exclamation bubble. Seated use stops,
and a vending machine that breaks dispenses nothing. Runtime breakage lasts until
`prop.repair()` is called and does not change the exported starting state.

Staff occasionally choose a free reachable occupiable prop, including in another
room or on another accessible floor. They can also be dragged onto one. The actor
remains in the room but its sprite is hidden, it is unavailable to other actors,
and it cannot be dragged until the interaction ends. Its name tag remains visible
and selectable at the prop, including in hover-only mode. The prop is claimed on
arrival, not while travelling; others choose another if it becomes occupied. Its fourth sprite row
shows while occupied. Plan replacement, death, breakage, and live removal release it.
Stall use lasts 8–18 seconds and does not roll for breakage on entry.
[`propUse.ts`](../../src/lib/sim/props/propUse.ts) shares the entrance and occupation rules.

`big_bathtub` uses the same hidden occupancy for a 20–40-second bath, entered from
the artwork's right side (left when mirrored). Bathing refreshes `wet`, which lasts
60 simulation seconds after leaving, including when interrupted. Bathtubs do not
flush remains. Both occupancy and standing activities configure effects with
`statuses: [{ id: 'wet', duration: 60 }]`; omitting `duration` uses the effect's default.

Standing-use props share voluntary trip planning, including travel between rooms and
floors, and accept drag/drop use. Staff reserve a distinct reachable slot when their
approach starts and remain visible while using it. Completion, cancellation, death,
breakage or removal releases the slot. Points respect artwork bounds, mirroring,
the configured interaction side and walkable floor; inaccessible slots are excluded.
`big_sink_f` provides three bottom-side slots. Washing hands takes 3–5 simulation
seconds and refreshes `wet` while washing, leaving it active briefly afterward.
This does not use a stall's hidden occupancy or change its disposal behavior.

### Reception and Facility Arrivals

New arrivals use only outer doors marked `"axionEntrance": true` in their room's `room.json`.
An unavailable or inaccessible designated entrance postpones an arrival; it never falls back
to an elevator, another door, or a wall. Initial population and explicit `world.spawn()` setup
remain direct placements for employees already inside. The Level 0 Main Entrance's south door
is currently the only designated entrance. The activity log reports when all designated
entrances become unavailable and when one reopens, not every delayed arrival. Local maintenance
gets a grace period before external crews repair one damaged entrance if all remain blocked.
Set `WorldOptions.externalEntranceRepairSeconds` to change the default 90 simulation seconds,
or to `false` to disable external assistance. This does not bypass a door's clearance or
repair undamaged entrances during ordinary power outages.

An arriving employee remains in reception planning until checked in, then resumes normal
planning. Each `reception_pc` is an electric, switchable staffed prop with separately reserved
`operator` and `customer` positions. Its role positions, facings, offsets, processing duration,
and queue offsets are configured in `PROP_TYPES`; offsets allow interaction points to account
for counters painted into the room background. Customers pick reachable desks, favoring those in
service, and queue in arrival order among those able to reach the counter and act. A held, asleep,
interrupted, or unreachable customer is skipped without losing their original priority once they
can rejoin. A stalled queue head also yields temporarily. A customer already being checked in is
not displaced by someone returning to the line. Pending customers can be repositioned on the same
room's floor but cannot be dragged between rooms or put to work on props. Ordinary needs wait;
depleted hunger or thirst can still trigger survival actions.

Both people must be awake, able to act, and at their respective positions throughout processing.
The terminal must be powered, switched on, and intact; interruptions restart the check-in.
A terminal switched off without damage is automatically switched back on after the recovery delay.
Broken terminals are critical cross-floor maintenance jobs. An unchecked maintenance employee can
take only terminal repairs or jobs restoring the desk's power supply.

Receptionists are generated facility NPCs regardless of their current duty. They never count
towards ordinary employee targets or provide impostor disguises. Resetting a desk reuses an
eligible operator when possible; released operators without a desk leave rather than taking
ordinary activities. Operating reception incurs working exertion. New operators enter through a
designated entrance but do not need to check themselves in. Day and night shifts remain
06:00–18:00 and 18:00–06:00.

At a security shift change, only one replacement is sent per post. The incumbent continues
covering the post and responding to breaches while the replacement checks in and travels
to the post. Handover waits for the replacement to be present and able to act, and normally
waits for the incumbent to finish an active response before they leave.

### Workstations

`work_desk`, `work_panel` and `server_rack` provide one visible standing workstation each. During
their own scheduled work hours, genuine staff prioritize a free, reachable workstation
on their work floor over ordinary activities (including standing still).
A workstation makes its room a workplace, so stations in corridors or entrances count
too: any non-cell room the agent may enter on the same floor as their work rooms
qualifies (`workstationRooms` in `routing.ts`). Clearance, ownership, doors and elevator
routing still apply. Local workstations are preferred; trips to other work rooms persist across
room and floor transitions and reselect if the destination becomes unavailable.
`planNext` decides in this order:

1. Staff escorts, needs, personal lighting and security duties.
2. Caretaker duties, remains disposal and maintenance repairs. Caretaker duties
   and repairs can also preempt interruptible workstation use through `planInterrupt`.
3. **Workstations**, including continuing a multi-room workstation trip.
4. A pending leisure prop trip, then weighted ordinary activities.

A workstation search that finds nothing leaves a pending leisure trip intact. If every
eligible station is busy, inaccessible or unavailable, ordinary planning remains the fallback.

Work uses reserve their slot throughout the approach, face the interaction side on
arrival, and last 30–60 simulation seconds before the next decision. Only actual use
counts as working exertion; the approach uses normal walking exertion. All three types
are electric and require power, an intact prop and, if switchable, an on switch.
They release their slot when a break/lunch/free period begins or equipment stops
operating, even if the worker is stunned or the work task is interrupted.
Drops onto a workstation are rejected for anyone not on workstation duty, and
queued drops recheck duty when the task starts. Workstations are never chosen by
leisure prop trips or impostors. Security staff keep their assigned duties.
Workstation artwork uses the fourth sheet row while actively used, not during the
approach. Supply that row for new workstation sheets; missing state artwork follows
the renderer's existing placeholder behavior. Other standing uses keep their existing
artwork behavior.

#### Rotating between stations

Workers keep returning to the same station session after session until they have
worked there for its timed `stint` (1–3 simulation minutes for desks, panels and
server racks), then look for a different free station. Each worker remembers the
last eight distinct prop instances they actually used, not the stations they only
approached or reserved. The station just completed is excluded until the worker
finds an alternative or steps away. All eligible, reachable alternatives enter a
weighted draw using the simulation random source, not just tied first choices.
In `WORKSTATION_ROTATION` (`propUse.ts`), `recentUse` sets the weight by history
position (most recent first, with unused stations at 1). `otherRoom` multiplies
the weight for a remote station, `extraHop` applies once for each hop beyond the
first, and `otherFloor` further reduces the weight for a station on another floor.
This favors local work without ruling out another workroom, especially when its
stations are less recently used.
The `visitingRole: 'Technician'` setting lets technicians consider server racks
on other floors without granting extra clearance or opening unrelated desks and panels.

If no alternative is available, the worker steps away for a short stretch
(`STEP_AWAY` in `propUse.ts`, 10–25 s), freeing their station for a waiting colleague,
and can return if no other station opens up. Breaks, lunch and the end of the
work day reset `Agent.workStint`, discard planned workstation trips, and release
workstation reservations even while the worker is held by the player. They keep
`Agent.workHistory`. Conversations release the current reservation but retain
the planned workstation destination, which is rechecked for availability,
eligibility and reachability before resuming. Needs and other short interruptions
do not reset the stint or history. The history is cleared when the
employee leaves the facility. A replacement prop is a different station;
moving an existing prop in the editor does not change its identity. Omit `stint`
to keep workers at one station while it remains available.

To add another workstation, use the shared `workstation(activity)` helper in
`PROP_TYPES` (30–60 s sessions, 1–3 min stints, one slot), or spell out the capabilities,
then place it normally in `room.json`; no planner changes or prop-name checks are needed:

```ts
lab_scanner: { asset: 'lab_scanner', electric: true, standingUse: workstation('Running a scan') },
// or, with custom pacing:
standingUse: {
  purpose: 'work',
  activity: 'Operating lab equipment',
  seconds: { min: 30, max: 60 },
  stint: { min: 60, max: 180 },
  positions: [0.5],
}
```

Add more normalized `positions` for independent users, configure `interactionSide`
for differently oriented equipment, and set `electric: true` when power is required.
Placed props retain the editor's interaction-side and mirroring support.

Staff with the `Maintenance` job title (case-insensitive, at any clearance level)
prioritize the nearest reachable empty item dispenser, broken prop, passage door, or door panel in their
current room, even outside work hours and in darkness. They can abandon interruptible
activities, but not conversations, naps, transport, or recovery from a fall/trip.
They walk to the equipment, then spend 12 simulation seconds repairing each component
or 8 simulation seconds refilling a dispenser (see [`repairs.ts`](../../src/lib/sim/facility/repairs.ts)).
A dispenser that is both broken and empty is repaired first, then refilled as a
separate job. Each target is reserved while approached or serviced, including across
both camera views of a passage; cancellation or removal releases the claim.
With no local jobs, workers travel facility-wide (outside cells) for power, reception,
blocked passages, food and drink, and [monitoring data servers](monitoring.md#character-data-outages).
After power and reception, jobs that restore someone's only reachable source of food or
drink (even counting routes through jammed doors) come first, then other critical
repairs, refills, and server repairs. Workers prefer closer floors within each group and route to
whichever side of a passage they can reach. A trip is a work order
(`agent.workOrderClearance`): it clears them for the damaged room's floor and the damaged
door's own clearance, and stays in effect until they are back on a floor their own
access level allows, which they head to once no reachable work orders remain. Like a guard's
recapture `containmentClearance`, it is part of `agent.dutyClearance`, which routing and
door authorization honour. Only fruitless searches are throttled
(`REPAIR_DISPATCH_SECONDS`, 5 s), so cosmetic damage elsewhere never triggers a trip.
Work stops if the target is removed, no longer needs the job, or moves out of reach.
Repairs and refills preserve power settings and exported starting state.
Impostors do not take maintenance jobs.

## Crowd Movement

Staff, security and creatures make room for each other on walkable floor. They
try to step around someone on their right, then their left. At a choke point
they squeeze through slowly instead of blocking each other indefinitely. Larger
bodies take up more room and lose less speed against smaller ones. Crowds can
slow the approach to a door or lift, but don't interfere with boarding or the
crossing itself. Ghosts, seated actors, and actors being carried or escorted
aren't independent obstacles.

A hard sprinting impact can trip the runner or the person they bump into.
Clumsy or unsteady staff are easier to trip; exhausted staff walking at normal
pace don't trigger sprint impacts. The usual trip animation, camera log and
nearby-prop breakage apply. After getting up, staff resume their previous task.

[`crowd.ts`](../../src/lib/sim/actors/crowd.ts) handles these local contacts and
tuning. It spends the actor's movement budget before the task consumes a
waypoint; it doesn't reroute the nav map, teleport adjacent actors or advance a
door state. Trips are committed after actors move, once the affected staff
member's current room and state can be checked.

## Status Effects

Agents, creatures, props and items each have a `statuses` collection from
[`statusEffects.ts`](../../src/lib/sim/actors/statusEffects.ts). Physical passage doors use
`statuses` for the door and `panelStatuses` for its independently repairable panel.
`broken` applies only to breakable props, doors and panels.
The existing `broken`/`panelBroken` properties and break/repair methods read and
change that same collection, not a second damage flag. Applying it through the
status API also triggers the usual break particles and door/panel state transitions.
Power is still separate; repairing damage never changes a prop's power setting.
Starting damage from `room.json` does not emit runtime break particles.
Status definitions can also supply `tripChancePerSecond` and `avoidsRoom`.
Walking adds active trip modifiers to the clumsy trait's base risk, and ordinary
planning uses `avoidsRoom` for room/elevator/departure preferences. The environmental
`darkness` debuff uses both; its icon appears in name tags and the vitals HUD.

```ts
prop.statuses.apply('broken'); // Same damage state as prop.break().
prop.statuses.has('broken');
prop.statuses.remove('broken'); // Same repair state as prop.repair().
const effects = prop.statuses.active; // Read-only snapshots: id, label, polarity, remaining, duration.
```

Add a definition to `STATUS_EFFECTS` in [`statusDefinitions.ts`](../../src/lib/sim/actors/statusDefinitions.ts) to introduce an effect. Each definition has a
`label`, `targets` (`agent`, `creature`, `prop`, `item`, `door`, or `panel`), and a
`polarity`: `positive`, `negative` or `neutral`, i.e. whether the effect helps, harms
or merely describes its target. `STATUS_POLARITIES` gives each polarity a label and
colour; the [vitals HUD](monitoring.md#selected-actor-vitals-hud) draws a +, − or ring sign in that
colour. Most built-in effects are `negative`, while `napping` is `neutral`. A definition can also provide:

- `duration`: positive, finite simulation seconds; omit for permanent effects.
- `permanent`: prevents automatic expiry and duration overrides, but allows explicit
  removal and clearing. The vitals HUD shows these as **Permanent** effects.
- `replaces`: effect ids that applying this one removes, for stages
  that supersede earlier ones: `absorbing` replaces `acid`, remains forms replace both,
  and `dead`/`acid` clear `napping`.
- `interactions`: rules with `with` (an already-active status ID), optional positive
  `durationMultiplier`, and optional `onApply(target)` callback. Matching is captured
  before replacements; multipliers compose in definition order and affect duration
  overrides too. Callbacks run after application, including timed refreshes, but not
  rejected applications or permanent no-ops. Rules only affect incoming effects,
  never retroactively change existing ones, and cannot multiply an untimed effect.
- `remains: { look }`: makes it a [remains status](#remains-statuses); whoever has it
  becomes that pile.
- `satisfaction: { onset, perMinute }`: changes [satisfaction](#satisfaction) once when the
  effect starts and steadily while it lasts.
- `breakChanceMultiplier` and `workSpeedMultiplier`: scale breakage from use and the pace of
  repairs, refills and creature care. Multiple effects multiply.
- `blocksActions`: pauses an agent's or creature's current task, movement, and autonomous
  reactions. Blocking alone does not replace a plan, but the world ends hidden prop
  occupancy for a blocked actor and the agent runner still checks task reservations.
  Multiple blockers use the longest remaining duration; only the unblocked portion of
  an expiry frame advances the task.
- `wakeable`: marks an effect that can be cleared by waking or redirecting the actor
  (camera ping, drag-and-drop, or assigning a new plan via `setPlan`). Wakeable
  action-blockers pause autonomous activity without incapacitating the actor against
  dragging or player-initiated conversations.
- `activity: { label, priority }`: overrides the actor's reported activity while active;
  higher priority wins when multiple effects set one (`Dead` > `Shocked` > `Napping`).
- `canApply(target)`: optional eligibility rule beyond the target kind.
- `onApply(target)`: runs once when first added.
- `onUpdate(target, world, dt)`: optional gameplay behavior each simulation update.
- `onRemove(target, reason)`: cleanup on explicit removal (`removed`) or expiry
  (`expired`). Use it to undo any persistent changes made by `onApply`.

The target contains `kind` and `entity`; narrow by `kind` before accessing
entity-specific fields. Definitions need no sprite or other art. Fire and bleeding
gameplay are not enabled yet.

For an overhead character popup, add `popup: { icon?, color, background? }` to the
definition. Use an asset URL for `icon` (for example,
`new URL('../../../sim_assets/icons/shocked.svg', import.meta.url).href`); without one
the popup is a plain box with a dot in `color`, until artwork exists.
`color` sets the border color; optional `background` overrides the usual dark
popup box. The SVG controls its own artwork colors. Popups sit above speech and
name tags, participate in the same overlap avoidance, and remain visible in
hover-only name-tag mode. Multiple effects appear side by side; effects without
`popup` have no overhead UI. Popups follow the active status, including duration
overrides, refreshes, pause, explicit removal and expiry. `hidesPopups` lists effects
that stay hidden while this one is active, both as popups and as vitals HUD rows
(`shownStatuses` applies it); `absorbing` and the remains statuses use it to replace **Dead**.

Use `entity.statuses.apply(id, seconds)` to override a definition's duration.
Only one instance of an effect can exist per target: reapplying a timed effect
resets its remaining duration without stacking or rerunning `onApply`. Reapplying
an already-permanent effect is a no-op. `apply` returns false for an ineligible
target or an already-permanent effect, and true for additions or timed refreshes.
Unknown effect IDs and invalid durations/timesteps throw explanatory errors.
`get(id)` returns a snapshot or `undefined`; a snapshot's `duration` is the length of
the current timed instance (including overrides and refreshes), or `null` when permanent.
`has(id)` checks presence;
`remove(id)` returns whether it removed anything; `clear()` removes all effects,
including permanent ones. Removal does not automatically undo an effect's gameplay
consequences; restoration belongs in its `onRemove` hook.

HP reaching zero or below immediately applies the permanent `dead` effect to
staff, security agents, and creatures. HP stays at zero; later healing cannot
revive them. The `dead` status can be explicitly removed, including through DEBUG
**Remove status**, which restores full HP. Dead actors
remain visible with a permanent **Dead** popup using
`dead.svg` (a white skull fitted to the icon area, with a red border and dark-red
background), and a frozen idle frame until death sprites are added. They cannot
move, run tasks, react, escape, or be captured. Agent task/conversation resources
are released on the next update (including held agents and elevator riders);
escorts release dead creatures immediately. Death is not a facility departure.
Swallowed prey take their own effects (`acid`, then `absorbing`, then a remains status); see
[The Vore System](#the-vore-system). Applying `dead` (for example from the debug panel)
kills just as running out of HP does.

`World.update` ticks statuses once per simulation frame, before movement and task
planning, including creatures, held agents, off-camera elevator riders, and loose, carried,
stored or remains-held items. Linked doors are deduplicated across camera views. Effects use
simulation time, so pause and speed controls apply automatically. A final update
is capped to the remaining lifetime before expiry; hooks may safely remove or
refresh effects. Effects added inside a collection's update hook first tick on
that collection's next update. Removed agents and consumed items stop ticking.
Runtime effects are not saved to placement exports or `room.json`; existing
`on` and `broken` starting-state/editor formats are unchanged.

### Napping

`napping` is a neutral, wakeable, agent-only status effect (`NAP_SECONDS = 20` by
default in [`statusDefinitions.ts`](../../src/lib/sim/actors/statusDefinitions.ts), or 25–50 seconds
when dozing off during seated `rest` in [`tasks.ts`](../../src/lib/sim/actors/tasks.ts)).
It sets `blocksActions: true`, `wakeable: true`, and `activity: { label: 'Napping', priority: 20 }`,
and displays a blue-bordered `zZ` popup using
[`napping.svg`](../../src/sim_assets/icons/napping.svg) in name tags and the vitals HUD.
While active, agents pause movement, tasks, repairs, hunting, disposal, earthquake tripping,
and autonomous chats or reactions, while preserving their sitting pose if seated. Unlike
incapacitating effects (`dead`, `shocked`), napping agents remain draggable and can be woken
by a camera click (`rude-awakening`), by dragging them or dropping a coworker onto them,
or by any event that replaces their plan (such as a broken seat, creature attack, escort,
or being swallowed). `dead` and `acid` also clear `napping` directly.

### Electrical Shock

`shocked` is an agent-only effect lasting two simulation seconds (`SHOCK_SECONDS`
in [`statusDefinitions.ts`](../../src/lib/sim/actors/statusDefinitions.ts)). It pauses movement,
planning, task progress and item actions, and makes the agent unavailable for
dragging or new conversations. The personnel file shows **Shocked**, and existing
idle artwork, shaking and a yellow-bordered popup using
[`shocked.svg`](../../src/sim_assets/icons/shocked.svg) provide feedback. Its border
and optional background are configured in the effect's `popup` definition.
The popup does not overwrite speech bubbles, and coexists with `napping`.
The same task resumes afterward, including a maintenance repair and its claim.
Dry shocks do not damage HP. While `wet` is active, an incoming shock lasts three
times as long (six seconds by default) and immediately removes 40% of maximum HP,
potentially killing the actor through the normal death system. This rule lives in
`shocked.interactions`; it also applies to scripted shocks and timed refreshes.
Shock does not spread to other agents/items.

[`electrical.ts`](../../src/lib/sim/props/electrical.ts) controls exposure:

- Walking within 10 room pixels of a broken electrical prop's `impactBounds`
  gives a 20% shock chance **once per approach**, not per frame. Leaving the radius
  and approaching again permits a fresh roll. Swept movement checks also catch
  long frames whose start and end points are both outside the radius.
- Actually inspecting, using or starting to repair one gives a 50% chance,
  once per interaction attempt. Drag/drop previews and paused updates never roll.
  Broken electrical props remain inspectable through drag/drop with a
  **shock risk** warning; broken non-electrical props remain unavailable.
- A successful shock gives four seconds of grace after its actual
  stun, and exposure cannot refresh a shock that is still active.
- Only broken props explicitly marked `electric` qualify, even when switched off,
  matching their existing spark behavior. Removed, distant and other-room props
  cannot shock an interacting agent. Held, off-camera, fading and elevator-inside
  agents do not receive environmental shocks. Standing still nearby is not an
  approach. Passage panels retain their existing spark/repair behavior; shock
  exposure currently applies to placed props only.

The reach, chances and grace duration are exported constants in
[`electrical.ts`](../../src/lib/sim/props/electrical.ts). Use
`agent.statuses.apply('shocked')` for scripted shocks; normal electrical exposure
also logs a warning and applies the recovery grace.

### Wet

`wet` applies to agents and creatures, uses
[`wet.svg`](../../src/sim_assets/icons/wet.svg), and lasts six simulation seconds
(`WET_SECONDS`). Sink use refreshes it until washing ends. It does not block actions.
Applying it after a shock has started does not extend that shock or deal damage;
the interaction is evaluated when `shocked` is applied.

### Scared

`scared` is an agent-only effect lasting ten simulation seconds (`SCARED_SECONDS`).
It shows a white-bordered popup with
[`scared.svg`](../../src/sim_assets/icons/scared.svg) (white artwork) and a brief
shake. Unlike shock, it doesn't block actions: frightened staff are busy running
away. Staff get it when they see a loose creature, are startled while watching
one, or get snapped at while trying to pet one (see the creature section above).
Use `agent.statuses.apply('scared')` for scripted scares.

### Exhausted

`exhausted` applies to agents and creatures whose stamina hits zero while running, and
lasts five simulation seconds (`EXHAUSTED_SECONDS`). While it is active, `spendStamina`
refuses, so they can't run or dash; stamina keeps regenerating meanwhile. It shows a
green popup with [`exhausted.svg`](../../src/sim_assets/icons/exhausted.svg) and doesn't
block actions. Use `statuses.apply('exhausted')` to tire someone out from a script.

## The Vore System

Predators swallow other characters whole. [`vore.ts`](../../src/lib/sim/vore/vore.ts) holds the
profile rules and tuning, [`voreTypes.ts`](../../src/lib/sim/vore/voreTypes.ts) the ways of
swallowing, [`voreEligibility.ts`](../../src/lib/sim/vore/voreEligibility.ts) who may swallow whom,
[`voreState.ts`](../../src/lib/sim/vore/voreState.ts) what prey do inside, and
[`voreSystem.ts`](../../src/lib/sim/vore/voreSystem.ts) runs everything that follows through one
`VoreSystem` per world, `world.vore`. It is driven by the `vorePreference` of personnel
and entities, so staff, security guards, and creatures all take part. Each agent and
creature owns a `VoreState` (`actor.vore`), shared by composition like `LiveStats`.

### Roles and sizes

`parseVoreRole` maps `vorePreference` onto a role: `Predator` (or `Pred`), `Prey`,
`Switch` (also anyone listing both Predator and Prey), or `none`. `None` or `Non-Vore`
anywhere in the list wins, so `[Predator, Non-Vore]` is `none`, as is a missing or
unrecognised value. Characters with no role never swallow and normally cannot be
swallowed; Reef's trespass response is an exception.
Generated staff (`generateNpc`), including unlinked security guards, are prey.

Sizes come from the profile's `height`, parsed like the sprite scale; an unknown height
counts as the base sprite (1.9 m). A height written as "Varies" or "Variable" marks a
shapeshifter. `huntRate(swallower, target)` returns the chance per second that one goes
after the other, or 0 when the rules forbid it:

- The target must be on the prey side of the encounter: a Prey, or a Switch acting as prey.
- **Predators** must be taller than their target (`VORE_TUNING.predatorSizeRatio`, where 1
  means merely taller) unless their profile is `anySize`. Slimes (species containing
  "slime", such as M-031) and varied-height shapeshifters are by default, so they swallow
  smaller and same-size prey too. The chance is 2% per second (`huntRate.predator`).
- **Prey** swallow only someone at least three times shorter (`preyOversizeRatio`; a 30 ft
  creature can take a 5 ft agent), at 0.3% per second (`huntRate.prey`).
- **Switches** choose a side per target. At 35% HP or less (`switchWeakHp`) they are prey.
  Otherwise they take the opposite side to a Predator or Prey. Between two switches, the
  one ahead by at least 20 points of HP share (`switchHpEdge`) is the predator and the
  other the prey; a closer match means neither. As predators they follow the same size
  rule at 1% per second (`huntRate.switch`).

A predator holds `capacity` prey at once: one by default, two from 3 m tall, and three
from 6 m or with `anySize`. These defaults and the species patterns granting `anySize`
live in `VORE_PROFILE_RULES`; add a capacity band or species match there.

Staff and security guards are teammates. Outside Reef's exception below, one can
swallow another only when their profiles are explicitly Predator and Prey, the
predator is at least three times as tall (`staffSizeRatio`), and there are no
other agents or guards in the room.
Creatures do not count as witnesses. The size rule also applies to slimes and
varied-height staff, and it is rechecked while stalking and at the swallow.
These restrictions do not change encounters involving creatures.
`VORE_STAFF_RULES` configures the allowed predator/prey roles and whether privacy is
required; the underlying encounter rules and `staffSizeRatio` still apply.

Reef has a separate exception for trespassers above their clearance: he may
swallow them regardless of their vore role or other staff in the room, but only
if they are no taller than him. His decision between that and an escort is
described in the [security section](monitoring.md#live-monitoring-simulation).
This is configured as `SIM_OVERRIDES.reef.trespassResponse` (`swallowChance: 0.1`,
`sizeRatio: 1`), not a character-ID branch in the AI. The same policy can be assigned
to other staff; a zero chance makes them always escort. Disguises never inherit it.

### Satisfaction

Agents and creatures share a `satisfaction` pool. It starts full, and
[`satisfaction.ts`](../../src/lib/sim/actors/satisfaction.ts) owns its rules. All
changes are fractions of the actor's own capacity.

| Mood | When | Creatures | Staff |
| --- | --- | --- | --- |
| Satisfied | 70% or more | Rarely try to get away or attack | Normal |
| Content | In between | Base chances | Normal |
| **Unhappy** | From 30% down, until back at 45% | Try to get away far more often | Careless, slower and avoid desk work |

`unhappy` is an ordinary [status effect](#status-effects) that follows the pool. The gap
between `unhappyAt` and `recoverAt` stops it flickering. Applying or removing the status
directly (for example from the debug panel) moves the pool to match. The activity feed
reports each change once.

**Creatures and escapes.** Mood scales `ESCAPE_CHANCE` (an opening cell door) and
`RESIST_CHANCE` (breaking free from an escort) through `ESCAPE_URGE`:

| Chance per door opening | Satisfied | Content | Unhappy |
| --- | --- | --- | --- |
| Class M | 4% | 40% | 72% |
| Class C / unknown | 0.3% | 6% | 22% |
| Class S | 0.06% | 3% | 9% |

The multiplier applies to the hazard, `1 - (1 - p) ^ multiplier`, so odds never pass 100%
and scripted chances of 0 or 1 stay exact. Containment failures still force every resident
out. Mood does not change hunting or how a loose creature roams.

**Creatures and attacks.** `ATTACK_URGE` scales `ATTACK_CHANCE` the same way. Only being
satisfied matters: unhappy creatures want out, but are no more violent than content ones.

| Chance per second with a target in the room | Satisfied | Content or unhappy |
| --- | --- | --- |
| Class M | 1.2% | 8% |
| Class C / unknown | 0.25% | 2.5% |
| Class S | 0.03% | 0.5% |

Creatures lose 3% per minute, or 1.8% while hunger and thirst are both at 60% or more.
Finished [care visits](#creature-care) restore 20–25%, and meals and drinks 5–8%, so food
alone only slows the decline.

**Unhappy staff:**

- Break what they use four times as often (`breakChanceMultiplier`), including doors they
  open and props they trip into.
- Work at 60% pace (`workSpeedMultiplier`) on repairs, refills and creature care.
- Alternate two minutes of skipping workstations with one minute of work (`MORALE_BREAK`).
  A morale break follows the ordinary break routine and favours cheering activities.
  Security, repairs and creature care are never skipped.

| Staff source | Change |
| --- | --- |
| Chatting to the end | +10%, scaled 0.6–1.3× by sociability |
| Eating lunch / drinking a can | +10% / +8% |
| Napping | +25% per minute |
| Bath / resting on a seat off duty / toilet | +15% / +4% / +2% |
| Recapturing a creature, getting a room | +15% |
| Petting a loose creature (both sides) | +12% |
| Repair or breaker reset / creature care / refill | +10% / +6% / +5% |
| Finishing a workstation session | +2% |
| Working / running / walking / idle | −4.5% / −3% / −1.5% / −1% per minute |
| On guard duty (replaces the row above) | −1% per minute |
| Hungry, thirsty or in darkness, each | −3% per minute |
| Starving or dehydrated, each | −10% per minute |
| Attacked / scared or shocked / tripping | −20% / −10% / −3% |
| Being digested | −60% per minute |

Only completed activities count. Satisfaction adds no random rolls, so it does not shift
seeded runs by itself.

**Adding a source.** Put a `satisfaction` value with the thing that causes it: an item
action, a prop's `standingUse`, `occupancy` or `creatureProvision`, a care visit, or a
status effect (`satisfaction: { onset, perMinute }`). For anything else, add an entry to
`SATISFACTION_EVENTS` and call `recordSatisfaction(actor, event)`. Future recreational
props for creatures can grant it the same way once creatures have a plan for using them.

### Hunger and thirst

[`needs.ts`](../../src/lib/sim/actors/needs.ts) owns reusable metabolism and replenishment;
[`needsPlanning.ts`](../../src/lib/sim/actors/needsPlanning.ts) owns staff survival decisions.
The world ticks staff and creatures even while held, swallowed, asleep or in transit.
Dead actors, removed staff, and escaped or fully consumed creatures do not metabolize.
When a creature is away in disguise, its staff impostor instance metabolizes instead.

`NEEDS` declares depletion times, urgency thresholds, activity multipliers, debuff
IDs and damage rates. Full idle hunger lasts roughly 30 simulation minutes and
hydration 20 minutes. Each actor samples independent 0.85–1.15 metabolism multipliers
once; work, walking and especially running accelerate drain without frame-rate-dependent
random rolls. Profile capacities remain capacities: drain/restoration scale with max.

At 30% or less, **Hungry** or **Thirsty** appears in the status list instead of a
need bar. At zero, **Starving** or **Dehydrated** replaces the corresponding status,
reducing speed to 75%/70% respectively
(multiplicative when both apply). Empty hunger costs 0.1% maximum HP per second;
empty thirst costs 0.2%. Damage counts only the empty portion of a frame.
Replenishment immediately updates the status: a partial refill can end depletion
without ending urgency. Zero HP follows ordinary death.

These statuses prompt staff to prioritize carried/stored provisions, reachable loose food/drinks,
then accessible dispensers, routing through doors/elevators to the actual source's floor
area. Powered dispensers can be switched on; broken/unpowered or unreachable sources
do not count. Ordinary work and voluntary plans can be interrupted; survival plans
are not repeatedly restarted. Transit, active escorts, danger responses and
uninterruptible actions retain their existing safety semantics. Low needs wake nappers.
Lunch fully restores both pools; cans restore a random 45–65% of hydration capacity.
Ordinary hunting does not compete with low-need plans. Once out provisioning, staff
also refill any other need at or below `topUpBelow` (60%) before returning, so a guard
who went for a drink eats too instead of making a second trip.

#### Creature care

The heavy cell template places a `creature_feeder` and a `creature_drinker` in every
cell. Below the shared hunger/thirst thresholds, a creature tries its lowest need
first and chooses a reachable, stocked, operating station **in its current room**.
It does not use staff food or leave a cell to seek supplies. A meal takes 5 seconds
and a drink 3; each successful serving restores the corresponding pool to full.
Approach and interruption do not spend stock. When two creatures finish against the
last serving, only the first receives it. Escape, pursuit, escort and displacement
can interrupt use; existing attacks and hunts remain possible.

Genuine staff with the exact position `Caretaker` (trimmed, case-insensitive) make
care their main job whenever they are on site. They refill creature stations at or
below 25% stock before visiting residents; both stations hold six servings. They
use their own cards and floor clearance, route to the actual standing point, and
recheck jobs after each door or lift hop. Claims prevent coworkers doubling up on
the current approach or task. Ordinary workstation and leisure plans give way to
care; personal provisions, security, and protected transit still take precedence.
`Caretaker Assistant` and impostors do not inherit caretaker duties or protection.

When no reachable station needs a refill, caretakers visit calm, contained
creatures. Visits alternate between socializing (5 seconds) and brushing (8 seconds)
with a three-minute pause per resident after completion. The caretaker must stay
near the creature with a clear floor line; an interrupted visit does not advance
the rotation. Each finished visit raises the creature's [satisfaction](#satisfaction).
[Unhappy](#satisfaction) residents are visited first and are due again after one minute.

Training affects autonomous creature hunt selection, not swallow eligibility.
Relative to otherwise eligible staff, a caretaker gets 2% of ordinary hunt weight
against Class M, 0.4% against Class C/default, and 0.1% against Class S. Their
training does not prevent physical attacks, grant door access, or protect against
staff predators.

**Tuning:** Set the need, restored fraction, serving duration, capacity, and
interaction side in [`propTypes.ts`](../../src/lib/sim/props/propTypes.ts). Set
the job title, refill threshold, visit rotation and satisfaction, and per-class protection
in [`creatureCareTuning.ts`](../../src/lib/sim/actors/creatureCareTuning.ts).
New caretakers need only that job title and appropriate access in their profiles;
new stations need the provision capability and a reachable standing point, not a
new planner rule.

#### Staff survival emergencies

A depleted need makes staff desperate: their routes may then pass through *jammed*
passages (an intact door whose panel is broken or unpowered) that their own cards would
open. They walk up and pry the door fully open over `PRY_SECONDS` (6 s); it stays stuck
open for everyone until repaired or re-powered. Broken door leaves and clearance are never
bypassed. With no route at all, depleted staff pry any reachable jammed non-cell door in
their room, which can open new routes or a way out of the facility.

With zero hunger and no reachable food (including personal inventory and routes
through jammed doors), staff may
desperately stalk the nearest reachable eligible actor. This explicit `'starvation'`
hunt reason bypasses ordinary role/privacy restrictions, not size, capacity, enabled
swallowing types, cooldown, post-spit safety, exposure or reachability.
Staff targets still require `staffSizeRatio`; creature targets use `predatorSizeRatio`.
Existing any-size species retain their size exemption. Disguises use their entity
profile's size/capability, not the copied staff profile.
Pursuit rechecks food availability and eligibility, so discovering food cancels the hunt.
Someone already carrying prey waits for digestion rather than hunting another meal.
Swallowing alone grants no nourishment: absorption progressively restores hunger,
with a full prey worth `VORE_TUNING.hungerFraction` of the predator's capacity (default 1),
alongside the existing health restoration.

### Hunting and swallowing

`VoreSystem.eligible(predator, prey)` is the single check (the rules live in
`voreEligibility.ts`): the rules above, both standing
on the floor of the same room, the predator alive with room left, and the prey alive, not
inside or holding someone, not spat out in the last 45 s (`safeAfterSpit`), and not a
disguised shapeshifter or a ghost (anyone who phases through objects). Agents who are
leaving, held, escorted, riding, passing through a door, or falling are never eligible.

Each update, every character that is free (agents not on guard duty, napping, chatting, or
in an uninterruptible task; creatures not fleeing, attacking, escaping or escorted) and off
cooldown adds up the chances against everyone eligible in its room and rolls once. Reef's
trespass responses use their separate 10% choice rather than this ordinary hunt roll. On a
hit it picks a target by weight, checks there is a route, logs "is stalking", and goes
after it: agents run the `stalk` task ([`voreTasks.ts`](../../src/lib/sim/vore/voreTasks.ts)),
creatures a `swallow` plan. Both chase faster than walking speed, re-route as the target
moves, and give up after `huntTimeout` (12 s) or once the target is no longer eligible.
Within `reach` (14 room pixels) they call `world.vore.swallow(predator, prey, type)`, which
scripts can call directly too; it returns false, changing nothing, when the rules don't
allow it. The swallower then waits `cooldown` (30–60 s) before hunting again.

### Ways of swallowing

Each swallow uses one of four ways, picked by weight from the predator's profile.
`VORE_TYPES` (in [`voreTypes.ts`](../../src/lib/sim/vore/voreTypes.ts)) is the table to extend with each way's own quirks:

| Type | Label | Weight | Remains status (chance) | Disposal activity |
| --- | --- | --- | --- | --- |
| `oral` | Oral vore | 6 | `bones` (50%), `scat` (50%) | Defecating (12 s) |
| `cock` | Cock vore | 1 | `cum` (95%), `urine` (5%) | Jerking Off (20 s) or Urinating (12 s) |
| `anal` | Anal vore | 1 | `bones` (50%), `scat` (50%) | Defecating (12 s) |
| `breast` | Breast vore | 1 | `milk` (100%) | Milking themselves (12 s) |

Each type also has `digestion`, `escape` and `absorption` multipliers (all 1 for now) on
the acid damage, spit-out odds and absorption time. Each `outcomes` entry specifies its
relative `weight` (5 and 95 mean 5% and 95%), the `remains` status the prey ends up as,
and its `disposal` activity and duration. The remains status supplies the pile's artwork
and name (see [Remains statuses](#remains-statuses)). A disposal can add `release: { set, seconds, every, from?, height? }`
to shoot a `PARTICLE_SETS` set out in spurts every `every` seconds during the
activity's last `seconds`. `from` is `'front'` (default) or `'back'`, and `height` is
the share of sprite height above the feet (default 0.4). Facing left or right aims the
particles toward that side, using the set's `forwardSpeed`. Every outcome releases
for its final 3 s: `cum` and `pee` spurt forward, `milk` drips in a near-constant
stream from chest height, and `scat` and `bones` drop a few `poo` or `bone` particles
from the backside.
A disposal's optional `toss: { speed, up, bounce }` then throws the finished pile from
the same release point instead of placing it at the predator's feet: `speed` sideways
toward the release side, `up` upward (room pixels per second), keeping `bounce` of its
fall speed on each landing. It falls under `GRAVITY`, only slides over walkable floor,
and lands on the predator's floor line. While airborne `Remains.flight` holds its lift
above the floor and its draw depth. Cum and urine are tossed forward, milk drips with
little push, and scat and bones drop out backward, bones bouncing the most. At least one outcome must have positive weight.
`SIM_OVERRIDES[id].vore.types` replaces
the weights for one character; types left out of it are never used.
An empty or all-zero weight map disables swallowing; directly requesting a random
type from it throws instead of silently choosing oral. Profile construction rejects
unknown type IDs, negative/non-finite weights and invalid capacities. `VoreType`
derives from the table, so a new entry does not require a separate type
union edit.

### Inside, digesting and remains

1. **Swallowed.** The prey leaves the floor: swallowed agents drop out of `world.agents`,
   their plan and speech bubble end, and a guard escorting a creature lets it go. The
   sprite is no longer drawn, and the prey copies its predator's room, position, facing
   and doorway fade every frame, so they travel together through doors and elevators. The
   `acid` status (a green popup box until it has artwork) drains `acidDps` (2 HP/s) times
   the type's `digestion`.
2. **Struggling.** Prey inside plan from `INSIDE_ACTIONS`, shown as their activity. For
   now there is only *Struggle*: a 3–6 second go with a 4% chance (`escapeChance`) of
   making the predator spit the prey out. Spat-out prey land beside the predator, lose the
   acid, get `scared`, stay dazed for three seconds, and can't be swallowed again for 45 s.
   If all inside actions are disabled, prey wait without attempting an escape.
3. **Digested.** When HP runs out the prey is dead as usual. The weighted outcome is
   selected once here and kept through absorption and disposal, and the acid is replaced
   by the `absorbing` status (**Being absorbed**: blocks actions, replaces the **Dead**
   popup), applied for the absorption's length.
4. **Absorbed.** The `absorbing` status is the stage's clock: as it runs down over
   `absorbSeconds` (45 s, divided by the type's `absorption`) the predator heals by the prey's
   max HP times `healFraction`, up to its own max, and gains `hungerFraction` of its
   hunger capacity progressively. When it runs out the prey takes the
   outcome's remains status (for example `bones`), the `ABSORPTION_HOOKS` run once, and the
   prey becomes **remains**: an agent is `removed` (with everything it carried or stored
   taken from it) and a creature `consumed`, but the profile (`character`: id, name,
   traits) lives on in a `Remains` ([`remains.ts`](../../src/lib/sim/vore/remains.ts)) held by the
   predator, along with the original agent or creature (`actor`). The id joins `world.vore.consumed`, so the character doesn't arrive again while
   in this form and containment failures stop counting it.
5. **Disposed.** After 20–45 s (`disposalDelay`), the predator prioritizes a disposal
   activity. The selected outcome's `disposal` specifies its activity label and duration;
   completing it either flushes the pile or drops it at the predator's feet
   (`room.remains`). The prey's items are scattered nearby (`room.items`).

Staff and creatures first seek an accessible, unoccupied prop with
`occupancy.flushRemains`, even when other people are in its room. They enter it for
the outcome's disposal duration. The pile is flushed away with no visible remains
or release particles; its belongings still land beside the entrance. Flushed prey
stay consumed and cannot be restored by removing the former remains status.
If no such prop is free and reachable, they seek an empty restroom, then an empty
reachable room, and finally a reachable corner of their current room if no privacy is
available. Living staff and creatures outside props count as witnesses. Mark a room
as a restroom with `"restroom": true` in its `room.json`; room templates pass this setting
to their instances. [`remainsDisposal.ts`](../../src/lib/sim/vore/remainsDisposal.ts) owns the shared
destination and interruption rules. Staff follow clearance-aware door and elevator
routes; creatures can only use linked doors open far enough to squeeze through
(`CREATURE_TUNING.squeezeOpening`) and do not enter cells for this purpose. Both
reconsider the destination after reaching the next room.

Disposal waits until the predator is free and calm, rather than interrupting a hunt,
escape, fear, escort, or other urgent behavior. Staff and creatures can be interrupted,
including by a witness entering a private room; an interrupted activity starts over.
Security calls and escorts take precedence over a guard's disposal plans. During the
stationary activity outside a prop, both staff and creatures show a heart and gently
shake; the effect stops when the activity ends or is interrupted. Door and elevator crossings that
cannot be interrupted finish before the guard takes a new call.

A predator that dies or leaves the facility (or a creature that escapes) lets go instead:
living prey are spat out, digested prey finish absorbing at once, and remains drop where
it was. Each step is logged.

### Remains statuses

The stages are statuses (`acid` → `absorbing` → a remains form), and the statuses lead.
A remains form is a permanent, negative `STATUS_EFFECTS` entry with a
`remains: { look }` field: `bones`, `scat`, `urine` (artwork `pee`), `cum` and `milk`,
made with the `remainsForm(...)` helper in
[`statusDefinitions.ts`](../../src/lib/sim/actors/statusDefinitions.ts). Applying one kills the target (it
applies `dead`), replaces `acid`/`absorbing`, and on the next update `VoreSystem` makes the
target *be* that pile:

- **Swallowed prey** finish at once inside their predator, which then disposes of the
  pile as usual. `outcomeFor(type, form)` gives the disposal: the swallowing type's own
  outcome for that form, else any type's, else `FALLBACK_DISPOSAL`.
- **Anyone on a floor** collapses where they stand: the pile lands in their room with
  their belongings beside it, they let out anything they had swallowed first, and a guard's
  post is re-staffed. Agents riding an elevator turn when they arrive.

Either way they are retired exactly like absorbed prey (removed or consumed) and keep
the remains status, which the file, name tag and vitals HUD show. Removing the form
status removes the pile and restores the original actor at the pile or its carrier,
unless the pile was flushed away.
Items still held in the pile return to the actor's inventory; items already scattered
stay on the floor. The `dead` status is independent and must also be removed to
restore full HP and allow the actor to act; either status can be removed first.
Applying `absorbing` to living prey digests them on the spot; removing it mid-absorption
completes the absorption (the predator gets the rest of the healing). Shapeshifters in
disguise can't be turned, and nobody becomes two piles. To add a form, add a
`remainsForm(...)` entry and its artwork, then reference it from a `VORE_TYPES` outcome
(or just apply it).

Remains artwork is `src/sim_assets/remains/<look>.png`, one file per remains status `look`;
the same image is that status's popup icon. The weighted outcome is chosen when digestion finishes.
Images can be any size; they are drawn with their bottom centre on the
pile's floor point and depth-sorted like items. Piles grow with the prey: artwork is
authored for an average-height character (sprite scale 0.85) and `Remains.scale`
resizes it by the prey's `character.scale` relative to that (0.59×–1.41×). The current files are 24×16 placeholders,
and a missing file falls back to a stand-in made from the missing texture.
Piles on the floor are clickable (`Renderer.remainsAt`, pixel-accurate like characters, with
the same white hover outline):
clicking one selects `remains.actor`, pulling up the same file as clicking them alive did
(without `world.interact`, so nothing is woken or revealed).

Swallowed prey stay in the interface: their name tag rides on the predator, with their
status popups; following them follows the predator's camera; and their file shows
**Inside** (who, and which way) while a predator's file lists **Holding**. Once absorbed,
agents and creatures both show the actual remains appearance as their status (for example,
**Bones**, **Scat**, **Cum**, **Urine**, or **Milk**), whether held or dropped. Following continues
through absorption and disposal, tracking whoever holds their remains or the room
whose `remains` list contains their pile.

### Working with vore in code

- Swallowed agents are not in `world.agents` or any room's list, but `world.everyone()`
  includes them. `world.swallowedIn(room)` returns the prey inside the predators on that
  camera, and `world.vore.active` lists every ingestion. `exposed` (agents and creatures)
  and `Creature.contained`/`onCamera` are false for swallowed prey, so the usual "can be
  targeted" checks already skip them.
- `World` owns the on-camera agent list. Transitions use `addToCamera` and
  `removeFromCamera`; neither method runs facility-departure hooks.
- The world runs `vore.update(dt)` after statuses, needs and hidden prop validation,
  before transport and actor turns. It calls `vore.sync()` after movement and room effects.
  Neither belongs in `Agent.update`; see the [world update order](../DEVELOPMENT.md#world-update-order).
- Creature attacks and staff reactions use the shared `exposed` checks, so swallowed
  targets cannot still be attacked or react from inside. Direct agent updates also
  stop while swallowed or removed. Creatures honor action-blocking status effects,
  including only moving for the unblocked portion of a frame when an effect expires.
  Item statuses continue ticking once per frame when items move from a swallowed
  agent's inventory into carried remains and later onto the floor.
- To customize: `VORE_TYPES` (in `voreTypes.ts`: label, weight, weighted `outcomes`, per-type multipliers;
  a new remains form also needs a `remainsForm(...)` entry in `STATUS_EFFECTS`),
  `VORE_TUNING` (lifecycle timing, chase speed/re-routing, spit-out offsets/recovery
  and item scattering; exported and mutable for tests and difficulty
  settings), `INSIDE_ACTIONS` (in `voreState.ts`; add `{ id, label, weight, duration, escapeChance? }` for more
  things prey can do), `ABSORPTION_HOOKS` (also in `voreState.ts`; push a listener taking `{ predator, prey, type }`
  for bonus effects such as a slime growing), and `SIM_OVERRIDES[id].vore` (`role`,
  `types`, `anySize` and `capacity` for one character).
