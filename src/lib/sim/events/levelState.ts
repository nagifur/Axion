import type { Room } from '../rooms/room.ts';
import type { World } from '../world.ts';
import { EventState, type ActiveEvent, type ActiveEventAlert, type EventDefinition } from './eventState.ts';
import { FloorPower, BLACKOUT_EVENT } from '../facility/floorPower.ts';

export type LevelVariable = boolean | number | string | null;
export type LevelPower = 'normal' | 'off' | 'backup';
export type LevelEventDefinition = EventDefinition<LevelState>;

export interface LevelDefinition {
  variables?: Readonly<Record<string, LevelVariable>>;
  events?: Readonly<Record<string, LevelEventDefinition>>;
  /** Optional trigger logic, run after active events have advanced for the frame. */
  onUpdate?(level: LevelState, world: World, dt: number): void;
}

export type LevelDefinitions = Readonly<Partial<Record<number, LevelDefinition>>>;

export type ActiveLevelEvent = ActiveEvent;

export class LevelState {
  readonly variables: Map<string, LevelVariable>;
  private readonly events: EventState<LevelState>;
  readonly number: number;
  readonly rooms: readonly Room[];
  readonly power: FloorPower;
  private readonly world: World;
  private readonly definition: LevelDefinition;

  constructor(world: World, number: number, rooms: readonly Room[], definition: LevelDefinition = {}) {
    this.world = world;
    this.number = number;
    this.rooms = rooms;
    this.definition = definition;
    this.variables = new Map(Object.entries(definition.variables ?? {}));
    this.events = new EventState(this, world, `Level ${number}`, definition.events ?? {});
    this.power = new FloorPower(world, number, rooms, () => this.stopEvent(BLACKOUT_EVENT));
  }

  hasEvent(id: string): boolean {
    return this.events.hasEvent(id);
  }

  get eventVersion(): number {
    return this.events.version;
  }

  get availableEvents(): readonly { id: string; label: string }[] {
    return this.events.availableEvents;
  }

  get activeEvents(): readonly ActiveLevelEvent[] {
    return this.events.activeEvents;
  }

  get activeAlerts(): readonly ActiveEventAlert[] {
    return this.events.activeAlerts;
  }

  /** Starts one instance; an already-active event is not restarted or extended. */
  startEvent(id: string, duration?: number): boolean {
    if (id === BLACKOUT_EVENT && this.power.hasBreakers) {
      if (duration !== undefined) throw new Error('Blackouts on floors with a breaker end after a breaker reset, not a timer.');
      return this.events.startEvent(id);
    }
    return this.events.startEvent(id, duration);
  }

  stopEvent(id: string): boolean {
    if (id === BLACKOUT_EVENT && !this.power.breakersReady) return false;
    return this.events.stopEvent(id);
  }

  /** Called by World after advancing its clock. */
  update(frameStart: number, dt: number) {
    if (dt === 0) return;
    this.events.update(frameStart, dt);
    this.power.update();
    this.definition.onUpdate?.(this, this.world, dt);
  }
}
