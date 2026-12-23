// The feel of carrying an actor: the landing preview at the drop point and the held sprite's lift, bob and swing.

import type { Point } from '../../rooms/room.ts';
import type { ActorPose } from '../../rendering/renderActors.ts';
import type { CameraActor } from '../../world.ts';
import type { DropTarget } from '../agentDrag.ts';
import { feedbackColor, progress } from './feedbackCues.ts';
import { drawDottedLine, drawMark, drawRing } from './feedbackDraw.ts';
import { CARRY_FEEL, EASINGS } from './feedbackTuning.ts';

/** An actor held by the pointer, and the swing it has picked up. */
export interface Carry {
  actor: CameraActor;
  since: number;
  last: Point | null;
  velocity: number;
  angle: number;
  spin: number;
}

export function startCarry(actor: CameraActor, since: number): Carry {
  return { actor, since, last: null, velocity: 0, angle: 0, spin: 0 };
}

/** Where the carried actor will land: a pulsing ring (with a guide line to it), or a cross when the drop is refused. */
export function drawLandingPreview(
  ctx: CanvasRenderingContext2D, actor: CameraActor, point: Point, target: DropTarget, time: number, calm: boolean,
) {
  const { preview } = CARRY_FEEL;
  const pulse = calm ? 0 : preview.pulse.amount * (0.5 - 0.5 * Math.cos(Math.PI * 2 * time / preview.pulse.period));

  if (target.kind === 'invalid') {
    drawMark(ctx, 'cross', point.x, point.y - preview.crossSize, preview.crossSize, feedbackColor(preview.invalid, actor), preview.alpha);
    return;
  }
  const color = feedbackColor(preview.valid, actor);
  const { guide, inner } = preview;
  if (Math.hypot(target.point.x - point.x, target.point.y - point.y) >= guide.minDistance) {
    drawDottedLine(ctx, point.x, point.y, target.point.x, target.point.y, guide.spacing,
      calm ? 0 : time * guide.speed, feedbackColor(guide.color, actor), guide.alpha);
  }
  drawRing(ctx, target.point.x, target.point.y, preview.radius + pulse, preview.squash, color, preview.alpha);
  drawRing(ctx, target.point.x, target.point.y, Math.max(1, (preview.radius + pulse) / inner.divisor), preview.squash, color, preview.alpha * inner.alpha);
}

/**
 * Advances the swing by one frame and returns the pose to hold the actor in: lifted off their shadow,
 * bobbing, and swinging from the grab point as the pointer moves.
 */
export function carryPose(carry: Carry, point: Point, grab: Point, time: number, dt: number): ActorPose {
  const { sway } = CARRY_FEEL;
  if (carry.last && dt > 0) {
    const speed = (point.x - carry.last.x) / dt;
    carry.velocity += (speed - carry.velocity) * Math.min(1, dt * sway.catchUp);
  }
  carry.last = { ...point };
  const goal = Math.max(-sway.max, Math.min(sway.max, carry.velocity * sway.perSpeed));
  // Spring toward the swing angle in fixed steps, so it stays stable when frames are uneven.
  for (let left = dt; left > 0; left -= sway.step) {
    const step = Math.min(left, sway.step);
    carry.spin += (sway.stiffness * (goal - carry.angle) - sway.damping * carry.spin) * step;
    carry.angle += carry.spin * step;
  }
  const age = time - carry.since;
  const t = progress(age, CARRY_FEEL.liftIn.duration);
  const lift = CARRY_FEEL.lift * EASINGS[CARRY_FEEL.liftIn.ease](t) +
    CARRY_FEEL.bob.amount * Math.sin(Math.PI * 2 * age / CARRY_FEEL.bob.period) * t;
  const stretch = CARRY_FEEL.stretch * (1 - t);
  return {
    scaleX: 1 - stretch * CARRY_FEEL.thinning, scaleY: 1 + stretch, rotate: carry.angle, lift, offsetX: 0,
    pivot: { x: grab.x, y: grab.y + lift },
  };
}
