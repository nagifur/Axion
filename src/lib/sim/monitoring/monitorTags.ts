import { Creature } from '../actors/creature.ts';
import { el } from './monitorDom.ts';
import type { Renderer } from '../rendering/render.ts';
import type { Point, Room } from '../rooms/room.ts';
import { entityDisplayName } from '../actors/roster.ts';
import { statusPopups } from '../actors/statusEffects.ts';
import type { CameraActor, World } from '../world.ts';

/** A tag to place: anchored at a head position in room pixels, measured in layer pixels. */
export interface TagBox {
  head: Point;
  width: number;
  height: number;
  /** Larger depth is nearer the camera and is placed first. */
  depth: number;
  /** Keep tags for hidden prop occupants on the feed. */
  keepInView?: boolean;
}

const TAG_GAP = 2;
const TAG_MAX_NUDGES = 8;
const TAG_MIN_HEAD_Y = 8;

/**
 * Places tags front to back, moving overlaps upward. Hidden occupants stay on the feed,
 * moving down instead when there is no room above.
 * Returns each tag's centre-bottom anchor in layer pixels, in input order.
 */
export function layoutTags(
  tags: TagBox[], room: { width: number; height: number }, layer: { width: number; height: number },
  viewport = { x: 0, y: 0, width: room.width, height: room.height },
): Point[] {
  const bounds = {
    left: viewport.x / room.width * layer.width, top: viewport.y / room.height * layer.height,
    width: viewport.width / room.width * layer.width, height: viewport.height / room.height * layer.height,
  };
  const positions: Point[] = new Array(tags.length);
  const placed: { left: number; right: number; top: number; bottom: number }[] = [];
  const order = tags.map((_, index) => index).sort((a, b) => tags[b].depth - tags[a].depth);
  for (const index of order) {
    const tag = tags[index];
    let x = (tag.head.x / room.width) * layer.width;
    let bottom = (Math.max(TAG_MIN_HEAD_Y, tag.head.y - 1) / room.height) * layer.height;
    if (tag.keepInView) {
      const halfWidth = Math.min(tag.width, bounds.width) / 2;
      x = Math.max(bounds.left + halfWidth, Math.min(bounds.left + bounds.width - halfWidth, x));
      bottom = Math.max(bounds.top + Math.min(tag.height, bounds.height), Math.min(bounds.top + bounds.height, bottom));
    }
    const left = x - tag.width / 2;
    const right = x + tag.width / 2;
    let movingDown = false;
    for (let attempt = 0; attempt < TAG_MAX_NUDGES; attempt++) {
      const hit = placed.find((box) => left < box.right + TAG_GAP && right > box.left - TAG_GAP && bottom - tag.height < box.bottom && bottom > box.top);
      if (!hit) break;
      const above = hit.top - 1;
      if (!tag.keepInView || (!movingDown && above >= bounds.top + tag.height)) bottom = above;
      else {
        movingDown = true;
        const below = hit.bottom + 1 + tag.height;
        if (below > bounds.top + bounds.height) break;
        bottom = below;
      }
    }
    placed.push({ left, right, top: bottom - tag.height, bottom });
    positions[index] = { x, y: bottom };
  }
  return positions;
}

interface Tag {
  button: HTMLButtonElement;
  name: HTMLElement;
  bubble: HTMLElement;
  statuses: HTMLElement;
  statusKey: string;
  label: string;
}

/** A visible tag waiting to be placed in the layout. */
interface PlacedTag {
  agent: CameraActor;
  button: HTMLButtonElement;
  head: Point;
  insideProp: boolean;
}

const STATUS_ICON_SIZE = 16;

/** One status icon (or a plain mark when the effect has no art) in a tag's status row. */
function statusBox({ id, label, icon, color, background }: ReturnType<typeof statusPopups>[number]) {
  const box = el('span', 'monitor-tag-status');
  box.setAttribute('data-status', id);
  box.title = label;
  box.style.setProperty('--status-color', color);
  if (background) box.style.setProperty('--status-background', background);
  if (icon) {
    const image = el('img');
    image.src = icon;
    image.alt = label;
    image.width = image.height = STATUS_ICON_SIZE;
    box.append(image);
  } else box.append(el('span', 'monitor-tag-status-mark'));
  return box;
}

export interface TagState {
  viewed: Room;
  showAll: boolean;
  hovered: CameraActor | null;
  selected: CameraActor | null;
  /** Head position override for the actor being dragged. */
  heldHead?: { agent: CameraActor; head: Point };
  /** Visible crop in room pixels when zoomed; off-screen tags must not receive keyboard focus. */
  viewport?: { x: number; y: number; width: number; height: number };
}

interface TagEvents {
  select(actor: CameraActor): void;
  hover(actor: CameraActor | null): void;
  hovered(): CameraActor | null;
}

/** The name and tint an actor is shown with; unmasked shapeshifters show their entity name in red. */
export function actorIdentity(actor: CameraActor): { name: string; tint: string } {
  if (actor instanceof Creature) return { name: entityDisplayName(actor.character), tint: actor.character.tint };
  const revealed = actor.revealed && actor.impostor;
  return revealed
    ? { name: entityDisplayName(revealed), tint: 'var(--feed-danger)' }
    : { name: actor.character.name, tint: actor.character.tint };
}

/** Clickable name tags with speech and status popups over visible actors. */
export class NameTags {
  private readonly tags = new Map<CameraActor, Tag>();
  private readonly layer: HTMLElement;
  private readonly events: TagEvents;
  private pinged: CameraActor | null = null;

