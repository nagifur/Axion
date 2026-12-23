/** Dragging the zoomed feed with the pointer; starts on empty floor and takes over once the pointer travels. */
import { distance } from '../rooms/navMap.ts';
import type { Point } from '../rooms/room.ts';
import { DRAG_START_PX, type ClickSuppression } from './monitorGesture.ts';
import type { MonitorSelection } from './monitorSelection.ts';
import type { MonitorViewport } from './monitorViewport.ts';

interface Pan {
  pointerId: number;
  start: Point;
  last: Point;
  active: boolean;
}

export class PanGesture {
  private pan: Pan | null = null;
  private readonly root: HTMLElement;
  private readonly inputSurface: HTMLElement;
  private readonly viewport: Pick<MonitorViewport, 'pan'>;
  private readonly selection: Pick<MonitorSelection, 'stopFollowing'>;
  private readonly suppress: ClickSuppression;

  constructor(
    root: HTMLElement, inputSurface: HTMLElement, viewport: Pick<MonitorViewport, 'pan'>,
    selection: Pick<MonitorSelection, 'stopFollowing'>, suppress: ClickSuppression,
  ) {
    this.root = root;
    this.inputSurface = inputSurface;
    this.viewport = viewport;
    this.selection = selection;
    this.suppress = suppress;
  }

  /** Whether a pan is pressed, even if the pointer has not travelled far enough to move the feed yet. */
  get busy() {
    return this.pan !== null;
  }

  owns(pointerId: number) {
    return this.pan?.pointerId === pointerId;
  }

  begin(event: PointerEvent) {
    const at = { x: event.clientX, y: event.clientY };
    this.pan = { pointerId: event.pointerId, start: at, last: { ...at }, active: false };
    this.inputSurface.setPointerCapture(event.pointerId);
  }

  /** Moves the feed with the pointer; only call for the pointer that `owns` the pan. */
  move(event: PointerEvent) {
    const pan = this.pan;
    if (!pan) return;
    const at = { x: event.clientX, y: event.clientY };
    if (!pan.active && distance(at, pan.start) >= DRAG_START_PX) {
      pan.active = true;
      this.selection.stopFollowing();
      this.root.classList.add('is-panning');
    }
    if (pan.active) {
      event.preventDefault();
      this.viewport.pan(at.x - pan.last.x, at.y - pan.last.y);
      this.suppress.click = this.suppress.doubleClick = true;
    }
    pan.last = at;
  }

  cancel() {
    if (!this.pan) return;
    const { pointerId } = this.pan;
    this.pan = null;
    this.root.classList.remove('is-panning');
    if (this.inputSurface.hasPointerCapture(pointerId)) this.inputSurface.releasePointerCapture(pointerId);
  }
}
