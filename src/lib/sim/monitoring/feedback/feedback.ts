// Interaction feedback runtime: plays the cues, reticles and carry feel described in feedbackTuning.ts.
// It runs on its own real-time clock (it keeps animating while the feed is paused) and never changes
// the simulation; it only adds poses, outlines, canvas overlays and DOM popups.

import { Creature } from '../../actors/creature.ts';
import { standingUseOf } from '../../props/propUse.ts';
import { range } from '../../random.ts';
import type { Rect } from '../../rooms/navMap.ts';
import type { Point, Room } from '../../rooms/room.ts';
import type { ActorPose } from '../../rendering/renderActors.ts';
import type { Remains } from '../../vore/remains.ts';
import type { CameraActor, World } from '../../world.ts';
import type { DropTarget } from '../agentDrag.ts';
import {
  drawBrackets, drawDottedLine, drawMark, drawRing, drawScanLine, drawSpark,
} from './feedbackDraw.ts';
import {
  CARRY_FEEL, EASINGS, FEEDBACK_CUES, FEEDBACK_LIMITS, FEEDBACK_PALETTE, RETICLES,
  type FeedbackColor, type FeedbackCue, type FeedbackCueId, type ReticleSpec,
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

const isActor = (anchor: FeedbackAnchor): anchor is CameraActor => 'character' in anchor;
const progress = (age: number, duration: number) => Math.min(1, Math.max(0, age / duration));
const grow = (box: Rect, by: number): Rect => ({ x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 });
const sameBox = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

interface LiveCue {
  id: FeedbackCueId;
  spec: FeedbackCue;
  actor: CameraActor | null;
  room: Room;
  point: Point;
  partner: CameraActor | null;
  age: number;
}

interface Spark {
  room: Room;
  x: number; y: number; z: number;
  vx: number; vz: number;
  gravity: number; bounce: number;
  color: string;
  age: number; life: number;
}

interface Popup {
  element: HTMLElement;
  actor: CameraActor | null;
  room: Room;
  point: Point;
  rise: number;
  duration: number;
  age: number;
}

interface Reticle {
  actor: CameraActor | null;
  box: Rect | null;
  room: Room | null;
  release: { box: Rect; actor: CameraActor; room: Room; since: number; alpha: number } | null;
}

interface Carry {
  actor: CameraActor;
  since: number;
  last: Point | null;
  velocity: number;
  angle: number;
  spin: number;
}

/** Popups stack upward in screen px so simultaneous ones never overlap. */
const POPUP_STACK_PX = 14;
const POPUP_EDGE_PX = 2;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), value));
const POPUP_POP_IN = 0.18;
/** Last share of a ring, mark or popup's life spent fading out. */
const FADE_TAIL = 0.35;

const defaultReducedMotion = () => typeof document !== 'undefined' && (document.documentElement?.dataset?.animations === 'off' ||
  (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches));

function reticleAlpha(spec: ReticleSpec, age: number, calm: boolean) {
  const fade = spec.linger ? 1 - progress(age - spec.linger.hold, spec.linger.fade) : 1;
  const snap = spec.snap && !calm ? Math.min(1, progress(age, spec.snap.duration) * 3) : 1;
  return spec.alpha * fade * snap;
}

export class InteractionFeedback {
  private readonly layer: HTMLElement | null;
  private readonly reducedMotion: () => boolean;
  private time = 0;
  private dt = 0;
  private cues: LiveCue[] = [];
  private sparks: Spark[] = [];
  private popups: Popup[] = [];
  private readonly cooldowns = new WeakMap<CameraActor, Map<FeedbackCueId, number>>();
  private readonly lockStarted = new WeakMap<CameraActor, number>();
  private readonly reticles: Record<keyof typeof RETICLES, Reticle> = {
    hover: { actor: null, box: null, room: null, release: null },
    selected: { actor: null, box: null, room: null, release: null },
    followed: { actor: null, box: null, room: null, release: null },
  };
  private carrying: Carry | null = null;

  constructor({ layer = null, reducedMotion = defaultReducedMotion }: FeedbackOptions = {}) {
    this.layer = layer;
    this.reducedMotion = reducedMotion;
  }

