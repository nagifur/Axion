import { overlaps, stackFloors, type FloorPlan, type PlanDock, type StackFloor } from './floorPlan.ts';
import { appendEl as el } from '../monitorDom.ts';
import { FloorDeck, type OverviewTile } from './monitorOverviewDeck.ts';
import type { Point, Rect } from '../../rooms/navMap.ts';
import { LIFT_RIDE, toScreen, type View } from './overviewView.ts';
import type { Room } from '../../rooms/room.ts';
import { outline } from '../../rooms/roomShape.ts';
import type { World } from '../../world.ts';

interface OverviewLift {
  to: FloorDeck;
  /** Floors ordered from the home floor to the destination, including both. */
  decks: FloorDeck[];
  /** Whole floors, or just the endpoint rooms and intermediate lift stops. */
  shown: OverviewTile[];
  floors: { level: number; y: number }[];
  shaft: HTMLElement;
  markers: { element: HTMLElement; at: Point }[];
}

/** Owns the floor geometry and DOM; camera timing and view transforms belong to FloorOverview. */
export class OverviewScene {
  readonly plane: HTMLElement;
  readonly pinLayer: HTMLElement;
  readonly rideLayer: HTMLElement;
  private readonly labelLayer: HTMLElement;
  private readonly container: HTMLElement;
  private readonly world: World;
  private readonly plans: ReadonlyMap<number, FloorPlan>;
  private readonly docked = new Map<OverviewTile, Point>();
  private readonly emptyTiles = new Map<string, OverviewTile>();
  deck: FloorDeck | null = null;
  lift: OverviewLift | null = null;

  constructor(container: HTMLElement, world: World, plans: ReadonlyMap<number, FloorPlan>) {
    this.container = container;
    this.world = world;
    this.plans = plans;
    this.plane = el('div', 'monitor-overview-plane', container);
    this.labelLayer = el('div', 'monitor-overview-labels', container);
    this.pinLayer = el('div', 'monitor-overview-pins', container);
    this.rideLayer = el('div', 'monitor-overview-ride', container);
    for (const layer of [this.labelLayer, this.pinLayer, this.rideLayer]) layer.setAttribute('aria-hidden', 'true');
  }

  get plan() { return this.deck?.plan ?? null; }
  get tiles(): ReadonlyMap<string, OverviewTile> { return this.deck?.tiles ?? this.emptyTiles; }
  get decks(): FloorDeck[] { return this.lift?.decks ?? (this.deck ? [this.deck] : []); }
  get dockedTiles() { return this.docked.keys(); }

  allTiles(): OverviewTile[] {
    return this.decks.flatMap((deck) => [...deck.tiles.values()]);
  }

  /** Makes a floor the home deck. The caller lands any in-progress lift first. */
  build(level: number) {
    if (this.deck) this.removeDeck(this.deck);
    this.deck = this.createDeck(level);
    this.sizePlane();
  }

  private createDeck(level: number): FloorDeck {
    const plan = this.plans.get(level);
    if (!plan) throw new Error(`No overview plan for level ${level}.`);
    return new FloorDeck(plan, this.world, this.plane, this.labelLayer);
  }

  private removeDeck(deck: FloorDeck) {
    deck.remove();
    for (const tile of deck.tiles.values()) this.docked.delete(tile);
  }

  private sizePlane() {
    if (!this.plan) return;
    this.plane.style.width = `${this.plan.width}px`;
    this.plane.style.height = `${this.plan.height}px`;
  }

  tileOf(id: string): OverviewTile | undefined {
    return this.tiles.get(id) ?? this.lift?.decks.find((deck) => deck.tiles.has(id))?.tiles.get(id);
  }

  /** Local tile geometry plus its floor offset and any doorway docking offset. */
  placed(tile: OverviewTile): Rect {
    const offset = this.docked.get(tile) ?? { x: 0, y: 0 };
    const deck = tile.deck.offset;
    return { x: tile.rect.x + deck.x + offset.x, y: tile.rect.y + deck.y + offset.y, w: tile.rect.w, h: tile.rect.h };
  }

