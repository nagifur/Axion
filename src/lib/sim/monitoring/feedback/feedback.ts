// Interaction feedback runtime: plays the cues, reticles and carry feel described in feedbackTuning.ts.
// It runs on its own real-time clock (it keeps animating while the feed is paused) and never changes
// the simulation; it only adds poses, outlines, canvas overlays and DOM popups.

import type { Point, Room } from '../../rooms/room.ts';
import type { ActorPose } from '../../rendering/renderActors.ts';
import type { Remains } from '../../vore/remains.ts';
import type { CameraActor, World } from '../../world.ts';
import type { DropTarget } from '../agentDrag.ts';
import { carryPose, drawLandingPreview, startCarry, type Carry } from './feedbackCarry.ts';
import {
  carrierOf, dropCue, fadeOut, feedbackColor, feet, progress, startCue,
  type CueVars, type FeedbackAnchor, type FeedbackRenderer, type FeedbackScene, type LiveCue,
} from './feedbackCues.ts';
import { drawDottedLine, drawMark, drawRing } from './feedbackDraw.ts';
import { PopupLayer } from './feedbackPopups.ts';
import { Reticles } from './feedbackReticles.ts';
import { SparkField } from './feedbackSparks.ts';
import { EASINGS, FEEDBACK_LIMITS, MARK_FEEL, TETHER_FEEL, type FeedbackCueId } from './feedbackTuning.ts';

export type SelectionChange =
  | { type: 'select'; actor: CameraActor; repeat: boolean }
  | { type: 'clear'; actor: CameraActor }
  | { type: 'follow'; actor: CameraActor }
  | { type: 'unfollow'; actor: CameraActor }
  | { type: 'lost'; actor: CameraActor };

export interface FeedbackOptions {
  /** DOM layer for popups, laid over the camera canvas at room size. Optional (no popups without it). */
  layer?: HTMLElement | null;
  /** The site's animation switch; defaults to the html[data-animations] flag and the OS setting. */
  reducedMotion?: () => boolean;
}

const defaultReducedMotion = () => typeof document !== 'undefined' && (document.documentElement?.dataset?.animations === 'off' ||
  (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches));

export class InteractionFeedback {
  private readonly reducedMotion: () => boolean;
  private time = 0;
  private dt = 0;
  private cues: LiveCue[] = [];
  private readonly sparks = new SparkField();
  private readonly popups: PopupLayer;
  private readonly reticles = new Reticles();
  private readonly cooldowns = new WeakMap<CameraActor, Map<FeedbackCueId, number>>();
  private carrying: Carry | null = null;

  constructor({ layer = null, reducedMotion = defaultReducedMotion }: FeedbackOptions = {}) {
    this.reducedMotion = reducedMotion;
    this.popups = new PopupLayer(layer, reducedMotion);
  }

  get calm() { return this.reducedMotion(); }

  /** Advances every effect by real seconds. */
  update(dt: number) {
    this.dt = Math.max(0, Math.min(dt, FEEDBACK_LIMITS.maxStep));
    this.time += this.dt;
    for (const cue of this.cues) cue.age += this.dt;
    this.cues = this.cues.filter((cue) => cue.age < cue.length);
    this.sparks.update(this.dt);
    this.popups.update(this.dt);
  }

  /** Plays a cue from FEEDBACK_CUES. Returns false when it was skipped by its cooldown. */
  cue(id: FeedbackCueId, anchor: FeedbackAnchor, vars: CueVars = {}, partner: CameraActor | null = null): boolean {
    const live = startCue(id, anchor, partner);
    const { spec, actor } = live;
    if (actor && spec.cooldown && !this.claimCooldown(actor, id, spec.cooldown)) return false;
    this.cues.push(live);
    if (this.cues.length > FEEDBACK_LIMITS.cues) this.cues.shift();
    if (spec.sparks && !this.calm) this.sparks.burst(spec.sparks, live);
    if (spec.popup) this.popups.add(spec.popup, live, vars);
    return true;
  }

