// The floor overview: every camera on a level at once, live, laid out by floorPlan.ts.
// It sits below 100% on the zoom ladder (see FloorZoom in monitorViewport.ts). Opening it zooms out
// of the watched feed, and choosing a room zooms back into it, so the two views read as one space.
// The same plane also carries camera glides: changing camera on a floor slides across the plan to the
// next room instead of cutting, so following someone through a door reads as one continuous shot.
// Through a door, the next room is docked against the doorway (see PlanDock) and the camera slides
// straight through it; only a jump to a room further away flies over the floor plan.
// Changing floor rides the lift: the floors in between are stacked along the shaft (stackFloors) and the
// camera travels straight up or down it, whether watching one room or the whole floor.

import { Creature } from './creature.ts';
import {
  overlaps, stackFloors, type FloorPlan, type PlanDock, type PlanDoor, type PlanRoom, type StackFloor,
} from './floorPlan.ts';
import type { EventListeners } from './monitorDom.ts';
import { followCameraTarget } from './monitorFollow.ts';
import { FloorRail } from './monitorOverviewRail.ts';
import type { MonitorSelection } from './monitorSelection.ts';
import { viewportFrame, type FloorZoom } from './monitorViewport.ts';
import type { Point, Rect } from './navMap.ts';
import {
  CAMERA_GLIDE, DrawBudget, LIFT_RIDE, LINK_STATES, OVERVIEW_ZOOM, clampView, easeInOutCubic, fitView, frameView, glideDuration,
  glidePath, interpolateView, levelAt, liftDuration, liftPath, linkState, pointAlong, polylineLength, sameView, scheduleTiles,
  screenRect, slidePath, toPlan, toScreen, zoomAbout, zoomLimits,
  type DoorLike, type GlidePath, type LinkState, type Size, type View,
} from './overviewView.ts';
import { Remains } from './remains.ts';
import type { Renderer } from './render.ts';
import type { Room } from './room.ts';
import { outline } from './roomShape.ts';
import { roomTitle } from './roomTitles.ts';
import type { CameraActor, World } from './world.ts';

/** Feel of the overview. Durations are in milliseconds. */
export const OVERVIEW_MOTION = {
  enter: 620,
  /** How long the watched feed zooms out alone before the rest of the floor fades in around it. */
  reveal: 140,
  dive: 560,
  level: 420,
  button: 240,
  /** Pointer travel before a press becomes a pan rather than a click. */
  dragThreshold: 4,
  /** Wheel delta (pixels) to zoom factor exponent. */
  wheel: 0.0016,
  /** Arrow-key pan, in screen pixels. */
  keyPan: 80,
  /** How long someone takes to cross a connector. */
  transit: 900,
  maxPulses: 48,
  /** How often room labels re-read titles and head counts. */
  labelRefresh: 250,
};

/** Room label detail by on-screen tile width. The first entry the tile is wide enough for wins. */
export const OVERVIEW_LABELS = [
  { minWidth: 190, detail: 'full' },
  { minWidth: 84, detail: 'compact' },
  { minWidth: 0, detail: 'minimal' },
] as const;

/** Feed refresh priority. Higher weights are redrawn more often when the frame budget is tight. */
const TILE_WEIGHT = { base: 0.35, occupied: 1, perOccupant: 0.15, viewed: 3, hovered: 4, tracked: 3 };

const SVG = 'http://www.w3.org/2000/svg';

export interface OverviewOptions {
  container: HTMLElement;
  screen: HTMLElement;
  world: World;
  plans: ReadonlyMap<number, FloorPlan>;
  listeners: EventListeners;
  selection: MonitorSelection;
  /** A renderer of its own; it is pointed at each tile's canvas in turn. */
  renderer: Renderer;
  currentRoom(): Room;
  /** Where the live feed is on the screen right now (screen-local pixels). */
  feedFrame(): Rect | null;
  /** Feed overlays (like the vitals HUD) that a fitted floor should not tuck feeds under. */
  overlays?: HTMLElement[];
  /** The overview can't open while something else owns the feed (carrying someone, editing). */
  allowed(): boolean;
  /** About to open: drop drags, pans and hovers on the feed. */
  opening(): void;
  /** Shows `room` on the main feed, quietly (the dive was the transition). */
  show(room: Room): void;
  /** Shows another floor: the overview stays open and rides the lift there. */
  changeLevel(level: number): void;
  /** Selection, follow and pickup highlight colours from the feed. */
  highlights(): Map<CameraActor | Remains, string>;
  /** Opened, closed, zoomed or changed floor. */
  changed(): void;
}

interface Tile {
  room: Room;
  rect: PlanRoom;
  deck: Deck;
  button: HTMLButtonElement;
  canvas: HTMLCanvasElement;
  frame: HTMLElement;
  code: HTMLElement;
  title: HTMLElement;
  count: HTMLElement;
  chips: HTMLElement;
  drawnAt: number;
  occupants: number;
  detail: string;
  state: string;
}

interface Connector {
  element: SVGElement;
  doors: (DoorLike | undefined)[];
  state: LinkState | null;
}

interface Pulse {
  points: Point[];
  start: number;
  duration: number;
  element: HTMLElement;
}

/**
 * One floor's plan on the plane: its feeds, connectors and labels. The plane's coordinates are the
 * home floor's plan; during a lift ride other floors are stacked above and below it at `offset`.
 */
interface Deck {
  level: number;
  plan: FloorPlan;
  element: HTMLElement;
  /** Its room frames and bank labels, in the screen-space label layer. */
  labels: HTMLElement;
  tiles: Map<string, Tile>;
  connectors: Connector[];
  bankLabels: { rect: Rect; element: HTMLElement }[];
  offset: Point;
}

/** A lift ride in progress: the floors stacked along the shaft, from the home floor to `to`. */
interface Lift {
  to: Deck;
  /** Every floor on the way, home and destination included. */
  decks: Deck[];
  /** The feeds on show: whole floors, or only the lift's stops riding from one room to another. */
  shown: Tile[];
  /** Where each floor sits on the axis of travel, for the floor indicator. */
  floors: { level: number; y: number }[];
  shaft: HTMLElement;
  /** Floor numbers beside the shaft, in screen space, at the plan point where each floor meets it. */
  markers: { element: HTMLElement; at: Point }[];
}

type GlideMode = 'fly' | 'dock' | 'lift';

/** How the camera moves for each kind of glide. */
const GLIDE_PATHS: Record<GlideMode, (from: View, to: View, screen: Size) => GlidePath> = {
  fly: glidePath,
  dock: slidePath,
  lift: liftPath,
};

interface Transition {
  from: View;
  to: View;
  focus: Point;
  start: number;
  duration: number;
  /** Follows this path instead of zooming about `focus` (a lift ride). */
  path?: GlidePath;
  done?: () => void;
}

/** A camera glide in flight: from wherever the camera was to `room`'s live feed. */
interface Glide {
  room: Room;
  from: View;
  start: number;
  duration: number;
  /** Flying over the floor plan, sliding through a door between docked rooms, or riding the lift. */
  mode: GlideMode;
  /** The other rooms have started fading out for the hand-off. */
  landing: boolean;
}

interface Press {
  id: number;
  start: Point;
  view: View;
  moved: boolean;
}

/** The site's animation switch (which also follows the reduced-motion preference) or the OS setting. */
const reducedMotion = () => document.documentElement.dataset.animations === 'off' ||
  (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, parent?: Element) => {
  const node = document.createElement(tag);
  node.className = className;
  parent?.append(node);
  return node;
};
const setText = (node: HTMLElement, text: string) => {
  if (node.textContent !== text) node.textContent = text;
};

export class FloorOverview implements FloorZoom {
  active = false;