  dockBetween(from: Room, to: Room): PlanDock | undefined {
    return this.plan?.docks.find((dock) => dock.from.room === from.id && dock.to.room === to.id);
  }

  /** Presses neighbouring rooms together at their door, dropping earlier rooms that would overlap. */
  dock(tile: OverviewTile, beside: OverviewTile, dock: PlanDock) {
    if (!this.docked.has(beside)) this.docked.set(beside, { x: 0, y: 0 });
    const anchor = this.placed(beside);
    const offset = { x: anchor.x + dock.offset.x - tile.rect.x, y: anchor.y + dock.offset.y - tile.rect.y };
    this.docked.set(tile, offset);
    tile.button.style.translate = offset.x || offset.y ? `${offset.x}px ${offset.y}px` : '';
    for (const current of [beside, tile]) {
      current.button.style.clipPath = current.room.shape
        ? `polygon(${outline(current.room).map((point) => `${point.x}px ${point.y}px`).join(', ')})` : '';
    }
    const rect = this.placed(tile);
    for (const other of this.docked.keys()) {
      if (other !== tile && other !== beside && overlaps(rect, this.placed(other))) this.undock(other);
    }
    this.focusOn(...this.docked.keys());
  }

  private undock(tile: OverviewTile) {
    this.docked.delete(tile);
    Object.assign(tile.button.style, { translate: '', clipPath: '' });
  }

  clearDocking() {
    for (const tile of this.docked.keys()) this.undock(tile);
  }

  focusOn(...shown: OverviewTile[]) {
    const focused = new Set(shown);
    for (const tile of this.allTiles()) {
      tile.button.classList.toggle('is-focus', focused.has(tile));
      tile.frame.classList.toggle('is-focus', focused.has(tile));
    }
    this.container.classList.add('is-focus');
  }

  stackLift(level: number, from: Room | null, to: Room | null, whole: boolean): OverviewLift {
    const home = this.deck;
    if (!home) throw new Error('Cannot stack an overview lift without a home floor.');
    const step = Math.sign(level - home.level);
    const decks = [home];
    for (let at = home.level + step; step && at !== level + step; at += step) {
      if (this.plans.has(at)) decks.push(this.createDeck(at));
    }
    this.lift = buildLift(decks, from, to, whole, this.plane, this.rideLayer);
    return this.lift;
  }

  /** Keeps the destination (or home on cancellation) and returns the offset the camera must rebase by. */
  landLift(cancel = false): Point | null {
    const lift = this.lift;
    if (!lift) return null;
    const target = cancel ? lift.decks[0] : lift.to;
    const offset = target.offset;
    this.lift = null;
    for (const deck of lift.decks) if (deck !== target) this.removeDeck(deck);
    target.move({ x: 0, y: 0 });
    this.deck = target;
    this.sizePlane();
    lift.shaft.remove();
    for (const marker of lift.markers) marker.element.remove();
    return offset;
  }

  updateConnectors() {
    for (const deck of this.decks) deck.updateConnectors();
  }

  /** Puts the floor numbers beside the shaft where the camera sees them. */
  placeLiftMarkers(view: View) {
    for (const marker of this.lift?.markers ?? []) {
      const point = toScreen(view, marker.at);
      marker.element.style.transform = `translate(${point.x}px, ${point.y}px)`;
    }
  }
}