  /** Starts a cue's cooldown on an actor; false when an earlier play is still cooling down. */
  private claimCooldown(actor: CameraActor, id: FeedbackCueId, cooldown: number): boolean {
    let used = this.cooldowns.get(actor);
    if (!used) this.cooldowns.set(actor, used = new Map());
    const last = used.get(id);
    if (last !== undefined && this.time - last < cooldown) return false;
    used.set(id, this.time);
    return true;
  }

  // --- Game events -----------------------------------------------------------

  selectionChanged(change: SelectionChange) {
    const { actor } = change;
    if (change.type === 'select') {
      if (this.cue('select', actor) || !change.repeat) this.reticles.lock(actor, this.time);
    } else if (change.type === 'follow') {
      this.reticles.lock(actor, this.time);
      this.cue('follow', actor);
    } else if (change.type === 'unfollow') this.cue('unfollow', actor);
    else if (change.type === 'lost') this.cue('follow-lost', { room: actor.room, point: feet(actor) });
  }

  pickedUp(actor: CameraActor) {
    this.cue('pickup', actor);
    this.carrying = startCarry(actor, this.time);
  }

  refused(actor: CameraActor) {
    this.cue('refused', actor);
  }

  /**
   * A carried actor was let go. `release` is where the held sprite's feet were, in `room`; invalid
   * drops stamp the reason there and the actor springs back.
   */
  dropped(actor: CameraActor, target: DropTarget, placed: boolean, transfer: 'escaped' | 'recontained' | null, release?: { room: Room; point: Point }) {
    if (this.carrying?.actor === actor) this.carrying = null;
    const { id, vars } = dropCue(target, placed, transfer);
    if (id !== 'drop:invalid') {
      this.cue(id, actor, vars, target.kind === 'agent' ? target.partner : null);
      return;
    }
    const inRoom = release && release.point.x >= 0 && release.point.y >= 0 &&
      release.point.x < release.room.width && release.point.y < release.room.height;
    this.cue('drop:invalid', inRoom ? release : actor, vars);
    this.cue('snap-back', actor);
  }

  /** The carry ended without a drop (Escape, lost focus, the actor became unavailable). */
  carryCancelled(actor: CameraActor) {
    if (this.carrying?.actor !== actor) return;
    this.carrying = null;
    this.cue('snap-back', actor);
  }

  // --- Renderer hooks ----------------------------------------------------------

  /** Visual squash, hop and shake for an actor drawn in the room. */
  pose = (actor: CameraActor): ActorPose | null => {
    if (this.calm) return null;
    let stretch = 0;
    let lift = 0;
    let offsetX = 0;
    for (const cue of this.cues) {
      if (cue.actor !== actor) continue;
      const { spec, age } = cue;
      if (spec.hop && age < spec.hop.duration) lift += spec.hop.height * Math.sin(Math.PI * age / spec.hop.duration);
      if (spec.wobble && age < spec.wobble.duration) {
        const fade = (1 - age / spec.wobble.duration) ** 2;
        stretch += spec.wobble.stretch * fade * Math.cos(Math.PI * 2 * spec.wobble.frequency * age);
      }
      if (spec.shake && age < spec.shake.duration) {
        offsetX += spec.shake.amount * (1 - age / spec.shake.duration) * Math.sin(Math.PI * 2 * spec.shake.frequency * age);
      }
    }
    if (!stretch && !lift && !offsetX) return null;
    return { scaleX: 1 + stretch, scaleY: 1 - stretch, rotate: 0, lift, offsetX: Math.round(offsetX) };
  };

  /** Outline colour overrides (flashes) layered over the usual hover and selection outlines. */
  decorate<K extends CameraActor | Remains>(highlights: Map<K, string>): Map<K, string> {
    for (const cue of this.cues) {
      const flash = cue.spec.flash;
      if (!flash || !cue.actor || cue.age >= flash.duration) continue;
      const on = this.calm || Math.floor((cue.age / flash.duration) * flash.blinks * 2) % 2 === 0;
      if (on) highlights.set(cue.actor as K, feedbackColor(flash.color, cue.actor));
    }
    return highlights;
  }

