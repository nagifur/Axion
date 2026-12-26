import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/lib/databaseTabs.js', import.meta.url), 'utf8');

function classList(...initial) {
  const names = new Set(initial);
  return {
    contains: (name) => names.has(name),
    toggle: (name, force) => (force ? names.add(name) : names.delete(name)),
  };
}

function element(attributes = {}, extra = {}) {
  return {
    attributes: { ...attributes },
    getAttribute(name) { return this.attributes[name] ?? null; },
    setAttribute(name, value) { this.attributes[name] = value; },
    ...extra,
  };
}

// Records per tab, by link classes: canon (active), patreon, restricted, unavailable (inactive).
const RECORDS = {
  personnel: [['active'], ['active', 'patreon']],
  entities: [['restricted'], ['inactive']],
  synthetics: [['active']],
};

function databaseDocument() {
  const names = Object.keys(RECORDS);
  const tabs = names.map((name, index) => element({
    'aria-controls': `db-panel-${name}`,
    'aria-selected': String(index === 0),
  }, { id: `db-tab-${name}` }));
  const panels = names.map((name, index) => {
    const items = RECORDS[name].map((classes) => {
      const link = { classList: classList(...classes) };
      return { classList: classList(), querySelector: () => link };
    });
    const branch = {
      appendChild(child) { child.parentElement = this; },
      querySelector: () => items.find((item) => !item.classList.contains('db-filter-hidden')) ?? null,
    };
    const group = { classList: classList(), querySelectorAll: () => items };
    return {
      id: `db-panel-${name}`, hidden: index !== 0, classList: classList(...(index === 0 ? ['db-panel-active'] : [])),
      items, group, branch,
    };
  });
  const buttons = ['canon', 'restricted', 'patreon', 'unavailable']
    .map((filter) => element({ 'data-db-filter': filter, 'aria-pressed': 'false' }));
  const note = { hidden: false };
  const status = { textContent: '' };
  const emptyState = { hidden: true, parentElement: null, querySelector: () => ({ textContent: 'No matching records.' }) };
  const panelList = {
    querySelectorAll(selector) {
      if (selector === '.db-list > li') return panels.flatMap((panel) => panel.items);
      if (selector === '.db-group, .db-tree-list') return panels.map((panel) => panel.group);
      return [];
    },
    querySelector(selector) {
      if (selector === '[data-db-unfiltered]') return note;
      if (selector === '[data-db-filter-empty]') return emptyState;
      if (selector === '[data-db-filter-status]') return status;
      if (selector === '.db-panel-active .db-section-branch') {
        return panels.find((panel) => panel.classList.contains('db-panel-active'))?.branch ?? null;
      }
      return null;
    },
  };
  return {
    tabs, panels, buttons, note, status, emptyState,
    querySelector(selector) {
      if (selector === '.db-pane-nav[role="tablist"]') return { querySelectorAll: () => tabs };
      if (selector === '.db-panels') return panelList;
      if (selector === '.db-pane-nav [role="tab"][aria-selected="true"]') {
        return tabs.find((tab) => tab.getAttribute('aria-selected') === 'true') ?? null;
      }
      if (selector === '.db-legend-filter[aria-pressed="true"]') {
        return buttons.find((button) => button.getAttribute('aria-pressed') === 'true') ?? null;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (selector === '.db-panel[role="tabpanel"]') return panels;
      if (selector === '.db-legend-filter') return buttons;
      return [];
    },
  };
}

function setup(storedId, { unavailable = false, href = 'https://example.com/database' } = {}) {
  const listeners = {};
  const warnings = [];
  const history = {
    state: { index: 3, scrollX: 0, scrollY: 120 },
    calls: [],
    replaceState(state, title, url) {
      this.calls.push({ state, title, url });
      this.state = state;
      context.location.href = String(url);
    },
  };
  const context = {
    document: { addEventListener: (name, listener) => { listeners[name] = listener; } },
    URL,
    URLSearchParams,
    location: { href },
    history,
    localStorage: {
      getItem() {
        if (unavailable) throw new Error('Storage unavailable');
        return storedId;
      },
    },
    console: { warn: (...args) => warnings.push(args) },
  };
  runInNewContext(source, context);
  return { context, restore: context.restoreDatabaseSelection, listeners, warnings, history };
}

function assertSelection(doc, name) {
  for (const tab of doc.tabs) {
    const active = tab.id === `db-tab-${name}`;
    assert.equal(tab.getAttribute('aria-selected'), String(active));
    assert.equal(tab.getAttribute('tabindex'), active ? '0' : '-1');
  }
  for (const panel of doc.panels) {
    const active = panel.id === `db-panel-${name}`;
    assert.equal(panel.hidden, !active);
    assert.equal(panel.classList.contains('db-panel-active'), active);
  }
}

function assertFilter(doc, filter) {
  for (const button of doc.buttons) {
    assert.equal(button.getAttribute('aria-pressed'), String(button.getAttribute('data-db-filter') === filter));
  }
  assert.equal(doc.note.hidden, !!filter);
}

const hiddenRecords = (panel) => panel.items.map((item) => item.classList.contains('db-filter-hidden'));

test('restores the saved tab and matching panel before controller initialization', () => {
  const doc = databaseDocument();
  setup('db-tab-synthetics').restore(doc, '');
  assertSelection(doc, 'synthetics');
  assertFilter(doc, null);
});

test('Astro swaps use the destination deep link ahead of the saved tab', () => {
  const doc = databaseDocument();
  setup('db-tab-synthetics').listeners['astro:before-swap']({
    newDocument: doc,
    to: new URL('https://example.com/database?tab=ENTITIES'),
  });
  assertSelection(doc, 'entities');
});

test('a valid URL tab wins over storage; an invalid one falls back to the saved tab', () => {
  const doc = databaseDocument();
  const { restore } = setup('db-tab-synthetics');
  restore(doc, '?tab=entities');
  assertSelection(doc, 'entities');
  restore(doc, '?tab=db-tab-personnel');
  assertSelection(doc, 'synthetics');
});

test('invalid selections and unavailable storage retain a usable default', () => {
  const doc = databaseDocument();
  setup('db-tab-missing').restore(doc, '?tab=missing');
  assertSelection(doc, 'personnel');
  const blocked = setup(null, { unavailable: true });
  blocked.restore(doc, '');
  assertSelection(doc, 'personnel');
  assert.equal(blocked.warnings.length, 1);
});

test('restores a URL filter before paint, hiding records that do not match', () => {
  const doc = databaseDocument();
  setup(null).restore(doc, '?tab=personnel&filter=Patreon');
  assertSelection(doc, 'personnel');
  assertFilter(doc, 'patreon');
  assert.deepEqual(hiddenRecords(doc.panels[0]), [true, false]);
  assert.deepEqual(hiddenRecords(doc.panels[1]), [true, true]);
  assert.equal(doc.panels[1].group.classList.contains('db-filter-hidden'), true);
  assert.equal(doc.emptyState.hidden, true);
  assert.equal(doc.status.textContent, '');
});

test('missing or invalid filters show every record', () => {
  const doc = databaseDocument();
  const { restore } = setup(null);
  restore(doc, '?filter=restricted');
  for (const search of ['?filter=bogus', '?filter=', '']) {
    restore(doc, search);
    assertFilter(doc, null);
    for (const panel of doc.panels) assert.deepEqual(hiddenRecords(panel), panel.items.map(() => false));
  }
});

test('a filter with no matches in the selected tab shows the empty state', () => {
  const doc = databaseDocument();
  setup(null).restore(doc, '?tab=synthetics&filter=restricted');
  assertSelection(doc, 'synthetics');
  assert.equal(doc.emptyState.hidden, false);
  assert.equal(doc.emptyState.parentElement, doc.panels[2].branch);
  assert.equal(doc.status.textContent, 'No matching records.');
});

test('databaseUrl sets tab and filter, removes a cleared filter, and keeps other params and the hash', () => {
  const { context } = setup(null);
  const base = 'https://example.com/database?ref=home%20page&flag&tab=personnel#records';
  assert.equal(context.databaseUrl(base, 'entities', 'canon'),
    'https://example.com/database?ref=home%20page&flag&tab=entities&filter=canon#records');
  assert.equal(context.databaseUrl('https://example.com/database?filter=canon&x=1', 'levels', null),
    'https://example.com/database?x=1&tab=levels');
});

test('syncDatabaseUrl replaces the current entry, keeping history.state, only when the URL changes', () => {
  const doc = databaseDocument();
  const { context, restore, history } = setup(null, { href: 'https://example.com/database?ref=x#top' });
  const state = history.state;
  restore(doc, '?tab=entities&filter=restricted');
  context.syncDatabaseUrl(doc);
  assert.equal(history.calls.length, 1);
  assert.equal(history.calls[0].state, state);
  assert.equal(context.location.href, 'https://example.com/database?ref=x&tab=entities&filter=restricted#top');
  context.syncDatabaseUrl(doc);
  assert.equal(history.calls.length, 1);

  context.applyDatabaseFilter(doc, null);
  context.syncDatabaseUrl(doc);
  assert.equal(context.location.href, 'https://example.com/database?ref=x&tab=entities#top');
});

test('returning from a record restores the selection stored in the database URL', () => {
  const page = databaseDocument();
  const { context, restore, listeners } = setup('db-tab-personnel');
  restore(page, '?tab=synthetics&filter=canon');
  context.syncDatabaseUrl(page);
  const databaseEntry = context.location.href;

  // Opening a record, then Back: Astro swaps in a fresh database document for the saved entry.
  context.location.href = 'https://example.com/Synthetics/unit';
  const returned = databaseDocument();
  listeners['astro:before-swap']({ newDocument: returned, to: new URL(databaseEntry) });
  assertSelection(returned, 'synthetics');
  assertFilter(returned, 'canon');
  assert.deepEqual(hiddenRecords(returned.panels[2]), [false]);
});
