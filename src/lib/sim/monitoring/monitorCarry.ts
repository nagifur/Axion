/** Picking an actor up on the feed, carrying them over the cameras and dropping them somewhere. */
import { Creature } from '../actors/creature.ts';
import { cellDoorAt, dropTarget, DROP_OUTSIDE_FEED, placeActor, type DropTarget } from './agentDrag.ts';
import type { InteractionFeedback } from './feedback/feedback.ts';
import { CarryReadout } from './monitorCarryReadout.ts';
import { DragCameraHover } from './monitorDragHover.ts';
import { DRAG_START_PX, type ClickSuppression, type ClientPoint, type FeedGeometry } from './monitorGesture.ts';
import type { FeedHover } from './monitorHover.ts';
import type { PropPicker, Renderer } from '../rendering/render.ts';
import { distance } from '../rooms/navMap.ts';
import type { Point, Room } from '../rooms/room.ts';
import type { CameraActor, LogTone, World } from '../world.ts';

interface Drag {
  agent: CameraActor;
  pointerId: number;
  /** Where the press began, and where the pointer is now, in client pixels. */
  start: Point;
  client: Point;
  /** Where the press grabbed the actor, relative to their feet. */
  offset: Point;
  /** Where the actor would be put down, in room pixels. */
  point: Point;
  /** Where the name tag follows the actor while held. */
  head: Point;
  origin: Room;
  /** False until the pointer has travelled far enough for the press to count as a pickup. */
  active: boolean;
}

export interface CarryDeps {
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  inputSurface: HTMLElement;
  world: World;
  geometry: FeedGeometry;
  suppress: ClickSuppression;
  hover: FeedHover;
  currentRoom(): Room;
  getPropPicker(): PropPicker | null;
  cameraOnLevel(level: number): Room | undefined;
  switchCamera(room: Room): void;
  updateCameraCounts(): void;
  /** The actor under a pointer position: a name tag first, then the drawn actors. */
  actorAt(event: ClientPoint, point: Point): CameraActor | null;
  /** Selects the actor when a press on them ends without becoming a pickup. */
  select(actor: CameraActor): void;
  log(message: string, tone: LogTone): void;
  feedback: InteractionFeedback | null;
}

export class CarryGesture {
  private drag: Drag | null = null;
  private readonly deps: CarryDeps;
  private readonly readout: CarryReadout;
  private readonly cameraHover: DragCameraHover;

  constructor(deps: CarryDeps) {
    this.deps = deps;
    this.readout = new CarryReadout(deps.root);
    this.cameraHover = new DragCameraHover({
      root: deps.root, world: deps.world, currentRoom: deps.currentRoom,
      cameraOnLevel: deps.cameraOnLevel, switchCamera: deps.switchCamera,
      carriedAt: () => this.drag?.active ? this.drag.client : null,
    });
  }

  /** Whoever is actually lifted off the floor; null while a press has not become a pickup yet. */
  get held() {
    return this.drag?.active ? this.drag.agent : null;
  }

  /** Whether an actor is pressed or carried. */
  get busy() {
    return this.drag !== null;
  }

  /** The held actor and where their name tag hangs. */
  get heldHead() {
    return this.drag?.active ? { agent: this.drag.agent, head: this.drag.head } : undefined;
  }

  /** Presses on `agent`; the pickup starts once the pointer travels. */
  begin(event: PointerEvent, agent: CameraActor, point: Point, renderer: Renderer) {
    this.drag = {
      agent, pointerId: event.pointerId, start: { x: event.clientX, y: event.clientY },
      client: { x: event.clientX, y: event.clientY },
      offset: { x: point.x - agent.x, y: point.y - agent.y }, point: { x: agent.x, y: agent.y },
      head: renderer.headPosition(agent), origin: agent.room, active: false,
    };
    this.deps.inputSurface.setPointerCapture(event.pointerId);
  }

  /** Carries along with the pointer; returns false when the event is not for this carry's pointer. */
  move(event: PointerEvent, point: Point, renderer: Renderer) {
    const drag = this.drag;
    if (!drag || event.pointerId !== drag.pointerId) return false;
    drag.client = { x: event.clientX, y: event.clientY };
    if (!drag.active && distance(drag.client, drag.start) >= DRAG_START_PX && !this.lift(drag, renderer)) return true;
    if (drag.active) {
      event.preventDefault();
      drag.point = { x: point.x - drag.offset.x, y: point.y - drag.offset.y };
      const target = this.currentDrop(drag);
      this.deps.hover.actor = target.kind === 'agent' ? target.partner : null;
      this.deps.canvas.style.cursor = target.kind === 'invalid' ? 'not-allowed' : 'grabbing';
      this.readout.setStatus(`${drag.agent.character.name}: ${this.cameraHover.update() ?? target.label}`);
    }
    return true;
  }

  /** Puts the actor down (or just selects them if the press never became a pickup). */
  end(event: PointerEvent) {
    const drag = this.drag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const { agent, active } = drag;
    if (active) this.drop(drag, event);
    this.cancel();
    if (!active) {
      // Capture retargets tag clicks to the stage; keep ordinary selection working.
      this.deps.select(agent);
      this.deps.suppress.click = true;
    }
  }

