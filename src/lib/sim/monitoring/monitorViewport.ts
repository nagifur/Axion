import type { EventListeners } from './monitorDom.ts';
import type { Point } from '../rooms/room.ts';

const ZOOM_LEVELS = [1, 1.5, 2, 3, 4];

/**
 * The rung below 100%: a whole-floor overview that takes over the zoom buttons while it is open.
 * Zooming out of a fitted room opens it.
 */
export interface FloorZoom {
  readonly active: boolean;
  /** Whether the overview can open right now (not while carrying someone or editing). */
  readonly available: boolean;
  readonly canZoomOut: boolean;
  readonly canReset: boolean;
  enter(): void;
  zoomIn(): void;
  zoomOut(): void;
  reset(): void;
}

/** Fit-relative stage geometry; following may expose the backdrop to keep an actor exactly centered. */
export function viewportFrame(
  room: { width: number; height: number }, screen: { width: number; height: number },
  zoom: number, center: Point, following = false,
) {
  const scale = Math.min(screen.width / room.width, screen.height / room.height) * zoom;
  const width = room.width * scale;
  const height = room.height * scale;
  const offset = (size: number, available: number, focus: number) => {
    const desired = available / 2 - focus * size;
    return following ? desired : size <= available ? (available - size) / 2
      : Math.max(available - size, Math.min(0, desired));
  };
  return { width, height, left: offset(width, screen.width, center.x), top: offset(height, screen.height, center.y), scale };
}

export function bindViewport(root: HTMLElement, stage: HTMLElement | null, listeners: EventListeners) {
  const screen = root.querySelector<HTMLElement>('[data-monitor-screen]');
  const zoomIn = root.querySelector<HTMLButtonElement>('[data-monitor-zoom-in]');
  const zoomOut = root.querySelector<HTMLButtonElement>('[data-monitor-zoom-out]');
  const reset = root.querySelector<HTMLButtonElement>('[data-monitor-zoom-reset]');
  const label = root.querySelector<HTMLElement>('[data-monitor-zoom-level]');
  let level = 0;
  let center: Point = { x: 0.5, y: 0.5 };
  let frame: ReturnType<typeof viewportFrame> | null = null;
  let room = { width: 1, height: 1 };
  let focus: Point | null = null;
  let locked = false;
  let floor: FloorZoom | null = null;
  const resetLabel = reset?.textContent ?? '';

  function refreshControls() {
    const overview = floor?.active ? floor : null;
    const zoom = ZOOM_LEVELS[level];
    if (zoomIn) zoomIn.disabled = overview ? false : locked || level === ZOOM_LEVELS.length - 1;
    if (zoomOut) zoomOut.disabled = overview ? !overview.canZoomOut : locked || (level === 0 && !floor?.available);
    if (reset) {
      reset.disabled = overview ? !overview.canReset : locked || level === 0;
      const text = overview ? 'Fit floor' : resetLabel;
      if (reset.textContent !== text) reset.textContent = text;
    }
    const text = overview ? 'Floor' : `${zoom * 100}%`;
    if (label && label.textContent !== text) label.textContent = text;
  }

  function update(nextRoom = room, nextFocus = focus, disabled = locked) {
    room = nextRoom;
    focus = nextFocus;
    locked = disabled;
    if (!stage || !screen || !screen.clientWidth || !screen.clientHeight) return;
    const zoom = ZOOM_LEVELS[level];
    if (focus && zoom > 1 && !locked) center = { x: focus.x / room.width, y: focus.y / room.height };
    const next = viewportFrame(room, { width: screen.clientWidth, height: screen.clientHeight },
      zoom, zoom === 1 ? { x: 0.5, y: 0.5 } : center, zoom > 1 && (!!focus || locked));
    if (!frame || next.width !== frame.width || next.height !== frame.height ||
      next.left !== frame.left || next.top !== frame.top) {
      stage.style.width = `${next.width}px`;
      stage.style.height = `${next.height}px`;
      stage.style.left = `${next.left}px`;
      stage.style.top = `${next.top}px`;
    }
    frame = next;
    if (zoom > 1) center = {
      x: (screen.clientWidth / 2 - next.left) / next.width,
      y: (screen.clientHeight / 2 - next.top) / next.height,
    };
    stage.classList.toggle('is-zoomed', zoom > 1 && !locked);
    refreshControls();
  }

  const change = (step: number) => {
    if (floor?.active) {
      if (step > 0) floor.zoomIn();
      else floor.zoomOut();
      refreshControls();
      return;
    }
    if (locked) return;
    if (step < 0 && level === 0 && floor?.available) {
      floor.enter();
      refreshControls();
      return;
    }
    level = Math.max(0, Math.min(ZOOM_LEVELS.length - 1, level + step));
    update();
  };
  if (zoomIn) listeners.listen(zoomIn, 'click', () => change(1));
  if (zoomOut) listeners.listen(zoomOut, 'click', () => change(-1));
  if (reset) listeners.listen(reset, 'click', () => {
    if (floor?.active) {
      floor.reset();
      refreshControls();
      return;
    }
    if (locked) return;
    level = 0;
    center = { x: 0.5, y: 0.5 };
    update();
  });

  return {
    update,
    refreshControls,
    get zoom() { return ZOOM_LEVELS[level]; },
    get canPan() { return level > 0 && !locked && !floor?.active; },
    /** Where the feed sits on the screen right now, in screen pixels. */
    get frame() { return frame; },
    /** Plugs in the floor overview as the zoom level below 100%. */
    setFloor(next: FloorZoom | null) {
      floor = next;
      refreshControls();
    },
    /** Back to 100%, e.g. before leaving for the overview so returning lands on the fitted room. */
    fit() {
      level = 0;
      center = { x: 0.5, y: 0.5 };
      update();
    },
    /** Give a located subject a close-up without discarding a closer zoom the operator picked. */
    zoomForFollow() {
      level = Math.max(1, level);
      update();
    },
    cameraChanged() { center = { x: 0.5, y: 0.5 }; focus = null; },
    pan(dx: number, dy: number) {
      if (!frame || !level || locked) return;
      center = { x: center.x - dx / frame.width, y: center.y - dy / frame.height };
      update(room, null);
    },
    dispose() {
      floor = null;
      if (reset) reset.textContent = resetLabel;
      for (const property of ['width', 'height', 'left', 'top']) stage?.style.removeProperty(property);
      stage?.classList.remove('is-zoomed');
    },
  };
}

export type MonitorViewport = ReturnType<typeof bindViewport>;
