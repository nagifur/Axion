// The floor overview: every camera on a level at once, live, laid out by floorPlan.ts.
// It sits below 100% on the zoom ladder (see FloorZoom in monitorViewport.ts). Opening it zooms out
// of the watched feed, and choosing a room zooms back into it, so the two views read as one space.
// The same plane also carries camera glides: changing camera on a floor slides across the plan to the
// next room instead of cutting, so following someone through a door reads as one continuous shot.
// Through a door, the next room is docked against the doorway (see PlanDock) and the camera slides
// straight through it; only a jump to a room further away flies over the floor plan.
// Changing floor rides the lift: the floors in between are stacked along the shaft (stackFloors) and the
// camera travels straight up or down it, whether watching one room or the whole floor.

import { overlaps, type FloorPlan } from './floorPlan.ts';
import { appendEl as el, setText, type EventListeners } from '../monitorDom.ts';
import type { FloorDeck, OverviewTile as Tile } from './monitorOverviewDeck.ts';
import { OverviewScene } from './monitorOverviewScene.ts';
import { OverviewMarkers } from './monitorOverviewMarkers.ts';
import { OverviewInput } from './monitorOverviewInput.ts';
import { FloorRail } from './monitorOverviewRail.ts';
import type { MonitorSelection } from '../monitorSelection.ts';
import { viewportFrame, type FloorZoom } from '../monitorViewport.ts';
import type { Point, Rect } from '../../rooms/navMap.ts';
import {
  CAMERA_GLIDE, DrawBudget, LINK_STATES, OVERVIEW_ZOOM, clampView, easeInOutCubic, fitView, frameView, glideDuration,
  glidePath, interpolateView, levelAt, liftDuration, liftPath, sameView, scheduleTiles,
  screenRect, slidePath, toPlan, toScreen, zoomAbout, zoomLimits,
  type GlidePath, type Size, type View,
} from './overviewView.ts';
import { Remains } from '../../vore/remains.ts';
import type { Renderer } from '../../rendering/render.ts';
import type { Room } from '../../rooms/room.ts';
import type { CameraActor, World } from '../../world.ts';

