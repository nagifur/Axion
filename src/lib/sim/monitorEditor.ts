import { Prop, isPropLayer, mirrorPropSide } from './prop.ts';
import type { PropEditor } from './propEditor.ts';
import type { Point } from './room.ts';
import { isPropSide, propTypeOf } from './propTypes.ts';

const COPIED_MS = 1500;

const countLabel = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** The debug prop-editor side panel: mirrors the PropEditor state and forwards its buttons. */
export class EditorPanel {
  editor: PropEditor | null = null;
  private copyTimer = 0;
  private readonly cursor: HTMLElement | null;
  private readonly snippet: HTMLTextAreaElement | null;
  private readonly copy: HTMLButtonElement | null;

  constructor(private readonly panel: HTMLElement | null, root: HTMLElement) {
    this.cursor = root.querySelector<HTMLElement>('[data-editor-cursor]');
    this.snippet = root.querySelector<HTMLTextAreaElement>('[data-editor-snippet]');
    this.copy = root.querySelector<HTMLButtonElement>('[data-editor-copy]');
    panel?.addEventListener('click', this.onClick);
    panel?.addEventListener('change', this.onSideChange);
  }

  get active() {
    return !!this.editor?.active;
  }

  /** Opens or closes the editor; returns whether it is now active. */
  toggle(): boolean {
    if (!this.editor || !this.panel) return false;
    this.editor.active = !this.editor.active;
    this.panel.hidden = !this.editor.active;
    this.render();
    return this.editor.active;
  }

  showCursor(point: Point | null) {
    if (!this.cursor) return;
    this.cursor.textContent = point ? `Cursor: ${point.x}, ${point.y}` : 'Cursor: –';
  }

  readonly render = () => {
    const { editor, panel } = this;
    if (!editor || !panel) return;
    const { room, selected, selection, selectedDoor, placing } = editor;
    const prop = selected instanceof Prop ? selected : null;
    const breakable = selection.props.filter((candidate) => candidate.breakable);
    const switchable = selection.props.filter((candidate) => candidate.switchable);
    const edited = editor.isEdited();
    panel.querySelector('[data-editor-room]')!.textContent = `${room.camera} · ${room.name}${edited ? ' · unsaved changes' : ''}`;
    panel.querySelector('[data-editor-file]')!.textContent = `src/sim_assets/rooms/${room.templateId ?? room.id}/room.json`;
    panel.querySelector('[data-editor-selected]')!.textContent = placing
      ? `Click the feed to place: ${placing}`
      : selectedDoor
        ? `${selectedDoor.door.id} ${selectedDoor.part} · clearance ${selectedDoor.state.clearance}` +
          `${selectedDoor.state.isBroken(selectedDoor.part) ? ' · broken' : ''} · live only, not saved`
      : selected
        ? `${selected.type} · x ${selected.x}, y ${selected.y}${selected.flip ? ' · flipped' : ''}` +
          `${prop?.start?.broken ? ' · broken' : ''}${prop?.start?.on === false ? ' · starts off' : ''}` +
          `${prop?.layer === 'foreground' ? ' · above foreground' : ''}`
      : selection.size > 1
        ? `${selection.size} selected · ${countLabel(selection.props.length, 'prop')}, ${countLabel(selection.items.length, 'item')}`
        : 'Nothing selected';
    panel.querySelector<HTMLButtonElement>('[data-editor-flip]')!.disabled = selection.isEmpty;
    const side = panel.querySelector<HTMLSelectElement>('[data-editor-side]')!;
    const placingKind = placing && !placing.startsWith('item:') ? propTypeOf(placing) : null;
    const layer = panel.querySelector<HTMLSelectElement>('[data-editor-layer]')!;
    layer.disabled = placing ? !placingKind : !selection.props.length;
    const layers = new Set(selection.props.map((candidate) => candidate.layer));
    layer.value = placing ? editor.placingLayer : layers.size === 1 ? selection.props[0].layer : '';
    side.disabled = placing ? !placingKind || !!placingKind.seats?.length : !prop || !!prop.kind.seats?.length;
    const override = placing ? editor.placingSide
      : prop?.interactionSide && prop.flip ? mirrorPropSide(prop.interactionSide) : prop?.interactionSide;
    side.value = override ?? '';
    const defaultSide = placingKind?.interactionSide ?? (prop?.flip
      ? mirrorPropSide(prop.kind.interactionSide ?? 'bottom') : prop?.kind.interactionSide ?? 'bottom');
    side.options[0].textContent = `Default (${defaultSide})`;
    const broken = panel.querySelector<HTMLButtonElement>('[data-editor-broken]')!;
    broken.disabled = !breakable.length && !selectedDoor;
    broken.setAttribute('aria-pressed', String(selectedDoor
      ? selectedDoor.state.isBroken(selectedDoor.part)
      : !!breakable.length && breakable.every((candidate) => candidate.start?.broken)));
    const off = panel.querySelector<HTMLButtonElement>('[data-editor-off]')!;
    off.disabled = !switchable.length;
    off.setAttribute('aria-pressed', String(!!switchable.length && switchable.every((candidate) => candidate.start?.on === false)));
    panel.querySelector<HTMLButtonElement>('[data-editor-delete]')!.disabled = selection.isEmpty;
    for (const button of panel.querySelectorAll<HTMLElement>('[data-editor-add]')) {
      button.setAttribute('aria-pressed', String(button.dataset.editorAdd === placing));
    }
    if (this.snippet) this.snippet.value = editor.snippet();
  };

  dispose() {
    window.clearTimeout(this.copyTimer);
    this.panel?.removeEventListener('click', this.onClick);
    this.panel?.removeEventListener('change', this.onSideChange);
  }

  private readonly onClick = (event: MouseEvent) => {
    const editor = this.editor;
    if (!editor) return;
    const target = (event.target as HTMLElement).closest<HTMLElement>('button');
    if (!target) return;
    if (target.dataset.editorAdd) editor.add(target.dataset.editorAdd);
    else if (target.hasAttribute('data-editor-flip')) editor.flip();
    else if (target.hasAttribute('data-editor-broken')) editor.toggleBroken();
    else if (target.hasAttribute('data-editor-off')) editor.toggleOff();
    else if (target.hasAttribute('data-editor-delete')) editor.remove();
    else if (target.hasAttribute('data-editor-reset')) editor.reset();
    else if (target.hasAttribute('data-editor-copy')) this.copySnippet();
  };

  private readonly onSideChange = (event: Event) => {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.hasAttribute('data-editor-layer')) {
      if (!isPropLayer(target.value)) throw new Error(`Unknown prop layer "${target.value}".`);
      this.editor?.setLayer(target.value);
      return;
    }
    if (!target.hasAttribute('data-editor-side')) return;
    const side = target.value;
    if (!side) this.editor?.setInteractionSide(undefined);
    else if (isPropSide(side)) this.editor?.setInteractionSide(side);
    else throw new Error(`Unknown prop interaction side "${side}".`);
  };

  private copySnippet() {
    const { snippet, copy } = this;
    if (!snippet) return;
    const done = () => {
      if (!copy) return;
      copy.textContent = 'Copied!';
      window.clearTimeout(this.copyTimer);
      this.copyTimer = window.setTimeout(() => { copy.textContent = 'Copy'; }, COPIED_MS);
    };
    navigator.clipboard?.writeText(snippet.value).then(done, () => {
      // Clipboard access can be blocked; leave the text selected for Cmd/Ctrl+C.
      snippet.select();
    });
  }
}
