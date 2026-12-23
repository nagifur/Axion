// Corner brackets around the hovered, selected and followed actors: they glide between targets,
// close in on a new lock and spread out when it ends.

import type { Rect } from '../../rooms/navMap.ts';
import type { Room } from '../../rooms/room.ts';
import type { CameraActor } from '../../world.ts';
import { feedbackColor, progress, type FeedbackRenderer, type FeedbackScene } from './feedbackCues.ts';
import { drawBrackets, drawScanLine } from './feedbackDraw.ts';
import { EASINGS, RETICLE_FADE_IN, RETICLES, type ReticleSpec } from './feedbackTuning.ts';

type ReticleKind = keyof typeof RETICLES;

interface Reticle {
  actor: CameraActor | null;
  box: Rect | null;
  room: Room | null;
  release: { box: Rect; actor: CameraActor; room: Room; since: number; alpha: number } | null;
}

/** The effects clock for the frame being drawn: seconds since start, the last step, and reduced motion. */
export interface ReticleClock {
  time: number;
  dt: number;
  calm: boolean;
}

const grow = (box: Rect, by: number): Rect => ({ x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 });
const sameBox = (a: Rect, b: Rect) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

function reticleAlpha(spec: ReticleSpec, age: number, calm: boolean) {
  const fade = spec.linger ? 1 - progress(age - spec.linger.hold, spec.linger.fade) : 1;
  const snap = spec.snap && !calm ? Math.min(1, progress(age, spec.snap.duration) * RETICLE_FADE_IN) : 1;
  return spec.alpha * fade * snap;
}

/** Gap between the sprite and the brackets: the resting padding plus the lock-on snap and idle breathing. */
function lockPadding(spec: ReticleSpec, age: number, calm: boolean) {
  let padding = spec.padding;
  if (spec.snap && !calm) {
    const t = progress(age, spec.snap.duration);
    padding += spec.snap.from * (1 - EASINGS[spec.snap.ease](t));
  }
  if (spec.breathe && !calm) padding += spec.breathe.amount * (0.5 - 0.5 * Math.cos(Math.PI * 2 * age / spec.breathe.period));
  return padding;
}

/** Moves the reticle's box toward the actor's bounds (or onto them at once, when it has none yet). */
function glideBox(reticle: Reticle, goal: Rect, spec: ReticleSpec, clock: ReticleClock): Rect {
  if (!reticle.box) reticle.box = { ...goal };
  else if (!sameBox(reticle.box, goal)) {
    const blend = clock.calm ? 1 : 1 - Math.exp(-spec.glide * clock.dt);
    reticle.box = {
      x: reticle.box.x + (goal.x - reticle.box.x) * blend, y: reticle.box.y + (goal.y - reticle.box.y) * blend,
      w: reticle.box.w + (goal.w - reticle.box.w) * blend, h: reticle.box.h + (goal.h - reticle.box.h) * blend,
    };
  }
  return reticle.box;
}

/** The brackets of a lost target spreading out and fading. */
function drawRelease(ctx: CanvasRenderingContext2D, reticle: Reticle, spec: ReticleSpec, viewed: Room, clock: ReticleClock) {
  const { release } = reticle;
  if (!release || !spec.release) return;
  const { box, room, since, alpha } = release;
  const t = (clock.time - since) / spec.release.duration;
  if (t >= 1 || room !== viewed) {
    reticle.release = null;
    return;
  }
  const padding = spec.padding + (spec.release.to - spec.padding) * (clock.calm ? 0 : EASINGS.outCubic(t));
  drawBrackets(ctx, grow(box, padding), spec.arm, feedbackColor(spec.color, release.actor), alpha * (1 - t), spec.ticks);
}

export class Reticles {
  /** When each actor's current lock began; the brackets fade and snap from then. */
  private readonly lockStarted = new WeakMap<CameraActor, number>();
  private readonly reticles: Record<ReticleKind, Reticle> = {
    hover: { actor: null, box: null, room: null, release: null },
    selected: { actor: null, box: null, room: null, release: null },
    followed: { actor: null, box: null, room: null, release: null },
  };

  /** A fresh lock on `actor` (a select or follow): its brackets close in from `time`. */
  lock(actor: CameraActor, time: number) {
    this.lockStarted.set(actor, time);
  }

  /** `held` is the actor being carried; it gets no hover brackets. */
  draw(ctx: CanvasRenderingContext2D, renderer: FeedbackRenderer, scene: FeedbackScene, held: CameraActor | null, clock: ReticleClock) {
    const { selected, followed, hovered } = scene;
    const targets = {
      followed,
      selected: selected === followed ? null : selected,
      hover: hovered && hovered !== selected && hovered !== followed && hovered !== held ? hovered : null,
    };
    for (const kind of ['hover', 'selected', 'followed'] as const) {
      this.drawKind(ctx, renderer, scene, kind, targets[kind], clock);
    }
  }

  private drawKind(
    ctx: CanvasRenderingContext2D, renderer: FeedbackRenderer, { world, viewed }: FeedbackScene,
    kind: ReticleKind, actor: CameraActor | null, clock: ReticleClock,
  ) {
    const reticle = this.reticles[kind];
    const spec: ReticleSpec = RETICLES[kind];
    const visible = !!actor && renderer.isTagVisible(actor, world);
    if (actor !== reticle.actor || reticle.room !== viewed || !visible) {
      this.retarget(kind, actor, visible, viewed, clock);
    }
    drawRelease(ctx, reticle, spec, viewed, clock);
    if (!actor || !visible) return;
    const age = clock.time - (this.lockStarted.get(actor) ?? -Infinity);
    const alpha = reticleAlpha(spec, age, clock.calm);
    if (alpha <= 0) {
      reticle.box = null;
      return;
    }

    const goal = renderer.actorBounds(actor);
    const box = grow(glideBox(reticle, goal, spec, clock), Math.max(1, lockPadding(spec, age, clock.calm)));
    const color = feedbackColor(spec.color, actor);
    drawBrackets(ctx, box, spec.arm, color, alpha, spec.ticks);
    if (spec.scan && !clock.calm) drawScanLine(ctx, box, (age / spec.scan.period) % 1, color, spec.scan.alpha * alpha);
  }

  /** Switches a reticle to a new target (or none), leaving a spreading release behind when it had a lock. */
  private retarget(kind: ReticleKind, actor: CameraActor | null, visible: boolean, viewed: Room, clock: ReticleClock) {
    const reticle = this.reticles[kind];
    const spec: ReticleSpec = RETICLES[kind];
    if (actor !== reticle.actor && reticle.actor && reticle.box && reticle.room === viewed && spec.release) {
      const alpha = reticleAlpha(spec, clock.time - (this.lockStarted.get(reticle.actor) ?? -Infinity), clock.calm);
      if (alpha > 0) reticle.release = { box: reticle.box, actor: reticle.actor, room: viewed, since: clock.time, alpha };
    }
    if (kind !== 'hover' || reticle.room !== viewed || !visible) reticle.box = null;
    reticle.actor = actor;
    reticle.room = visible ? viewed : null;
  }
}
