// The floor overview: every camera on a level at once, live, laid out by floorPlan.ts.
// It sits below 100% on the zoom ladder (see FloorZoom in monitorViewport.ts). Opening it zooms out
// of the watched feed, and choosing a room zooms back into it, so the two views read as one space.
// The same plane also carries camera glides: changing camera on a floor slides across the plan to the
// next room instead of cutting, so following someone through a door reads as one continuous shot.
// Through a door, the next room is docked against the doorway (see PlanDock) and the camera slides
// straight through it; only a jump to a room further away flies over the floor plan.
// Changing floor rides the lift: the floors in between are stacked along the shaft (stackFloors) and the
// camera travels straight up or down it, whether watching one room or the whole floor.
// FloorOverview sequences all of that; the scene, camera, feeds, HUD, input, markers and rail each own one part.

import type { FloorPlan } from './floorPlan.ts';
import type { EventListeners } from '../monitorDom.ts';
import { OverviewCamera, reducedMotion } from './monitorOverviewCamera.ts';
import { OverviewFeeds } from './monitorOverviewFeeds.ts';
import { OverviewGlide, type Glide } from './monitorOverviewGlide.ts';
import { OverviewHud, cameraCount } from './monitorOverviewHud.ts';
import { OverviewScene } from './monitorOverviewScene.ts';
import { OverviewMarkers } from './monitorOverviewMarkers.ts';
import { OverviewInput } from './monitorOverviewInput.ts';
import { FloorRail } from './monitorOverviewRail.ts';
import type { MonitorSelection } from '../monitorSelection.ts';
import { viewportFrame, type FloorZoom } from '../monitorViewport.ts';
import type { Point, Rect } from '../../rooms/navMap.ts';
import {
  OVERVIEW_MOTION, OVERVIEW_ZOOM, frameView, levelAt, liftDuration,
  type View,
} from './overviewView.ts';
import type { Remains } from '../../vore/remains.ts';
import type { Renderer } from '../../rendering/render.ts';
import type { Room } from '../../rooms/room.ts';
import type { CameraActor, World } from '../../world.ts';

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

export class FloorOverview implements FloorZoom {
  active = false;

  private readonly options: OverviewOptions;
  private readonly scene: OverviewScene;
  private readonly markers: OverviewMarkers;
  private readonly hud: OverviewHud;
  private readonly rail: FloorRail;
  private readonly camera: OverviewCamera;
  private readonly feeds: OverviewFeeds;
  private readonly glide: OverviewGlide;
  private readonly input: OverviewInput;
  /** The camera watched last frame, so a floor change knows which lift it was taken from. */
  private watched: Room | null = null;
  private diving: Room | null = null;
  private lastFrame = 0;
  private labelsAt = -Infinity;
  private revealAt = 0;