/** Feel of the overview. Durations are in milliseconds. */
export const OVERVIEW_MOTION = {
  enter: 620,
  /** How long the watched feed zooms out alone before the rest of the floor fades in around it. */
  reveal: 140,
  dive: 560,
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

export { OVERVIEW_LABELS } from './monitorOverviewDeck.ts';

/** Feed refresh priority. Higher weights are redrawn more often when the frame budget is tight. */
const TILE_WEIGHT = { base: 0.35, occupied: 1, perOccupant: 0.15, viewed: 3, hovered: 4, tracked: 3 };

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

/** The site's animation switch (which also follows the reduced-motion preference) or the OS setting. */
const reducedMotion = () => document.documentElement.dataset.animations === 'off' ||
  (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);

export class FloorOverview implements FloorZoom {
  active = false;

  private readonly options: OverviewOptions;
  private readonly scene: OverviewScene;
  private readonly markers: OverviewMarkers;
  private readonly liftPanel: HTMLElement;
  private readonly heading: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly hud: HTMLElement;
  private readonly rail: FloorRail;
  private readonly input: OverviewInput;
  private readonly budget = new DrawBudget();
  /** The camera watched last frame, so a floor change knows which lift it was taken from. */
  private watched: Room | null = null;
  private view: View = { scale: 1, x: 0, y: 0 };
  private applied: View | null = null;
  private size: Size = { width: 0, height: 0 };
  private fitted = true;
  private transition: Transition | null = null;
  private diving: Room | null = null;
  private glide: Glide | null = null;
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
    this.scene = new OverviewScene(container, options.world, options.plans);
    this.markers = new OverviewMarkers(this.scene.pinLayer, OVERVIEW_MOTION);
    this.liftPanel = el('div', 'monitor-overview-lift', this.scene.rideLayer);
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
    this.input = new OverviewInput({
      container, listeners, rail: this.rail.element, world: options.world,
      renderer: options.renderer, selection: options.selection, tuning: OVERVIEW_MOTION,
      active: () => this.active, busy: () => this.busy, transitioning: () => !!this.transition,
      view: () => this.view, targetView: () => this.transition?.to ?? this.view, size: () => this.size,
      tile: (id) => this.scene.tiles.get(id), currentRoom: () => options.currentRoom(),
      dive: (room) => this.dive(room), pan: (view, animated) => this.pan(view, animated),
      zoom: (factor, anchor, animated) => this.zoomBy(factor, anchor, animated),
      reset: () => this.reset(),
      stepFloor: (step) => {
        const level = this.neighbourLevel(step);
        if (level !== undefined) this.requestLevel(level);
      },
    });
  }

  // --- FloorZoom ------------------------------------------------------------

  /** Floor on show, or null before the first opening. */
  get level(): number | null {
    return this.scene.deck?.level ?? null;
  }

  /** Mid-dive or mid-ride, when the viewer's pans, zooms and picks wait. */
  private get busy(): boolean {
    return !!this.diving || !!this.scene.lift;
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
    const tile = this.scene.tiles.get(room.id);
    const feed = this.options.feedFrame();
    const zooming = Boolean(tile && feed) && !reducedMotion();
    // Focus before the container is shown, so the first style the other feeds ever get is hidden and they fade in.
    if (zooming) this.scene.focusOn(tile!);
    this.active = true;
    this.options.container.hidden = false;
    this.options.screen.classList.add('is-overview');
    const fit = this.fit();
    this.drawAll(performance.now());
    if (zooming) {
      this.revealAt = performance.now() + OVERVIEW_MOTION.reveal;
      this.view = frameView(tile!.rect, feed!);
      this.animate(fit, OVERVIEW_MOTION.enter, centre(tile!.rect));
    } else {
      this.view = fit;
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

  /** Show the watched floor's plan, superseding a room dive or a ride to a different floor. */
  browseFloor() {
    if (!this.active) {
      this.enter();
      return;
    }
    const level = this.options.currentRoom().level;
    if (this.diving) {
      this.diving = null;
      this.transition = null;
      this.options.container.classList.remove('is-focus');
    }
    if (this.scene.lift && this.scene.lift.to.level !== level) this.landLift();
    if (level === this.level) this.reset();
    // A changed floor rides there on the next overview frame, as with the floor buttons.
  }

  // --- Leaving ---------------------------------------------------------------

  /** Zooms into `room` until it fills the feed, then hands the screen back to the live camera. */
  dive(room: Room) {
    if (!this.active) return;
    this.landLift();
    if (room.level !== this.level) this.showLevel(room.level);
    const tile = this.scene.tiles.get(room.id);
    if (!tile || reducedMotion()) {
      this.finish(room);
      return;
    }
    this.diving = room;
    this.input.clearHover();
    this.scene.focusOn(tile);
    const frame = viewportFrame(room, this.size, 1, { x: 0.5, y: 0.5 });
    const target = frameView(tile.rect, { x: frame.left, y: frame.top, w: frame.width, h: frame.height });
    this.animate(target, OVERVIEW_MOTION.dive, centre(tile.rect), () => this.finish(room));
  }

  /** Closes at once, without the zoom (e.g. jumping to a camera from an incident). */
  close() {
    if (!this.showing) return;
    // A ride cut short lands at once, so the plane is left around the floor now being watched.
    this.landLift();
    this.active = false;
    this.diving = null;
    this.glide = null;
    this.scene.clearDocking();
    this.transition = null;
    this.input.reset();
    this.markers.clear();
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
    const deck = this.scene.lift?.to ?? this.scene.deck;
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
   * glide doesn't apply (motion off, no lift route, the overview open, or a jump away mid-slide), and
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
    const source = this.scene.tiles.get(viewed.id);
    const target = this.scene.tiles.get(room.id);
    const feed = this.options.feedFrame();
    // Docked rooms only make sense among themselves, so a fly-over never turns into a slide or back.
    const dock = this.glide?.mode === 'fly' ? undefined : this.scene.dockBetween(viewed, room);
    if (!source || !target || !feed || (this.glide?.mode === 'dock' && !dock)) {
      this.close();
      return false;
    }
    let from = this.view;
    if (fresh) {
      from = this.startGlide(source, feed, now);
      if (dock) {
        // Let the hidden state reach the screen, so the next room fades in rather than popping.
        void this.options.container.offsetWidth;
      } else {
        // For a fly-over the rest of the floor fades in around the watched room as the camera moves.
        this.revealAt = now + OVERVIEW_MOTION.reveal;
      }
    }
    if (dock) this.scene.dock(target, source, dock);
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
    const from = frameView(this.scene.placed(source), feed);
    this.view = from;
    this.applyView();
    this.scene.focusOn(source);
    for (const other of this.scene.allTiles()) other.drawnAt = -1;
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
    const source = this.scene.tiles.get(viewed.id);
    if (!source || !feed) return false;
    const lift = this.scene.stackLift(room.level, viewed, room, false);
    const target = lift.to.tiles.get(room.id);
    if (!target) {
      this.landLift(true);
      return false;
    }
    const now = performance.now();
    const from = this.startGlide(source, feed, now);
    this.scene.focusOn(...lift.shown);
    this.options.container.classList.add('is-riding');
    commit();
    this.glide = { room, from, start: now, duration: liftDuration(room.level - viewed.level), mode: 'lift', landing: false };
    this.drawTile(target, now, this.highlights());
    return true;
  }

  /** The view that puts `room`'s tile exactly where its live feed is now (it follows a moving follow target). */
  private glideTarget(room: Room): View | null {
    const tile = this.scene.tileOf(room.id);
    const feed = this.options.feedFrame();
    return tile && feed ? frameView(this.scene.placed(tile), feed) : null;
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
    this.view = path.at(easeInOutCubic(t));
    if (!glide.landing && now >= glide.start + glide.duration - CAMERA_GLIDE.fade) {
      glide.landing = true;
      this.scene.focusOn(this.scene.tileOf(glide.room.id)!);
    }
    return true;
  }

  // --- Riding the lift ------------------------------------------------------------

  /** Ends a ride on its destination floor, which becomes the home floor the plane is laid out around. */
  private landLift(cancel = false) {
    const offset = this.scene.landLift(cancel);
    if (!offset) return;
    const { x, y } = offset;
    this.view = { scale: this.view.scale, x: this.view.x + x * this.view.scale, y: this.view.y + y * this.view.scale };
    this.transition = null;
    this.input.clearHover();
    this.applied = null;
    this.labelsAt = -Infinity;
    this.options.container.classList.remove('is-riding');
    this.options.changed();
  }

  /** Brings `level` up in the open overview by riding the lift there (or at once, with motion off). */
  private changeFloor(level: number, from: Room | null) {
    if (!this.options.plans.has(level)) return;
    if (reducedMotion() || !this.scene.deck) {
      this.showLevel(level);
      return;
    }
    const steps = level - this.scene.deck.level;
    const lift = this.scene.stackLift(level, from, this.options.currentRoom(), true);
    this.fitted = true;
    this.input.clearHover();
    // Fitted before the ride hides the HUD, so the floor lands clear of it.
    const to = this.fit(lift.to);
    this.options.container.classList.add('is-riding');
    for (const tile of lift.shown) if (tile.deck !== this.scene.deck) tile.drawnAt = -1;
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
    if (level !== (this.scene.lift?.to ?? this.scene.deck)?.level && this.options.plans.has(level)) this.options.changeLevel(level);
  }

  /** The next floor up (-1) or down (+1) from the one on show or being ridden to. */
  private neighbourLevel(step: -1 | 1): number | undefined {
    const levels = [...this.options.plans.keys()].sort((a, b) => a - b);
    const current = (this.scene.lift?.to ?? this.scene.deck)?.level;
    return current === undefined ? undefined : levels[levels.indexOf(current) + step];
  }

  /** Where the camera is in the building, as a level that falls between two floors mid-ride. */
  private cameraLevel(): number {
    if (!this.scene.lift) return this.level ?? 0;
    return levelAt(this.scene.lift.floors, toPlan(this.view, this.screenCentre()).y);
  }

  /** Floor numbers beside the shaft, the lift's floor indicator and the rail's car follow the camera. */
  private placeRide() {
    const level = this.cameraLevel();
    const lift = this.scene.lift;
    if (lift) {
      for (const marker of lift.markers) {
        const point = toScreen(this.view, marker.at);
        marker.element.style.transform = `translate(${point.x}px, ${point.y}px)`;
      }
      const down = lift.to.level > lift.decks[0].level;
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
        this.scene.updateConnectors();
        this.markers.placePulses(this.view, now);
      }
      this.placeRide();
      this.placePins();
      const shown = this.glide.mode === 'dock' ? [...this.scene.dockedTiles] : this.glide.mode === 'lift' ? this.scene.lift?.shown : undefined;
      this.drawTiles(now, viewed, shown);
      return;
    }
    // A floor picked while the overview is open (rail, keys, the floor buttons) is ridden to.
    if (!this.diving && !this.scene.lift && viewed.level !== this.level) this.changeFloor(viewed.level, before);
    if (!this.scene.lift && this.measure()) this.view = this.fitted ? this.fit() : this.clamp(this.view);
    if (this.transition) {
      const transition = this.transition;
      const t = transition.duration > 0 ? Math.min(1, (now - transition.start) / transition.duration) : 1;
      const eased = easeInOutCubic(t);
      this.view = transition.path ? transition.path.at(eased) : interpolateView(transition.from, transition.to, eased, transition.focus);
      if (t >= 1) {
        this.transition = null;
        transition.done?.();
        if (!this.active) return;
      }
    }
    this.applyView();
    this.scene.updateConnectors();
    if (now - this.labelsAt >= OVERVIEW_MOTION.labelRefresh) {
      this.labelsAt = now;
      // Overlays come and go (selecting someone shows vitals); a fitted floor moves out from under them.
      if (this.fitted && !this.transition && !this.diving && !this.scene.lift) {
        const fit = this.fit();
        if (!sameView(fit, this.view)) this.animate(fit, OVERVIEW_MOTION.button, this.planCentre());
      }
      this.refreshLabels(viewed);
    }
    if (!this.scene.lift) {
      this.trackTransits(now);
      this.scene.deck?.placeLabels(this.view);
      this.markers.placePulses(this.view, now);
    }
    this.placeRide();
    this.placePins();
    this.drawTiles(now, viewed, this.scene.lift?.shown);
  }

  // --- Building a floor ------------------------------------------------------

  /** Shows `level` at once, fitted to the screen. */
  private showLevel(level: number) {
    if (!this.options.plans.has(level)) return;
    this.landLift(true);
    this.build(level);
    this.fitted = true;
    this.transition = null;
    this.view = this.fit();
    this.drawAll(performance.now());
    this.options.changed();
  }

  /** Makes `level` the home floor the plane is laid out around. */
  private build(level: number) {
    if (this.scene.deck?.level === level) return;
    this.landLift(true);
    this.input.clearHover();
    this.markers.clear();
    this.applied = null;
    this.scene.build(level);
    this.labelsAt = -Infinity;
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
    return this.scene.plan ? zoomLimits(this.scene.plan, this.size) : { min: 1, max: 1, fit: 1 };
  }

  /** The view that fits `deck`'s whole floor on screen, clear of the floor rail and any covering overlays. */
  private fit(deck = this.scene.deck): View {
    if (!deck) return this.view;
    const right = this.rail.element.offsetWidth ? this.rail.element.offsetWidth + OVERVIEW_ZOOM.margin : 0;
    const plain = fitView(deck.plan, this.size, OVERVIEW_ZOOM.margin, 0, right);
    const top = this.coveredTop(plain, deck);
    const local = top ? fitView(deck.plan, this.size, OVERVIEW_ZOOM.margin, top, right) : plain;
    // Fitted in the floor's own space, then moved to wherever it sits on the plane.
    return { scale: local.scale, x: local.x - deck.offset.x * local.scale, y: local.y - deck.offset.y * local.scale };
  }

  /** How far down the corner overlays reach, if any would cover `deck`'s feeds in `view` (floor space); otherwise 0. */
  private coveredTop(view: View, deck: FloorDeck): number {
    const origin = this.options.container.getBoundingClientRect();
    let top = 0;
    for (const overlay of [this.hud, ...(this.options.overlays ?? [])]) {
      if (getComputedStyle(overlay).visibility === 'hidden') continue;
      const box = overlay.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const area = { x: box.left - origin.left, y: box.top - origin.top, w: box.width, h: box.height };
      const covers = [...deck.tiles.values()].some((tile) => overlaps(area, screenRect(view, tile.rect)));
      if (covers) top = Math.max(top, area.y + area.h);
    }
    return top;
  }

  private clamp(view: View): View {
    return this.scene.plan ? clampView(view, this.scene.plan, this.size) : view;
  }

  private applyView() {
    if (this.applied && sameView(this.applied, this.view)) return;
    this.applied = this.view;
    this.scene.plane.style.transform = transformOf(this.view);
    const smooth = this.view.scale * (window.devicePixelRatio || 1) < 1;
    this.scene.plane.classList.toggle('is-smooth', smooth);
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
      this.view = next;
    }
    this.options.changed();
  }

  private pan(view: View, animated: boolean) {
    const changed = this.fitted || animated;
    this.fitted = false;
    const next = this.clamp(view);
    if (animated) this.animate(next, OVERVIEW_MOTION.button, this.planCentre());
    else {
      this.transition = null;
      this.view = next;
    }
    if (changed) this.options.changed();
  }

  private screenCentre(): Point {
    return { x: this.size.width / 2, y: this.size.height / 2 };
  }

  private planCentre(): Point {
    return toPlan(this.view, this.screenCentre());
  }

  // --- Live state ----------------------------------------------------------------

  /** Re-reads titles, head counts, power and breaches. Cheap, but no need to do it every frame. */
  private refreshLabels(viewed: Room) {
    const { world } = this.options;
    const total = this.scene.deck?.refreshLabels(world, viewed) ?? 0;
    const tiles = this.scene.tiles.size;
    this.rail.update(world, (this.scene.lift?.to ?? this.scene.deck)?.level ?? 0);
    setText(this.heading, `Level ${this.level}`);
    setText(this.stats, `${tiles} camera${tiles === 1 ? '' : 's'} · ${total} on camera`);
    if (this.input.hovered) this.input.refreshTip();
  }

  /** Spots people crossing between rooms and sends a blip along the connector they used. */
  private trackTransits(now: number) {
    if (this.scene.plan) this.markers.trackTransits(this.options.world, this.scene.plan, now);
  }

  /** Markers over the selected and followed people, so they can be found at any zoom. */
  private placePins() {
    const { selection, world, renderer } = this.options;
    this.markers.placePins(world, selection, renderer, this.view, (id) => this.scene.tileOf(id), (tile) => this.scene.placed(tile));
  }

  // --- Drawing ---------------------------------------------------------------------

  private highlights() {
    const highlights = this.options.highlights();
    if (this.input.hovered?.actor) highlights.set(this.input.hovered.actor, '#ffffff');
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
    for (const tile of this.scene.tiles.values()) this.drawTile(tile, now, highlights);
  }

  /** Redraws feeds by priority within the frame budget; `tiles` limits it to the ones on show. */
  private drawTiles(now: number, viewed: Room, tiles = this.scene.allTiles()) {
    const { selection } = this.options;
    const tracked = new Set([selection.selected?.room, selection.followed?.room]);
    const screen = { x: 0, y: 0, w: this.size.width, h: this.size.height };
    const order = scheduleTiles(tiles.map((tile) => {
      const rect = screenRect(this.view, this.scene.placed(tile));
      let weight = tile.occupants ? TILE_WEIGHT.occupied + tile.occupants * TILE_WEIGHT.perOccupant : TILE_WEIGHT.base;
      if (tile.room === viewed) weight += TILE_WEIGHT.viewed;
      if (this.input.hovered?.tile === tile) weight += TILE_WEIGHT.hovered;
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
}

const centre = (rect: Rect): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
const transformOf = (view: View) => `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;