  /** Floor decals (rings) drawn under everyone standing in the room. */
  drawFloor(ctx: CanvasRenderingContext2D, room: Room) {
    for (const cue of this.cues) {
      if (!cue.spec.rings || this.roomOf(cue) !== room) continue;
      const at = this.anchorPoint(cue);
      for (const ring of cue.spec.rings) {
        const age = cue.age - (ring.delay ?? 0);
        if (age < 0 || age >= ring.duration) continue;
        const t = age / ring.duration;
        const [from, to] = ring.radius;
        const radius = this.calm ? to : from + (to - from) * EASINGS[ring.ease](t);
        drawRing(ctx, at.x, at.y, radius, ring.squash, feedbackColor(ring.color, cue.actor), (ring.alpha ?? 1) * (1 - t));
      }
    }
  }

  /** Everything else: sparks, marks, tethers and reticles. Call after the room is drawn. */
  draw(ctx: CanvasRenderingContext2D, renderer: FeedbackRenderer, scene: FeedbackScene) {
    const { viewed } = scene;
    this.sparks.draw(ctx, viewed);
    for (const cue of this.cues) {
      if (this.roomOf(cue) !== viewed) continue;
      const at = this.anchorPoint(cue);
      this.drawCueMark(ctx, cue, at);
      this.drawCueTether(ctx, cue, at, viewed);
    }
    const clock = { time: this.time, dt: this.dt, calm: this.calm };
    this.reticles.draw(ctx, renderer, scene, this.carrying?.actor ?? null, clock);
  }

  /**
   * Draws the landing preview for a carried actor and returns the pose to hold them in: lifted off
   * their shadow, bobbing, and swinging from the grab point as the pointer moves.
   */
  carry(ctx: CanvasRenderingContext2D, actor: CameraActor, point: Point, grab: Point, target: DropTarget): ActorPose | null {
    if (this.carrying?.actor !== actor) this.carrying = startCarry(actor, this.time);
    const carry = this.carrying;
    const calm = this.calm;
    drawLandingPreview(ctx, actor, point, target, this.time, calm);
    return calm ? null : carryPose(carry, point, grab, this.time, this.dt);
  }

  /** Positions the floating text over the camera; call after the room is drawn. */
  syncPopups(renderer: FeedbackRenderer, world: World, viewed: Room) {
    this.popups.sync(renderer, world, viewed);
  }

  dispose() {
    this.popups.clear();
    this.cues = [];
    this.sparks.clear();
    this.carrying = null;
  }

  // --- Internals ---------------------------------------------------------------

  private roomOf(cue: LiveCue) {
    return cue.actor ? carrierOf(cue.actor).room : cue.room;
  }

  private anchorPoint(cue: LiveCue) {
    return cue.actor ? feet(cue.actor) : cue.point;
  }

  private drawCueMark(ctx: CanvasRenderingContext2D, cue: LiveCue, at: Point) {
    const { mark } = cue.spec;
    if (!mark || cue.age >= mark.duration) return;
    const t = cue.age / mark.duration;
    const size = this.calm ? mark.size : mark.size * Math.min(MARK_FEEL.maxScale, EASINGS.outBack(progress(cue.age, MARK_FEEL.popIn)));
    drawMark(ctx, mark.shape, at.x, at.y - mark.size, size, feedbackColor(mark.color, cue.actor), fadeOut(t));
  }

  private drawCueTether(ctx: CanvasRenderingContext2D, cue: LiveCue, at: Point, viewed: Room) {
    const { tether } = cue.spec;
    if (!tether || !cue.partner || cue.age >= tether.duration || cue.partner.room !== viewed) return;
    const end = feet(cue.partner);
    drawDottedLine(ctx, at.x, at.y, end.x, end.y, TETHER_FEEL.spacing, this.calm ? 0 : cue.age * TETHER_FEEL.speed,
      feedbackColor(tether.color, cue.actor), fadeOut(cue.age / tether.duration) * TETHER_FEEL.alpha);
  }
}