  get calm() { return this.reducedMotion(); }

  /** Advances every effect by real seconds. */
  update(dt: number) {
    this.dt = Math.max(0, Math.min(dt, 0.1));
    this.time += this.dt;
    for (const cue of this.cues) cue.age += this.dt;
    this.cues = this.cues.filter((cue) => cue.age < cueLength(cue.spec));
    for (const spark of this.sparks) this.stepSpark(spark, this.dt);
    this.sparks = this.sparks.filter((spark) => spark.age < spark.life);
    for (const popup of this.popups) popup.age += this.dt;
    for (const popup of this.popups.filter((popup) => popup.age >= popup.duration)) popup.element.remove();
    this.popups = this.popups.filter((popup) => popup.age < popup.duration);
  }

  /** Plays a cue from FEEDBACK_CUES. Returns false when it was skipped by its cooldown. */
  cue(id: FeedbackCueId, anchor: FeedbackAnchor, vars: CueVars = {}, partner: CameraActor | null = null): boolean {
    const spec: FeedbackCue = FEEDBACK_CUES[id];
    const actor = isActor(anchor) ? anchor : null;
    if (actor && spec.cooldown) {
      let used = this.cooldowns.get(actor);
      if (!used) this.cooldowns.set(actor, used = new Map());
      const last = used.get(id);
      if (last !== undefined && this.time - last < spec.cooldown) return false;
      used.set(id, this.time);
    }
    const room = actor ? actor.room : (anchor as { room: Room }).room;
    const point = actor ? feet(actor) : { ...(anchor as { point: Point }).point };
    const live: LiveCue = { id, spec, actor, room, point, partner, age: 0 };
    this.cues.push(live);
    if (this.cues.length > FEEDBACK_LIMITS.cues) this.cues.shift();
    if (spec.sparks && !this.calm) this.burst(live);
    if (spec.popup) this.popup(live, vars);
    return true;
  }

  // --- Game events -----------------------------------------------------------

  selectionChanged(change: SelectionChange) {
    const { actor } = change;
    if (change.type === 'select') {
      if (this.cue('select', actor) || !change.repeat) this.lockStarted.set(actor, this.time);
    } else if (change.type === 'follow') {
      this.lockStarted.set(actor, this.time);
      this.cue('follow', actor);
    } else if (change.type === 'unfollow') this.cue('unfollow', actor);
    else if (change.type === 'lost') this.cue('follow-lost', { room: actor.room, point: feet(actor) });
  }

  pickedUp(actor: CameraActor) {
    this.cue('pickup', actor);
    this.carrying = { actor, since: this.time, last: null, velocity: 0, angle: 0, spin: 0 };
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
    for (const spark of this.sparks) {
      if (spark.room !== viewed) continue;
      drawSpark(ctx, spark.x, spark.y - spark.z, spark.color, 1 - (spark.age / spark.life) ** 2);
    }
    for (const cue of this.cues) {
      if (this.roomOf(cue) !== viewed) continue;
      const at = this.anchorPoint(cue);
      const { mark, tether } = cue.spec;
      if (mark && cue.age < mark.duration) {
        const t = cue.age / mark.duration;
        const size = this.calm ? mark.size : mark.size * Math.min(1.2, EASINGS.outBack(progress(cue.age, 0.16)));
        drawMark(ctx, mark.shape, at.x, at.y - mark.size, size, feedbackColor(mark.color, cue.actor), fadeOut(t));
      }
      if (tether && cue.partner && cue.age < tether.duration && cue.partner.room === viewed) {
        const end = feet(cue.partner);
        drawDottedLine(ctx, at.x, at.y, end.x, end.y, 3, this.calm ? 0 : cue.age * 12,
          feedbackColor(tether.color, cue.actor), fadeOut(cue.age / tether.duration) * 0.9);
      }
    }
    this.drawReticles(ctx, renderer, scene);
  }