  private readonly options: OverviewOptions;
  private readonly plane: HTMLElement;
  private readonly labelLayer: HTMLElement;
  private readonly pinLayer: HTMLElement;
  private readonly rideLayer: HTMLElement;
  private readonly liftPanel: HTMLElement;
  private readonly heading: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly hud: HTMLElement;
  private readonly rail: FloorRail;
  private readonly tip: HTMLElement;
  private readonly budget = new DrawBudget();
  /** The floor the plane is laid out around; the one on show unless a lift ride is under way. */
  private deck: Deck | null = null;
  private lift: Lift | null = null;
  private pulses: Pulse[] = [];
  private pins = new Map<string, HTMLElement>();
  private lastRooms = new Map<CameraActor, Room>();
  /** The camera watched last frame, so a floor change knows which lift it was taken from. */
  private watched: Room | null = null;
  private view: View = { scale: 1, x: 0, y: 0 };
  private applied: View | null = null;
  private size: Size = { width: 0, height: 0 };
  private fitted = true;
  private transition: Transition | null = null;
  private diving: Room | null = null;
  private glide: Glide | null = null;
  /** Rooms shown during a docked glide, each moved this far from its place on the plan. */
  private docked = new Map<Tile, Point>();
  private press: Press | null = null;
  private suppressClick = false;
  private hovered: { tile: Tile; actor: CameraActor | null; client: Point } | null = null;
  private lastFrame = 0;
  private labelsAt = -Infinity;
  private revealAt = 0;

  constructor(options: OverviewOptions) {
    this.options = options;
    const { container, listeners } = options;
    container.hidden = true;
    container.tabIndex = -1;
    container.setAttribute('role', 'application');
    container.setAttribute('aria-roledescription', 'floor overview');
    this.plane = el('div', 'monitor-overview-plane', container);
    this.labelLayer = el('div', 'monitor-overview-labels', container);
    this.labelLayer.setAttribute('aria-hidden', 'true');
    this.pinLayer = el('div', 'monitor-overview-pins', container);
    this.pinLayer.setAttribute('aria-hidden', 'true');
    this.rideLayer = el('div', 'monitor-overview-ride', container);
    this.rideLayer.setAttribute('aria-hidden', 'true');
    this.liftPanel = el('div', 'monitor-overview-lift', this.rideLayer);
    el('span', 'monitor-overview-lift-arrow', this.liftPanel);
    el('span', 'monitor-overview-lift-level', this.liftPanel);

    const hud = this.hud = el('div', 'monitor-overview-hud', container);
    this.heading = el('strong', 'monitor-overview-heading', hud);
    this.stats = el('span', 'monitor-overview-stats', hud);
    const legend = el('ul', 'monitor-overview-legend', hud);
    legend.setAttribute('aria-label', 'Door states');
    for (const state of LINK_STATES) {
      const item = el('li', `is-${state.id}`, legend);
      item.textContent = state.label;
    }
    const hint = el('p', 'monitor-overview-hint', container);
    hint.textContent = 'Scroll to zoom · drag to pan · click a feed to open it · double-click someone to follow · PgUp/PgDn floors · Esc to return';
    this.rail = new FloorRail(container, [...options.plans.keys()], listeners, (level) => this.requestLevel(level));
    this.tip = el('div', 'monitor-overview-tip', container);
    this.tip.hidden = true;
    this.tip.setAttribute('aria-hidden', 'true');

    listeners.listen(container, 'pointerdown', (event) => this.onPointerDown(event as PointerEvent));
    listeners.listen(container, 'pointermove', (event) => this.onPointerMove(event as PointerEvent));
    listeners.listen(container, 'pointerup', (event) => this.onPointerUp(event as PointerEvent));
    listeners.listen(container, 'pointercancel', (event) => this.onPointerUp(event as PointerEvent));
    listeners.listen(container, 'pointerleave', () => this.setHover(null));
    listeners.listen(container, 'click', (event) => this.onClick(event as MouseEvent));
    listeners.listen(container, 'dblclick', (event) => this.onDoubleClick(event as MouseEvent));
    listeners.listen(container, 'wheel', (event) => this.onWheel(event as WheelEvent), { passive: false });
    listeners.listen(container, 'keydown', (event) => this.onKeyDown(event as KeyboardEvent));
  }

  // --- FloorZoom ------------------------------------------------------------

  /** Floor on show, or null before the first opening. */
  get level(): number | null {
    return this.deck?.level ?? null;
  }

  private get plan(): FloorPlan | null {
    return this.deck?.plan ?? null;
  }

  /** The home floor's feeds. */
  private get tiles(): ReadonlyMap<string, Tile> {
    return this.deck?.tiles ?? new Map();
  }

  /** Every feed on the plane, on whichever floor. */
  /** Mid-dive or mid-ride, when the viewer's pans, zooms and picks wait. */
  private get busy(): boolean {
    return !!this.diving || !!this.lift;
  }

  private allTiles(): Tile[] {
    return (this.lift?.decks ?? (this.deck ? [this.deck] : [])).flatMap((deck) => [...deck.tiles.values()]);
  }

  get available() {
    return this.options.plans.has(this.options.currentRoom().level) && this.options.allowed();
  }

  get canZoomOut() {
    return this.active && this.view.scale > this.limits().min * 1.001;
  }

  get canReset() {
    return this.active && !this.fitted;
  }

  /** Zooms out of the watched feed until the whole floor is in view. */
  enter() {
    if (this.active || !this.available) return;
    // Zooming out mid-glide starts from the camera being glided to.
    if (this.glide) this.close();
    const room = this.options.currentRoom();
    this.options.opening();
    this.measure();
    this.build(room.level);
    const tile = this.tiles.get(room.id);
    const feed = this.options.feedFrame();
    const zooming = Boolean(tile && feed) && !reducedMotion();
    // Focus before the container is shown, so the first style the other feeds ever get is hidden and they fade in.
    if (zooming) this.focusOn(tile!);
    this.active = true;
    this.options.container.hidden = false;
    this.options.screen.classList.add('is-overview');
    const fit = this.fit();
    this.drawAll(performance.now());
    if (zooming) {
      this.revealAt = performance.now() + OVERVIEW_MOTION.reveal;
      this.setView(frameView(tile!.rect, feed!));
      this.animate(fit, OVERVIEW_MOTION.enter, centre(tile!.rect));
    } else {
      this.setView(fit);
    }
    this.fitted = true;
    this.options.container.focus({ preventScroll: true });
    this.options.changed();
  }

  zoomIn() {
    this.zoomBy(OVERVIEW_ZOOM.step, this.screenCentre(), true);
  }

  zoomOut() {
    this.zoomBy(1 / OVERVIEW_ZOOM.step, this.screenCentre(), true);
  }

  /** Back to the whole floor. */
  reset() {
    if (!this.active || this.busy) return;
    this.fitted = true;
    this.animate(this.fit(), OVERVIEW_MOTION.button, this.planCentre());
    this.options.changed();
  }

  // --- Leaving ---------------------------------------------------------------

  /** Zooms into `room` until it fills the feed, then hands the screen back to the live camera. */
  dive(room: Room) {
    if (!this.active) return;
    if (this.lift) this.landLift();
    if (room.level !== this.level) this.showLevel(room.level);
    const tile = this.tiles.get(room.id);
    if (!tile || reducedMotion()) {
      this.finish(room);
      return;
    }
    this.diving = room;
    this.setHover(null);
    this.focusOn(tile);
    const frame = viewportFrame(room, this.size, 1, { x: 0.5, y: 0.5 });
    const target = frameView(tile.rect, { x: frame.left, y: frame.top, w: frame.width, h: frame.height });
    this.animate(target, OVERVIEW_MOTION.dive, centre(tile.rect), () => this.finish(room));
  }

