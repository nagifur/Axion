/** The name tags over the feed: when they show, which actors they hover, and the visible crop when zoomed. */
import type { EventListeners } from './monitorDom.ts';
import type { FeedHover } from './monitorHover.ts';
import { NameTags } from './monitorTags.ts';
import type { MonitorViewport } from './monitorViewport.ts';
import type { Renderer } from '../rendering/render.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { CameraActor, World } from '../world.ts';

interface FeedTagsDeps {
  layer: HTMLElement;
  canvas: HTMLCanvasElement;
  screen: HTMLElement | null;
  world: World;
  hover: FeedHover;
  viewport: Pick<MonitorViewport, 'zoom'>;
  currentRoom(): Room;
  select(actor: CameraActor): void;
}

/** The part of the room the zoomed screen shows, in room pixels. */
function visibleCrop(canvasRect: DOMRect, screenRect: DOMRect, room: Room) {
  return {
    x: Math.max(0, screenRect.left - canvasRect.left) * room.width / canvasRect.width,
    y: Math.max(0, screenRect.top - canvasRect.top) * room.height / canvasRect.height,
    width: Math.max(0, Math.min(canvasRect.right, screenRect.right) - Math.max(canvasRect.left, screenRect.left)) *
      room.width / canvasRect.width,
    height: Math.max(0, Math.min(canvasRect.bottom, screenRect.bottom) - Math.max(canvasRect.top, screenRect.top)) *
      room.height / canvasRect.height,
  };
}

export class FeedTags {
  private showAll = true;
  private readonly tags: NameTags;
  private readonly deps: FeedTagsDeps;

  constructor(deps: FeedTagsDeps) {
    this.deps = deps;
    const { hover } = deps;
    this.tags = new NameTags(deps.layer, {
      select: deps.select,
      hover: (actor) => { hover.actor = actor; },
      hovered: () => hover.actor,
    });
  }

  actorFor(element: Element | null) {
    return this.tags.actorFor(element);
  }

  /** Wires the "Name tags" button that flips between always showing tags and showing them on hover. */
  bindToggle(button: HTMLButtonElement, listeners: EventListeners) {
    listeners.listen(button, 'click', () => {
      this.showAll = !this.showAll;
      button.setAttribute('aria-pressed', String(this.showAll));
      button.textContent = this.showAll ? 'Name tags: On' : 'Name tags: Hover';
    });
  }

  sync(renderer: Renderer, selected: CameraActor | null, heldHead?: { agent: CameraActor; head: Point }) {
    const { canvas, screen, world, hover, viewport, currentRoom } = this.deps;
    const canvasRect = canvas.getBoundingClientRect();
    const screenRect = screen?.getBoundingClientRect();
    const viewed = currentRoom();
    this.tags.sync(world, renderer, {
      viewed, showAll: this.showAll, hovered: hover.actor, selected,
      viewport: screenRect && viewport.zoom > 1 ? visibleCrop(canvasRect, screenRect, viewed) : undefined,
      heldHead,
    });
  }
}
