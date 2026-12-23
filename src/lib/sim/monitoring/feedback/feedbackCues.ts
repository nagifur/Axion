// Shared by the feedback modules: cue anchors and live cues, what the host renderer provides,
// colour and text helpers, and the mapping from a finished drop to the cue it plays.

import { Creature } from '../../actors/creature.ts';
import { standingUseOf } from '../../props/propUse.ts';
import type { Rect } from '../../rooms/navMap.ts';
import type { Point, Room } from '../../rooms/room.ts';
import type { CameraActor, World } from '../../world.ts';
import type { DropTarget } from '../agentDrag.ts';
import {
  FADE_TAIL, FEEDBACK_CUES, FEEDBACK_PALETTE,
  type FeedbackColor, type FeedbackCue, type FeedbackCueId,
} from './feedbackTuning.ts';

/** What a cue plays on: an actor (it follows them around) or a fixed floor point. */
export type FeedbackAnchor = CameraActor | { room: Room; point: Point };
export type CueVars = Record<string, string>;

/** What the renderer must provide; kept narrow so tests can stub it. */
export interface FeedbackRenderer {
  actorBounds(actor: CameraActor): Rect;
  headPosition(actor: CameraActor): { x: number; y: number; height: number };
  isTagVisible(actor: CameraActor, world: World): boolean;
}

export interface FeedbackScene {
  world: World;
  viewed: Room;
  hovered: CameraActor | null;
  selected: CameraActor | null;
  followed: CameraActor | null;
}

/** A cue that is playing: where it started, who it follows and how long it has run. */
export interface LiveCue {
  id: FeedbackCueId;
  spec: FeedbackCue;
  actor: CameraActor | null;
  room: Room;
  point: Point;
  partner: CameraActor | null;
  age: number;
  /** Seconds until every part of the cue has finished. */
  length: number;
}

/** The fixed palette colour, or the actor's tag colour for `tint`. */
export function feedbackColor(color: FeedbackColor, actor?: CameraActor | null): string {
  if (color !== 'tint') return FEEDBACK_PALETTE[color];
  if (!actor) return FEEDBACK_PALETTE.info;
  if (!(actor instanceof Creature) && actor.revealed) return FEEDBACK_PALETTE.danger;
  return actor.character.tint;
}

/** Fills `{name}` placeholders; unknown names are left blank. */
export function formatCueText(text: string, vars: CueVars = {}): string {
  return text.replace(/\{(\w+)\}/g, (_, name: string) => vars[name] ?? '').replace(/\s+/g, ' ').trim();
}

const humanize = (name: string) => name.replace(/[_-]+/g, ' ').trim();

/** Which cue a finished drop plays, and the words it needs. */
export function dropCue(
  target: DropTarget, placed: boolean, transfer: 'escaped' | 'recontained' | null = null,
): { id: FeedbackCueId; vars: CueVars } {
  if (!placed || target.kind === 'invalid') return { id: 'drop:invalid', vars: { reason: target.label } };
  if (transfer) return { id: transfer === 'escaped' ? 'drop:escaped' : 'drop:recontained', vars: {} };
  switch (target.kind) {
    case 'floor': return { id: 'drop:floor', vars: {} };
    case 'fall': return { id: 'drop:fall', vars: {} };
    case 'seat': return { id: 'drop:seat', vars: { prop: target.point.prop ? humanize(target.point.prop.type) : '' } };
    case 'agent': return { id: 'drop:agent', vars: { partner: target.partner.character.name } };
    case 'door': return { id: 'drop:door', vars: {} };
  }
  const { prop } = target;
  const vars = { prop: humanize(prop.type) };
  if (prop.broken) return { id: 'drop:prop-hazard', vars };
  if (prop.kind.occupancy || standingUseOf(prop)) return { id: 'drop:prop-use', vars };
  if (prop.dispensing) return { id: 'drop:prop-dispense', vars: { ...vars, item: humanize(prop.dispensing) } };
  // The switch flips when the actor reaches it, so this is still the state before the drop.
  if (prop.switchable) return { id: 'drop:prop-switch', vars: { ...vars, state: prop.on ? 'off' : 'on' } };
  return { id: 'drop:prop-inspect', vars };
}

/** Seconds until every part of a cue has finished. */
export function cueLength(spec: FeedbackCue): number {
  return Math.max(
    0,
    ...(spec.rings ?? []).map((ring) => ring.duration + (ring.delay ?? 0)),
    spec.wobble?.duration ?? 0, spec.hop?.duration ?? 0, spec.shake?.duration ?? 0, spec.flash?.duration ?? 0,
    spec.mark?.duration ?? 0, spec.tether?.duration ?? 0,
  );
}

/** Swallowed prey are drawn as (and move with) whoever swallowed them. */
export function carrierOf(actor: CameraActor): CameraActor {
  return actor.vore.inside?.predator ?? actor;
}

/** Where an actor touches the floor; prop occupants use the bottom of the prop. */
export function feet(actor: CameraActor): Point {
  const carrier = carrierOf(actor);
  if (carrier.insideProp) {
    const bounds = carrier.insideProp.bounds;
    return { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h };
  }
  return { x: carrier.x, y: carrier.y };
}

const isActor = (anchor: FeedbackAnchor): anchor is CameraActor => 'character' in anchor;

/** A cue starting now at `anchor`: it follows an actor, or stays where a floor point was. */
export function startCue(id: FeedbackCueId, anchor: FeedbackAnchor, partner: CameraActor | null): LiveCue {
  const spec: FeedbackCue = FEEDBACK_CUES[id];
  const actor = isActor(anchor) ? anchor : null;
  const room = actor ? actor.room : (anchor as { room: Room }).room;
  const point = actor ? feet(actor) : { ...(anchor as { point: Point }).point };
  return { id, spec, actor, room, point, partner, age: 0, length: cueLength(spec) };
}

/** `age` as a share of `duration`, clamped to 0–1. */
export const progress = (age: number, duration: number) => Math.min(1, Math.max(0, age / duration));

/** Opacity of an effect `t` (0–1) through its life: full, then fading over the last FADE_TAIL. */
export function fadeOut(t: number) {
  return t < 1 - FADE_TAIL ? 1 : Math.max(0, (1 - t) / FADE_TAIL);
}