  /** Closes at once, without the zoom (e.g. jumping to a camera from an incident). */
  close() {
    if (!this.showing) return;
    // A ride cut short lands at once, so the plane is left around the floor now being watched.
    if (this.lift) this.landLift();
    this.active = false;
    this.diving = null;
    this.glide = null;
    for (const tile of this.docked.keys()) this.undock(tile);
    this.transition = null;
    this.press = null;
    this.setHover(null);
    for (const pulse of this.pulses) pulse.element.remove();
    this.pulses = [];
    this.lastRooms.clear();
    this.options.container.hidden = true;
    this.revealAt = 0;
    this.lastFrame = 0;
    this.options.container.classList.remove('is-focus', 'is-glide', 'is-riding');
    this.options.container.removeAttribute('aria-hidden');
    this.options.screen.classList.remove('is-overview', 'is-gliding');
    this.options.changed();
  }

  private finish(room: Room) {
    this.options.show(room);
    const focused = this.options.container.contains(document.activeElement);
    this.close();
    if (focused) this.options.screen.querySelector<HTMLElement>('[data-monitor-stage]')?.focus({ preventScroll: true });
  }

  /** The feed heading while the overview is open. */
  get title() {
    const deck = this.lift?.to ?? this.deck;
    const tiles = deck?.tiles.size ?? 0;
    return `Level ${deck?.level} · Floor overview · ${tiles} camera${tiles === 1 ? '' : 's'}`;
  }

  // --- Gliding between cameras -------------------------------------------------------

  /** On screen at all: the overview proper, or a glide between two cameras. */
  get showing() {
    return this.active || !!this.glide;
  }

  /**
   * Moves the camera from the watched feed to `room`'s instead of cutting. Through a door, the two
   * rooms are docked doorway to doorway and the camera slides straight through; to a room further
   * away it flies over the floor plan. `commit` switches the live camera and runs at once, so the
   * file, doors and heading move on straight away; only the picture travels. Returns false when a
   * glide doesn't apply (another floor, motion off, the overview open, or a jump away mid-slide), and
   * the caller cuts as before. A new glide mid-flight carries on from wherever the camera is.
   */
  glideTo(room: Room, commit: () => void): boolean {
    const viewed = this.options.currentRoom();
    if (this.active || reducedMotion() || !this.options.allowed()) return false;
    if (!this.options.plans.has(room.level) || !this.options.plans.has(viewed.level)) return false;
    if (room === viewed) return !!this.glide;
    // A lift ride is one continuous shot: being asked somewhere else on the way cuts.
    if (this.glide?.mode === 'lift') {
      this.close();
      return false;
    }
    if (room.level !== viewed.level) return this.rideTo(room, commit);
    const now = performance.now();
    const fresh = !this.glide;
    if (fresh) this.build(room.level);
    const source = this.tiles.get(viewed.id);
    const target = this.tiles.get(room.id);
    const feed = this.options.feedFrame();
    // Docked rooms only make sense among themselves, so a fly-over never turns into a slide or back.
    const dock = this.glide?.mode === 'fly' ? undefined : this.dockBetween(viewed, room);
    if (!source || !target || !feed || (this.glide?.mode === 'dock' && !dock)) {
      this.close();
      return false;
    }
    let from = this.view;
    if (fresh) {
      from = this.startGlide(source, feed, now);
      if (dock) {
        this.docked.set(source, { x: 0, y: 0 });
        // Let the hidden state reach the screen, so the next room fades in rather than popping.
        void this.options.container.offsetWidth;
      } else {
        // For a fly-over the rest of the floor fades in around the watched room as the camera moves.
        this.revealAt = now + OVERVIEW_MOTION.reveal;
      }
    }
    if (dock) this.dock(target, source, dock);
    commit();
    const mode = dock ? 'dock' : 'fly';
    const to = this.glideTarget(room) ?? from;
    const duration = glideDuration(GLIDE_PATHS[mode](from, to, this.size).length);
    this.glide = { room, from, start: now, duration, mode, landing: false };
    this.drawTile(target, now, this.highlights());
    return true;
  }

  /**
   * Shows the plane in chrome-less glide mode, exactly over the watched feed, with only `source` drawn
   * (what comes into view next is drawn first). Returns the view it starts from.
   */
  private startGlide(source: Tile, feed: Rect, now: number): View {
    this.measure();
    const from = frameView(this.placed(source), feed);
    this.setView(from);
    this.applyView();
    this.focusOn(source);
    for (const other of this.allTiles()) other.drawnAt = -1;
    this.drawTile(source, now, this.highlights());
    const { container, screen } = this.options;
    container.classList.add('is-glide');
    container.setAttribute('aria-hidden', 'true');
    container.hidden = false;
    screen.classList.add('is-gliding');
    return from;
  }

  /** Rides the lift from the watched room to `room` on another floor, past the lift's stops on the way (see glideTo). */
  private rideTo(room: Room, commit: () => void): boolean {
    if (this.glide) this.close();
    const viewed = this.options.currentRoom();
    const feed = this.options.feedFrame();
    this.build(viewed.level);
    const source = this.tiles.get(viewed.id);
    if (!source || !feed) return false;
    const lift = this.stackLift(room.level, viewed, room, false);
    const target = lift.to.tiles.get(room.id);
    if (!target) {
      this.dropLift();
      return false;
    }
    const now = performance.now();
    const from = this.startGlide(source, feed, now);
    this.focusOn(...lift.shown);
    this.options.container.classList.add('is-riding');
    commit();
    this.glide = { room, from, start: now, duration: liftDuration(room.level - viewed.level), mode: 'lift', landing: false };
    this.drawTile(target, now, this.highlights());
    return true;
  }

  /** The door from one room straight into another, if they share one. */
  private dockBetween(from: Room, to: Room): PlanDock | undefined {
    return this.plan?.docks.find((dock) => dock.from.room === from.id && dock.to.room === to.id);
  }

  /** Where a tile is drawn: its place on its floor's plan, or beside the doorway it's docked to. */
  private placed(tile: Tile): Rect {
    const offset = this.docked.get(tile) ?? { x: 0, y: 0 };
    const deck = tile.deck.offset;
    return { x: tile.rect.x + deck.x + offset.x, y: tile.rect.y + deck.y + offset.y, w: tile.rect.w, h: tile.rect.h };
  }

  /** A room's feed on any floor on the plane. */
  private tileOf(id: string): Tile | undefined {
    return this.tiles.get(id) ?? this.lift?.decks.find((deck) => deck.tiles.has(id))?.tiles.get(id);
  }

  /**
   * Moves `tile` against `beside`'s doorway and shows only the rooms of this run of doors. Earlier
   * rooms it would land on are dropped (a corridor turning back on itself), they're behind the camera.
   */
  private dock(tile: Tile, beside: Tile, dock: PlanDock) {
    const anchor = this.placed(beside);
    const offset = { x: anchor.x + dock.offset.x - tile.rect.x, y: anchor.y + dock.offset.y - tile.rect.y };
    this.docked.set(tile, offset);
    tile.button.style.translate = offset.x || offset.y ? `${offset.x}px ${offset.y}px` : '';
    this.clipToShape(beside);
    this.clipToShape(tile);
    const rect = this.placed(tile);
    for (const other of this.docked.keys()) {
      if (other !== tile && other !== beside && overlaps(rect, this.placed(other))) this.undock(other);
    }
    this.focusOn(...this.docked.keys());
  }

  /** Puts a docked tile back on its place on the plan. */
  private undock(tile: Tile) {
    this.docked.delete(tile);
    Object.assign(tile.button.style, { translate: '', clipPath: '' });
  }

