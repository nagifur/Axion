import type { EditorPanel } from '../editor/monitorEditor.ts';
import type { ForegroundReveal, PropPicker, Renderer } from '../rendering/render.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { CameraActor, LogTone, World } from '../world.ts';
import type { InteractionFeedback } from './feedback/feedback.ts';
import { CarryGesture } from './monitorCarry.ts';
import type { EventListeners } from './monitorDom.ts';
import { EditorPointerInput } from './monitorEditorInput.ts';
import { FeedTags } from './monitorFeedTags.ts';
import { ClickSuppression, createFeedGeometry, type ClientPoint } from './monitorGesture.ts';
import { FeedHover } from './monitorHover.ts';
import { FeedKeyboard } from './monitorKeys.ts';
import { PanGesture } from './monitorPan.ts';
import { FeedPointerRouter } from './monitorPointer.ts';
import type { MonitorSelection } from './monitorSelection.ts';
import type { MonitorViewport } from './monitorViewport.ts';

interface FeedInput {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  inputSurface: HTMLElement;
  tagLayer: HTMLElement;
  world: World;
  listeners: EventListeners;
  editorPanel: EditorPanel;
  selection: MonitorSelection;
  viewport: MonitorViewport;
  currentRoom(): Room;
  getRenderer(): Renderer | null;
  getPropPicker(): PropPicker | null;
  cameraOnLevel(level: number): Room | undefined;
  switchCamera(room: Room): void;
  updateCameraCounts(): void;
  log(message: string, tone: LogTone): void;
  /** Juice for pickups, drops and refusals; optional so headless tests can skip it. */
  feedback?: InteractionFeedback | null;
}

/**
 * Wires the feed's pointer and keyboard input: the pointer router dispatches to the prop editor, pan and carry
 * gestures or hover; keys back out of them. Returns what the frame loop needs to draw their on-screen state.
 */
export function bindFeedInput({
  root, canvas, inputSurface, tagLayer, world, listeners, editorPanel, selection, viewport,
  currentRoom, getRenderer, getPropPicker, cameraOnLevel, switchCamera, updateCameraCounts, log, feedback = null,
}: FeedInput) {
  const screen = root.querySelector<HTMLElement>('[data-monitor-screen]');
  const geometry = createFeedGeometry(canvas, screen, currentRoom);
  const suppress = new ClickSuppression();
  const hover = new FeedHover(canvas, world, viewport);
  const tags = new FeedTags({
    layer: tagLayer, canvas, screen, world, hover, viewport, currentRoom, select: selection.select,
  });
  const actorAt = (event: ClientPoint, point: Point) => {
    return tags.actorFor(document.elementFromPoint(event.clientX, event.clientY))
      ?? getRenderer()?.hitTest(world, point.x, point.y) ?? null;
  };

  const carry = new CarryGesture({
    root, canvas, inputSurface, world, geometry, suppress, hover, currentRoom, getPropPicker, cameraOnLevel,
    switchCamera, updateCameraCounts, actorAt, select: (actor) => selection.select(actor), log, feedback,
  });
  const pan = new PanGesture(root, inputSurface, viewport, selection, suppress);
  const editorInput = new EditorPointerInput(editorPanel, canvas, inputSurface, world, geometry);
  const pointer = new FeedPointerRouter({
    world, editorPanel, selection, viewport, geometry, suppress, hover, pan, carry, editorInput, getRenderer, actorAt,
  });
  const keyboard = new FeedKeyboard({ inputSurface, editorPanel, selection, viewport, pan, carry });

  listeners.listen(inputSurface, 'pointermove', pointer.onMove);
  listeners.listen(inputSurface, 'pointerenter', pointer.onMove);
  listeners.listen(inputSurface, 'pointerleave', pointer.onLeave);
  listeners.listen(inputSurface, 'click', pointer.onClick, true);
  listeners.listen(inputSurface, 'dblclick', pointer.onDoubleClick);
  listeners.listen(inputSurface, 'pointerdown', pointer.onDown);
  listeners.listen(inputSurface, 'pointerup', pointer.onUp);
  listeners.listen(inputSurface, 'pointercancel', pointer.onCancel);
  listeners.listen(inputSurface, 'lostpointercapture', pointer.onCancel);
  listeners.listen(window, 'blur', pointer.onCancel);
  listeners.listen(window, 'keydown', keyboard.onKeyDown);

  const tagsToggle = root.querySelector<HTMLButtonElement>('[data-monitor-toggle-tags]');
  if (tagsToggle) tags.bindToggle(tagsToggle, listeners);

  function foregroundReveal(): ForegroundReveal {
    return {
      pointer: editorPanel.active || !hover.pointer ? null : geometry.toRoom(hover.pointer),
      selected: selection.selected,
      followed: selection.followed,
    };
  }

  return {
    get held() { return carry.held; },
    get hovered() { return hover.actor; },
    cancelDrag: () => carry.cancel(),
    cancelPan: () => pan.cancel(),
    validatePickup: () => carry.validate(),
    updateDragCameraHover: () => carry.updateCameraHover(),
    highlights: () => hover.highlights(selection, currentRoom(), !!carry.held),
    foregroundReveal,
    drawHeld: (renderer: Renderer, navigationHint: string | null) => carry.draw(renderer, navigationHint),
    syncTags: (renderer: Renderer) => tags.sync(renderer, selection.selected, carry.heldHead),
    clearHover: () => hover.clear(),
    cameraChanged: () => carry.cameraChanged(),
    removed(agent: CameraActor) {
      carry.removed(agent);
      if (hover.actor === agent) hover.actor = null;
    },
  };
}
