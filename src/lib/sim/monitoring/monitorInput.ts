import { Creature } from '../actors/creature.ts';
import { cellDoorAt, dropTarget, placeActor, type DropTarget } from './agentDrag.ts';
import type { InteractionFeedback } from './feedback/feedback.ts';
import type { EventListeners } from './monitorDom.ts';
import type { EditorPanel } from '../editor/monitorEditor.ts';
import type { MonitorSelection } from './monitorSelection.ts';
import { NameTags } from './monitorTags.ts';
import type { MonitorViewport } from './monitorViewport.ts';
import type { ForegroundReveal, PropPicker, Renderer } from '../rendering/render.ts';
import type { Remains } from '../vore/remains.ts';
import type { Point, Room } from '../rooms/room.ts';
import { roomTitle } from '../rooms/roomTitles.ts';
import type { CameraActor, World, LogTone } from '../world.ts';

const DRAG_CAMERA_HOVER_MS = 450;
const DRAG_START_PX = 5;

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

/** Pointer capture, carry/drop gestures and their on-screen feedback share one lifetime. */
export function bindFeedInput({
  root, canvas, inputSurface, tagLayer, world, listeners, editorPanel, selection, viewport,
  currentRoom, getRenderer, getPropPicker, cameraOnLevel, switchCamera, updateCameraCounts, log, feedback = null,
}: FeedInput) {
  const tagsToggle = root.querySelector<HTMLButtonElement>('[data-monitor-toggle-tags]');
  const dragStatus = root.querySelector<HTMLElement>('[data-monitor-drag-status]');
  const dragHelp = dragStatus?.textContent?.trim() ?? '';
  const carry = root.querySelector<HTMLElement>('[data-monitor-carry]');
  let showAllTags = true;
  let hovered: CameraActor | null = null;
  let hoveredRemains: Remains | null = null;
  let pointer: { clientX: number; clientY: number } | null = null;
  let drag: {
    agent: CameraActor; pointerId: number; start: Point; client: Point; offset: Point;
    point: Point; head: Point; origin: Room; active: boolean;
  } | null = null;
  let dragCameraHover: HTMLButtonElement | null = null;
  let dragCameraTimer = 0;
  let dragSwitchPoint: Point | null = null;
  let suppressClick = false;
  let suppressDoubleClick = false;
  let pan: { pointerId: number; start: Point; last: Point; active: boolean } | null = null;
  const screen = root.querySelector<HTMLElement>('[data-monitor-screen]');
  const insideFeed = (clientX: number, clientY: number) => {
    const rect = (screen ?? canvas).getBoundingClientRect();
    return clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom;
  };

  const tags = new NameTags(tagLayer, {
    select: selection.select,
    hover: (agent) => { hovered = agent; },
    hovered: () => hovered,
  });

  const toRoom = (event: { clientX: number; clientY: number }) => {
    const rect = canvas.getBoundingClientRect();
    const room = currentRoom();
    return {
      x: ((event.clientX - rect.left) / rect.width) * room.width,
      y: ((event.clientY - rect.top) / rect.height) * room.height,
    };
  };

  const actorAt = (event: { clientX: number; clientY: number }, point: Point) => {
    return tags.actorFor(document.elementFromPoint(event.clientX, event.clientY))
      ?? getRenderer()?.hitTest(world, point.x, point.y) ?? null;
  };

  const currentDrop = (): DropTarget => {
    if (!drag) return { kind: 'invalid', label: 'Nobody picked up' };
    const event = { clientX: drag.client.x, clientY: drag.client.y };
    const pointer = toRoom(event);
    const room = currentRoom();
    if (!insideFeed(event.clientX, event.clientY) ||
      pointer.x < 0 || pointer.y < 0 || pointer.x >= room.width || pointer.y >= room.height) {
      return { kind: 'invalid', label: 'Drop inside the camera feed' };
    }
    const partner = actorAt(event, pointer);
    const prop = partner ? null : getPropPicker()?.at(room, pointer, world.time);
    const door = partner || prop ? undefined : cellDoorAt(world, room, pointer);
    return dropTarget(world, drag.agent, partner || prop || door ? pointer : drag.point, partner, prop, room, door);
  };

  const setDragStatus = (text: string) => {
    if (dragStatus && dragStatus.textContent !== text) dragStatus.textContent = text;
  };

  const clearDragCameraHover = () => {
    window.clearTimeout(dragCameraTimer);
    dragCameraHover?.classList.remove('is-drag-hover');
    dragCameraHover = null;
  };

  const updateDragCameraHover = (): string | null => {
    if (!drag?.active) return null;
    if (dragSwitchPoint && Math.hypot(drag.client.x - dragSwitchPoint.x, drag.client.y - dragSwitchPoint.y) >= DRAG_START_PX) {
      dragSwitchPoint = null;
    }
    const element = document.elementFromPoint(drag.client.x, drag.client.y);
    const button = element?.closest<HTMLButtonElement>('[data-monitor-camera], [data-monitor-level]');
    const room = button && root.contains(button)
      ? button.dataset.monitorCamera
        ? world.room(button.dataset.monitorCamera)
        : cameraOnLevel(Number(button.dataset.monitorLevel))
      : undefined;
    if (!button || !room) {
      clearDragCameraHover();
      return null;
    }
    const viewed = currentRoom();
    if (room === viewed || dragSwitchPoint) {
      clearDragCameraHover();
      return `Move into the feed to drop in ${viewed.name} (${viewed.label})`;
    }
    if (dragCameraHover !== button) {
      clearDragCameraHover();
      dragCameraHover = button;
      button.classList.add('is-drag-hover');
      dragCameraTimer = window.setTimeout(() => {
        if (!drag?.active) return;
        const current = document.elementFromPoint(drag.client.x, drag.client.y)
          ?.closest('[data-monitor-camera], [data-monitor-level]');
        if (current !== button) {
          clearDragCameraHover();
          return;
        }
        switchCamera(room);
      }, DRAG_CAMERA_HOVER_MS);
    }
    return `Hold to switch to ${roomTitle(world, room)} (${room.label})`;
  };

  const cancelDrag = () => {
    if (!drag) return;
    const { agent, pointerId, active } = drag;
    agent.held = false;
    drag = null;
    if (active) feedback?.carryCancelled(agent);
    clearDragCameraHover();
    dragSwitchPoint = null;
    suppressClick = true;
    if (inputSurface.hasPointerCapture(pointerId)) inputSurface.releasePointerCapture(pointerId);
    root.classList.remove('is-dragging');
    canvas.style.cursor = '';
    if (carry) carry.hidden = true;
    setDragStatus(dragHelp);
  };

  const onPointerMove = (event: PointerEvent) => {
    pointer = event.pointerType === 'touch' ? null : { clientX: event.clientX, clientY: event.clientY };
    const renderer = getRenderer();
    if (!renderer) return;
    if (pan && pan.pointerId === event.pointerId) {
      if (!pan.active && Math.hypot(event.clientX - pan.start.x, event.clientY - pan.start.y) >= DRAG_START_PX) {
        pan.active = true;
        selection.stopFollowing();
        root.classList.add('is-panning');
      }
      if (pan.active) {
        event.preventDefault();
        viewport.pan(event.clientX - pan.last.x, event.clientY - pan.last.y);
        suppressClick = suppressDoubleClick = true;
      }
      pan.last = { x: event.clientX, y: event.clientY };
      return;
    }
    const point = toRoom(event);
    const editor = editorPanel.editor;
    if (editor?.active) {
      editor.pointerMove(point);
      canvas.style.cursor = editor.cursorAt(point);
      if (editor.cursor) editorPanel.showCursor(editor.cursor);
      return;
    }
    if (drag && event.pointerId === drag.pointerId) {
      drag.client = { x: event.clientX, y: event.clientY };
      if (!drag.active && Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) >= DRAG_START_PX) {
        if (!drag.agent.draggable) {
          log(`${drag.agent.character.name} cannot be picked up during this activity.`, 'warn');
          feedback?.refused(drag.agent);
          cancelDrag();
          suppressClick = true;
          return;
        }
        drag.active = true;
        suppressDoubleClick = true;
        drag.agent.held = true;
        drag.head = renderer.headPosition(drag.agent);
        root.classList.add('is-dragging');
        feedback?.pickedUp(drag.agent);
      }
      if (drag.active) {
        event.preventDefault();
        drag.point = { x: point.x - drag.offset.x, y: point.y - drag.offset.y };
        const target = currentDrop();
        hovered = target.kind === 'agent' ? target.partner : null;
        canvas.style.cursor = target.kind === 'invalid' ? 'not-allowed' : 'grabbing';
        setDragStatus(`${drag.agent.character.name}: ${updateDragCameraHover() ?? target.label}`);
      }
      return;
    }
    hovered = renderer.hitTest(world, point.x, point.y);
    hoveredRemains = hovered ? null : renderer.remainsAt(point.x, point.y);
    canvas.style.cursor = hovered ? (hovered.draggable ? 'grab' : 'pointer')
      : hoveredRemains ? 'pointer' : viewport.canPan ? 'grab' : '';
  };
  const onPointerLeave = () => {
    pointer = null;
    if (drag) return;
    hovered = null;
    hoveredRemains = null;
    canvas.style.cursor = '';
    editorPanel.editor?.pointerLeave();
    editorPanel.showCursor(null);
  };
  const onClick = (event: MouseEvent) => {
    if (suppressClick && event.detail !== 0) {
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    suppressClick = false;
    const renderer = getRenderer();
    if (!renderer || editorPanel.active) return;
    if (event.target instanceof Element && event.target.closest('.monitor-tag, [data-monitor-door-camera]')) return;
    const point = toRoom(event);
    // Remains on the floor pull up the file of whoever they were.
    const agent = renderer.hitTest(world, point.x, point.y) ?? renderer.remainsAt(point.x, point.y)?.actor;
    if (agent) selection.select(agent);
  };
  const onDoubleClick = (event: MouseEvent) => {
    if (suppressDoubleClick) {
      suppressDoubleClick = false;
      return;
    }
    const renderer = getRenderer();
    if (!renderer || editorPanel.active || drag?.active) return;
    if (event.target && event.target instanceof Element && event.target.closest('[data-monitor-door-camera]')) return;
    const actor = actorAt(event, toRoom(event));
    if (actor) {
      event.preventDefault();
      selection.toggleFollowing(actor);
    }
  };
  const onPointerDown = (event: PointerEvent) => {
    const renderer = getRenderer();
    if (!renderer || event.button !== 0 || !event.isPrimary || drag || pan) return;
    if (event.target && event.target instanceof Element && event.target.closest('[data-monitor-door-camera]')) return;
    if (event.detail <= 1) suppressDoubleClick = false;
    suppressClick = false;
    if (editorPanel.editor?.active) {
      inputSurface.setPointerCapture(event.pointerId);
      editorPanel.editor.pointerDown(toRoom(event), world.time, { additive: event.shiftKey });
      return;
    }
    const point = toRoom(event);
    const agent = actorAt(event, point);
    if (!agent) {
      if (viewport.canPan && !renderer.remainsAt(point.x, point.y)) {
        pan = {
          pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY },
          last: { x: event.clientX, y: event.clientY }, active: false,
        };
        inputSurface.setPointerCapture(event.pointerId);
      }
      return;
    }
    drag = {
      agent, pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY },
      client: { x: event.clientX, y: event.clientY },
      offset: { x: point.x - agent.x, y: point.y - agent.y }, point: { x: agent.x, y: agent.y },
      head: renderer.headPosition(agent), origin: agent.room, active: false,
    };
    inputSurface.setPointerCapture(event.pointerId);
  };
  const onPointerUp = (event: PointerEvent) => {
    if (pan?.pointerId === event.pointerId) {
      cancelPan();
      return;
    }
    if (editorPanel.editor?.active) {
      editorPanel.editor.pointerUp();
      if (inputSurface.hasPointerCapture(event.pointerId)) inputSurface.releasePointerCapture(event.pointerId);
      return;
    }
    if (!drag || drag.pointerId !== event.pointerId) return;
    const { agent, active } = drag;
    if (active) {
      drag.client = { x: event.clientX, y: event.clientY };
      const point = toRoom(event);
      drag.point = { x: point.x - drag.offset.x, y: point.y - drag.offset.y };
      const target = currentDrop();
      agent.held = false;
      const wasContained = agent instanceof Creature ? agent.contained : null;
      const placed = placeActor(world, agent, target);
      const contained = agent instanceof Creature ? agent.contained : null;
      const transfer = wasContained === contained || wasContained === null ? null : contained ? 'recontained' : 'escaped';
      feedback?.dropped(agent, target, placed, transfer, { room: currentRoom(), point: drag.point });
      updateCameraCounts();
    }
    cancelDrag();
    if (!active) {
      // Capture retargets tag clicks to the stage; keep ordinary selection working.
      selection.select(agent);
      suppressClick = true;
    }
  };
  const cancelPan = () => {
    if (!pan) return;
    const { pointerId } = pan;
    pan = null;
    root.classList.remove('is-panning');
    if (inputSurface.hasPointerCapture(pointerId)) inputSurface.releasePointerCapture(pointerId);
  };
  const onPointerCancel = () => {
    pointer = null;
    cancelPan();
    cancelDrag();
    editorPanel.editor?.pointerUp();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (event.key === 'Escape' && pan) {
      event.preventDefault();
      cancelPan();
      return;
    }
    if (target === inputSurface && viewport.canPan && !editorPanel.active && !drag) {
      const directions: Record<string, Point> = {
        ArrowLeft: { x: 48, y: 0 }, ArrowRight: { x: -48, y: 0 },
        ArrowUp: { x: 0, y: 48 }, ArrowDown: { x: 0, y: -48 },
      };
      const direction = directions[event.key];
      if (direction) {
        event.preventDefault();
        selection.stopFollowing();
        viewport.pan(direction.x, direction.y);
        return;
      }
    }
    if (event.key === 'Escape' && drag) {
      event.preventDefault();
      cancelDrag();
      return;
    }
    const editor = editorPanel.editor;
    if (event.key === 'Escape' && selection.followed && !editor?.active) {
      event.preventDefault();
      selection.stopFollowing();
      return;
    }
    if (event.key === 'Escape' && selection.selected && !editor?.active && !target?.closest('input, textarea, select')) {
      event.preventDefault();
      selection.clear();
      return;
    }
    if (!editor?.active || target?.closest('input, textarea')) return;
    // Selected page text (e.g. a log line) keeps the browser's own copy.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && window.getSelection()?.isCollapsed === false) return;
    if (editor.key(event)) event.preventDefault();
  };
  listeners.listen(inputSurface, 'pointermove', onPointerMove);
  listeners.listen(inputSurface, 'pointerenter', onPointerMove);
  listeners.listen(inputSurface, 'pointerleave', onPointerLeave);
  listeners.listen(inputSurface, 'click', onClick, true);
  listeners.listen(inputSurface, 'dblclick', onDoubleClick);
  listeners.listen(inputSurface, 'pointerdown', onPointerDown);
  listeners.listen(inputSurface, 'pointerup', onPointerUp);
  listeners.listen(inputSurface, 'pointercancel', onPointerCancel);
  listeners.listen(inputSurface, 'lostpointercapture', onPointerCancel);
  listeners.listen(window, 'blur', onPointerCancel);
  listeners.listen(window, 'keydown', onKeyDown);

  if (tagsToggle) listeners.listen(tagsToggle, 'click', () => {
    showAllTags = !showAllTags;
    tagsToggle.setAttribute('aria-pressed', String(showAllTags));
    tagsToggle.textContent = showAllTags ? 'Name tags: On' : 'Name tags: Hover';
  });

  function validatePickup() {
    if (drag && (drag.agent.room !== drag.origin || (drag.active && (drag.agent.incapacitated ||
      (drag.agent instanceof Creature ? !drag.agent.onCamera : drag.agent.removed))))) {
      log(`Pickup cancelled: ${drag.agent.character.name} is no longer available.`, 'muted');
      cancelDrag();
    }
  }

  function highlights() {
    const { selected, followed } = selection;
    const highlights = new Map<CameraActor | Remains, string>();
    for (const actor of [selected, followed]) {
      if (actor instanceof Creature) highlights.set(actor, actor.character.tint);
      else if (actor && !actor.removed) highlights.set(actor, actor.revealed ? '#ff4060' : actor.character.tint);
    }
    if (hovered) highlights.set(hovered, '#ffffff');
    if (hoveredRemains && !drag?.active && currentRoom().remains.includes(hoveredRemains)) highlights.set(hoveredRemains, '#ffffff');
    return highlights;
  }

  function foregroundReveal(): ForegroundReveal {
    return {
      pointer: editorPanel.active || !pointer ? null : toRoom(pointer),
      selected: selection.selected,
      followed: selection.followed,
    };
  }

  function drawHeld(renderer: Renderer, navigationHint: string | null) {
    const viewed = currentRoom();
    if (drag?.active) {
      const pointer = toRoom({ clientX: drag.client.x, clientY: drag.client.y });
      drag.point = { x: pointer.x - drag.offset.x, y: pointer.y - drag.offset.y };
      const target = currentDrop();
      const pose = feedback?.carry(renderer.context, drag.agent, drag.point, drag.offset, target) ?? null;
      renderer.drawHeld(drag.agent, drag.point, target.kind !== 'invalid', pose);
      setDragStatus(`${drag.agent.character.name}: ${navigationHint ?? target.label}`);
      if (carry) {
        carry.hidden = insideFeed(drag.client.x, drag.client.y) &&
          pointer.x >= 0 && pointer.y >= 0 && pointer.x < viewed.width && pointer.y < viewed.height;
        carry.textContent = `Carrying ${drag.agent.character.name}`;
        carry.style.left = `${Math.max(8, Math.min(drag.client.x + 12, window.innerWidth - carry.offsetWidth - 8))}px`;
        carry.style.top = `${Math.max(8, Math.min(drag.client.y + 12, window.innerHeight - carry.offsetHeight - 8))}px`;
      }
    }
  }

  function syncTags(renderer: Renderer) {
    const rect = canvas.getBoundingClientRect();
    const clip = screen?.getBoundingClientRect();
    const viewed = currentRoom();
    tags.sync(world, renderer, {
      viewed, showAll: showAllTags, hovered, selected: selection.selected,
      viewport: clip && viewport.zoom > 1 ? {
        x: Math.max(0, clip.left - rect.left) * viewed.width / rect.width,
        y: Math.max(0, clip.top - rect.top) * viewed.height / rect.height,
        width: Math.max(0, Math.min(rect.right, clip.right) - Math.max(rect.left, clip.left)) * viewed.width / rect.width,
        height: Math.max(0, Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top)) * viewed.height / rect.height,
      } : undefined,
      heldHead: drag?.active ? { agent: drag.agent, head: drag.head } : undefined,
    });
  }

  return {
    get held() { return drag?.active ? drag.agent : null; },
    get hovered() { return hovered; },
    cancelDrag, cancelPan, validatePickup, updateDragCameraHover, highlights, foregroundReveal, drawHeld, syncTags,
    clearHover() {
      hovered = null;
      hoveredRemains = null;
    },
    cameraChanged() {
      if (!drag?.active) return;
      clearDragCameraHover();
      // A new layout can move floor buttons under a stationary pointer.
      dragSwitchPoint = { ...drag.client };
    },
    removed(agent: CameraActor) {
      if (drag?.agent === agent) cancelDrag();
      if (hovered === agent) hovered = null;
    },
  };
}