  /** Docked rooms are pressed together by their painted art, so each one's void mustn't cover the other. */
  private clipToShape(tile: Tile) {
    const { room } = tile;
    tile.button.style.clipPath = room.shape
      ? `polygon(${outline(room).map((point) => `${point.x}px ${point.y}px`).join(', ')})`
      : '';
  }

  /** The view that puts `room`'s tile exactly where its live feed is now (it follows a moving follow target). */
  private glideTarget(room: Room): View | null {
    const tile = this.tileOf(room.id);
    const feed = this.options.feedFrame();
    return tile && feed ? frameView(this.placed(tile), feed) : null;
  }

  /** Moves the camera along the glide. Returns false once it has landed and handed back to the feed. */
  private stepGlide(glide: Glide, now: number): boolean {
    const t = Math.min(1, (now - glide.start) / glide.duration);
    const to = this.glideTarget(glide.room);
    if (!to || t >= 1) {
      this.close();
      return false;
    }
    const path = GLIDE_PATHS[glide.mode](glide.from, to, this.size);
    this.setView(path.at(easeInOutCubic(t)));
    if (!glide.landing && now >= glide.start + glide.duration - CAMERA_GLIDE.fade) {
      glide.landing = true;
      this.focusOn(this.tileOf(glide.room.id)!);
    }
    return true;
  }

  // --- Riding the lift ------------------------------------------------------------

  /**
   * Builds every floor from the home floor to `level` and stacks them along a lift shaft, which the
   * camera then rides. `from` and `to` are the rooms at either end (the floors are lined up on their
   * lifts when they have them). With `whole`, every floor's whole plan is on show; otherwise only the
   * rooms at either end and the lift's stops in between.
   */
  private stackLift(level: number, from: Room | null, to: Room | null, whole: boolean): Lift {
    const home = this.deck!;
    const step = Math.sign(level - home.level);
    const decks = [home];
    for (let at = home.level + step; step && at !== level + step; at += step) {
      if (this.options.plans.has(at)) decks.push(this.createDeck(at));
    }
    const target = decks[decks.length - 1];
    const shaft = shaftBetween(home, target, from, to);
    const anchors = new Map(decks.map((deck) => {
      const own = deck === home ? from : deck === target ? to : null;
      const ownTile = own ? deck.tiles.get(own.id) : undefined;
      const onShaft = [...deck.tiles.values()].find((tile) => shaft && tile.room.elevator?.shaft === shaft);
      // Whole floors line up on the shared lift; a single room is its own end of the ride.
      const anchor = whole ? (ownTile?.room.elevator?.shaft === shaft && ownTile) || onShaft : ownTile ?? onShaft;
      return [deck, anchor];
    }));
    const floors: StackFloor[] = decks.map((deck) => {
      const anchor = anchors.get(deck);
      const bounds = whole ? { x: 0, y: 0, w: deck.plan.width, h: deck.plan.height } : anchor?.rect ?? { x: 0, y: 0, w: 0, h: 0 };
      return { level: deck.level, bounds, shaft: anchor ? shaftLine(anchor) : whole ? deck.plan.width / 2 : 0 };
    });
    const offsets = stackFloors(floors, home.level, LIFT_RIDE.gap);
    for (const deck of decks) this.moveDeck(deck, offsets.get(deck.level)!);

    // The shaft runs through the whole stack, behind the floors, with each floor's number beside it.
    const placedFloors = floors.map((floor) => {
      const offset = offsets.get(floor.level)!;
      return { level: floor.level, top: floor.bounds.y + offset.y, bottom: floor.bounds.y + floor.bounds.h + offset.y };
    });
    const homeAnchor = anchors.get(home);
    const width = homeAnchor?.room.elevator?.w ?? LIFT_RIDE.shaftWidth;
    const x = floors[0].shaft - width / 2;
    const top = Math.min(...placedFloors.map((floor) => floor.top)) - LIFT_RIDE.gap / 2;
    const bottom = Math.max(...placedFloors.map((floor) => floor.bottom)) + LIFT_RIDE.gap / 2;
    const shaftElement = el('div', 'monitor-overview-shaft');
    Object.assign(shaftElement.style, { left: `${x}px`, top: `${top}px`, width: `${width}px`, height: `${bottom - top}px` });
    this.plane.prepend(shaftElement);
    const markers = placedFloors.map((floor) => {
      const element = el('span', 'monitor-overview-shaft-level', this.rideLayer);
      element.textContent = `L${floor.level}`;
      return { element, at: { x: x + width, y: (floor.top + floor.bottom) / 2 } };
    });

    const lift: Lift = {
      to: target,
      decks,
      shown: whole ? decks.flatMap((deck) => [...deck.tiles.values()]) : [...anchors.values()].filter((tile): tile is Tile => !!tile),
      floors: placedFloors.map((floor) => ({ level: floor.level, y: (floor.top + floor.bottom) / 2 })),
      shaft: shaftElement,
      markers,
    };
    this.lift = lift;
    return lift;
  }

  /** Ends a ride on its destination floor, which becomes the home floor the plane is laid out around. */
  private landLift() {
    const lift = this.lift;
    if (!lift) return;
    this.lift = null;
    const { x, y } = lift.to.offset;
    this.view = { scale: this.view.scale, x: this.view.x + x * this.view.scale, y: this.view.y + y * this.view.scale };
    this.transition = null;
    for (const deck of lift.decks) if (deck !== lift.to) this.removeDeck(deck);
    this.moveDeck(lift.to, { x: 0, y: 0 });
    this.deck = lift.to;
    this.sizePlane();
    lift.shaft.remove();
    for (const marker of lift.markers) marker.element.remove();
    this.applied = null;
    this.labelsAt = -Infinity;
    this.options.container.classList.remove('is-riding');
    this.options.changed();
  }

  /** Abandons a ride that couldn't start, leaving the plane as it was. */
  private dropLift() {
    if (!this.lift) return;
    this.lift.to = this.deck!;
    this.landLift();
  }

  /** Brings `level` up in the open overview by riding the lift there (or at once, with motion off). */
  private changeFloor(level: number, from: Room | null) {
    if (!this.options.plans.has(level)) return;
    if (reducedMotion() || !this.deck) {
      this.showLevel(level);
      return;
    }
    const steps = level - this.deck.level;
    const lift = this.stackLift(level, from, this.options.currentRoom(), true);
    this.fitted = true;
    this.setHover(null);
    // Fitted before the ride hides the HUD, so the floor lands clear of it.
    const to = this.fit(lift.to);
    this.options.container.classList.add('is-riding');
    for (const tile of lift.shown) if (tile.deck !== this.deck) tile.drawnAt = -1;
    const now = performance.now();
    this.transition = {
      from: this.view, to, focus: this.planCentre(), start: now, duration: liftDuration(steps),
      path: liftPath(this.view, to, this.size), done: () => this.landLift(),
    };
    this.refreshLabels(this.options.currentRoom());
    this.options.changed();
  }

  /** A floor asked for from the rail or the keyboard; the monitor picks the camera and the ride follows. */
  private requestLevel(level: number) {
    if (level !== (this.lift?.to ?? this.deck)?.level && this.options.plans.has(level)) this.options.changeLevel(level);
  }

  /** The next floor up (-1) or down (+1) from the one on show or being ridden to. */
  private neighbourLevel(step: -1 | 1): number | undefined {
    const levels = [...this.options.plans.keys()].sort((a, b) => a - b);
    const current = (this.lift?.to ?? this.deck)?.level;
    return current === undefined ? undefined : levels[levels.indexOf(current) + step];
  }

  /** Where the camera is in the building, as a level that falls between two floors mid-ride. */
  private cameraLevel(): number {
    if (!this.lift) return this.level ?? 0;
    return levelAt(this.lift.floors, toPlan(this.view, this.screenCentre()).y);
  }

