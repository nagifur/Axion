import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/lib/databaseTabs.js', import.meta.url), 'utf8');

function databaseDocument() {
  const tabs = ['personnel', 'entities', 'synthetics'].map((name, index) => ({
    id: `db-tab-${name}`,
    attributes: { 'aria-controls': `db-panel-${name}`, 'aria-selected': String(index === 0) },
    getAttribute(name) { return this.attributes[name]; },
    setAttribute(name, value) { this.attributes[name] = value; },
  }));
  const panels = tabs.map((tab, index) => ({
    id: tab.getAttribute('aria-controls'),
    hidden: index !== 0,
    classList: {
      active: index === 0,
      toggle(name, active) { this.active = active; },
    },
  }));
  return {
    tabs,
    panels,
    querySelector() { return { querySelectorAll: () => tabs }; },
    querySelectorAll() { return panels; },
  };
}

function setup(storedId, unavailable = false) {
  const listeners = {};
  const warnings = [];
  const context = {
    document: { addEventListener: (name, listener) => { listeners[name] = listener; } },
    URLSearchParams,
    localStorage: {
      getItem() {
        if (unavailable) throw new Error('Storage unavailable');
        return storedId;
      },
    },
    console: { warn: (...args) => warnings.push(args) },
  };
  runInNewContext(source, context);
  return { restore: context.restoreDatabaseTab, listeners, warnings };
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
    assert.equal(panel.classList.active, active);
  }
}

test('restores the saved tab and matching panel before controller initialization', () => {
  const doc = databaseDocument();
  setup('db-tab-synthetics').restore(doc, '');
  assertSelection(doc, 'synthetics');
});

test('Astro swaps use the destination deep link ahead of the saved tab', () => {
  const doc = databaseDocument();
  setup('db-tab-synthetics').listeners['astro:before-swap']({
    newDocument: doc,
    to: new URL('https://example.com/database?tab=ENTITIES'),
  });
  assertSelection(doc, 'entities');
});

test('invalid selections and unavailable storage retain a usable default', () => {
  const doc = databaseDocument();
  setup('db-tab-missing').restore(doc, '?tab=missing');
  assertSelection(doc, 'personnel');
  const blocked = setup(null, true);
  blocked.restore(doc, '');
  assertSelection(doc, 'personnel');
  assert.equal(blocked.warnings.length, 1);
});