  cancel() {
    const drag = this.drag;
    if (!drag) return;
    const { root, canvas, inputSurface, suppress, feedback } = this.deps;
    const { agent, pointerId, active } = drag;
    agent.held = false;
    this.drag = null;
    if (active) feedback?.carryCancelled(agent);
    this.cameraHover.reset();
    suppress.click = true;
    if (inputSurface.hasPointerCapture(pointerId)) inputSurface.releasePointerCapture(pointerId);
    root.classList.remove('is-dragging');
    canvas.style.cursor = '';
    this.readout.reset();
  }

  /** Lets go of a carry whose actor left the room or can no longer be held. */
  validate() {
    const drag = this.drag;
    if (drag && (drag.agent.room !== drag.origin || (drag.active && (drag.agent.incapacitated ||
      (drag.agent instanceof Creature ? !drag.agent.onCamera : drag.agent.removed))))) {
      this.deps.log(`Pickup cancelled: ${drag.agent.character.name} is no longer available.`, 'muted');
      this.cancel();
    }
  }

  /** Draws the carried actor at the pointer; `navigationHint` replaces the drop description while over a camera button. */
  draw(renderer: Renderer, navigationHint: string | null) {
    const drag = this.drag;
    if (!drag?.active) return;
    const { geometry, currentRoom, feedback } = this.deps;
    const viewed = currentRoom();
    const pointer = geometry.toRoom({ clientX: drag.client.x, clientY: drag.client.y });
    drag.point = { x: pointer.x - drag.offset.x, y: pointer.y - drag.offset.y };
    const target = this.currentDrop(drag);
    const pose = feedback?.carry(renderer.context, drag.agent, drag.point, drag.offset, target) ?? null;
    renderer.drawHeld(drag.agent, drag.point, target.kind !== 'invalid', pose);
    this.readout.setStatus(`${drag.agent.character.name}: ${navigationHint ?? target.label}`);
    this.readout.showLabel(drag.agent.character.name, drag.client, geometry.insideFeed(drag.client.x, drag.client.y) &&
      pointer.x >= 0 && pointer.y >= 0 && pointer.x < viewed.width && pointer.y < viewed.height);
  }

  /** The hint for the camera button under the carried actor, or null when not over one. */
  updateCameraHover() {
    return this.cameraHover.update();
  }

  cameraChanged() {
    if (this.drag?.active) this.cameraHover.cameraChanged(this.drag.client);
  }

  removed(agent: CameraActor) {
    if (this.drag?.agent === agent) this.cancel();
  }

  /** Turns a press into a pickup, or refuses it; returns whether the actor is now held. */
  private lift(drag: Drag, renderer: Renderer) {
    const { root, log, feedback, suppress } = this.deps;
    if (!drag.agent.draggable) {
      log(`${drag.agent.character.name} cannot be picked up during this activity.`, 'warn');
      feedback?.refused(drag.agent);
      this.cancel();
      suppress.click = true;
      return false;
    }
    drag.active = true;
    suppress.doubleClick = true;
    drag.agent.held = true;
    drag.head = renderer.headPosition(drag.agent);
    root.classList.add('is-dragging');
    feedback?.pickedUp(drag.agent);
    return true;
  }

  private drop(drag: Drag, event: PointerEvent) {
    const { world, geometry, currentRoom, feedback, updateCameraCounts } = this.deps;
    const { agent } = drag;
    drag.client = { x: event.clientX, y: event.clientY };
    const point = geometry.toRoom(event);
    drag.point = { x: point.x - drag.offset.x, y: point.y - drag.offset.y };
    const target = this.currentDrop(drag);
    agent.held = false;
    const wasContained = agent instanceof Creature ? agent.contained : null;
    const placed = placeActor(world, agent, target);
    const contained = agent instanceof Creature ? agent.contained : null;
    const transfer = wasContained === contained || wasContained === null ? null : contained ? 'recontained' : 'escaped';
    feedback?.dropped(agent, target, placed, transfer, { room: currentRoom(), point: drag.point });
    updateCameraCounts();
  }

  /** What dropping now would do, resolved from what lies under the pointer. */
  private currentDrop(drag: Drag): DropTarget {
    const { world, geometry, currentRoom, getPropPicker, actorAt } = this.deps;
    const event = { clientX: drag.client.x, clientY: drag.client.y };
    const pointer = geometry.toRoom(event);
    if (!geometry.insideFeed(event.clientX, event.clientY) || geometry.outsideRoom(pointer)) {
      return { kind: 'invalid', label: DROP_OUTSIDE_FEED };
    }
    const room = currentRoom();
    const partner = actorAt(event, pointer);
    const prop = partner ? null : getPropPicker()?.at(room, pointer, world.time);
    const door = partner || prop ? undefined : cellDoorAt(world, room, pointer);
    return dropTarget(world, drag.agent, partner || prop || door ? pointer : drag.point, partner, prop, room, door);
  }
}
