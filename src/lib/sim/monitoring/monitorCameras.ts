import type { EventListeners } from './monitorDom.ts';
import type { World } from '../world.ts';
import type { Room } from '../rooms/room.ts';
import { roomTitle } from '../rooms/roomTitles.ts';

/** How long the channel-change static stays on screen. */
const SWITCH_STATIC_MS = 220;

function markActive(button: HTMLElement, active: boolean) {
  button.classList.toggle('is-active', active);
  button.setAttribute('aria-pressed', String(active));
}

/** A burst of static over the screen, like a real CCTV feed changing channel. */
function flashStatic(screen: HTMLElement, previousTimer: number) {
  screen.classList.remove('is-switching');
  void screen.offsetWidth;
  screen.classList.add('is-switching');
  window.clearTimeout(previousTimer);
  return window.setTimeout(() => screen.classList.remove('is-switching'), SWITCH_STATIC_MS);
}

const queryAll = <T extends HTMLElement>(root: HTMLElement, selector: string) => [...root.querySelectorAll<T>(selector)];

export interface CameraControlHooks {
  /** Replaces the feed heading (e.g. while the floor overview is open). */
  heading?: () => string | null;
  /** Handles a floor button instead of navigating to that floor's camera. */
  changeLevel?: (room: Room) => void;
}

export function bindCameraControls(
  root: HTMLElement, canvas: HTMLCanvasElement, stage: HTMLElement | null, world: World,
  listeners: EventListeners, currentRoom: () => Room, navigate: (room: Room) => void, hooks: CameraControlHooks = {},
) {
  const screen = root.querySelector<HTMLElement>('[data-monitor-screen]');
  const camTitle = root.querySelector<HTMLElement>('[data-monitor-cam-title]');
  const cameraButtons = queryAll<HTMLButtonElement>(root, '[data-monitor-camera]');
  const levelButtons = queryAll<HTMLButtonElement>(root, '[data-monitor-level]');
  const levelRows = queryAll(root, '[data-monitor-level-row]');
  const cameraGroups = queryAll(root, '[data-monitor-camera-group]')
    .map((element) => ({ element, revealedBy: new Set((element.dataset.monitorCameraGroup ?? '').split(' ')) }));
  let staticTimer = 0;
  const lastRoomOnLevel = new Map<number, Room>();

  // The viewed room's title can change while watching (an owner checks in), so this also runs on refresh.
  function labelFeed(room: Room) {
    const title = roomTitle(world, room);
    const heading = hooks.heading?.() ?? `${room.camera} · ${room.label} · ${title}`;
    if (camTitle?.textContent === heading) return;
    canvas.setAttribute('aria-label', `Live camera feed of the ${room.label} ${title}. Use the name tags to inspect personnel and entities.`);
    if (camTitle) camTitle.textContent = heading;
  }

  /** `quiet` skips the channel-change static, for switches that have their own transition. */
  function show(room: Room, changed: boolean, quiet = false) {
    // The screen keeps one size for every camera; CSS fits the room inside it from its aspect.
    stage?.style.setProperty('--room-aspect', String(room.width / room.height));
    canvas.style.aspectRatio = `${room.width} / ${room.height}`;
    if (changed && !quiet && screen) staticTimer = flashStatic(screen, staticTimer);
    labelFeed(room);
    for (const button of cameraButtons) markActive(button, button.dataset.monitorCamera === room.id);
    for (const group of cameraGroups) group.element.hidden = !group.revealedBy.has(room.id);
    // Show this floor's row of cameras.
    lastRoomOnLevel.set(room.level, room);
    for (const row of levelRows) row.hidden = Number(row.dataset.monitorLevelRow) !== room.level;
    for (const button of levelButtons) markActive(button, Number(button.dataset.monitorLevel) === room.level);
  }

  const onCameraClick = (event: MouseEvent) => {
    const id = (event.currentTarget as HTMLElement).dataset.monitorCamera;
    const room = id && world.room(id);
    if (room) navigate(room);
  };
  for (const button of cameraButtons) listeners.listen(button, 'click', onCameraClick);

  // Changing floor shows the camera last watched there, else the one on the same elevator shaft
  // as the current camera (so "down" from the Offices lands in the room below), else the first one.
  const cameraOnLevel = (level: number) => {
    const viewed = currentRoom();
    if (level === viewed.level) return viewed;
    const sameShaft = world.elevatorStops(viewed).find((room) => room.level === level);
    return lastRoomOnLevel.get(level) ?? sameShaft ?? world.rooms.find((room) => room.level === level);
  };
  const onLevelClick = (event: MouseEvent) => {
    const target = cameraOnLevel(Number((event.currentTarget as HTMLElement).dataset.monitorLevel));
    if (target) (hooks.changeLevel ?? navigate)(target);
  };
  for (const button of levelButtons) listeners.listen(button, 'click', onLevelClick);

  // Counts and titles change as people move, check in and get assigned cells.
  const updateCameraCounts = () => {
    for (const button of cameraButtons) {
      const room = world.room(button.dataset.monitorCamera ?? '');
      if (!room) continue;
      const count = button.querySelector('[data-monitor-camera-count]');
      if (count) count.textContent = String(world.actorsIn(room).length);
      const name = button.querySelector('.monitor-map-name');
      const title = roomTitle(world, room);
      if (name && name.textContent !== title) name.textContent = title;
    }
    labelFeed(currentRoom());
    for (const button of levelButtons) {
      const level = Number(button.dataset.monitorLevel);
      const count = button.querySelector('[data-monitor-level-count]');
      if (count) count.textContent = String(world.agents.filter((agent) => agent.room.level === level).length +
        world.creatures.filter((creature) => creature.onCamera && creature.room.level === level).length);
    }
  };

  return { show, cameraOnLevel, updateCameraCounts, refreshTitle: () => labelFeed(currentRoom()), dispose: () => window.clearTimeout(staticTimer) };
}