  constructor(
    layer: HTMLElement,
    events: TagEvents,
  ) {
    this.layer = layer;
    this.events = events;
  }

  /** The agent whose (visible, not held) tag contains `element`. */
  actorFor(element: Element | null): CameraActor | null {
    if (!element) return null;
    for (const [agent, tag] of this.tags) {
      if (!agent.held && !tag.button.hidden && tag.button.contains(element)) return agent;
    }
    return null;
  }

  sync(world: World, renderer: Renderer, state: TagState) {
    if (!state.selected) this.pinged = null;
    // Swallowed prey keep their tag (and status popups) above the predator carrying them.
    const actors = [...world.actorsIn(state.viewed), ...world.swallowedIn(state.viewed)];
    this.dropGone(actors);

    const visible: PlacedTag[] = [];
    for (const agent of actors) {
      const tag = this.tags.get(agent) ?? this.create(agent);
      this.describe(tag, agent);
      const placed = this.show(tag, agent, world, renderer, state);
      if (placed) visible.push(placed);
    }
    this.layout(visible, state);
  }

  private dropGone(actors: CameraActor[]) {
    for (const [agent, tag] of this.tags) {
      if (!actors.includes(agent)) {
        tag.button.remove();
        this.tags.delete(agent);
      }
    }
  }

  /** Writes the tag's name, status icons, screen-reader label and speech bubble, touching only what changed. */
  private describe(tag: Tag, agent: CameraActor) {
    const { name: label, tint } = actorIdentity(agent);
    if (tag.label !== label) {
      tag.label = label;
      tag.name.textContent = label;
      tag.button.style.setProperty('--tag-tint', tint);
    }
    const popups = statusPopups(agent.statuses.active);
    const statusKey = JSON.stringify(popups);
    if (tag.statusKey !== statusKey) {
      tag.statusKey = statusKey;
      tag.statuses.replaceChildren(...popups.map(statusBox));
    }
    const ariaLabel = [label, ...popups.map((popup) => popup.label), 'Open file'].join('. ');
    if (tag.button.getAttribute('aria-label') !== ariaLabel) tag.button.setAttribute('aria-label', ariaLabel);
    const bubble = (!(agent instanceof Creature) && agent.bubble) || (agent.disposalActivityTime !== undefined ? '♥' : '');
    if (tag.bubble.textContent !== bubble) tag.bubble.textContent = bubble;
  }

  /** Shows or hides the tag and sets its state classes; returns the tag when it still needs placing. */
  private show(tag: Tag, agent: CameraActor, world: World, renderer: Renderer, state: TagState): PlacedTag | null {
    const held = agent.held;
    const insideProp = !!renderer.tagProp(agent);
    const anchor = renderer.headPosition(agent);
    const head = held && state.heldHead?.agent === agent ? state.heldHead.head : anchor;
    const crop = state.viewport;
    const inCrop = !crop || (crop.width > 0 && crop.height > 0 &&
      head.x >= crop.x && head.x <= crop.x + crop.width &&
      head.y + anchor.height >= crop.y && head.y <= crop.y + crop.height);
    const shown = inCrop && (renderer.isTagVisible(agent, world) || (held && agent.room === state.viewed));
    const highlighted = agent === state.hovered || agent === state.selected;
    tag.button.hidden = !shown;
    tag.button.classList.toggle('is-held', held);
    tag.button.classList.toggle('is-occupant', insideProp);
    tag.button.classList.toggle('is-quiet', !state.showAll && !highlighted && !insideProp);
    tag.button.classList.toggle('is-active', highlighted);
    this.ping(tag, agent, state.selected);
    return shown ? { agent, button: tag.button, head, insideProp } : null;
  }

  /** Plays the ping animation once each time an actor becomes the selected one. */
  private ping(tag: Tag, agent: CameraActor, selected: CameraActor | null) {
    if (agent === selected && this.pinged !== agent) {
      this.pinged = agent;
      tag.button.classList.remove('is-pinged');
      // Reading layout restarts the CSS animation when the same class is added back.
      void tag.button.offsetWidth;
      tag.button.classList.add('is-pinged');
    } else if (agent !== selected) tag.button.classList.remove('is-pinged');
  }

  private layout(visible: PlacedTag[], state: TagState) {
    const positions = layoutTags(
      visible.map(({ agent, button, head, insideProp }) => ({
        head, width: button.offsetWidth, height: button.offsetHeight, depth: agent.y, keepInView: insideProp || !!state.viewport,
      })),
      state.viewed,
      { width: this.layer.clientWidth, height: this.layer.clientHeight },
      state.viewport,
    );
    visible.forEach(({ button }, index) => {
      button.style.left = `${positions[index].x}px`;
      button.style.top = `${positions[index].y}px`;
    });
  }

  private create(agent: CameraActor): Tag {
    const button = el('button', 'monitor-tag');
    button.type = 'button';
    const bubble = el('span', 'monitor-tag-bubble');
    const statuses = el('span', 'monitor-tag-statuses');
    const name = el('span', 'monitor-tag-name');
    button.append(statuses, bubble, name);
    button.addEventListener('click', () => this.events.select(agent));
    button.addEventListener('pointerenter', () => this.events.hover(agent));
    button.addEventListener('pointerleave', () => { if (this.events.hovered() === agent) this.events.hover(null); });
    this.layer.append(button);
    const tag = { button, name, bubble, statuses, statusKey: '', label: '' };
    this.tags.set(agent, tag);
    return tag;
  }
}
