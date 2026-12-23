import { Agent } from './actors/agent.ts';
import { updateNeeds, urgentNeeds } from './actors/needs.ts';
import { creatureSatisfactionRate, SATISFACTION, updateSatisfaction } from './actors/satisfaction.ts';
import type { StatusEffects } from './actors/statusEffects.ts';
import type { Item } from './items/item.ts';
import type { CameraActor, World } from './world.ts';

// The per-step upkeep World runs before anyone acts: items, status effects, metabolism and moods.

function updateMood(world: World, actor: CameraActor, dt: number, perMinute: number) {
  const change = updateSatisfaction(actor, dt, perMinute);
  const { name } = actor.character;
  if (change === 'recovered') world.log(`${name} is feeling better.`, 'muted');
  else if (change) {
    world.log(actor.actorKind === 'creature' ? `${name} is unhappy and may try to escape.` : `${name} is unhappy.`, 'warn');
  }
}

/** Every item and status collection in the facility, each once, and how long each actor is blocked from acting this step. */
function collectTickables(world: World, dt: number) {
  const statuses = new Set<StatusEffects>();
  const items = new Set<Item>();
  const blockedSeconds = new Map<CameraActor, number>();
  for (const actor of [...world.everyone(), ...world.creatures]) {
    if (actor instanceof Agent) {
      if (actor.removed) continue;
      actor.finishDeath(world);
    }
    blockedSeconds.set(actor, Math.min(dt, actor.statuses.actionBlockRemaining));
    statuses.add(actor.statuses);
    if (actor instanceof Agent) {
      if (actor.item) items.add(actor.item);
      for (const item of actor.inventory) items.add(item);
    }
    for (const remains of actor.vore.remains) {
      for (const item of remains.items) items.add(item);
    }
  }
  for (const room of world.rooms) {
    for (const prop of room.props) statuses.add(prop.statuses);
    for (const item of room.items) items.add(item);
    for (const remains of room.remains) {
      for (const item of remains.items) items.add(item);
    }
    for (const door of room.doors) {
      const state = world.passageDoorFor(door);
      if (!state) continue;
      statuses.add(state.statuses);
      statuses.add(state.panelStatuses);
    }
  }
  return { statuses, items, blockedSeconds };
}

/** Tick items, statuses, metabolism and moods once, retaining blocked time when an effect expires. */
export function updateStatuses(world: World, dt: number): Map<CameraActor, number> {
  const { statuses, items, blockedSeconds } = collectTickables(world, dt);
  for (const item of items) {
    item.update(dt);
    statuses.add(item.statuses);
  }
  for (const agent of world.everyone()) agent.updateDarkness();
  for (const effects of statuses) effects.update(world, dt);
  for (const agent of world.everyone()) {
    if (!agent.removed) {
      const exertion = world.isRiding(agent) ? 'idle' : agent.needsExertion;
      updateNeeds(agent, dt, exertion);
      const { perMinute } = SATISFACTION;
      updateMood(world, agent, dt, agent.security ? perMinute.guard : perMinute.agent[exertion]);
      if (urgentNeeds(agent).length) agent.statuses.wake();
    }
  }
  for (const agent of world.everyone()) agent.finishDeath(world);
  for (const creature of world.creatures) {
    if (creature.away || creature.escaped || creature.consumed) continue;
    updateNeeds(creature, dt, creature.needsExertion);
    updateMood(world, creature, dt, creatureSatisfactionRate(creature));
  }
  return blockedSeconds;
}
