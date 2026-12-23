import { Prop, isPropLayer } from '../props/prop.ts';
import { mirrorPropSide } from '../props/propGeometry.ts';
import { ROOM_LAYOUT_SAVE_PATH, type PropEditor } from './propEditor.ts';
import type { Point } from '../rooms/room.ts';
import { isPropSide, propTypeOf } from '../props/propTypes.ts';
import { COLLISIONS_FILE, COLLISIONS_SAVE_PATH, PROP_COLLISIONS, parseCollisions } from '../props/propCollisions.ts';
import { isCollisionPreset } from './propCollisionEditor.ts';

const COPIED_MS = 1500;
const NOTICE_MS = 4000;

const countLabel = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** The debug prop-editor side panel: mirrors the PropEditor state and forwards its buttons. */
export class EditorPanel {
  editor: PropEditor | null = null;
  private readonly copyTimers = new Map<HTMLButtonElement, number>();
  private noticeTimer = 0;
  private collisionsNotice = '';
  private layoutSaving = false;
  private readonly layoutNotices = new Map<string, string>();
  private readonly panel: HTMLElement | null;
  private readonly cursor: HTMLElement | null;
  private readonly snippet: HTMLTextAreaElement | null;

  constructor(panel: HTMLElement | null, root: HTMLElement) {
    this.panel = panel;
    this.cursor = root.querySelector<HTMLElement>('[data-editor-cursor]');
    this.snippet = root.querySelector<HTMLTextAreaElement>('[data-editor-snippet]');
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
    const save = panel.querySelector<HTMLButtonElement>('[data-editor-save]');
    if (save) save.disabled = this.layoutSaving || !edited;
    const notice = panel.querySelector('[data-editor-save-notice]');
    if (notice) notice.textContent = this.layoutNotices.get(room.id) ??
      (room.templateId ? 'Shared template: saving also changes other instances on reload.' : '');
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
    this.renderCollision(panel, editor);
  };

  /** The collision toggle and toolbar, and the collisions.json save area. */
  private renderCollision(panel: HTMLElement, editor: PropEditor) {
    const collision = editor.collision;
    const toggle = panel.querySelector<HTMLButtonElement>('[data-editor-collision]');
    if (toggle) {
      toggle.disabled = !collision && !(editor.selected instanceof Prop);
      toggle.setAttribute('aria-pressed', String(!!collision));
      toggle.textContent = collision ? 'Done editing collision (C)' : 'Edit collision (C)';
    }
    const tools = panel.querySelector<HTMLElement>('[data-editor-collision-tools]');
    if (tools) tools.hidden = !collision;
    if (collision) {
      const { type, areas, selected, selectedArea } = collision;
      const shared = editor.room.props.filter((prop) => prop.type === type).length;
      panel.querySelector('[data-editor-collision-status]')!.textContent =
        `Collision · ${type} · ${areas.length ? countLabel(areas.length, 'area') : 'none, drag on the prop to draw'}` +
        ` · ${countLabel(shared, 'prop')} of this type here${collision.edited ? ' · unsaved' : ''}` +
        (selectedArea && selected !== null
          ? ` · #${selected + 1}: x ${selectedArea.x}, y ${selectedArea.y}, ${selectedArea.w}×${selectedArea.h}`
          : '');
      const disable = (selector: string, disabled: boolean) => {
        const button = panel.querySelector<HTMLButtonElement>(selector);
        if (button) button.disabled = disabled;
      };
      disable('[data-editor-collision-delete]', selectedArea === null);
      disable('[data-editor-collision-undo]', !collision.canUndo);
      disable('[data-editor-collision-redo]', !collision.canRedo);
      disable('[data-editor-collision-revert]', !collision.edited);
      disable('[data-editor-collision-clear]', !areas.length);
    }
    const save = panel.querySelector<HTMLElement>('[data-editor-collisions]');
    if (save) save.hidden = !PROP_COLLISIONS.isEdited() && !this.collisionsNotice;
    const snippet = panel.querySelector<HTMLTextAreaElement>('[data-editor-collisions-snippet]');
    if (snippet) snippet.value = PROP_COLLISIONS.serialize();
    const notice = panel.querySelector('[data-editor-collisions-notice]');
    if (notice) notice.textContent = this.collisionsNotice;
  }

  dispose() {
    for (const timer of this.copyTimers.values()) window.clearTimeout(timer);
    window.clearTimeout(this.noticeTimer);
    this.panel?.removeEventListener('click', this.onClick);
    this.panel?.removeEventListener('change', this.onSideChange);
  }

