import type { Agent } from '../actors/agent.ts';
import type { FacilityEventDirector } from '../events/facilityEvents.ts';
import { STATUS_EFFECTS, STATUS_POLARITIES } from '../actors/statusEffects.ts';
import { trip } from '../actors/tasks.ts';
import type { CameraActor, LogTone, World } from '../world.ts';
import type { Room } from '../rooms/room.ts';
import type { EventListeners } from './monitorDom.ts';
import { syncNeedStatus, type Need } from '../actors/needs.ts';

/** What the debug buttons (shown with ?debug) can poke at. */
export interface DebugControls {
  world: World;
  director: FacilityEventDirector;
  log(text: string, tone?: LogTone): void;
  /** Agents on the camera being watched. */
  onCamera(): Agent[];
  /** The actor whose file and vitals are open. */
  selected(): CameraActor | null;
  currentRoom(): Room;
  /** Shifts the sim clock by `ms` from real time (0 = live). */
  setClockOffset(ms: number): void;
  /** Redraws the clock and status after a time change. */
  refreshClock(): void;
  toggleSpeed(): void;
  toggleEditor(): void;
  resetProgress(): void;
}

const TIME_PRESETS: { label: string; hour?: number; minute?: number }[] = [
  { label: 'Live' },
  { label: '09:00 Work', hour: 9, minute: 0 },
  { label: '10:05 Break', hour: 10, minute: 5 },
  { label: '12:30 Lunch', hour: 12, minute: 30 },
  { label: '18:00 Free', hour: 18, minute: 0 },
  { label: '02:00 Night', hour: 2, minute: 0 },
];
const DEBUG_HURT_HP = 20;
const DEBUG_LOWER_NEED = 20;
/** Prefix on a facility-wide event's option value, which tells it apart from the floor's own events. */
const FACILITY_EVENT_PREFIX = 'facility:';

/** Every effect that can land on an agent or creature, for the debug status picker; permanent ones are marked. */
function debugStatusOptions() {
  return Object.entries(STATUS_EFFECTS)
    .filter(([, effect]) => effect.targets.some((kind) => kind === 'agent' || kind === 'creature'))
    .map(([id, effect]) => {
      const option = document.createElement('option');
      option.value = id;
      const kind = `${effect.permanent ? 'permanent ' : ''}${STATUS_POLARITIES[effect.polarity].label.toLowerCase()}`;
      option.textContent = `${effect.label} (${kind})`;
      return option;
    });
}

/** Starts and stops events on the watched floor (or facility-wide) from the picker and its floor label. */
class EventPicker {
  private readonly controls: DebugControls;
  private readonly select: HTMLSelectElement | null;
  private readonly floorLabel: HTMLElement | null;
  private renderedFloor: number | undefined;
  private renderedFloorVersion: number | undefined;
  private renderedFacilityVersion: number | undefined;

  constructor(panel: HTMLElement, controls: DebugControls) {
    this.controls = controls;
    this.select = panel.querySelector<HTMLSelectElement>('[data-debug-event]');
    this.floorLabel = panel.querySelector<HTMLElement>('[data-debug-event-floor]');
  }

  /** Redraws the floor label and options, but only when the floor or the available events changed. */
  refresh() {
    const { select, floorLabel, controls } = this;
    if (!select && !floorLabel) return;
    const { world } = controls;
    const level = world.level(controls.currentRoom().level);
    if (!level) throw new Error('Debug camera has no floor state.');
    const floorChanged = this.renderedFloor !== level.number;
    const floorVersion = level.eventVersion;
    const facilityVersion = select ? world.events.version : undefined;
    if (!floorChanged && this.renderedFloorVersion === floorVersion && this.renderedFacilityVersion === facilityVersion) return;
    this.renderedFloor = level.number;
    this.renderedFloorVersion = floorVersion;
    this.renderedFacilityVersion = facilityVersion;
    if (floorLabel && floorChanged) floorLabel.textContent = `Level ${level.number}`;
    if (!select) return;
    const selected = select.value;
    const available = [
      ...level.availableEvents.map((event) => ({ ...event, active: level.hasEvent(event.id) })),
      ...world.events.availableEvents.map(({ id, label }) => ({
        id: `${FACILITY_EVENT_PREFIX}${id}`, label: `${label} (facility-wide)`, active: world.events.hasEvent(id),
      })),
    ];
    select.replaceChildren(...available.map(({ id, label, active }) => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = `${label}${active ? ' (active)' : ''}`;
      return option;
    }));
    if (available.some(({ id }) => id === selected)) select.value = selected;
  }

  change(start: boolean) {
    const { world, log } = this.controls;
    const level = world.level(this.controls.currentRoom().level);
    const choice = this.select?.value;
    if (!level || !choice) {
      log('Debug: select an available floor event first.', 'warn');
      return;
    }
    const facility = choice.startsWith(FACILITY_EVENT_PREFIX);
    const id = facility ? choice.slice(FACILITY_EVENT_PREFIX.length) : choice;
    if (!start && !facility && id === 'blackout' && level.hasEvent(id) && !level.power.breakersReady) {
      log('Debug: the blackout ends when maintenance or security resets the circuit breaker.', 'warn');
      return;
    }
    const events = facility ? world.events : level;
    const changed = start ? events.startEvent(id) : events.stopEvent(id);
    log(`Debug: ${facility ? 'Facility' : `Level ${level.number}`} event "${id}" ${changed
      ? (start ? 'started' : 'ended')
      : (start ? 'is already active' : 'is not active')}.`, 'muted');
    this.refresh();
  }
}

