import type { World } from '../world.ts';
import { facilityDirectory, searchFacilityDirectory, type DirectoryEntry, type DirectoryKind } from './facilityDirectory.ts';
import { el, setText, type EventListeners } from './monitorDom.ts';

const RESULT_LIMIT = 30;
const KIND_LABELS: Record<DirectoryKind, string> = {
  personnel: 'Personnel', creature: 'Creature', room: 'Room', floor: 'Level',
};
const ACTION_LABELS: Record<DirectoryKind, string> = {
  personnel: 'Follow', creature: 'Follow', room: 'Open feed', floor: 'View floor',
};
/** Focus in one of these keeps the `f` shortcut from opening the finder. */
const TEXT_ENTRY = 'input, textarea, select, [contenteditable], [role="textbox"]';

interface FinderParts {
  finder: HTMLElement;
  toggle: HTMLButtonElement;
  panel: HTMLElement;
  input: HTMLInputElement;
  list: HTMLElement;
  status: HTMLElement;
  notice: HTMLElement;
}

function findParts(root: HTMLElement): FinderParts | null {
  const finder = root.querySelector<HTMLElement>('[data-monitor-find]');
  const toggle = finder?.querySelector<HTMLButtonElement>('[data-find-toggle]');
  const panel = finder?.querySelector<HTMLElement>('[data-find-panel]');
  const input = panel?.querySelector<HTMLInputElement>('[data-find-query]');
  const list = panel?.querySelector<HTMLElement>('[data-find-results]');
  const status = panel?.querySelector<HTMLElement>('[data-find-status]');
  const notice = panel?.querySelector<HTMLElement>('[data-find-notice]');
  if (!finder || !toggle || !panel || !input || !list || !status || !notice) return null;
  return { finder, toggle, panel, input, list, status, notice };
}

function resultRow(entry: DirectoryEntry, index: number, listId: string) {
  const row = el('li', 'monitor-find-result');
  row.id = `${listId}-${index}`;
  row.dataset.findKey = entry.key;
  row.setAttribute('role', 'option');
  row.append(
    el('span', 'monitor-find-kind', KIND_LABELS[entry.kind]),
    el('strong', 'monitor-find-title', entry.title),
    el('span', 'monitor-find-detail', entry.detail),
    el('span', 'monitor-find-action', ACTION_LABELS[entry.kind]),
  );
  return row;
}

/** Whether any shown row would look different from the previous results. */
function resultsChanged(previous: readonly DirectoryEntry[], next: readonly DirectoryEntry[]) {
  return next.length !== previous.length || next.some((entry, index) => {
    const before = previous[index];
    return entry.key !== before.key || entry.kind !== before.kind ||
      entry.title !== before.title || entry.detail !== before.detail;
  });
}

function summary(shown: number, total: number) {
  if (!total) return 'No matches in the live directory.';
  if (total > shown) return `Showing ${shown} of ${total} matches. Refine your search to narrow the list.`;
  return `${total} ${total === 1 ? 'result' : 'results'}`;
}

class FinderDock {
  private readonly ui: FinderParts;
  private readonly world: World;
  private readonly activate: (entry: DirectoryEntry) => string | undefined;
  private readonly focusMap: () => void;
  private readonly filters: HTMLButtonElement[];
  private kind: DirectoryKind | 'all' = 'all';
  private results: DirectoryEntry[] = [];
  private activeKey: string | undefined;

  constructor(
    ui: FinderParts, world: World, activate: (entry: DirectoryEntry) => string | undefined, focusMap: () => void,
  ) {
    this.ui = ui;
    this.world = world;
    this.activate = activate;
    this.focusMap = focusMap;
    this.filters = [...ui.panel.querySelectorAll<HTMLButtonElement>('[data-find-kind]')];
  }

  bind(listeners: EventListeners) {
    const { finder, toggle, input, list } = this.ui;
    listeners.listen(toggle, 'click', () => this.ui.panel.hidden ? this.open() : this.close(true));
    listeners.listen(input, 'input', () => {
      setText(this.ui.notice, '');
      this.refreshResults(true);
    });
    for (const filter of this.filters) listeners.listen(filter, 'click', () => this.filterBy(filter));
    listeners.listen<MouseEvent>(list, 'mousedown', (event) => event.preventDefault());
    listeners.listen<MouseEvent>(list, 'click', (event) => {
      const key = event.target instanceof Element && event.target.closest<HTMLElement>('[data-find-key]')?.dataset.findKey;
      if (key) this.choose(key);
    });
    listeners.listen<KeyboardEvent>(finder, 'keydown', (event) => this.onKeydown(event));
    listeners.listen<KeyboardEvent>(window, 'keydown', (event) => this.onShortcut(event));
  }

