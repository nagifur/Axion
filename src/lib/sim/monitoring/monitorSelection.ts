import { Creature } from '../actors/creature.ts';
import type { EventListeners } from './monitorDom.ts';
import type { SelectionChange } from './feedback/feedback.ts';
import { followCameraRoom } from './monitorFollow.ts';
import { actorIdentity } from './monitorTags.ts';
import type { CameraActor, World } from '../world.ts';
import type { Room } from '../rooms/room.ts';
import type { AchievementId } from '../events/facilityEvents.ts';

export function bindSelection(
  root: HTMLElement, world: World, listeners: EventListeners,
  identify: (id: string) => void, achieve: (id: AchievementId) => void,
  /** Told about every selection and follow change, e.g. to play interaction feedback. */
  onChange: (change: SelectionChange) => void = () => {},
) {
  const followToggle = root.querySelector<HTMLButtonElement>('[data-monitor-toggle-follow]');
  const followStatus = root.querySelector<HTMLElement>('[data-monitor-follow-status]');
  let selected: CameraActor | null = null;
  let followed: CameraActor | null = null;

  const canFollow = (actor: CameraActor) =>
    !(actor instanceof Creature ? actor.consumed : actor.removed) || !!actor.vore.ownRemains;

  const updateFollowControls = () => {
    if (followToggle) {
      followToggle.disabled = !followed && (!selected || !canFollow(selected));
      const label = followed ? 'Stop following' : 'Follow selected';
      if (followToggle.textContent !== label) followToggle.textContent = label;
      const pressed = String(!!followed);
      if (followToggle.getAttribute('aria-pressed') !== pressed) followToggle.setAttribute('aria-pressed', pressed);
    }
    if (followStatus) {
      const text = followed
        ? `Following ${actorIdentity(followed).name}${followCameraRoom(world, followed) ? '' : ' (off camera)'}`
        : '';
      if (followStatus.textContent !== text) followStatus.textContent = text;
    }
  };

  const stopFollowing = (lost = false) => {
    const previous = followed;
    followed = null;
    updateFollowControls();
    if (previous) onChange({ type: lost ? 'lost' : 'unfollow', actor: previous });
  };

  const toggleFollowing = (actor: CameraActor) => {
    if (followed !== actor && !canFollow(actor)) return;
    const previous = followed;
    followed = followed === actor ? null : actor;
    updateFollowControls();
    if (previous && previous !== followed) onChange({ type: 'unfollow', actor: previous });
    if (followed) onChange({ type: 'follow', actor: followed });
  };

  const inspect = (agent: CameraActor) => {
    const repeat = selected === agent;
    selected = agent;
    updateFollowControls();
    onChange({ type: 'select', actor: agent, repeat });
  };

  const select = (agent: CameraActor) => {
    inspect(agent);
    if (agent instanceof Creature) return;
    if (!agent.removed) world.interact(agent);
    if (!agent.character.href) return;
    if (!agent.impostor) identify(agent.character.id);
    achieve('first-contact');
  };

  if (followToggle) listeners.listen(followToggle, 'click', () => {
    if (followed) stopFollowing();
    else if (selected) toggleFollowing(selected);
  });

  return {
    get selected() { return selected; },
    get followed() { return followed; },
    select, inspect, toggleFollowing,
    startFollowing(actor: CameraActor) {
      if (followed !== actor) toggleFollowing(actor);
    },
    stopFollowing() { stopFollowing(); },
    clear() {
      const previous = selected;
      selected = null;
      updateFollowControls();
      if (previous) onChange({ type: 'clear', actor: previous });
    },
    track(viewed: Room, dragging: boolean, switchCamera: (room: Room) => void) {
      if (!followed) return;
      if (!canFollow(followed)) {
        stopFollowing(true);
        return;
      }
      const room = followCameraRoom(world, followed);
      if (room && room !== viewed && !dragging) switchCamera(room);
      updateFollowControls();
    },
    removed(agent: CameraActor) {
      if (followed === agent && !canFollow(agent)) stopFollowing(true);
      else if (selected === agent) updateFollowControls();
    },
  };
}

export type MonitorSelection = ReturnType<typeof bindSelection>;