  /**
   * Draws the landing preview for a carried actor and returns the pose to hold them in: lifted off
   * their shadow, bobbing, and swinging from the grab point as the pointer moves.
   */
  carry(ctx: CanvasRenderingContext2D, actor: CameraActor, point: Point, grab: Point, target: DropTarget): ActorPose | null {
    if (this.carrying?.actor !== actor) this.carrying = { actor, since: this.time, last: null, velocity: 0, angle: 0, spin: 0 };
    const carry = this.carrying;
    const calm = this.calm;
    const { preview } = CARRY_FEEL;
    const valid = target.kind !== 'invalid';
    const pulse = calm ? 0 : preview.pulse.amount * (0.5 - 0.5 * Math.cos(Math.PI * 2 * this.time / preview.pulse.period));

    if (valid) {
      const color = feedbackColor(preview.valid, actor);
      const { guide } = preview;
      if (Math.hypot(target.point.x - point.x, target.point.y - point.y) >= guide.minDistance) {
        drawDottedLine(ctx, point.x, point.y, target.point.x, target.point.y, guide.spacing,
          calm ? 0 : this.time * guide.speed, feedbackColor(guide.color, actor), guide.alpha);
      }
      drawRing(ctx, target.point.x, target.point.y, preview.radius + pulse, preview.squash, color, preview.alpha);
      drawRing(ctx, target.point.x, target.point.y, Math.max(1, (preview.radius + pulse) / 3), preview.squash, color, preview.alpha * 0.6);
    } else {
      drawMark(ctx, 'cross', point.x, point.y - preview.crossSize, preview.crossSize, feedbackColor(preview.invalid, actor), preview.alpha);
    }

    if (calm) return null;
    const dt = this.dt;
    if (carry.last && dt > 0) {
      const speed = (point.x - carry.last.x) / dt;
      carry.velocity += (speed - carry.velocity) * Math.min(1, dt * 20);
    }
    carry.last = { ...point };
    const { sway } = CARRY_FEEL;
    const goal = Math.max(-sway.max, Math.min(sway.max, carry.velocity * sway.perSpeed));
    // Spring toward the swing angle; a fixed step keeps it stable when frames are uneven.
    for (let left = dt; left > 0; left -= 1 / 240) {
      const step = Math.min(left, 1 / 240);
      carry.spin += (sway.stiffness * (goal - carry.angle) - sway.damping * carry.spin) * step;
      carry.angle += carry.spin * step;
    }
    const age = this.time - carry.since;
    const t = progress(age, CARRY_FEEL.liftIn.duration);
    const lift = CARRY_FEEL.lift * EASINGS[CARRY_FEEL.liftIn.ease](t) +
      CARRY_FEEL.bob.amount * Math.sin(Math.PI * 2 * age / CARRY_FEEL.bob.period) * t;
    const stretch = CARRY_FEEL.stretch * (1 - t);
    return {
      scaleX: 1 - stretch * 0.6, scaleY: 1 + stretch, rotate: carry.angle, lift, offsetX: 0,
      pivot: { x: grab.x, y: grab.y + lift },
    };
  }

  /** Positions the floating text over the camera; call after the room is drawn. */
  syncPopups(renderer: FeedbackRenderer, world: World, viewed: Room) {
    if (!this.popups.length || !this.layer) return;
    const calm = this.calm;
    const stacks = new Map<CameraActor | Popup, number>();
    const view = this.visibleWindow(this.layer);
    for (let i = this.popups.length - 1; i >= 0; i--) {
      const popup = this.popups[i];
      const { element, actor } = popup;
      const shown = actor ? renderer.isTagVisible(actor, world) : popup.room === viewed;
      element.hidden = !shown;
      if (!shown) continue;
      const head = actor ? renderer.headPosition(actor) : popup.point;
      const key = actor ?? popup;
      const stack = stacks.get(key) ?? 0;
      stacks.set(key, stack + 1);
      const t = popup.age / popup.duration;
      const rise = calm ? 0 : popup.rise * EASINGS.outCubic(t);
      const scale = calm ? 1 : Math.max(0, EASINGS.outBack(progress(popup.age, POPUP_POP_IN)));
      const lift = Math.round(rise + 6 + stack * POPUP_STACK_PX);
      // Keep the text inside the visible camera even when the anchor sits at the edge.
      const halfWidth = element.offsetWidth / 2;
      const x = clamp(head.x / viewed.width * view.width, view.left + halfWidth + POPUP_EDGE_PX,
        view.right - halfWidth - POPUP_EDGE_PX);
      const y = clamp(head.y / viewed.height * view.height, view.top + element.offsetHeight + lift + POPUP_EDGE_PX,
        view.bottom);
      element.style.left = `${x}px`;
      element.style.top = `${y}px`;
      element.style.opacity = String(Math.min(calm ? 1 : progress(popup.age, 0.06), fadeOut(t)));
      element.style.transform = `translate(-50%, calc(-100% - ${lift}px)) scale(${scale.toFixed(3)})`;
    }
  }

