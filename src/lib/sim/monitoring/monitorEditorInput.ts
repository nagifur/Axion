/** Routes feed pointer input to the prop editor while it is active. */
import type { EditorPanel } from '../editor/monitorEditor.ts';
import type { Point } from '../rooms/room.ts';
import type { World } from '../world.ts';
import type { FeedGeometry } from './monitorGesture.ts';

export class EditorPointerInput {
  private readonly editorPanel: EditorPanel;
  private readonly canvas: HTMLCanvasElement;
  private readonly inputSurface: HTMLElement;
  private readonly world: World;
  private readonly geometry: FeedGeometry;

  constructor(
    editorPanel: EditorPanel, canvas: HTMLCanvasElement, inputSurface: HTMLElement, world: World, geometry: FeedGeometry,
  ) {
    this.editorPanel = editorPanel;
    this.canvas = canvas;
    this.inputSurface = inputSurface;
    this.world = world;
    this.geometry = geometry;
  }

  /** Each handler returns whether the editor took the event. */
  move(point: Point) {
    const editor = this.editorPanel.editor;
    if (!editor?.active) return false;
    editor.pointerMove(point);
    this.canvas.style.cursor = editor.cursorAt(point);
    if (editor.cursor) this.editorPanel.showCursor(editor.cursor);
    return true;
  }

  down(event: PointerEvent) {
    const editor = this.editorPanel.editor;
    if (!editor?.active) return false;
    this.inputSurface.setPointerCapture(event.pointerId);
    editor.pointerDown(this.geometry.toRoom(event), this.world.time, { additive: event.shiftKey });
    return true;
  }

  up(event: PointerEvent) {
    const editor = this.editorPanel.editor;
    if (!editor?.active) return false;
    editor.pointerUp();
    if (this.inputSurface.hasPointerCapture(event.pointerId)) this.inputSurface.releasePointerCapture(event.pointerId);
    return true;
  }

  leave() {
    this.editorPanel.editor?.pointerLeave();
    this.editorPanel.showCursor(null);
  }

  /** The pointer was lost (cancelled, blurred or captured elsewhere). */
  cancel() {
    this.editorPanel.editor?.pointerUp();
  }
}