/** Runs `change` on the selected actor and logs its outcome. */
function onSelected(controls: DebugControls, change: (actor: CameraActor, name: string) => string) {
  const actor = controls.selected();
  if (!actor) {
    controls.log('Debug: select someone on the feed first.', 'warn');
    return;
  }
  controls.log(`Debug: ${change(actor, actor.character.name)}`, 'muted');
}

function changeStatus(controls: DebugControls, statusSelect: HTMLSelectElement | null, apply: boolean) {
  onSelected(controls, (actor, name) => {
    const id = statusSelect?.value ?? '';
    const label = STATUS_EFFECTS[id]?.label ?? id;
    if (apply) return actor.statuses.apply(id) ? `${name} is now ${label}.` : `${label} can't be applied to ${name}.`;
    if (actor.statuses.remove(id)) return `${label} removed from ${name}.`;
    return `${name} isn't ${label}.`;
  });
}

function hurt(controls: DebugControls) {
  onSelected(controls, (actor, name) => {
    actor.stats.hp.current -= DEBUG_HURT_HP;
    return `${name} lost ${DEBUG_HURT_HP} HP.`;
  });
}

function lowerPool(controls: DebugControls, stat: Need | 'satisfaction') {
  onSelected(controls, (actor, name) => {
    const pool = actor.stats[stat];
    const before = pool.current;
    pool.current = Math.max(0, before - DEBUG_LOWER_NEED);
    // The next update settles the mood.
    if (stat !== 'satisfaction') syncNeedStatus(actor, stat);
    return `${name} lost ${Math.round(before - pool.current)} ${stat} (${Math.round(pool.current)} / ${pool.max}).`;
  });
}

/** Cycles the sim clock through TIME_PRESETS and shows the current one on the time button. */
class TimePresets {
  private readonly panel: HTMLElement;
  private readonly controls: DebugControls;
  private index = 0;

  constructor(panel: HTMLElement, controls: DebugControls) {
    this.panel = panel;
    this.controls = controls;
  }

  next() {
    const { world, log } = this.controls;
    this.index = (this.index + 1) % TIME_PRESETS.length;
    const { label, hour, minute } = TIME_PRESETS[this.index];
    let offset = 0;
    if (hour !== undefined) {
      const target = new Date();
      target.setHours(hour, minute, 0, 0);
      offset = target.getTime() - Date.now();
    }
    this.controls.setClockOffset(offset);
    const button = this.panel.querySelector<HTMLButtonElement>('[data-debug="time"]');
    if (button) {
      button.textContent = `Time: ${label}`;
      button.setAttribute('aria-pressed', String(offset !== 0));
    }
    // Idle staff pick their next task under the new clock right away.
    for (const agent of world.agents) if (!agent.busy && !agent.removed) agent.setPlan(world, []);
    log(offset ? `Debug: clock set to ${label}.` : 'Debug: clock back to live time.', 'muted');
    this.controls.refreshClock();
  }
}

/** The buttons of the debug panel, by their `data-debug` value. */
function debugActions(
  controls: DebugControls, events: EventPicker, statusSelect: HTMLSelectElement | null, time: TimePresets,
): Record<string, () => void> {
  const { world, director, log } = controls;
  // Debug actions pick someone on the camera being watched.
  const idleAgent = () => controls.onCamera().filter((agent) => !agent.busy)[0];
  return {
    time: () => time.next(),
    impostor: () => { if (!director.triggerImpostor(world)) log('Debug: no impostor possible right now.', 'muted'); },
    arrive: () => { if (!world.arrive()) log('Debug: everyone is already on the floor.', 'muted'); },
    nap: () => {
      const agent = idleAgent();
      if (agent?.statuses.apply('napping')) log(`Debug: ${agent.character.name} is now Napping.`, 'muted');
    },
    trip: () => idleAgent()?.interrupt(world, trip()),
    announce: () => director.announce(world),
    speed: controls.toggleSpeed,
    props: controls.toggleEditor,
    reset: controls.resetProgress,
    'event-start': () => events.change(true),
    'event-stop': () => events.change(false),
    'status-apply': () => changeStatus(controls, statusSelect, true),
    'status-remove': () => changeStatus(controls, statusSelect, false),
    hurt: () => hurt(controls),
    hunger: () => lowerPool(controls, 'hunger'),
    thirst: () => lowerPool(controls, 'thirst'),
    satisfaction: () => lowerPool(controls, 'satisfaction'),
  };
}

/** Wires the ?debug panel and returns the function that keeps its event picker current. */
export function bindDebugPanel(panel: HTMLElement, controls: DebugControls, listeners?: EventListeners): () => void {
  panel.hidden = false;
  const events = new EventPicker(panel, controls);
  events.refresh();

  const statusSelect = panel.querySelector<HTMLSelectElement>('[data-debug-status]');
  statusSelect?.replaceChildren(...debugStatusOptions());
  const actions = debugActions(controls, events, statusSelect, new TimePresets(panel, controls));
  const onClick = (event: MouseEvent) => {
    const action = (event.target as HTMLElement).closest<HTMLElement>('[data-debug]')?.dataset.debug;
    if (action) actions[action]?.();
  };
  if (listeners) listeners.listen(panel, 'click', onClick);
  else panel.addEventListener('click', onClick);
  return () => events.refresh();
}
