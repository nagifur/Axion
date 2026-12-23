import type { Agent } from '../actors/agent.ts';
import type { SimCharacter } from '../actors/roster.ts';
import { accessCardLevel, startingItemTypes } from '../items/item.ts';
import type { Door, Room } from '../rooms/room.ts';
import type { PassageDoor, PassagePart } from './door.ts';
import type { PassageNetwork } from './passages.ts';

/** Who may use, force or slip through a passage: clearance, cards, duties and personal-room ownership. */
export class PassageAccess {
  private readonly passages: PassageNetwork;
  private readonly roomById: (id: string) => Room | undefined;

  constructor(passages: PassageNetwork, roomById: (id: string) => Room | undefined) {
    this.passages = passages;
    this.roomById = roomById;
  }

  /** Personal-room identity replaces clearance; leaving a personal room is unrestricted. */
  private personal(character: SimCharacter, door: Door): boolean | undefined {
    const destination = door.to && this.roomById(door.to.room);
    if (destination?.personal) return destination.allowsEntry(character.id);
    if (this.passages.roomFor(door)?.personal) return true;
    return undefined;
  }

  /** `clearance`: extra clearance for a trip being considered, on top of the agent's cards and duties. */
  private authorized(agent: Agent, state: PassageDoor, clearance = -1): boolean {
    return state.clearance === 0 || state.stuckOpen || !!agent.impostor || agent.hasAccessCard(state.clearance) ||
      Math.max(agent.dutyClearance, clearance) >= state.clearance;
  }

  /** Whether someone carrying their starting loadout could use the door; for routing before they exist on camera. */
  canUse(character: SimCharacter, door: Door): boolean {
    const state = this.passages.stateFor(door);
    const personal = this.personal(character, door);
    if (personal !== undefined) return personal && !state?.blocked;
    return !state || (!state.blocked && (state.clearance === 0 || state.stuckOpen ||
      startingItemTypes(character).some((type) => (accessCardLevel({ type }) ?? -1) >= state.clearance)));
  }

  agentCanUse(agent: Agent, door: Door, clearance = -1): boolean {
    const state = this.passages.stateFor(door);
    const personal = this.personal(agent.character, door);
    if (personal !== undefined) return personal && !state?.blocked;
    return !state || (!state.blocked && this.authorized(agent, state, clearance));
  }

  /** Desperate staff may pry a jammed door they would otherwise be cleared to use. */
  agentCanForce(agent: Agent, door: Door, clearance = -1): boolean {
    const state = this.passages.stateFor(door);
    if (!state?.jammed) return false;
    return this.personal(agent.character, door) ?? this.authorized(agent, state, clearance);
  }

  /**
   * Whether the agent could use, or desperately pry, this passage once `part` is repaired.
   * Fixing only the panel leaves a broken leaf impassable; fixing the leaf of a dead panel makes it pryable.
   */
  agentCanUseRepaired(agent: Agent, door: Door, part: PassagePart, clearance = -1): boolean {
    const state = this.passages.stateFor(door);
    if (!state) return true;
    if (part === 'panel' && state.broken && !state.forcedOpen) return false;
    return this.personal(agent.character, door) ?? this.authorized(agent, state, clearance);
  }

  /** Locked doors need authorization; anyone may slip through a door that is at least half open. */
  agentCanCross(agent: Agent, door: Door): boolean {
    const state = this.passages.stateFor(door);
    return this.agentCanUse(agent, door) || (!!state && state.passable);
  }
}
