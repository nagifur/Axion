import type { LevelDefinitions, LevelEventDefinition, LevelState } from './levelState.ts';
import type { Creature } from '../actors/creature.ts';
import type { PassageDoor } from '../facility/door.ts';
import type { World } from '../world.ts';

export { BLACKOUT_BACKUP_SECONDS, BLACKOUT_RESTORE_SECONDS } from '../facility/floorPower.ts';
const containmentFailures = new WeakMap<LevelState, {
  pending: Set<Creature>;
  held: Set<PassageDoor>;
  waiting: Set<PassageDoor>;
  opening?: PassageDoor;
}>();

function finishContainmentFailure(level: LevelState) {
  const failure = containmentFailures.get(level);
  if (failure && failure.pending.size === 0) level.stopEvent('containment-failure');
}

function openNextCellDoor(level: LevelState) {
  const failure = containmentFailures.get(level);
  if (!failure || (failure.opening && failure.opening.open < 1)) return;
  failure.opening = undefined;
  for (const door of failure.waiting) {
    failure.waiting.delete(door);
    failure.held.add(door);
    door.forceOpen(level);
    if (door.open < 1) {
      failure.opening = door;
      return;
    }
  }
}

/** A captured creature must be delivered home before its cell can stop being held open. */
export function restoreCellContainment(world: World, creature: Creature) {
  const level = world.level(creature.home.level);
  if (!level) return;
  const failure = containmentFailures.get(level);
  if (!failure) return;
  failure.pending.delete(creature);
  for (const door of creature.home.doors) {
    const state = world.passageDoorFor(door);
    if (!state) continue;
    failure.waiting.delete(state);
    if (failure.held.delete(state)) state.releaseOpen(level);
    if (failure.opening === state) failure.opening = undefined;
  }
  finishContainmentFailure(level);
  openNextCellDoor(level);
}

/** Shared floor events; nothing triggers them automatically. */
export const LEVEL_EVENTS: Readonly<Record<string, LevelEventDefinition>> = {
  blackout: {
    label: 'Blackout',
    onStart(level, world) {
      level.power.trip();
      world.log(level.power.hasBreakers
        ? `Level ${level.number}: blackout. Maintenance and security can reset the circuit breaker.`
        : `Level ${level.number}: no circuit breaker installed; end the blackout from the event controls.`, 'warn');
    },
    onEnd(level, world) {
      level.power.clearTrip();
      world.log(`Level ${level.number}: blackout ended.`, 'ok');
    },
  },
  'containment-failure': {
    label: 'Containment failure',
    onStart(level, world) {
      const pending = new Set(world.creatures.filter((creature) =>
        creature.home.level === level.number && !creature.escaped && !creature.consumed));
      const waiting = new Set<PassageDoor>();
      for (const room of level.rooms) {
        for (const door of room.doors) {
          if (!room.cell && !door.cell) continue;
          const state = world.passageDoorFor(door);
          if (!state) continue;
          waiting.add(state);
        }
      }
      containmentFailures.set(level, { pending, held: new Set(), waiting });
      world.log(`Level ${level.number}: containment failure. Cell doors opening one by one. Security team notified.`, 'alert');
      world.incidents.record('failure-started', { level: level.number });
      finishContainmentFailure(level);
      openNextCellDoor(level);
    },
    onUpdate(level) {
      const failure = containmentFailures.get(level);
      if (!failure) return;
      for (const creature of failure.pending) {
        // Nobody can bring back a creature that has fled the facility or been absorbed.
        if (creature.escaped || creature.consumed) failure.pending.delete(creature);
      }
      finishContainmentFailure(level);
      openNextCellDoor(level);
    },
    onEnd(level, world) {
      const failure = containmentFailures.get(level);
      if (failure) {
        for (const door of failure.held) door.releaseOpen(level);
        containmentFailures.delete(level);
      }
      world.log(`Level ${level.number}: containment failure ended. Cell door controls restored.`, 'ok');
      world.incidents.record('failure-ended', { level: level.number });
    },
  },
};

/** Floor-specific simulation rules, keyed by the numeric `level` in room.json. */
export const LEVEL_DEFINITIONS: LevelDefinitions = {};
