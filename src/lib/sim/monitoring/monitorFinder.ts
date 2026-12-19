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

/** Mounts the floor overview's search dock. Camera actions remain the monitor's responsibility. */
export function bindFinder(
  root: HTMLElement, world: World, listeners: EventListeners,
  activate: (entry: DirectoryEntry) => string | undefined,
  focusMap: () => void,
) {
  const finder = root.querySelector<HTMLElement>('[data-monitor-find]');
  const toggle = finder?.querySelector<HTMLButtonElement>('[data-find-toggle]');
  const panel = finder?.querySelector<HTMLElement>('[data-find-panel]');
  const input = panel?.querySelector<HTMLInputElement>('[data-find-query]');
  const list = panel?.querySelector<HTMLElement>('[data-find-results]');
  const status = panel?.querySelector<HTMLElement>('[data-find-status]');
  const notice = panel?.querySelector<HTMLElement>('[data-find-notice]');
  if (!finder || !toggle || !panel || !input || !list || !status || !notice) return null;

  const filters = [...panel.querySelectorAll<HTMLButtonElement>('[data-find-kind]')];
  let kind: DirectoryKind | 'all' = 'all';
  let results: DirectoryEntry[] = [];
  let activeKey: string | undefined;

  const highlight = (scroll = false) => {
    let active: HTMLElement | undefined;
    for (const option of list.querySelectorAll<HTMLElement>('[data-find-key]')) {
      const selected = option.dataset.findKey === activeKey;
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
  };

  const refresh = (reset = false) => {
    if (panel.hidden) return;
    const matches = searchFacilityDirectory(facilityDirectory(world), input.value, kind);
    const next = matches.slice(0, RESULT_LIMIT);
    if (reset || !next.some(({ key }) => key === activeKey)) activeKey = next[0]?.key;
    const changed = next.length !== results.length || next.some((entry, index) => {
      const previous = results[index];
      return entry.key !== previous.key || entry.kind !== previous.kind ||
        entry.title !== previous.title || entry.detail !== previous.detail;
    });
    results = next;
    if (changed) {
      list.replaceChildren(...results.map((entry, index) => {
        const row = el('li', 'monitor-find-result');
        row.id = `${list.id}-${index}`;
        row.dataset.findKey = entry.key;
        row.setAttribute('role', 'option');
        row.append(
          el('span', 'monitor-find-kind', KIND_LABELS[entry.kind]),
          el('strong', 'monitor-find-title', entry.title),
          el('span', 'monitor-find-detail', entry.detail),
          el('span', 'monitor-find-action', ACTION_LABELS[entry.kind]),
        );
        return row;
      }));
    }
    list.hidden = results.length === 0;
    input.setAttribute('aria-expanded', String(!list.hidden));
    setText(status, !matches.length ? 'No matches in the live directory.' :
      matches.length > results.length ? `Showing ${results.length} of ${matches.length} matches. Refine your search to narrow the list.` :
        `${matches.length} ${matches.length === 1 ? 'result' : 'results'}`);
    if (changed || reset) highlight();
    if (reset) list.scrollTop = 0;
  };

  const close = (restoreFocus: boolean) => {
    panel.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    if (restoreFocus) toggle.focus({ preventScroll: true });
  };

  const open = () => {
    if (toggle.disabled) return;
    panel.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    setText(notice, '');
    refresh(true);
    input.focus();
    input.select();
  };

  const choose = (key: string) => {
    // The target may have left or changed identity since the results were drawn.
    const displayed = results.find((result) => result.key === key);
    const entry = facilityDirectory(world).find((candidate) => candidate.key === key &&
      candidate.kind === displayed?.kind);
    const error = entry ? activate(entry) : 'That result is no longer available.';
    if (error) {
      setText(notice, error);
      refresh();
    } else close(false);
  };

  listeners.listen(toggle, 'click', () => panel.hidden ? open() : close(true));
  listeners.listen(input, 'input', () => {
    setText(notice, '');
    refresh(true);
  });
  for (const filter of filters) listeners.listen(filter, 'click', () => {
    const match = Object.keys(KIND_LABELS).find((key): key is DirectoryKind => key === filter.value);
    kind = match ?? 'all';
    for (const button of filters) button.setAttribute('aria-pressed', String(button === filter));
    setText(notice, '');
    refresh(true);
    input.focus({ preventScroll: true });
  });
  listeners.listen<MouseEvent>(list, 'mousedown', (event) => event.preventDefault());
  listeners.listen<MouseEvent>(list, 'click', (event) => {
    const key = event.target instanceof Element && event.target.closest<HTMLElement>('[data-find-key]')?.dataset.findKey;
    if (key) choose(key);
  });
  listeners.listen<KeyboardEvent>(finder, 'keydown', (event) => {
    if (event.isComposing || panel.hidden) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(false);
      focusMap();
      return;
    }
    if (event.target !== input || !results.length) return;
    if (event.key === 'Enter' && activeKey) {
      event.preventDefault();
      choose(activeKey);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index = results.findIndex(({ key }) => key === activeKey);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      activeKey = results[Math.max(0, Math.min(results.length - 1, index + step))].key;
      highlight(true);
    }
  });
  listeners.listen<KeyboardEvent>(window, 'keydown', (event) => {
    if (toggle.disabled || event.defaultPrevented || event.isComposing || event.key.toLowerCase() !== 'f' ||
      event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable], [role="textbox"]')) return;
    event.preventDefault();
    open();
  });

  return {
    setAvailable(available: boolean) {
      if (toggle.disabled === !available) return;
      toggle.disabled = !available;
      if (!available) close(false);
    },
    refresh: () => refresh(),
    dispose() {
      close(false);
      toggle.disabled = true;
    },
  };
}
