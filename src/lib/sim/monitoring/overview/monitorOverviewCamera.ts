// The floor overview's camera: the view over the plane, how it fits a floor around the page's chrome,
// and its eased moves. FloorOverview decides where the camera goes; this does the maths and the plane's transform.

import { overlaps } from './floorPlan.ts';
import type { FloorDeck } from './monitorOverviewDeck.ts';
import type { OverviewScene } from './monitorOverviewScene.ts';
import type { Point } from '../../rooms/navMap.ts';
import {
  OVERVIEW_MOTION, OVERVIEW_ZOOM, clampView, easeInOutCubic, fitView, interpolateView, liftPath, sameView, screenRect,
  toPlan, zoomAbout, zoomLimits,
  type GlidePath, type Size, type View,
} from './overviewView.ts';

/** The site's animation switch (which also follows the reduced-motion preference) or the OS setting. */
export const reducedMotion = () => document.documentElement.dataset.animations === 'off' ||
  (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches);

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

interface CameraOptions {
  container: HTMLElement;
  screen: HTMLElement;
  scene: OverviewScene;
  /** The floor rail, which a fitted floor keeps clear of. */
  rail: HTMLElement;
  /** Corner overlays (the HUD, the vitals) that a fitted floor should not tuck feeds under. */
  overlays(): readonly HTMLElement[];
}

const transformOf = (view: View) => `translate(${view.x}px, ${view.y}px) scale(${view.scale})`;

export class OverviewCamera {
  view: View = { scale: 1, x: 0, y: 0 };
  size: Size = { width: 0, height: 0 };
  /** Showing the whole floor, so a resize or a covering overlay refits it. */
  fitted = true;
  private readonly options: CameraOptions;
  private applied: View | null = null;
  private transition: Transition | null = null;

  constructor(options: CameraOptions) {
    this.options = options;
  }

  /** An eased move is under way. */
  get moving() {
    return !!this.transition;
  }

  /** Where the camera is heading: the end of the move in progress, or where it is. */
  get target(): View {
    return this.transition?.to ?? this.view;
  }

  /** Re-reads the screen size. Returns whether it changed. */
  measure(): boolean {
    const { container, screen } = this.options;
    const { clientWidth: width, clientHeight: height } = container.clientWidth ? container : screen;
    if (width === this.size.width && height === this.size.height) return false;
    this.size = { width, height };
    return true;
  }

  limits() {
    const plan = this.options.scene.plan;
    return plan ? zoomLimits(plan, this.size) : { min: 1, max: 1, fit: 1 };
  }

  /** The view that fits `deck`'s whole floor on screen, clear of the floor rail and any covering overlays. */
  fit(deck = this.options.scene.deck): View {
    if (!deck) return this.view;
    const { rail } = this.options;
    const right = rail.offsetWidth ? rail.offsetWidth + OVERVIEW_ZOOM.margin : 0;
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
    for (const overlay of this.options.overlays()) {
      if (getComputedStyle(overlay).visibility === 'hidden') continue;
      const box = overlay.getBoundingClientRect();
      if (!box.width || !box.height) continue;
      const area = { x: box.left - origin.left, y: box.top - origin.top, w: box.width, h: box.height };
      const covers = [...deck.tiles.values()].some((tile) => overlaps(area, screenRect(view, tile.rect)));
      if (covers) top = Math.max(top, area.y + area.h);
    }
    return top;
  }

  clamp(view: View): View {
    const plan = this.options.scene.plan;
    return plan ? clampView(view, plan, this.size) : view;
  }

  /** After a resize: a fitted floor refits, a panned one stays within reach. */
  reframe() {
    this.view = this.fitted ? this.fit() : this.clamp(this.view);
  }

  /** Moves a fitted floor out from under overlays that came or went. */
  refit() {
    if (!this.fitted || this.transition) return;
    const fit = this.fit();
    if (!sameView(fit, this.view)) this.animate(fit, OVERVIEW_MOTION.button, this.planCentre());
  }

  /** Writes the view to the plane, once it has changed. */
  apply() {
    if (this.applied && sameView(this.applied, this.view)) return;
    this.applied = this.view;
    const { plane } = this.options.scene;
    plane.style.transform = transformOf(this.view);
    const smooth = this.view.scale * (window.devicePixelRatio || 1) < 1;
    plane.classList.toggle('is-smooth', smooth);
  }

  /** Forgets what was written to the plane, so the next `apply` writes it again. */
  invalidate() {
    this.applied = null;
  }

  /** The plane has been re-laid around a floor that sat at `offset`: the same picture, in the new coordinates. */
  rebase({ x, y }: Point) {
    this.view = { scale: this.view.scale, x: this.view.x + x * this.view.scale, y: this.view.y + y * this.view.scale };
    this.transition = null;
    this.applied = null;
  }

  animate(to: View, duration: number, focus: Point, done?: () => void) {
    this.transition = { from: this.view, to, focus, start: performance.now(), duration: reducedMotion() ? 0 : duration, done };
  }

  /** Dollies to `to` along the lift shaft, then calls `done`. */
  ride(to: View, duration: number, done: () => void) {
    this.transition = {
      from: this.view, to, focus: this.planCentre(), start: performance.now(), duration,
      path: liftPath(this.view, to, this.size), done,
    };
  }

  /** Drops the move in progress, leaving the camera where it is. */
  cancel() {
    this.transition = null;
  }

  /** Eases along the move in progress. Returns true on the frame it lands, once its callback has run. */
  advance(now: number): boolean {
    const transition = this.transition;
    if (!transition) return false;
    const t = transition.duration > 0 ? Math.min(1, (now - transition.start) / transition.duration) : 1;
    const eased = easeInOutCubic(t);
    this.view = transition.path ? transition.path.at(eased) : interpolateView(transition.from, transition.to, eased, transition.focus);
    if (t >= 1) {
      this.transition = null;
      transition.done?.();
      return true;
    }
    return false;
  }

  /** Zooms by `factor` about the screen point `anchor`, building on the move in progress. */
  zoomBy(factor: number, anchor: Point, animated: boolean) {
    const base = this.target;
    const next = this.clamp(zoomAbout(base, factor, anchor, this.limits()));
    this.fitted = false;
    this.moveTo(next, animated, toPlan(base, anchor));
  }

  pan(view: View, animated: boolean) {
    this.fitted = false;
    this.moveTo(this.clamp(view), animated, this.planCentre());
  }

  private moveTo(view: View, animated: boolean, focus: Point) {
    if (animated) this.animate(view, OVERVIEW_MOTION.button, focus);
    else {
      this.transition = null;
      this.view = view;
    }
  }

  screenCentre(): Point {
    return { x: this.size.width / 2, y: this.size.height / 2 };
  }

  planCentre(): Point {
    return toPlan(this.view, this.screenCentre());
  }
}
