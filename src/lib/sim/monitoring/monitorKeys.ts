/** Keyboard on the feed: arrow keys pan the zoomed view, Escape backs out of the current gesture or selection. */
import type { EditorPanel } from '../editor/monitorEditor.ts';
import type { Point } from '../rooms/room.ts';
import type { CarryGesture } from './monitorCarry.ts';
import type { PanGesture } from './monitorPan.ts';
import type { MonitorSelection } from './monitorSelection.ts';
import type { MonitorViewport } from './monitorViewport.ts';

const ARROW_PAN_PX = 48;
const ARROW_PAN: Record<string, Point> = {
  ArrowLeft: { x: ARROW_PAN_PX, y: 0 }, ArrowRight: { x: -ARROW_PAN_PX, y: 0 },
  ArrowUp: { x: 0, y: ARROW_PAN_PX }, ArrowDown: { x: 0, y: -ARROW_PAN_PX },
};
const TEXT_FIELDS = 'input, textarea';

interface FeedKeyboardDeps {
  inputSurface: HTMLElement;
  editorPanel: EditorPanel;
  selection: MonitorSelection;
  viewport: Pick<MonitorViewport, 'canPan' | 'pan'>;
  pan: PanGesture;
  carry: CarryGesture;
}

export class FeedKeyboard {
  private readonly deps: FeedKeyboardDeps;

  constructor(deps: FeedKeyboardDeps) {
    this.deps = deps;
  }

  onKeyDown = (event: KeyboardEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (this.panWithArrow(event, target) || this.escape(event, target)) return;
    this.editorKey(event, target);
  };

  private panWithArrow(event: KeyboardEvent, target: Element | null) {
    const { inputSurface, editorPanel, selection, viewport, carry } = this.deps;
    if (target !== inputSurface || !viewport.canPan || editorPanel.active || carry.busy) return false;
    const direction = ARROW_PAN[event.key];
    if (!direction) return false;
    event.preventDefault();
    selection.stopFollowing();
    viewport.pan(direction.x, direction.y);
    return true;
  }

  /** Escape backs out of one thing at a time: a pan, then a carry, then following, then the selection. */
  private escape(event: KeyboardEvent, target: Element | null) {
    if (event.key !== 'Escape') return false;
    const { editorPanel, selection, pan, carry } = this.deps;
    if (pan.busy) {
      event.preventDefault();
      pan.cancel();
      return true;
    }
    if (carry.busy) {
      event.preventDefault();
      carry.cancel();
      return true;
    }
    const editing = editorPanel.editor?.active;
    if (selection.followed && !editing) {
      event.preventDefault();
      selection.stopFollowing();
      return true;
    }
    if (selection.selected && !editing && !target?.closest('input, textarea, select')) {
      event.preventDefault();
      selection.clear();
      return true;
    }
    return false;
  }

  private editorKey(event: KeyboardEvent, target: Element | null) {
    const editor = this.deps.editorPanel.editor;
    if (!editor?.active || target?.closest(TEXT_FIELDS)) return;
    // Selected page text (e.g. a log line) keeps the browser's own copy.
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c' && window.getSelection()?.isCollapsed === false) return;
    if (editor.key(event)) event.preventDefault();
  }
}