  /** Floor numbers beside the shaft, the lift's floor indicator and the rail's car follow the camera. */
  private placeRide() {
    const level = this.cameraLevel();
    if (this.lift) {
      for (const marker of this.lift.markers) {
        const point = toScreen(this.view, marker.at);
        marker.element.style.transform = `translate(${point.x}px, ${point.y}px)`;
      }
      const down = this.lift.to.level > this.lift.decks[0].level;
      setText(this.liftPanel.firstElementChild as HTMLElement, down ? '▼' : '▲');
      setText(this.liftPanel.lastElementChild as HTMLElement, `L${Math.round(level)}`);
    }
    if (this.active) this.rail.moveCar(level);
  }

  // --- Frame -----------------------------------------------------------------

  /** Advances animations and redraws as many feeds as the frame budget allows. */
  frame(now = performance.now()) {
    if (!this.showing) return;
    if (this.lastFrame) this.budget.frame(now - this.lastFrame);
    this.lastFrame = now;
    const viewed = this.options.currentRoom();
    const before = this.watched ?? viewed;
    this.watched = viewed;
    if (this.revealAt && now >= this.revealAt) {
      this.revealAt = 0;
      this.options.container.classList.remove('is-focus');
    }
    if (this.glide) {
      if (!this.stepGlide(this.glide, now)) return;
      this.applyView();
      // Docked and stacked rooms are out of their places on the plan, so its connectors and transit blips don't apply.
      if (this.glide.mode === 'fly') {
        this.trackTransits(now);
        this.updateConnectors();
        this.placePulses(now);
      }
      this.placeRide();
      this.placePins();
      const shown = this.glide.mode === 'dock' ? [...this.docked.keys()] : this.glide.mode === 'lift' ? this.lift?.shown : undefined;
      this.drawTiles(now, viewed, shown);
      return;
    }
    // A floor picked while the overview is open (rail, keys, the floor buttons) is ridden to.
    if (!this.diving && !this.lift && viewed.level !== this.level) this.changeFloor(viewed.level, before);
    if (!this.lift && this.measure()) this.setView(this.fitted ? this.fit() : this.clamp(this.view));
    if (this.transition) {
      const transition = this.transition;
      const t = transition.duration > 0 ? Math.min(1, (now - transition.start) / transition.duration) : 1;
      const eased = easeInOutCubic(t);
      this.setView(transition.path ? transition.path.at(eased) : interpolateView(transition.from, transition.to, eased, transition.focus));
      if (t >= 1) {
        this.transition = null;
        transition.done?.();
        if (!this.active) return;
      }
    }
    this.applyView();
    this.updateConnectors();
    if (now - this.labelsAt >= OVERVIEW_MOTION.labelRefresh) {
      this.labelsAt = now;
      // Overlays come and go (selecting someone shows vitals); a fitted floor moves out from under them.
      if (this.fitted && !this.transition && !this.diving && !this.lift) {
        const fit = this.fit();
        if (!sameView(fit, this.view)) this.animate(fit, OVERVIEW_MOTION.button, this.planCentre());
      }
      this.refreshLabels(viewed);
    }
    if (this.lift) {
      this.placeRide();
    } else {
      this.trackTransits(now);
      this.placeLabels();
      this.placePulses(now);
      this.placeRide();
    }
    this.placePins();
    this.drawTiles(now, viewed, this.lift?.shown);
  }

  // --- Building a floor ------------------------------------------------------

  /** Shows `level` at once, fitted to the screen. */
  private showLevel(level: number) {
    if (!this.options.plans.has(level)) return;
    this.dropLift();
    this.build(level);
    this.fitted = true;
    this.transition = null;
    this.setView(this.fit());
    this.drawAll(performance.now());
    this.options.changed();
  }

  /** Makes `level` the home floor the plane is laid out around. */
  private build(level: number) {
    if (this.deck?.level === level) return;
    this.dropLift();
    if (this.deck) this.removeDeck(this.deck);
    for (const pulse of this.pulses) pulse.element.remove();
    this.pulses = [];
    this.pinLayer.replaceChildren();
    this.pins.clear();
    this.lastRooms.clear();
    this.applied = null;
    this.deck = this.createDeck(level);
    this.sizePlane();
    this.labelsAt = -Infinity;
  }

  private sizePlane() {
    const plan = this.plan;
    if (!plan) return;
    this.plane.style.width = `${plan.width}px`;
    this.plane.style.height = `${plan.height}px`;
  }