  /** The part of the (possibly zoomed, larger-than-screen) layer the stage shows, in layer pixels. */
  private visibleWindow(layer: HTMLElement) {
    const width = layer.clientWidth, height = layer.clientHeight;
    const full = { width, height, left: 0, top: 0, right: width, bottom: height };
    const stage = layer.closest<HTMLElement>('[data-monitor-screen]') ?? layer.parentElement;
    const box = layer.getBoundingClientRect();
    if (!stage || !box.width || !box.height) return full;
    const clip = stage.getBoundingClientRect();
    const kx = width / box.width, ky = height / box.height;
    return {
      width, height,
      left: Math.max(0, (clip.left - box.left) * kx),
      top: Math.max(0, (clip.top - box.top) * ky),
      right: Math.min(width, (clip.right - box.left) * kx),
      bottom: Math.min(height, (clip.bottom - box.top) * ky),
    };
  }

  dispose() {
    for (const popup of this.popups) popup.element.remove();
    this.popups = [];
    this.cues = [];
    this.sparks = [];
    this.carrying = null;
  }

  // --- Internals ---------------------------------------------------------------

  private roomOf(cue: LiveCue) {
    return cue.actor ? carrierOf(cue.actor).room : cue.room;
  }

  private anchorPoint(cue: LiveCue) {
    return cue.actor ? feet(cue.actor) : cue.point;
  }

  private burst(cue: LiveCue) {
    const spec = cue.spec.sparks!;
    const count = Math.round(range(spec.count[0], spec.count[1]));
    for (let i = 0; i < count && this.sparks.length < FEEDBACK_LIMITS.sparks; i++) {
      const color = spec.colors[Math.floor(range(0, spec.colors.length)) % spec.colors.length];
      this.sparks.push({
        room: cue.room,
        x: cue.point.x + range(-3, 3), y: cue.point.y + range(-1, 1), z: 0,
        vx: range(spec.speed[0], spec.speed[1]) * (range(0, 1) < 0.5 ? -1 : 1),
        vz: range(spec.up[0], spec.up[1]),
        gravity: spec.gravity, bounce: spec.bounce,
        color: feedbackColor(color, cue.actor), age: 0, life: range(spec.life[0], spec.life[1]),
      });
    }
  }

  private stepSpark(spark: Spark, dt: number) {
    spark.age += dt;
    spark.vz -= spark.gravity * dt;
    spark.x += spark.vx * dt;
    spark.z += spark.vz * dt;
    if (spark.z < 0) {
      spark.z = 0;
      spark.vz = -spark.vz * spark.bounce;
      spark.vx *= 0.6;
    }
  }

  private popup(cue: LiveCue, vars: CueVars) {
    const spec = cue.spec.popup!;
    if (!this.layer || typeof document === 'undefined') return;
    const text = formatCueText(spec.text, vars);
    if (!text) return;
    const element = document.createElement('span');
    element.className = `monitor-fx-popup is-${spec.size}`;
    element.textContent = text;
    element.style.setProperty('--fx-color', feedbackColor(spec.color, cue.actor));
    element.style.opacity = '0';
    this.layer.append(element);
    this.popups.push({ element, actor: cue.actor, room: cue.room, point: cue.point, rise: spec.rise, duration: spec.duration, age: 0 });
    while (this.popups.length > FEEDBACK_LIMITS.popups) this.popups.shift()!.element.remove();
  }

