/** What the mouse is over on the feed: the hovered actor or remains, their cursor and the outlines drawn for them. */
import { Creature } from '../actors/creature.ts';
import type { ClientPoint } from './monitorGesture.ts';
import type { MonitorSelection } from './monitorSelection.ts';
import type { MonitorViewport } from './monitorViewport.ts';
import type { Renderer } from '../rendering/render.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { Remains } from '../vore/remains.ts';
import type { CameraActor, World } from '../world.ts';

const HOVER_OUTLINE = '#ffffff';
/** An unmasked shapeshifter is outlined in danger red instead of its own tint. */
const REVEALED_OUTLINE = '#ff4060';

export class FeedHover {
  actor: CameraActor | null = null;
  remains: Remains | null = null;
  /** The mouse position in client pixels; null for touch input or once it has left the feed. */
  pointer: ClientPoint | null = null;
  private readonly canvas: HTMLCanvasElement;
  private readonly world: World;
  private readonly viewport: Pick<MonitorViewport, 'canPan'>;

  constructor(canvas: HTMLCanvasElement, world: World, viewport: Pick<MonitorViewport, 'canPan'>) {
    this.canvas = canvas;
    this.world = world;
    this.viewport = viewport;
  }

  trackPointer(event: PointerEvent) {
    this.pointer = event.pointerType === 'touch' ? null : { clientX: event.clientX, clientY: event.clientY };
  }

  forgetPointer() {
    this.pointer = null;
  }

  /** Hovers whatever is at `point` and shows the cursor that says what a press would do. */
  hit(renderer: Renderer, point: Point) {
    this.actor = renderer.hitTest(this.world, point.x, point.y);
    this.remains = this.actor ? null : renderer.remainsAt(point.x, point.y);
    this.canvas.style.cursor = this.actor ? (this.actor.draggable ? 'grab' : 'pointer')
      : this.remains ? 'pointer' : this.viewport.canPan ? 'grab' : '';
  }

  clear() {
    this.actor = null;
    this.remains = null;
  }

  leave() {
    this.clear();
    this.canvas.style.cursor = '';
  }

  /** Outline colours for the selected, followed and hovered subjects. */
  highlights(selection: Pick<MonitorSelection, 'selected' | 'followed'>, viewed: Room, carrying: boolean) {
    const { selected, followed } = selection;
    const highlights = new Map<CameraActor | Remains, string>();
    for (const actor of [selected, followed]) {
      if (actor instanceof Creature) highlights.set(actor, actor.character.tint);
      else if (actor && !actor.removed) highlights.set(actor, actor.revealed ? REVEALED_OUTLINE : actor.character.tint);
    }
    if (this.actor) highlights.set(this.actor, HOVER_OUTLINE);
    if (this.remains && !carrying && viewed.remains.includes(this.remains)) highlights.set(this.remains, HOVER_OUTLINE);
    return highlights;
  }
}