/** Aligns the decks on a shared shaft, then draws that shaft and its floor markers. */
function buildLift(
  decks: FloorDeck[], from: Room | null, to: Room | null, whole: boolean, plane: HTMLElement, rideLayer: HTMLElement,
): OverviewLift {
  const home = decks[0];
  const target = decks[decks.length - 1];
  const shaft = shaftBetween(home, target, from, to);
  const anchors = anchorDecks(decks, shaft, from, to, whole);
  const floors: StackFloor[] = decks.map((deck) => {
    const anchor = anchors.get(deck);
    const bounds = whole ? { x: 0, y: 0, w: deck.plan.width, h: deck.plan.height } : anchor?.rect ?? { x: 0, y: 0, w: 0, h: 0 };
    return { level: deck.level, bounds, shaft: anchor ? shaftLine(anchor) : whole ? deck.plan.width / 2 : 0 };
  });
  const offsets = stackFloors(floors, home.level, LIFT_RIDE.gap);
  for (const deck of decks) deck.move(offsets.get(deck.level)!);

  const placedFloors = floors.map((floor) => {
    const offset = offsets.get(floor.level)!;
    return { level: floor.level, top: floor.bounds.y + offset.y, bottom: floor.bounds.y + floor.bounds.h + offset.y };
  });
  const width = anchors.get(home)?.room.elevator?.w ?? LIFT_RIDE.shaftWidth;
  const { element, markers } = drawShaft(placedFloors, floors[0].shaft - width / 2, width, plane, rideLayer);

  return {
    to: target,
    decks,
    shown: whole ? decks.flatMap((deck) => [...deck.tiles.values()]) : [...anchors.values()].filter((tile): tile is OverviewTile => !!tile),
    floors: placedFloors.map((floor) => ({ level: floor.level, y: (floor.top + floor.bottom) / 2 })),
    shaft: element,
    markers,
  };
}

/** The tile each deck lines up on the shaft: its own end of the ride, or any lift stop on the shaft. */
function anchorDecks(
  decks: FloorDeck[], shaft: string | undefined, from: Room | null, to: Room | null, whole: boolean,
): Map<FloorDeck, OverviewTile | undefined> {
  const home = decks[0];
  const target = decks[decks.length - 1];
  return new Map(decks.map((deck) => {
    const own = deck === home ? from : deck === target ? to : null;
    const ownTile = own ? deck.tiles.get(own.id) : undefined;
    const onShaft = [...deck.tiles.values()].find((tile) => shaft && tile.room.elevator?.shaft === shaft);
    // Whole floors line up on the shared lift; a single room is its own end of the ride.
    const anchor = whole ? (ownTile?.room.elevator?.shaft === shaft && ownTile) || onShaft : ownTile ?? onShaft;
    return [deck, anchor];
  }));
}

/** The shaft spanning every placed floor, with a level marker beside each. */
function drawShaft(
  floors: { level: number; top: number; bottom: number }[], x: number, width: number, plane: HTMLElement, rideLayer: HTMLElement,
) {
  const top = Math.min(...floors.map((floor) => floor.top)) - LIFT_RIDE.gap / 2;
  const bottom = Math.max(...floors.map((floor) => floor.bottom)) + LIFT_RIDE.gap / 2;
  const element = el('div', 'monitor-overview-shaft');
  Object.assign(element.style, { left: `${x}px`, top: `${top}px`, width: `${width}px`, height: `${bottom - top}px` });
  plane.prepend(element);
  const markers = floors.map((floor) => {
    const marker = el('span', 'monitor-overview-shaft-level', rideLayer);
    marker.textContent = `L${floor.level}`;
    return { element: marker, at: { x: x + width, y: (floor.top + floor.bottom) / 2 } };
  });
  return { element, markers };
}

/** Prefer an endpoint's lift, then any shaft stopping on both floors. */
function shaftBetween(home: FloorDeck, target: FloorDeck, from: Room | null, to: Room | null): string | undefined {
  const shaftsOn = (deck: FloorDeck) => new Set([...deck.tiles.values()].map((tile) => tile.room.elevator?.shaft).filter(Boolean));
  const homeShafts = shaftsOn(home);
  const targetShafts = shaftsOn(target);
  const candidates = [from?.elevator?.shaft, to?.elevator?.shaft, ...[...homeShafts].sort()];
  return candidates.find((shaft) => shaft && homeShafts.has(shaft) && targetShafts.has(shaft)) ?? from?.elevator?.shaft;
}

/** Where a room's shaft runs across its floor plan (the room centre without a lift). */
function shaftLine(tile: OverviewTile): number {
  const lift = tile.room.elevator;
  return tile.rect.x + (lift ? (lift.x + lift.w / 2) * (tile.rect.w / tile.room.width) : tile.rect.w / 2);
}