  private readonly onClick = (event: MouseEvent) => {
    const editor = this.editor;
    if (!editor) return;
    const target = (event.target as HTMLElement).closest<HTMLButtonElement>('button');
    if (!target) return;
    if (target.dataset.editorAdd) editor.add(target.dataset.editorAdd);
    else if (target.hasAttribute('data-editor-flip')) editor.flip();
    else if (target.hasAttribute('data-editor-broken')) editor.toggleBroken();
    else if (target.hasAttribute('data-editor-off')) editor.toggleOff();
    else if (target.hasAttribute('data-editor-delete')) editor.remove();
    else if (target.hasAttribute('data-editor-reset')) editor.reset();
    else if (target.hasAttribute('data-editor-copy')) this.copyText(this.snippet, target);
    else if (target.hasAttribute('data-editor-save')) void this.saveLayout();
    else if (target.hasAttribute('data-editor-collision')) editor.toggleCollision();
    else if (target.hasAttribute('data-editor-collisions-copy')) {
      this.copyText(this.panel?.querySelector<HTMLTextAreaElement>('[data-editor-collisions-snippet]') ?? null, target);
    } else if (target.hasAttribute('data-editor-collisions-save')) void this.saveCollisions(target);
    else this.onCollisionAreasClick(target);
  };

  private async saveLayout() {
    const editor = this.editor;
    if (!editor || this.layoutSaving) return;
    const snapshot = editor.snapshot();
    const room = snapshot.room;
    const folder = room.templateId ?? room.id;
    this.layoutSaving = true;
    this.layoutNotices.set(room.id, 'Saving…');
    this.render();
    try {
      const response = await fetch(ROOM_LAYOUT_SAVE_PATH, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ room: folder, layout: snapshot.layout }),
      });
      if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
      editor.markSaved(snapshot);
      this.layoutNotices.set(room.id, `Saved src/sim_assets/rooms/${folder}/room.json.`);
    } catch (error) {
      this.layoutNotices.set(room.id, `Not saved (${error instanceof Error ? error.message : String(error)}). Copy it instead.`);
    } finally {
      this.layoutSaving = false;
      this.render();
    }
  }

  private onCollisionAreasClick(target: HTMLButtonElement) {
    const collision = this.editor?.collision;
    if (!collision) return;
    const preset = target.dataset.editorCollisionPreset;
    if (preset !== undefined) {
      if (!isCollisionPreset(preset)) throw new Error(`Unknown collision preset "${preset}".`);
      collision.addPreset(preset);
    } else if (target.hasAttribute('data-editor-collision-delete')) collision.deleteSelected();
    else if (target.hasAttribute('data-editor-collision-undo')) collision.undo();
    else if (target.hasAttribute('data-editor-collision-redo')) collision.redo();
    else if (target.hasAttribute('data-editor-collision-revert')) collision.revert();
    else if (target.hasAttribute('data-editor-collision-clear')) collision.clear();
  }

  /** Dev server only: writes collisions.json through propCollisionsDevSave.ts. */
  private async saveCollisions(button: HTMLButtonElement) {
    const text = PROP_COLLISIONS.serialize();
    button.disabled = true;
    this.notify('Saving…');
    try {
      const response = await fetch(COLLISIONS_SAVE_PATH, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: text,
      });
      if (!response.ok) throw new Error((await response.text()) || `HTTP ${response.status}`);
      PROP_COLLISIONS.markSaved(parseCollisions(JSON.parse(text)));
      this.notify(`Saved ${COLLISIONS_FILE}.`);
    } catch (error) {
      this.notify(`Not saved (${error instanceof Error ? error.message : String(error)}). Copy it instead.`);
    } finally {
      button.disabled = false;
    }
  }

  private notify(message: string) {
    this.collisionsNotice = message;
    window.clearTimeout(this.noticeTimer);
    this.noticeTimer = window.setTimeout(() => {
      this.collisionsNotice = '';
      this.render();
    }, NOTICE_MS);
    this.render();
  }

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

  private copyText(snippet: HTMLTextAreaElement | null, button: HTMLButtonElement) {
    if (!snippet) return;
    const label = button.dataset.label ?? button.textContent ?? 'Copy';
    button.dataset.label = label;
    const done = () => {
      button.textContent = 'Copied!';
      window.clearTimeout(this.copyTimers.get(button));
      this.copyTimers.set(button, window.setTimeout(() => { button.textContent = label; }, COPIED_MS));
    };
    navigator.clipboard?.writeText(snippet.value).then(done, () => {
      // Clipboard access can be blocked; leave the text selected for Cmd/Ctrl+C.
      snippet.select();
    });
  }
}