  setAvailable(available: boolean) {
    const { toggle } = this.ui;
    if (toggle.disabled === !available) return;
    toggle.disabled = !available;
    if (!available) this.close(false);
  }

  refresh() {
    this.refreshResults();
  }

  dispose() {
    this.close(false);
    this.ui.toggle.disabled = true;
  }

  private open() {
    const { toggle, panel, notice, input } = this.ui;
    if (toggle.disabled) return;
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    setText(notice, '');
    this.refreshResults(true);
    input.focus();
    input.select();
  }

  private close(restoreFocus: boolean) {
    const { panel, toggle, input } = this.ui;
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    if (restoreFocus) toggle.focus({ preventScroll: true });
  }

  /** Redraws the result list from the live directory; `reset` picks the first result and scrolls to the top. */
  private refreshResults(reset = false) {
    const { panel, input, list, status } = this.ui;
    if (panel.hidden) return;
    const matches = searchFacilityDirectory(facilityDirectory(this.world), input.value, this.kind);
    const next = matches.slice(0, RESULT_LIMIT);
    if (reset || !next.some(({ key }) => key === this.activeKey)) this.activeKey = next[0]?.key;
    const changed = resultsChanged(this.results, next);
    this.results = next;
    if (changed) list.replaceChildren(...next.map((entry, index) => resultRow(entry, index, list.id)));
    list.hidden = next.length === 0;
    input.setAttribute('aria-expanded', String(!list.hidden));
    setText(status, summary(next.length, matches.length));
    if (changed || reset) this.highlight();
    if (reset) list.scrollTop = 0;
  }

  /** Marks the active row (and optionally scrolls it into view) for assistive tech and the eye. */
  private highlight(scroll = false) {
    const { input, list } = this.ui;
    let active: HTMLElement | undefined;
    for (const option of list.querySelectorAll<HTMLElement>('[data-find-key]')) {
      const selected = option.dataset.findKey === this.activeKey;
      option.setAttribute('aria-selected', String(selected));
      if (selected) active = option;
    }
    if (active) {
      input.setAttribute('aria-activedescendant', active.id);
      if (scroll) {
        const bottom = active.offsetTop + active.offsetHeight;
        if (active.offsetTop < list.scrollTop) list.scrollTop = active.offsetTop;
        else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
      }
    } else input.removeAttribute('aria-activedescendant');
  }

  private filterBy(filter: HTMLButtonElement) {
    const match = Object.keys(KIND_LABELS).find((key): key is DirectoryKind => key === filter.value);
    this.kind = match ?? 'all';
    for (const button of this.filters) button.setAttribute('aria-pressed', String(button === filter));
    setText(this.ui.notice, '');
    this.refreshResults(true);
    this.ui.input.focus({ preventScroll: true });
  }

  private choose(key: string) {
    // The target may have left or changed identity since the results were drawn.
    const displayed = this.results.find((result) => result.key === key);
    const entry = facilityDirectory(this.world).find((candidate) => candidate.key === key &&
      candidate.kind === displayed?.kind);
    const error = entry ? this.activate(entry) : 'That result is no longer available.';
    if (error) {
      setText(this.ui.notice, error);
      this.refreshResults();
    } else this.close(false);
  }

  private onKeydown(event: KeyboardEvent) {
    if (event.isComposing || this.ui.panel.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close(false);
      this.focusMap();
      return;
    }
    if (event.target !== this.ui.input || !this.results.length) return;
    if (event.key === 'Enter' && this.activeKey) {
      event.preventDefault();
      this.choose(this.activeKey);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      this.moveActive(event.key === 'ArrowDown' ? 1 : -1);
    }
  }

  private moveActive(step: number) {
    const index = this.results.findIndex(({ key }) => key === this.activeKey);
    this.activeKey = this.results[Math.max(0, Math.min(this.results.length - 1, index + step))].key;
    this.highlight(true);
  }

  /** Plain `f` anywhere outside a text field opens the finder. */
  private onShortcut(event: KeyboardEvent) {
    if (this.ui.toggle.disabled || event.defaultPrevented || event.isComposing || event.key.toLowerCase() !== 'f' ||
      event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest(TEXT_ENTRY)) return;
    event.preventDefault();
    this.open();
  }
}

/** Mounts the floor overview's search dock. Camera actions remain the monitor's responsibility. */
export function bindFinder(
  root: HTMLElement, world: World, listeners: EventListeners,
  activate: (entry: DirectoryEntry) => string | undefined,
  focusMap: () => void,
) {
  const parts = findParts(root);
  if (!parts) return null;
  const dock = new FinderDock(parts, world, activate, focusMap);
  dock.bind(listeners);
  return dock;
}