  private drawReticles(ctx: CanvasRenderingContext2D, renderer: FeedbackRenderer, scene: FeedbackScene) {
    const { selected, followed, hovered, world, viewed } = scene;
    const held = this.carrying?.actor ?? null;
    const calm = this.calm;
    const targets = {
      followed,
      selected: selected === followed ? null : selected,
      hover: hovered && hovered !== selected && hovered !== followed && hovered !== held ? hovered : null,
    };
    for (const kind of ['hover', 'selected', 'followed'] as const) {
      const reticle = this.reticles[kind];
      const spec: ReticleSpec = RETICLES[kind];
      const actor = targets[kind];
      const visible = !!actor && renderer.isTagVisible(actor, world);
      if (actor !== reticle.actor || reticle.room !== viewed || !visible) {
        if (actor !== reticle.actor && reticle.actor && reticle.box && reticle.room === viewed && spec.release) {
          const alpha = reticleAlpha(spec, this.time - (this.lockStarted.get(reticle.actor) ?? -Infinity), calm);
          if (alpha > 0) reticle.release = { box: reticle.box, actor: reticle.actor, room: viewed, since: this.time, alpha };
        }
        if (kind !== 'hover' || reticle.room !== viewed || !visible) reticle.box = null;
        reticle.actor = actor;
        reticle.room = visible ? viewed : null;
      }
      if (reticle.release && spec.release) {
        const { box, room, since, alpha } = reticle.release;
        const t = (this.time - since) / spec.release.duration;
        if (t >= 1 || room !== viewed) reticle.release = null;
        else {
          const padding = spec.padding + (spec.release.to - spec.padding) * (calm ? 0 : EASINGS.outCubic(t));
          drawBrackets(ctx, grow(box, padding), spec.arm, feedbackColor(spec.color, reticle.release.actor), alpha * (1 - t), spec.ticks);
        }
      }
      if (!actor || !visible) continue;
      const age = this.time - (this.lockStarted.get(actor) ?? -Infinity);
      const alpha = reticleAlpha(spec, age, calm);
      if (alpha <= 0) {
        reticle.box = null;
        continue;
      }

      const goal = renderer.actorBounds(actor);
      if (!reticle.box) reticle.box = { ...goal };
      else if (!sameBox(reticle.box, goal)) {
        const blend = calm ? 1 : 1 - Math.exp(-spec.glide * this.dt);
        reticle.box = {
          x: reticle.box.x + (goal.x - reticle.box.x) * blend, y: reticle.box.y + (goal.y - reticle.box.y) * blend,
          w: reticle.box.w + (goal.w - reticle.box.w) * blend, h: reticle.box.h + (goal.h - reticle.box.h) * blend,
        };
      }
      let padding = spec.padding;
      if (spec.snap && !calm) {
        const t = progress(age, spec.snap.duration);
        padding += spec.snap.from * (1 - EASINGS[spec.snap.ease](t));
      }
      if (spec.breathe && !calm) padding += spec.breathe.amount * (0.5 - 0.5 * Math.cos(Math.PI * 2 * age / spec.breathe.period));
      const box = grow(reticle.box, Math.max(1, padding));
      const color = feedbackColor(spec.color, actor);
      drawBrackets(ctx, box, spec.arm, color, alpha, spec.ticks);
      if (spec.scan && !calm) drawScanLine(ctx, box, (age / spec.scan.period) % 1, color, spec.scan.alpha * alpha);
    }
  }
}

/** Swallowed prey are drawn as (and move with) whoever swallowed them. */
function carrierOf(actor: CameraActor): CameraActor {
  return actor.vore.inside?.predator ?? actor;
}

/** Where an actor touches the floor; prop occupants use the bottom of the prop. */
function feet(actor: CameraActor): Point {
  const carrier = carrierOf(actor);
  if (carrier.insideProp) {
    const bounds = carrier.insideProp.bounds;
    return { x: bounds.x + bounds.w / 2, y: bounds.y + bounds.h };
  }
  return { x: carrier.x, y: carrier.y };
}

function fadeOut(t: number) {
  return t < 1 - FADE_TAIL ? 1 : Math.max(0, (1 - t) / FADE_TAIL);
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
