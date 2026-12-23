/** Decides which gesture a pointer event on the feed belongs to: the prop editor, a pan, a carry or plain hovering and clicking. */
import type { EditorPanel } from '../editor/monitorEditor.ts';
import type { Renderer } from '../rendering/render.ts';
import type { Point } from '../rooms/room.ts';
import type { CameraActor, World } from '../world.ts';
import type { CarryGesture } from './monitorCarry.ts';
import type { EditorPointerInput } from './monitorEditorInput.ts';
import type { ClickSuppression, ClientPoint, FeedGeometry } from './monitorGesture.ts';
import type { FeedHover } from './monitorHover.ts';
import type { PanGesture } from './monitorPan.ts';
import type { MonitorSelection } from './monitorSelection.ts';
import type { MonitorViewport } from './monitorViewport.ts';

const DOOR_CAMERA = '[data-monitor-door-camera]';
const NAME_TAG_OR_DOOR_CAMERA = `.monitor-tag, ${DOOR_CAMERA}`;

const isWithin = (event: Event, selector: string) =>
  !!event.target && event.target instanceof Element && !!event.target.closest(selector);

interface FeedPointerRouterDeps {
  world: World;
  editorPanel: EditorPanel;
  selection: MonitorSelection;
  viewport: Pick<MonitorViewport, 'canPan'>;
  geometry: FeedGeometry;
  suppress: ClickSuppression;
  hover: FeedHover;
  pan: PanGesture;
  carry: CarryGesture;
  editorInput: EditorPointerInput;
  getRenderer(): Renderer | null;
  actorAt(event: ClientPoint, point: Point): CameraActor | null;
}

export class FeedPointerRouter {
  private readonly deps: FeedPointerRouterDeps;

  constructor(deps: FeedPointerRouterDeps) {
    this.deps = deps;
  }

  onMove = (event: PointerEvent) => {
    const { hover, pan, carry, editorInput, geometry, getRenderer } = this.deps;
    hover.trackPointer(event);
    const renderer = getRenderer();
    if (!renderer) return;
    if (pan.owns(event.pointerId)) {
      pan.move(event);
      return;
    }
    const point = geometry.toRoom(event);
    if (editorInput.move(point) || carry.move(event, point, renderer)) return;
    hover.hit(renderer, point);
  };

  onLeave = () => {
    const { hover, carry, editorInput } = this.deps;
    hover.forgetPointer();
    if (carry.busy) return;
    hover.leave();
    editorInput.leave();
  };

  /** Runs in the capture phase so a gesture's trailing click is swallowed before anything else sees it. */
  onClick = (event: MouseEvent) => {
    const { suppress, editorPanel, selection, geometry, world, getRenderer } = this.deps;
    if (suppress.click && event.detail !== 0) {
      suppress.click = false;
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    suppress.click = false;
    const renderer = getRenderer();
    if (!renderer || editorPanel.active) return;
    if (isWithin(event, NAME_TAG_OR_DOOR_CAMERA)) return;
    const point = geometry.toRoom(event);
    // Remains on the floor pull up the file of whoever they were.
    const agent = renderer.hitTest(world, point.x, point.y) ?? renderer.remainsAt(point.x, point.y)?.actor;
    if (agent) selection.select(agent);
  };

  onDoubleClick = (event: MouseEvent) => {
    const { suppress, editorPanel, carry, selection, geometry, actorAt, getRenderer } = this.deps;
    if (suppress.doubleClick) {
      suppress.doubleClick = false;
      return;
    }
    if (!getRenderer() || editorPanel.active || carry.held) return;
    if (isWithin(event, DOOR_CAMERA)) return;
    const actor = actorAt(event, geometry.toRoom(event));
    if (actor) {
      event.preventDefault();
      selection.toggleFollowing(actor);
    }
  };

  onDown = (event: PointerEvent) => {
    const { suppress, viewport, geometry, pan, carry, editorInput, actorAt, getRenderer } = this.deps;
    const renderer = getRenderer();
    if (!renderer || event.button !== 0 || !event.isPrimary || carry.busy || pan.busy) return;
    if (isWithin(event, DOOR_CAMERA)) return;
    if (event.detail <= 1) suppress.doubleClick = false;
    suppress.click = false;
    if (editorInput.down(event)) return;
    const point = geometry.toRoom(event);
    const agent = actorAt(event, point);
    if (agent) carry.begin(event, agent, point, renderer);
    else if (viewport.canPan && !renderer.remainsAt(point.x, point.y)) pan.begin(event);
  };

  onUp = (event: PointerEvent) => {
    const { pan, carry, editorInput } = this.deps;
    if (pan.owns(event.pointerId)) {
      pan.cancel();
      return;
    }
    if (editorInput.up(event)) return;
    carry.end(event);
  };

  /** The pointer was cancelled, lost its capture, or the window lost focus. */
  onCancel = () => {
    const { hover, pan, carry, editorInput } = this.deps;
    hover.forgetPointer();
    pan.cancel();
    carry.cancel();
    editorInput.cancel();
  };
}