  /** Builds one floor's feeds, connectors and labels on the plane, at the plane's origin. */
  private createDeck(level: number): Deck {
    const plan = this.options.plans.get(level)!;
    const { world } = this.options;
    const element = el('div', 'monitor-overview-deck', this.plane);
    element.style.width = `${plan.width}px`;
    element.style.height = `${plan.height}px`;
    const links = svg('svg', 'monitor-overview-links', element);
    links.setAttribute('viewBox', `0 0 ${plan.width} ${plan.height}`);
    links.setAttribute('width', String(plan.width));
    links.setAttribute('height', String(plan.height));
    const tileLayer = el('div', 'monitor-overview-tiles', element);
    const labels = el('div', 'monitor-overview-deck-labels', this.labelLayer);
    const deck: Deck = { level, plan, element, labels, tiles: new Map(), connectors: [], bankLabels: [], offset: { x: 0, y: 0 } };

    for (const bank of plan.banks) {
      const outline = svg('rect', 'monitor-overview-bank', links);
      const pad = 14;
      outline.setAttribute('x', String(bank.x - pad));
      outline.setAttribute('y', String(bank.y - pad));
      outline.setAttribute('width', String(bank.w + pad * 2));
      outline.setAttribute('height', String(bank.h + pad * 2));
      outline.setAttribute('rx', '10');
      if (bank.label) {
        const label = el('span', 'monitor-overview-bank-label', labels);
        label.textContent = bank.label;
        deck.bankLabels.push({ rect: { x: bank.x - pad, y: bank.y - pad, w: bank.w + pad * 2, h: bank.h + pad * 2 }, element: label });
      }
    }

    const doorOf = (end: PlanDoor): DoorLike | undefined => {
      const door = world.room(end.room)?.doors.find((candidate) => candidate.id === end.door);
      return door && world.passageDoorFor(door);
    };
    for (const link of plan.links) {
      const line = svg('polyline', 'monitor-overview-link', links);
      line.setAttribute('points', link.points.map((point) => `${point.x},${point.y}`).join(' '));
      deck.connectors.push({ element: line, doors: [doorOf(link.from), doorOf(link.to)], state: null });
    }
    for (const stub of plan.stubs) {
      const [a, b] = stub.points;
      const line = svg('line', 'monitor-overview-stub', links);
      line.setAttribute('x1', String(a.x));
      line.setAttribute('y1', String(a.y));
      line.setAttribute('x2', String(b.x));
      line.setAttribute('y2', String(b.y));
      deck.connectors.push({ element: line, doors: [doorOf(stub)], state: null });
    }

    for (const rect of plan.rooms) {
      const room = world.room(rect.id);
      if (!room) continue;
      const button = el('button', 'monitor-overview-tile', tileLayer);
      button.type = 'button';
      button.dataset.overviewTile = room.id;
      Object.assign(button.style, { left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px` });
      const canvas = el('canvas', 'monitor-overview-feed', button);
      canvas.width = room.width;
      canvas.height = room.height;
      const frame = el('div', 'monitor-overview-room', labels);
      const bar = el('div', 'monitor-overview-bar', frame);
      const code = el('span', 'monitor-overview-code', bar);
      const title = el('span', 'monitor-overview-title', bar);
      const count = el('span', 'monitor-overview-count', bar);
      const chips = el('span', 'monitor-overview-chips', frame);
      code.textContent = room.camera;
      deck.tiles.set(room.id, {
        room, rect, deck, button, canvas, frame, code, title, count, chips, drawnAt: -1, occupants: 0, detail: '', state: '',
      });
    }
    return deck;
  }

  private moveDeck(deck: Deck, offset: Point) {
    deck.offset = offset;
    deck.element.style.translate = offset.x || offset.y ? `${offset.x}px ${offset.y}px` : '';
  }

  private removeDeck(deck: Deck) {
    deck.element.remove();
    deck.labels.remove();
    for (const tile of deck.tiles.values()) this.docked.delete(tile);
    if (this.hovered?.tile.deck === deck) this.setHover(null);
  }

  // --- View --------------------------------------------------------------------

  private measure(): boolean {
    const { clientWidth: width, clientHeight: height } = this.options.container.clientWidth
      ? this.options.container : this.options.screen;
    if (width === this.size.width && height === this.size.height) return false;
    this.size = { width, height };
    return true;
  }

  private limits() {
    return this.plan ? zoomLimits(this.plan, this.size) : { min: 1, max: 1, fit: 1 };
  }

  /** The view that fits `deck`'s whole floor on screen, clear of the floor rail and any covering overlays. */
  private fit(deck = this.deck): View {
    if (!deck) return this.view;
    const right = this.rail.element.offsetWidth ? this.rail.element.offsetWidth + OVERVIEW_ZOOM.margin : 0;
    const plain = fitView(deck.plan, this.size, OVERVIEW_ZOOM.margin, 0, right);
    const top = this.coveredTop(plain, deck);
    const local = top ? fitView(deck.plan, this.size, OVERVIEW_ZOOM.margin, top, right) : plain;
    // Fitted in the floor's own space, then moved to wherever it sits on the plane.
    return { scale: local.scale, x: local.x - deck.offset.x * local.scale, y: local.y - deck.offset.y * local.scale };
  }

  /** How far down the corner overlays reach, if any would cover `deck`'s feeds in `view` (floor space); otherwise 0. */
  private coveredTop(view: View, deck: Deck): number {
    const origin = this.options.container.getBoundingClientRect();
    let top = 0;
    for (const overlay of [this.hud, ...(this.options.overlays ?? [])]) {
      if (getComputedStyle(overlay).visibility === 'hidden') continue;
      const box = overlay.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const area = { x: box.left - origin.left, y: box.top - origin.top, w: box.width, h: box.height };
      const covers = [...deck.tiles.values()].some((tile) => overlapsRect(area, screenRect(view, tile.rect)));
      if (covers) top = Math.max(top, area.y + area.h);
    }
    return top;
  }

  private clamp(view: View): View {
    return this.plan ? clampView(view, this.plan, this.size) : view;
  }

  private setView(view: View) {
    this.view = view;
  }

  private applyView() {
    if (this.applied && sameView(this.applied, this.view)) return;
    this.applied = this.view;
    this.plane.style.transform = transformOf(this.view);
    const smooth = this.view.scale * (window.devicePixelRatio || 1) < 1;
    this.plane.classList.toggle('is-smooth', smooth);
  }

  private animate(to: View, duration: number, focus: Point, done?: () => void) {
    this.transition = { from: this.view, to, focus, start: performance.now(), duration: reducedMotion() ? 0 : duration, done };
  }

  private zoomBy(factor: number, anchor: Point, animated: boolean) {
    if (!this.active || this.busy) return;
    const base = this.transition?.to ?? this.view;
    const next = this.clamp(zoomAbout(base, factor, anchor, this.limits()));
    this.fitted = false;
    if (animated) this.animate(next, OVERVIEW_MOTION.button, toPlan(base, anchor));
    else {
      this.transition = null;
      this.setView(next);
    }
    this.options.changed();
  }

  private screenCentre(): Point {
    return { x: this.size.width / 2, y: this.size.height / 2 };
  }

  private planCentre(): Point {
    return toPlan(this.view, this.screenCentre());
  }

  /** Fades everything but `shown`, used for the zoom in and out of a feed and for docked glides. */
  private focusOn(...shown: Tile[]) {
    for (const other of this.allTiles()) {
      const focus = shown.includes(other);
      other.button.classList.toggle('is-focus', focus);
      other.frame.classList.toggle('is-focus', focus);
    }
    this.options.container.classList.add('is-focus');
  }

  // --- Live state ----------------------------------------------------------------

  private updateConnectors() {
    for (const connector of (this.lift?.decks ?? (this.deck ? [this.deck] : [])).flatMap((deck) => deck.connectors)) {
      const state = linkState(connector.doors.find(Boolean));
      if (state === connector.state) continue;
      if (connector.state) connector.element.classList.remove(`is-${connector.state}`);
      connector.element.classList.add(`is-${state}`);
      connector.state = state;
    }
  }

  /** Re-reads titles, head counts, power and breaches. Cheap, but no need to do it every frame. */
  private refreshLabels(viewed: Room) {
    const { world } = this.options;
    let total = 0;
    for (const tile of this.tiles.values()) {
      const { room } = tile;
      const actors = world.actorsIn(room);
      tile.occupants = actors.length;
      total += actors.length;
      const breach = world.creaturesIn(room).some((creature) => !creature.contained);
      const title = roomTitle(world, room);
      setText(tile.title, title);
      setText(tile.count, String(actors.length));
      const chips: string[] = [];
      if (breach) chips.push('Breach');
      if (room.power !== 'normal') chips.push(room.power === 'off' ? 'No power' : 'Backup power');
      if (tile.rect.elevator) chips.push('Lift');
      const state = [room === viewed && 'viewed', breach && 'breach', room.power !== 'normal' && `power-${room.power}`,
        !actors.length && 'empty'].filter(Boolean).join(' ');
      if (state !== tile.state) {
        tile.state = state;
        for (const name of ['viewed', 'breach', 'power-off', 'power-backup', 'empty']) {
          const on = state.split(' ').includes(name);
          tile.frame.classList.toggle(`is-${name}`, on);
          tile.button.classList.toggle(`is-${name}`, on);
        }
      }
      const chipText = chips.join(' · ');
      setText(tile.chips, chipText);
      tile.chips.hidden = !chipText;
      const names = actors.slice(0, 3).map((actor) => actor.character.name);
      const label = `${room.camera} · ${title}: ${actors.length ? `${actors.length} on camera` : 'empty'}${
        names.length ? ` (${names.join(', ')}${actors.length > names.length ? ', …' : ''})` : ''}${breach ? '. Containment breach' : ''}. Open this camera.`;
      if (tile.button.getAttribute('aria-label') !== label) tile.button.setAttribute('aria-label', label);
    }
    this.rail.update(world, (this.lift?.to ?? this.deck)?.level ?? 0);
    setText(this.heading, `Level ${this.level}`);
    setText(this.stats, `${this.tiles.size} camera${this.tiles.size === 1 ? '' : 's'} · ${total} on camera`);
    if (this.hovered) this.updateTip();
  }

  /** Room frames and title bars stay crisp in screen space while the plan scales under them. */
  private placeLabels() {
    for (const tile of this.tiles.values()) {
      const rect = screenRect(this.view, tile.rect);
      const style = tile.frame.style;
      style.transform = `translate(${rect.x}px, ${rect.y}px)`;
      style.width = `${rect.w}px`;
      style.height = `${rect.h}px`;
      const detail = OVERVIEW_LABELS.find((entry) => rect.w >= entry.minWidth)!.detail;
      if (detail !== tile.detail) {
        if (tile.detail) tile.frame.classList.remove(`is-${tile.detail}`);
        tile.frame.classList.add(`is-${detail}`);
        tile.detail = detail;
      }
    }
    for (const bank of this.deck?.bankLabels ?? []) {
      const rect = screenRect(this.view, bank.rect);
      bank.element.style.transform = `translate(${rect.x}px, ${rect.y}px) translateY(-100%)`;
      bank.element.hidden = rect.w < 120;
    }
  }

  /** Spots people crossing between rooms and sends a blip along the connector they used. */
  private trackTransits(now: number) {
    if (!this.plan) return;
    const { world } = this.options;
    const seen = new Set<CameraActor>();
    const actors: CameraActor[] = [...world.agents, ...world.creatures.filter((creature) => creature.onCamera)];
    for (const actor of actors) {
      seen.add(actor);
      const room = actor.room;
      const before = this.lastRooms.get(actor);
      this.lastRooms.set(actor, room);
      if (!before || before === room || room.level !== this.level || before.level !== this.level) continue;
      const link = this.plan.links.find((candidate) =>
        (candidate.from.room === before.id && candidate.to.room === room.id) ||
        (candidate.from.room === room.id && candidate.to.room === before.id));
      if (!link || this.pulses.length >= OVERVIEW_MOTION.maxPulses) continue;
      const points = link.from.room === before.id ? link.points : [...link.points].reverse();
      const element = el('span', 'monitor-overview-pulse', this.pinLayer);
      element.style.setProperty('--pulse', actor.character.tint);
      element.title = actor.character.name;
      const duration = Math.min(1600, Math.max(500, polylineLength(points) * 2.2)) * (OVERVIEW_MOTION.transit / 900);
      this.pulses.push({ points, start: now, duration, element });
    }
    for (const actor of this.lastRooms.keys()) if (!seen.has(actor)) this.lastRooms.delete(actor);
  }

  private placePulses(now: number) {
    this.pulses = this.pulses.filter((pulse) => {
      const t = (now - pulse.start) / pulse.duration;
      if (t >= 1) {
        pulse.element.remove();
        return false;
      }
      const point = toScreen(this.view, pointAlong(pulse.points, easeInOutCubic(t)));
      pulse.element.style.transform = `translate(${point.x}px, ${point.y}px)`;
      pulse.element.style.opacity = String(Math.min(1, (1 - t) * 4, t * 8));
      return true;
    });
  }

  /** Markers over the selected and followed people, so they can be found at any zoom. */
  private placePins() {
    const { selection, world, renderer } = this.options;
    const wanted = new Map<string, { actor: CameraActor; followed: boolean }>();
    if (selection.selected) wanted.set('selected', { actor: selection.selected, followed: selection.followed === selection.selected });
    if (selection.followed && selection.followed !== selection.selected) wanted.set('followed', { actor: selection.followed, followed: true });
    for (const [key, pin] of this.pins) {
      if (wanted.has(key)) continue;
      pin.remove();
      this.pins.delete(key);
    }
    for (const [key, { actor, followed }] of wanted) {
      const target = followCameraTarget(world, actor);
      const tile = target && this.tileOf(target.room.id);
      let pin = this.pins.get(key);
      if (!tile || !target) {
        if (pin) pin.hidden = true;
        continue;
      }
      if (!pin) {
        pin = el('span', 'monitor-overview-pin', this.pinLayer);
        el('span', 'monitor-overview-pin-name', pin);
        this.pins.set(key, pin);
      }
      let point: Point;
      if (target.subject instanceof Remains) point = { x: target.subject.x, y: target.subject.y };
      else {
        renderer.attach(tile.canvas, tile.room, 1);
        const head = renderer.headPosition(target.subject);
        point = { x: head.x, y: head.y };
      }
      const at = this.placed(tile);
      const screen = toScreen(this.view, { x: at.x + point.x, y: at.y + point.y });
      pin.hidden = false;
      pin.classList.toggle('is-followed', followed);
      pin.style.setProperty('--pin', actor.character.tint);
      pin.style.transform = `translate(${screen.x}px, ${screen.y}px)`;
      setText(pin.firstElementChild as HTMLElement, `${followed ? 'Following ' : ''}${actor.character.name}`);
    }
  }

  // --- Drawing ---------------------------------------------------------------------

  private highlights() {
    const highlights = this.options.highlights();
    if (this.hovered?.actor) highlights.set(this.hovered.actor, '#ffffff');
    return highlights;
  }

  private drawTile(tile: Tile, now: number, highlights: Map<CameraActor | Remains, string>) {
    const { renderer, world, selection } = this.options;
    renderer.attach(tile.canvas, tile.room, 1);
    renderer.draw(world, highlights, { selected: selection.selected, followed: selection.followed });
    tile.drawnAt = now;
  }

  private drawAll(now: number) {
    const highlights = this.highlights();
    for (const tile of this.tiles.values()) this.drawTile(tile, now, highlights);
  }

  /** Redraws feeds by priority within the frame budget; `tiles` limits it to the ones on show. */
  private drawTiles(now: number, viewed: Room, tiles = this.allTiles()) {
    const { selection } = this.options;
    const tracked = new Set([selection.selected?.room, selection.followed?.room]);
    const screen = { x: 0, y: 0, w: this.size.width, h: this.size.height };
    const order = scheduleTiles(tiles.map((tile) => {
      const rect = screenRect(this.view, this.placed(tile));
      let weight = tile.occupants ? TILE_WEIGHT.occupied + tile.occupants * TILE_WEIGHT.perOccupant : TILE_WEIGHT.base;
      if (tile.room === viewed) weight += TILE_WEIGHT.viewed;
      if (this.hovered?.tile === tile) weight += TILE_WEIGHT.hovered;
      if (tracked.has(tile.room)) weight += TILE_WEIGHT.tracked;
      return {
        id: tile.room.id,
        age: tile.drawnAt < 0 ? Infinity : now - tile.drawnAt,
        visible: rect.x < screen.w && rect.y < screen.h && rect.x + rect.w > 0 && rect.y + rect.h > 0,
        weight,
      };
    }));
    if (!order.length) return;
    const byId = new Map(tiles.map((tile) => [tile.room.id, tile]));
    const highlights = this.highlights();
    const start = performance.now();
    for (const id of order) {
      this.drawTile(byId.get(id)!, now, highlights);
      if (performance.now() - start >= this.budget.ms) break;
    }
  }

  // --- Input ------------------------------------------------------------------------

  private local(event: { clientX: number; clientY: number }): Point {
    const rect = this.options.container.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  /** The feed and the person (if any) under a pointer. */
  private pick(event: MouseEvent): { tile: Tile; actor: CameraActor | null } | null {
    const id = (event.target as Element | null)?.closest?.<HTMLElement>('[data-overview-tile]')?.dataset.overviewTile;
    const tile = id ? this.tiles.get(id) : undefined;
    if (!tile) return null;
    const point = toPlan(this.view, this.local(event));
    const { renderer, world } = this.options;
    renderer.attach(tile.canvas, tile.room, 1);
    return { tile, actor: renderer.hitTest(world, point.x - tile.rect.x, point.y - tile.rect.y) };
  }

  private setHover(next: { tile: Tile; actor: CameraActor | null; client: Point } | null) {
    const before = this.hovered;
    if (before && before.tile !== next?.tile) {
      before.tile.frame.classList.remove('is-hovered');
      before.tile.button.classList.remove('is-hovered');
    }
    this.hovered = next;
    if (next) {
      next.tile.frame.classList.add('is-hovered');
      next.tile.button.classList.add('is-hovered');
      this.options.container.classList.toggle('is-over-actor', !!next.actor);
      this.updateTip();
    } else {
      this.options.container.classList.remove('is-over-actor');
      this.tip.hidden = true;
    }
  }

  private updateTip() {
    const hovered = this.hovered;
    if (!hovered || this.press?.moved || this.transition) {
      this.tip.hidden = true;
      return;
    }
    const { world } = this.options;
    let text: string;
    if (hovered.actor) {
      const actor = hovered.actor;
      const kind = actor instanceof Creature ? actor.character.species : actor.character.position;
      text = `${actor.character.name}${kind ? ` · ${kind}` : ''}\nClick to select · double-click to follow`;
    } else {
      const people = world.actorsIn(hovered.tile.room).map((actor) => actor.character.name);
      const list = people.length ? `${people.slice(0, 5).join(', ')}${people.length > 5 ? ` +${people.length - 5}` : ''}` : 'Nobody on camera';
      text = `${hovered.tile.room.camera} · ${roomTitle(world, hovered.tile.room)}\n${list}`;
    }
    setText(this.tip, text);
    this.tip.hidden = false;
    const local = this.local({ clientX: hovered.client.x, clientY: hovered.client.y });
    const x = Math.min(local.x + 14, this.size.width - this.tip.offsetWidth - 6);
    const y = local.y + 18 + this.tip.offsetHeight > this.size.height ? local.y - this.tip.offsetHeight - 10 : local.y + 18;
    this.tip.style.transform = `translate(${Math.max(6, x)}px, ${Math.max(6, y)}px)`;
  }

  /** The controls hint stays until the viewer has used them once, then stays gone for the visit. */
  private learned() {
    this.options.container.classList.add('is-hint-done');
  }

  private onPointerDown(event: PointerEvent) {
    if (!this.active || this.busy || event.button !== 0) return;
    if (this.rail.element.contains(event.target as Node)) return;
    this.press = { id: event.pointerId, start: { x: event.clientX, y: event.clientY }, view: this.view, moved: false };
  }

  private onPointerMove(event: PointerEvent) {
    if (!this.active || this.busy) return;
    const press = this.press;
    if (press && press.id === event.pointerId) {
      const dx = event.clientX - press.start.x, dy = event.clientY - press.start.y;
      if (!press.moved && Math.hypot(dx, dy) >= OVERVIEW_MOTION.dragThreshold) {
        press.moved = true;
        this.learned();
        this.transition = null;
        this.fitted = false;
        this.options.container.setPointerCapture?.(event.pointerId);
        this.options.container.classList.add('is-panning');
        this.setHover(null);
        this.options.changed();
      }
      if (press.moved) {
        this.setView(this.clamp({ scale: press.view.scale, x: press.view.x + dx, y: press.view.y + dy }));
        return;
      }
    }
    const picked = this.pick(event);
    this.setHover(picked && { ...picked, client: { x: event.clientX, y: event.clientY } });
  }

  private onPointerUp(event: PointerEvent) {
    const press = this.press;
    if (!press || press.id !== event.pointerId) return;
    this.press = null;
    this.options.container.classList.remove('is-panning');
    if (this.options.container.hasPointerCapture?.(event.pointerId)) this.options.container.releasePointerCapture(event.pointerId);
    if (press.moved) {
      this.suppressClick = true;
      setTimeout(() => { this.suppressClick = false; }, 0);
    }
  }

  private onClick(event: MouseEvent) {
    if (!this.active || this.busy || this.suppressClick) return;
    const picked = this.pick(event);
    if (!picked) return;
    event.preventDefault();
    // Keyboard activation (detail 0) always opens the camera; pointer clicks on someone select them.
    if (event.detail !== 0 && picked.actor) {
      this.options.selection.select(picked.actor);
      this.updateTip();
      return;
    }
    this.dive(picked.tile.room);
  }

  private onDoubleClick(event: MouseEvent) {
    if (!this.active || this.busy) return;
    const picked = this.pick(event);
    if (!picked?.actor) return;
    event.preventDefault();
    const { selection } = this.options;
    selection.select(picked.actor);
    if (selection.followed !== picked.actor) selection.toggleFollowing(picked.actor);
    this.dive(picked.tile.room);
  }

  private onWheel(event: WheelEvent) {
    if (!this.active) return;
    event.preventDefault();
    if (this.busy) return;
    this.learned();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.size.height : 1;
    const factor = Math.exp(-event.deltaY * unit * OVERVIEW_MOTION.wheel);
    const anchor = this.local(event);
    this.zoomBy(factor, anchor, false);
    // Semantic zoom: pushing in past the point where a room would fill the feed opens that room.
    const picked = factor > 1 ? this.pick(event) : null;
    if (picked) {
      const frame = viewportFrame(picked.tile.room, this.size, 1, { x: 0.5, y: 0.5 });
      if (this.view.scale >= frame.width / picked.tile.room.width * 0.98) this.dive(picked.tile.room);
    }
  }

  private onKeyDown(event: KeyboardEvent) {
    if (!this.active) return;
    const pan = OVERVIEW_MOTION.keyPan;
    const moves: Record<string, Point> = {
      ArrowLeft: { x: pan, y: 0 }, ArrowRight: { x: -pan, y: 0 }, ArrowUp: { x: 0, y: pan }, ArrowDown: { x: 0, y: -pan },
    };
    const onTile = (event.target as Element | null)?.closest?.('[data-overview-tile]');
    let handled = true;
    if (event.key === 'Escape') this.dive(this.options.currentRoom());
    else if (moves[event.key] && !this.busy) {
      const base = this.transition?.to ?? this.view;
      this.fitted = false;
      this.animate(this.clamp({ ...base, x: base.x + moves[event.key].x, y: base.y + moves[event.key].y }), OVERVIEW_MOTION.button, this.planCentre());
      this.options.changed();
    } else if (event.key === '+' || event.key === '=') this.zoomIn();
    else if (event.key === '-' || event.key === '_') this.zoomOut();
    else if (event.key === '0' || event.key === 'Home') this.reset();
    else if (event.key === 'PageUp' || event.key === 'PageDown') {
      // Same mapping as before the rail existed: PageUp steps to the next level number.
      const level = this.neighbourLevel(event.key === 'PageUp' ? 1 : -1);
      if (level !== undefined) this.requestLevel(level);
    } else if (event.key === 'Enter' && !onTile && !(event.target as Element | null)?.closest?.('button')) this.dive(this.hovered?.tile.room ?? this.options.currentRoom());
    else handled = false;
    if (!handled) return;
    this.learned();
    event.preventDefault();
    // The feed's own Escape handling (clear selection, stop following) must not also run.
    event.stopPropagation();
  }
}

const centre = (rect: Rect): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
const overlapsRect = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const transformOf = (view: View) => `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;

function svg(tag: string, className: string, parent: Element) {
  const node = document.createElementNS(SVG, tag);
  node.setAttribute('class', className);
  parent.append(node);
  return node;
}

/**
 * The lift shaft a ride between two floors takes: the one the rooms at either end are on, if it
 * stops on both floors, otherwise any shaft that does.
 */
function shaftBetween(home: Deck, target: Deck, from: Room | null, to: Room | null): string | undefined {
  const shaftsOn = (deck: Deck) => new Set([...deck.tiles.values()].map((tile) => tile.room.elevator?.shaft).filter(Boolean));
  const homeShafts = shaftsOn(home);
  const targetShafts = shaftsOn(target);
  const candidates = [from?.elevator?.shaft, to?.elevator?.shaft, ...[...homeShafts].sort()];
  return candidates.find((shaft) => shaft && homeShafts.has(shaft) && targetShafts.has(shaft)) ?? from?.elevator?.shaft;
}

/** Where a room's lift shaft runs, across its floor's plan (the middle of the room without one). */
function shaftLine(tile: Tile): number {
  const lift = tile.room.elevator;
  return tile.rect.x + (lift ? (lift.x + lift.w / 2) * (tile.rect.w / tile.room.width) : tile.rect.w / 2);
}