  constructor(options: OverviewOptions) {
    this.options = options;
    const { container, listeners, world, renderer, selection } = options;
    container.hidden = true;
    container.tabIndex = -1;
    container.setAttribute('role', 'application');
    container.setAttribute('aria-roledescription', 'floor overview');
    this.scene = new OverviewScene(container, world, options.plans);
    this.markers = new OverviewMarkers(this.scene.pinLayer, OVERVIEW_MOTION);
    this.hud = new OverviewHud(container, this.scene.rideLayer);
    this.rail = new FloorRail(container, [...options.plans.keys()], listeners, (level) => this.requestLevel(level));
    this.camera = new OverviewCamera({
      container, screen: options.screen, scene: this.scene, rail: this.rail.element,
      overlays: () => [this.hud.element, ...(options.overlays ?? [])],
    });
    this.feeds = new OverviewFeeds({
      world, renderer, selection, scene: this.scene, camera: this.camera,
      highlights: () => options.highlights(), hovered: () => this.input.hovered,
    });
    this.glide = new OverviewGlide({
      container, screen: options.screen, plans: options.plans, scene: this.scene, camera: this.camera, feeds: this.feeds,
      currentRoom: () => options.currentRoom(), feedFrame: () => options.feedFrame(), allowed: () => options.allowed(),
      overviewOpen: () => this.active, build: (level) => this.build(level), close: () => this.close(),
      landLift: (cancel) => this.landLift(cancel), revealAt: (at) => { this.revealAt = at; },
    });
    this.input = new OverviewInput({
      container, listeners, rail: this.rail.element, world,
      renderer, selection, tuning: OVERVIEW_MOTION,
      active: () => this.active, busy: () => this.busy, transitioning: () => this.camera.moving,
      view: () => this.camera.view, targetView: () => this.camera.target, size: () => this.camera.size,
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

  /** The floor on show, or the one being ridden to. */
  private get destination() {
    return this.scene.lift?.to ?? this.scene.deck;
  }

  get available() {
    return this.options.plans.has(this.options.currentRoom().level) && this.options.allowed();
  }

  get canZoomOut() {
    return this.active && this.camera.view.scale > this.camera.limits().min * 1.001;
  }

  get canReset() {
    return this.active && !this.camera.fitted;
  }

  /** Zooms out of the watched feed until the whole floor is in view. */
  enter() {
    if (this.active || !this.available) return;
    // Zooming out mid-glide starts from the camera being glided to.
    if (this.glide.current) this.close();
    const room = this.options.currentRoom();
    this.options.opening();
    this.camera.measure();
    this.build(room.level);
    const tile = this.scene.tiles.get(room.id);
    const feed = this.options.feedFrame();
    const zoom = tile && feed && !reducedMotion() ? { tile, feed } : null;
    // Focus before the container is shown, so the first style the other feeds ever get is hidden and they fade in.
    if (zoom) this.scene.focusOn(zoom.tile);
    this.active = true;
    this.options.container.hidden = false;
    this.options.screen.classList.add('is-overview');
    const fit = this.camera.fit();
    this.feeds.drawAll(performance.now());
    if (zoom) {
      this.revealAt = performance.now() + OVERVIEW_MOTION.reveal;
      this.camera.view = frameView(zoom.tile.rect, zoom.feed);
      this.camera.animate(fit, OVERVIEW_MOTION.enter, centre(zoom.tile.rect));
    } else {
      this.camera.view = fit;
    }
    this.camera.fitted = true;
    this.options.container.focus({ preventScroll: true });
    this.options.changed();
  }

  zoomIn() {
    this.zoomBy(OVERVIEW_ZOOM.step, this.camera.screenCentre(), true);
  }

  zoomOut() {
    this.zoomBy(1 / OVERVIEW_ZOOM.step, this.camera.screenCentre(), true);
  }

  /** Back to the whole floor. */
  reset() {
    if (!this.active || this.busy) return;
    this.camera.fitted = true;
    this.camera.animate(this.camera.fit(), OVERVIEW_MOTION.button, this.camera.planCentre());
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
      this.camera.cancel();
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
    const frame = viewportFrame(room, this.camera.size, 1, { x: 0.5, y: 0.5 });
    const target = frameView(tile.rect, { x: frame.left, y: frame.top, w: frame.width, h: frame.height });
    this.camera.animate(target, OVERVIEW_MOTION.dive, centre(tile.rect), () => this.finish(room));
  }

  /** Closes at once, without the zoom (e.g. jumping to a camera from an incident). */
  close() {
    if (!this.showing) return;
    // A ride cut short lands at once, so the plane is left around the floor now being watched.
    this.landLift();
    this.active = false;
    this.diving = null;
    this.glide.clear();
    this.scene.clearDocking();
    this.camera.cancel();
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
    const deck = this.destination;
    return `Level ${deck?.level} · Floor overview · ${cameraCount(deck?.tiles.size ?? 0)}`;
  }

  // --- Gliding between cameras -------------------------------------------------------

  /** On screen at all: the overview proper, or a glide between two cameras. */
  get showing() {
    return this.active || !!this.glide.current;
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
    return this.glide.start(room, commit);
  }

  // --- Riding the lift ------------------------------------------------------------

  /** Ends a ride on its destination floor, which becomes the home floor the plane is laid out around. */
  private landLift(cancel = false) {
    const offset = this.scene.landLift(cancel);
    if (!offset) return;
    this.camera.rebase(offset);
    this.input.clearHover();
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
    this.camera.fitted = true;
    this.input.clearHover();
    // Fitted before the ride hides the HUD, so the floor lands clear of it.
    const to = this.camera.fit(lift.to);
    this.options.container.classList.add('is-riding');
    for (const tile of lift.shown) if (tile.deck !== this.scene.deck) tile.drawnAt = -1;
    this.camera.ride(to, liftDuration(steps), () => this.landLift());
    this.refreshLabels(this.options.currentRoom());
    this.options.changed();
  }

  /** A floor asked for from the rail or the keyboard; the monitor picks the camera and the ride follows. */
  private requestLevel(level: number) {
    if (level !== this.destination?.level && this.options.plans.has(level)) this.options.changeLevel(level);
  }

  /** The next floor up (-1) or down (+1) from the one on show or being ridden to. */
  private neighbourLevel(step: -1 | 1): number | undefined {
    const levels = [...this.options.plans.keys()].sort((a, b) => a - b);
    const current = this.destination?.level;
    return current === undefined ? undefined : levels[levels.indexOf(current) + step];
  }

  /** Where the camera is in the building, as a level that falls between two floors mid-ride. */
  private cameraLevel(): number {
    if (!this.scene.lift) return this.level ?? 0;
    return levelAt(this.scene.lift.floors, this.camera.planCentre().y);
  }

  /** Floor numbers beside the shaft, the lift's floor indicator and the rail's car follow the camera. */
  private placeRide() {
    const level = this.cameraLevel();
    const lift = this.scene.lift;
    if (lift) {
      this.scene.placeLiftMarkers(this.camera.view);
      this.hud.placeLift(lift.to.level > lift.decks[0].level, level);
    }
    if (this.active) this.rail.moveCar(level);
  }

  // --- Frame -----------------------------------------------------------------

  /** Advances animations and redraws as many feeds as the frame budget allows. */
  frame(now = performance.now()) {
    if (!this.showing) return;
    if (this.lastFrame) this.feeds.frame(now - this.lastFrame);
    this.lastFrame = now;
    const viewed = this.options.currentRoom();
    const before = this.watched ?? viewed;
    this.watched = viewed;
    if (this.revealAt && now >= this.revealAt) {
      this.revealAt = 0;
      this.options.container.classList.remove('is-focus');
    }
    if (this.glide.current) this.frameGlide(this.glide.current, now, viewed);
    else this.frameOverview(now, viewed, before);
  }

  private frameGlide(glide: Glide, now: number, viewed: Room) {
    if (!this.glide.step(glide, now)) return;
    this.camera.apply();
    // Docked and stacked rooms are out of their places on the plan, so its connectors and transit blips don't apply.
    if (glide.mode === 'fly') {
      this.trackTransits(now);
      this.scene.updateConnectors();
      this.markers.placePulses(this.camera.view, now);
    }
    this.placeRide();
    this.placePins();
    const shown = glide.mode === 'dock' ? [...this.scene.dockedTiles] : glide.mode === 'lift' ? this.scene.lift?.shown : undefined;
    this.feeds.drawTiles(now, viewed, shown);
  }

  private frameOverview(now: number, viewed: Room, before: Room) {
    // A floor picked while the overview is open (rail, keys, the floor buttons) is ridden to.
    if (!this.diving && !this.scene.lift && viewed.level !== this.level) this.changeFloor(viewed.level, before);
    if (!this.scene.lift && this.camera.measure()) this.camera.reframe();
    if (this.camera.advance(now) && !this.active) return;
    this.camera.apply();
    this.scene.updateConnectors();
    if (now - this.labelsAt >= OVERVIEW_MOTION.labelRefresh) {
      this.labelsAt = now;
      // Overlays come and go (selecting someone shows vitals); a fitted floor moves out from under them.
      if (!this.diving && !this.scene.lift) this.camera.refit();
      this.refreshLabels(viewed);
    }
    if (!this.scene.lift) {
      this.trackTransits(now);
      this.scene.deck?.placeLabels(this.camera.view);
      this.markers.placePulses(this.camera.view, now);
    }
    this.placeRide();
    this.placePins();
    this.feeds.drawTiles(now, viewed, this.scene.lift?.shown);
  }

  // --- Building a floor ------------------------------------------------------

  /** Shows `level` at once, fitted to the screen. */
  private showLevel(level: number) {
    if (!this.options.plans.has(level)) return;
    this.landLift(true);
    this.build(level);
    this.camera.fitted = true;
    this.camera.cancel();
    this.camera.view = this.camera.fit();
    this.feeds.drawAll(performance.now());
    this.options.changed();
  }

  /** Makes `level` the home floor the plane is laid out around. */
  private build(level: number) {
    if (this.scene.deck?.level === level) return;
    this.landLift(true);
    this.input.clearHover();
    this.markers.clear();
    this.camera.invalidate();
    this.scene.build(level);
    this.labelsAt = -Infinity;
  }

  // --- Camera moves from the viewer --------------------------------------------------

  private zoomBy(factor: number, anchor: Point, animated: boolean) {
    if (!this.active || this.busy) return;
    this.camera.zoomBy(factor, anchor, animated);
    this.options.changed();
  }

  private pan(view: View, animated: boolean) {
    const changed = this.camera.fitted || animated;
    this.camera.pan(view, animated);
    if (changed) this.options.changed();
  }

  // --- Live state ----------------------------------------------------------------

  /** Re-reads titles, head counts, power and breaches. Cheap, but no need to do it every frame. */
  private refreshLabels(viewed: Room) {
    const { world } = this.options;
    const total = this.scene.deck?.refreshLabels(world, viewed) ?? 0;
    this.rail.update(world, this.destination?.level ?? 0);
    this.hud.update(this.level, this.scene.tiles.size, total);
    if (this.input.hovered) this.input.refreshTip();
  }

  /** Spots people crossing between rooms and sends a blip along the connector they used. */
  private trackTransits(now: number) {
    if (this.scene.plan) this.markers.trackTransits(this.options.world, this.scene.plan, now);
  }

  /** Markers over the selected and followed people, so they can be found at any zoom. */
  private placePins() {
    const { selection, world, renderer } = this.options;
    this.markers.placePins(world, selection, renderer, this.camera.view, (id) => this.scene.tileOf(id), (tile) => this.scene.placed(tile));
  }
}

const centre = (rect: Rect): Point => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 });
