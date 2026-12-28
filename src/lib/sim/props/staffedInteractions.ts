import type { Agent } from '../actors/agent.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { Prop } from './prop.ts';
import type { StaffedPosition } from './propTypes.ts';
import { mirrorPropSide } from './propGeometry.ts';

const reservations = new WeakMap<Prop, Map<string, Agent>>();
const GAP = 4;

function positionFor(prop: Prop, definition: StaffedPosition): Point {
  const side = prop.flip ? mirrorPropSide(definition.side) : definition.side;
  const position = prop.flip ? 1 - definition.position : definition.position;
  const bounds = prop.bounds;
  const gap = definition.gap ?? GAP;
  const offsetX = (definition.offset?.x ?? 0) * (prop.flip ? -1 : 1);
  const offsetY = definition.offset?.y ?? 0;
  switch (side) {
    case 'top': return { x: bounds.x + bounds.w * position + offsetX, y: bounds.y - gap + offsetY };
    case 'bottom': return { x: bounds.x + bounds.w * position + offsetX, y: bounds.y + bounds.h + gap + offsetY };
    case 'left': return { x: bounds.x - gap + offsetX, y: bounds.y + bounds.h * position + offsetY };
    case 'right': return { x: bounds.x + bounds.w + gap + offsetX, y: bounds.y + bounds.h * position + offsetY };
  }
}

/** Configured feet position for a role, snapped only a few pixels to the walkable floor. */
export function staffedPosition(prop: Prop, room: Room, role: string): Point | undefined {
  const config = prop.kind.staffedUse?.positions[role];
  if (!config || !room.props.includes(prop)) return undefined;
  const requested = positionFor(prop, config);
  const bounds = prop.bounds;
  const center = { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h / 2 };
  const side = prop.flip ? mirrorPropSide(config.side) : config.side;
  const onConfiguredSide = (candidate: Point) => side === 'top' ? candidate.y <= center.y
    : side === 'bottom' ? candidate.y >= center.y
    : side === 'left' ? candidate.x <= center.x : candidate.x >= center.x;
  return room.nearbyWalkable(requested, 20, onConfiguredSide) ?? undefined;
}

/** Atomically reserve one role on a staffed prop; other roles remain independently available. */
export function reserveStaffedPosition(prop: Prop, room: Room, role: string, agent: Agent): Point | undefined {
  const point = staffedPosition(prop, room, role);
  if (!point) return undefined;
  let occupied = reservations.get(prop);
  if (!occupied) reservations.set(prop, occupied = new Map());
  const user = occupied.get(role);
  if (user && user !== agent) return undefined;
  occupied.set(role, agent);
  return point;
}

export function staffedReservation(prop: Prop, role: string): Agent | undefined {
  return reservations.get(prop)?.get(role);
}

export function releaseStaffedPosition(prop: Prop, role: string, agent: Agent) {
  const occupied = reservations.get(prop);
  if (occupied?.get(role) === agent) occupied.delete(role);
}

export function staffedFacing(prop: Prop, role: string) {
  const facing = prop.kind.staffedUse?.positions[role]?.facing;
  if (!facing || !prop.flip || (facing !== 'left' && facing !== 'right')) return facing;
  return facing === 'left' ? 'right' : 'left';
}
