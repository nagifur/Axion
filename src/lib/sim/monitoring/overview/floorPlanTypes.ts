// The shapes a floor plan is made of, and every tunable of its layout. The layout itself is in
// floorPlanLayout.ts, the geometry it is built from in floorPlanGeometry.ts, and floorPlan.ts assembles it.

import type { DoorSide, Point, Rect } from '../../rooms/navMap.ts';

/** Every tunable of the layout, in room pixels. */
export const FLOOR_PLAN_STYLE = {
  /** Smallest gap between two rooms. */
  spacing: 48,
  /** Distance between parallel connectors sharing a channel. */
  track: 14,
  /** Door anchors within this distance of each other (across the wall) are in the same row. */
  laneTolerance: 24,
  /** Sliding a room sideways costs this much less than pushing it further out. */
  pushWeight: 2,
  /** Doors closer than this along an edge are fanned apart so their connectors stay distinct. */
  portSpread: 10,
  /** Ports stay at least this far from a room's corners. */
  portInset: 6,
  /** Length of the stub drawn for a door that leads off camera. */
  stub: 26,
  /** Gap between parts of a level that no door connects. */
  componentGap: 160,
  /** Empty border around the whole plan. */
  padding: 72,
  /** Gap between two rooms docked door to door for a camera glide (0: the doorways touch). */
  dockGap: 0,
};

export type FloorPlanStyle = typeof FLOOR_PLAN_STYLE;

export interface PlanRoom extends Rect {
  id: string;
  /** Bank this room was stacked in, if any. */
  bank?: string;
  /** Lane within the bank, 0 being nearest the room the bank hangs off. */
  lane?: number;
  /** The room has a lift stop. */
  elevator: boolean;
}

export interface PlanDoor {
  room: string;
  door: string;
}

export interface PlanLink {
  from: PlanDoor;
  to: PlanDoor;
  /** Orthogonal polyline from the `from` room's edge to the `to` room's edge. */
  points: Point[];
}

/** A door that leads off camera, drawn as a short stub pointing out of its wall. */
export interface PlanStub extends PlanDoor {
  side: DoorSide;
  points: [Point, Point];
}

/** A rigid block of sibling rooms hanging off one wall of a parent room. */
export interface PlanBank extends Rect {
  id: string;
  parent: string;
  side: DoorSide;
  lanes: number;
  /** The camera group shared by every room in the bank. */
  label?: string;
}

/**
 * Two rooms joined straight through one door, ignoring the rest of the plan: where the `to` room's
 * top-left sits relative to the `from` room's when the doorways meet, floor lined up with floor.
 * Camera glides use this so walking through a door reads as one space, whatever the overview did to fit.
 */
export interface PlanDock {
  from: PlanDoor;
  to: PlanDoor;
  /** Wall of the `from` room the door is in, which is also the direction of travel. */
  side: DoorSide;
  offset: Point;
}

export interface FloorPlan {
  level: number;
  width: number;
  height: number;
  rooms: PlanRoom[];
  links: PlanLink[];
  stubs: PlanStub[];
  banks: PlanBank[];
  /** One per door between two rooms on the level, in both directions. */
  docks: PlanDock[];
}
