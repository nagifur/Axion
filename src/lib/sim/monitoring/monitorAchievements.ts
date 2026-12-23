import { ACHIEVEMENTS, type AchievementId } from '../events/facilityEvents.ts';
import { clock, el } from './monitorDom.ts';
import type { MonitorDiagnostics } from './monitorDiagnostics.ts';
import { saveProgress, type Progress } from './monitorProgress.ts';
import type { SimCharacter } from '../actors/roster.ts';
import type { Room } from '../rooms/room.ts';
import type { World, LogTone } from '../world.ts';

const MAX_LOG_LINES = 40;
const TOAST_MS = 4000;

/** The incident list in the side panel: newest line on top, oldest dropped past the cap. */
class ActivityLog {
  private readonly node: HTMLOListElement | null;
  private readonly world: World;

  constructor(node: HTMLOListElement | null, world: World) {
    this.node = node;
    this.world = world;
  }

  add(text: string, tone: LogTone) {
    const { node } = this;
    if (!node) return;
    const item = el('li', `monitor-log-line is-${tone}`);
    item.append(el('time', 'monitor-log-time', clock(this.world.now())), document.createTextNode(text));
    node.prepend(item);
    while (node.children.length > MAX_LOG_LINES) node.lastElementChild?.remove();
  }
}

/** A banner that shows a message for a few seconds; a newer message restarts the wait. */
class Toast {
  private readonly node: HTMLElement | null;
  private timer = 0;

  constructor(node: HTMLElement | null) {
    this.node = node;
  }

  show(text: string) {
    const { node } = this;
    if (!node) return;
    node.textContent = text;
    node.hidden = false;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => { node.hidden = true; }, TOAST_MS);
  }

  dispose() {
    window.clearTimeout(this.timer);
  }
}

function achievementItem(achievement: (typeof ACHIEVEMENTS)[number], done: boolean) {
  const item = el('li', `monitor-achievement${done ? ' is-unlocked' : ''}`);
  item.append(
    el('span', 'monitor-achievement-mark', done ? '■' : '□'),
    el('strong', 'monitor-achievement-title', achievement.title),
    el('span', 'monitor-achievement-desc', achievement.description),
  );
  return item;
}

export function bindAchievements(
  root: HTMLElement, world: World, roster: SimCharacter[], progress: Progress,
  currentRoom: () => Room, diagnostics: MonitorDiagnostics,
) {
  const activity = new ActivityLog(root.querySelector<HTMLOListElement>('[data-monitor-log]'), world);
  const toast = new Toast(root.querySelector<HTMLElement>('[data-monitor-toast]'));
  const achievementList = root.querySelector<HTMLUListElement>('[data-monitor-achievements]');
  const achievementCount = root.querySelector<HTMLElement>('[data-monitor-achievement-count]');
  const rosterCount = root.querySelector<HTMLElement>('[data-monitor-roster-count]');
  // Stored IDs stay plain strings: saves can hold IDs no longer in the catalog.
  const unlocked = new Set<string>(progress.achievements);
  const identified = new Set(progress.identified);
  const camerasSeen = new Set(progress.cameras);

  const log = (text: string, tone: LogTone = 'default') => {
    diagnostics.record(`incident:${tone}`, text);
    activity.add(text, tone);
  };

  const renderAchievements = () => {
    if (achievementList) {
      achievementList.replaceChildren(...ACHIEVEMENTS.map((achievement) => achievementItem(achievement, unlocked.has(achievement.id))));
    }
    if (achievementCount) {
      const done = ACHIEVEMENTS.filter((achievement) => unlocked.has(achievement.id)).length;
      achievementCount.textContent = `${done}/${ACHIEVEMENTS.length}`;
    }
    if (rosterCount) {
      const known = roster.filter((character) => identified.has(character.id)).length;
      rosterCount.textContent = `${known}/${roster.length}`;
    }
  };

  const achieve = (id: AchievementId, room?: Room) => {
    const achievement = ACHIEVEMENTS.find((item) => item.id === id);
    // Some achievements only count when they happen on the camera being watched.
    if (!achievement || unlocked.has(id) || (room && room !== currentRoom())) return;
    unlocked.add(id);
    progress.achievements = [...unlocked];
    saveProgress(progress);
    renderAchievements();
    const message = `Achievement complete: ${achievement.title}`;
    log(message, 'ok');
    toast.show(message);
  };

  function visit(room: Room) {
    progress.camera = room.id;
    camerasSeen.add(room.id);
    progress.cameras = [...camerasSeen];
    saveProgress(progress);
    if (world.rooms.every((other) => camerasSeen.has(other.id))) achieve('channel-surfer');
  }

  function identify(id: string) {
    identified.add(id);
    progress.identified = [...identified];
    saveProgress(progress);
    renderAchievements();
    if (roster.every((character) => identified.has(character.id))) achieve('full-roster');
  }

  function reset() {
    unlocked.clear();
    identified.clear();
    camerasSeen.clear();
    camerasSeen.add(currentRoom().id);
    progress.achievements = [];
    progress.identified = [];
    progress.cameras = [...camerasSeen];
    saveProgress(progress);
    renderAchievements();
  }

  return { log, achieve, renderAchievements, visit, identify, reset, dispose: () => toast.dispose() };
}
