// Pixel-art drawing primitives for interaction feedback. The context is in room pixels (as after
// Renderer.draw), and everything is plotted as whole 1x1 room pixels so the effects sit on the same
// grid as the sprites instead of looking like smooth vector overlays.

import type { Rect } from '../../rooms/navMap.ts';
import { FEEDBACK_PALETTE } from './feedbackTuning.ts';

type Ctx = CanvasRenderingContext2D;

/** Shadow under every glyph so bright effects still read on bright floors. */
const INK = FEEDBACK_PALETTE.ink;
const INK_ALPHA = 0.55;

const key = (x: number, y: number) => (x + 4096) * 8192 + (y + 4096);

/** Pixels on an ellipse outline, each listed once so translucent rings stay evenly translucent. */
export function ellipsePixels(cx: number, cy: number, rx: number, ry: number): [number, number][] {
  const seen = new Set<number>();
  const pixels: [number, number][] = [];
  const steps = Math.max(12, Math.ceil(Math.PI * 3 * Math.max(rx, ry)));
  for (let i = 0; i < steps; i++) {
    const angle = (i / steps) * Math.PI * 2;
    const x = Math.round(cx + Math.cos(angle) * rx);
    const y = Math.round(cy + Math.sin(angle) * ry);
    const id = key(x, y);
    if (seen.has(id)) continue;
    seen.add(id);
    pixels.push([x, y]);
  }
  return pixels;
}

/** Pixels on a straight line (Bresenham), endpoints included. */
export function linePixels(x0: number, y0: number, x1: number, y1: number): [number, number][] {
  x0 = Math.round(x0); y0 = Math.round(y0); x1 = Math.round(x1); y1 = Math.round(y1);
  const pixels: [number, number][] = [];
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  for (;;) {
    pixels.push([x0, y0]);
    if (x0 === x1 && y0 === y1) return pixels;
    const doubled = 2 * error;
    if (doubled >= dy) { error += dy; x0 += sx; }
    if (doubled <= dx) { error += dx; y0 += sy; }
  }
}

function plot(ctx: Ctx, pixels: readonly [number, number][], color: string, alpha: number, shadow = false) {
  if (alpha <= 0 || !pixels.length) return;
  ctx.save();
  if (shadow) {
    ctx.globalAlpha = alpha * INK_ALPHA;
    ctx.fillStyle = INK;
    for (const [x, y] of pixels) ctx.fillRect(x + 1, y + 1, 1, 1);
  }
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  for (const [x, y] of pixels) ctx.fillRect(x, y, 1, 1);
  ctx.restore();
}

export function drawRing(ctx: Ctx, cx: number, cy: number, radius: number, squash: number, color: string, alpha: number) {
  if (radius < 0.5) return;
  plot(ctx, ellipsePixels(cx, cy, radius, Math.max(0.5, radius * squash)), color, alpha);
}

/** Corner brackets around a box, with optional crosshair ticks pointing in from the middle of each side. */
export function drawBrackets(ctx: Ctx, box: Rect, arm: number, color: string, alpha: number, ticks = 0) {
  const x0 = Math.round(box.x);
  const y0 = Math.round(box.y);
  const x1 = Math.round(box.x + box.w) - 1;
  const y1 = Math.round(box.y + box.h) - 1;
  if (x1 <= x0 || y1 <= y0) return;
  const reachX = Math.max(1, Math.min(arm, Math.floor((x1 - x0) / 2)));
  const reachY = Math.max(1, Math.min(arm, Math.floor((y1 - y0) / 2)));
  const pixels: [number, number][] = [];
  for (let i = 0; i < reachX; i++) pixels.push([x0 + i, y0], [x1 - i, y0], [x0 + i, y1], [x1 - i, y1]);
  for (let i = 1; i < reachY; i++) pixels.push([x0, y0 + i], [x1, y0 + i], [x0, y1 - i], [x1, y1 - i]);
  if (ticks > 0) {
    const cx = Math.round((x0 + x1) / 2);
    const cy = Math.round((y0 + y1) / 2);
    for (let i = 1; i <= ticks; i++) pixels.push([cx, y0 - i], [cx, y1 + i], [x0 - i, cy], [x1 + i, cy]);
  }
  plot(ctx, pixels, color, alpha, true);
}

/** A one-pixel line across a box, e.g. a scanner sweep. */
export function drawScanLine(ctx: Ctx, box: Rect, progress: number, color: string, alpha: number) {
  const x0 = Math.round(box.x) + 1;
  const x1 = Math.round(box.x + box.w) - 2;
  const y = Math.round(box.y + 1 + (box.h - 3) * progress);
  if (x1 < x0) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.fillRect(x0, y, x1 - x0 + 1, 1);
  ctx.restore();
}

/** A pixel glyph centred on a point: an X, or a tick mark. `size` is its width and height. */
export function drawMark(ctx: Ctx, shape: 'cross' | 'check', cx: number, cy: number, size: number, color: string, alpha: number) {
  const half = Math.max(1, Math.round(size / 2));
  const x = Math.round(cx);
  const y = Math.round(cy);
  const pixels = shape === 'cross'
    ? [...linePixels(x - half, y - half, x + half, y + half), ...linePixels(x - half, y + half, x + half, y - half)]
    : [...linePixels(x - half, y, x - Math.round(half / 3), y + Math.round(half * 2 / 3)),
      ...linePixels(x - Math.round(half / 3), y + Math.round(half * 2 / 3), x + half, y - half)];
  // Glyphs are two pixels thick so they stay legible at 100% zoom.
  plot(ctx, pixels.flatMap(([px, py]) => [[px, py], [px + 1, py]] as [number, number][]), color, alpha, true);
}

/** Dots spaced along a line, shifted by `offset` so they appear to march from start to end. */
export function drawDottedLine(
  ctx: Ctx, x0: number, y0: number, x1: number, y1: number, spacing: number, offset: number, color: string, alpha: number,
) {
  const length = Math.hypot(x1 - x0, y1 - y0);
  if (length < 1) return;
  const pixels: [number, number][] = [];
  const start = ((offset % spacing) + spacing) % spacing;
  for (let d = start; d <= length; d += spacing) {
    pixels.push([Math.round(x0 + (x1 - x0) * d / length), Math.round(y0 + (y1 - y0) * d / length)]);
  }
  plot(ctx, pixels, color, alpha, true);
}

/** Single-pixel debris. */
export function drawSpark(ctx: Ctx, x: number, y: number, color: string, alpha: number) {
  plot(ctx, [[Math.round(x), Math.round(y)]], color, alpha);
}
