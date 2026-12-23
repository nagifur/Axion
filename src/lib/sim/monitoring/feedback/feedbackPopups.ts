// Floating cue text: DOM spans laid over the camera canvas, stacked per actor, popped in and faded out.

import type { Point, Room } from '../../rooms/room.ts';
import type { CameraActor, World } from '../../world.ts';
import {
  fadeOut, feedbackColor, formatCueText, progress,
  type CueVars, type FeedbackRenderer, type LiveCue,
} from './feedbackCues.ts';
import { EASINGS, FEEDBACK_LIMITS, POPUP_FEEL, type PopupSpec } from './feedbackTuning.ts';

interface Popup {
  element: HTMLElement;
  actor: CameraActor | null;
  room: Room;
  point: Point;
  rise: number;
  duration: number;
  age: number;
}

/** The part of the layer the stage shows, in layer pixels. */
interface VisibleWindow {
  width: number; height: number;
  left: number; top: number; right: number; bottom: number;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(Math.max(min, max), value));

export class PopupLayer {
  private readonly layer: HTMLElement | null;
  private readonly reducedMotion: () => boolean;
  private popups: Popup[] = [];

  /** `layer` is laid over the camera canvas at room size; without it nothing is shown. */
  constructor(layer: HTMLElement | null, reducedMotion: () => boolean) {
    this.layer = layer;
    this.reducedMotion = reducedMotion;
  }

  add(spec: PopupSpec, cue: LiveCue, vars: CueVars) {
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

  update(dt: number) {
    for (const popup of this.popups) popup.age += dt;
    for (const popup of this.popups.filter((popup) => popup.age >= popup.duration)) popup.element.remove();
    this.popups = this.popups.filter((popup) => popup.age < popup.duration);
  }

  /** Positions the floating text over the camera; call after the room is drawn. */
  sync(renderer: FeedbackRenderer, world: World, viewed: Room) {
    if (!this.popups.length || !this.layer) return;
    const calm = this.reducedMotion();
    const stacks = new Map<CameraActor | Popup, number>();
    const view = visibleWindow(this.layer);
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
      place(popup, head, stack, view, viewed, calm);
    }
  }

  clear() {
    for (const popup of this.popups) popup.element.remove();
    this.popups = [];
  }
}

/** Puts one popup above `head`, `stack` popups up from the bottom, clamped inside the visible camera. */
function place(popup: Popup, head: Point, stack: number, view: VisibleWindow, viewed: Room, calm: boolean) {
  const { element } = popup;
  const t = popup.age / popup.duration;
  const rise = calm ? 0 : popup.rise * EASINGS.outCubic(t);
  const scale = calm ? 1 : Math.max(0, EASINGS.outBack(progress(popup.age, POPUP_FEEL.popIn)));
  const lift = Math.round(rise + POPUP_FEEL.baseLift + stack * POPUP_FEEL.stack);
  // Keep the text inside the visible camera even when the anchor sits at the edge.
  const halfWidth = element.offsetWidth / 2;
  const x = clamp(head.x / viewed.width * view.width, view.left + halfWidth + POPUP_FEEL.edge,
    view.right - halfWidth - POPUP_FEEL.edge);
  const y = clamp(head.y / viewed.height * view.height, view.top + element.offsetHeight + lift + POPUP_FEEL.edge,
    view.bottom);
  element.style.left = `${x}px`;
  element.style.top = `${y}px`;
  element.style.opacity = String(Math.min(calm ? 1 : progress(popup.age, POPUP_FEEL.fadeIn), fadeOut(t)));
  element.style.transform = `translate(-50%, calc(-100% - ${lift}px)) scale(${scale.toFixed(3)})`;
}

/** The part of the (possibly zoomed, larger-than-screen) layer the stage shows, in layer pixels. */
function visibleWindow(layer: HTMLElement): VisibleWindow {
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
