// Inlined in the head on every page: restores the database tab and legend filter from the
// URL before paint (and before Astro swaps), and shares URL/filter helpers with script.js.
var DATABASE_TAB_PREFIX = 'db-tab-';

function databaseTabName(tab) {
  return tab.id.slice(DATABASE_TAB_PREFIX.length);
}

function databaseRecordCategory(link) {
  if (!link) return null;
  if (link.classList.contains('patreon')) return 'patreon';
  if (link.classList.contains('restricted')) return 'restricted';
  if (link.classList.contains('inactive')) return 'unavailable';
  if (link.classList.contains('active')) return 'canon';
  return null;
}

function databaseRecordMatches(item, filter) {
  return !filter || databaseRecordCategory(item.querySelector('a')) === filter;
}

function databaseGroupMatches(group, filter) {
  return Array.prototype.some.call(group.querySelectorAll('.db-list > li'), function(item) {
    return databaseRecordMatches(item, filter);
  });
}

// Applies a legend filter instantly; script.js animates interactive changes around this.
function applyDatabaseFilter(doc, filter) {
  var panelList = doc.querySelector('.db-panels');
  if (!panelList) return;

  doc.querySelectorAll('.db-legend-filter').forEach(function(button) {
    button.setAttribute('aria-pressed', button.getAttribute('data-db-filter') === filter ? 'true' : 'false');
  });
  panelList.querySelectorAll('.db-list > li').forEach(function(item) {
    item.classList.toggle('db-filter-hidden', !databaseRecordMatches(item, filter));
  });
  panelList.querySelectorAll('.db-group, .db-tree-list').forEach(function(group) {
    group.classList.toggle('db-filter-hidden', !databaseGroupMatches(group, filter));
  });

  var unfilteredNote = panelList.querySelector('[data-db-unfiltered]');
  if (unfilteredNote) unfilteredNote.hidden = !!filter;

  var emptyState = panelList.querySelector('[data-db-filter-empty]');
  var status = panelList.querySelector('[data-db-filter-status]');
  if (!emptyState || !status) return;
  var branch = panelList.querySelector('.db-panel-active .db-section-branch');
  emptyState.hidden = !filter || !branch || !!branch.querySelector('.db-list > li:not(.db-filter-hidden)');
  if (!emptyState.hidden && emptyState.parentElement !== branch) branch.appendChild(emptyState);
  var message = emptyState.hidden ? '' : emptyState.querySelector('p').textContent;
  if (status.textContent !== message) status.textContent = message;
}

function restoreDatabaseSelection(doc, search) {
  var tablist = doc.querySelector('.db-pane-nav[role="tablist"]');
  if (!tablist) return;

  var tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
  var params = new URLSearchParams(search);
  var requestedName = (params.get('tab') || '').toLowerCase();
  var storedId = null;
  try {
    storedId = localStorage.getItem('db-active-tab');
  } catch (error) {
    console.warn('Unable to restore the saved database tab.', error);
  }

  var selected = (requestedName && tabs.find(function(tab) {
    return tab.id === DATABASE_TAB_PREFIX + requestedName;
  })) || tabs.find(function(tab) {
    return tab.id === storedId;
  }) || tabs.find(function(tab) {
    return tab.getAttribute('aria-selected') === 'true';
  }) || tabs[0];
  if (!selected) return;

  tabs.forEach(function(tab) {
    var active = tab === selected;
    tab.setAttribute('aria-selected', active ? 'true' : 'false');
    tab.setAttribute('tabindex', active ? '0' : '-1');
  });
  doc.querySelectorAll('.db-panel[role="tabpanel"]').forEach(function(panel) {
    var active = panel.id === selected.getAttribute('aria-controls');
    panel.hidden = !active;
    panel.classList.toggle('db-panel-active', active);
  });

  // Filters live only in the URL; anything unknown shows every record.
  var requestedFilter = (params.get('filter') || '').toLowerCase();
  var valid = Array.prototype.some.call(doc.querySelectorAll('.db-legend-filter'), function(button) {
    return button.getAttribute('data-db-filter') === requestedFilter;
  });
  applyDatabaseFilter(doc, valid ? requestedFilter : null);
}

// Rewrites only ?tab= and &filter=, keeping other query parameters verbatim and the hash.
function databaseUrl(href, tabName, filter) {
  var url = new URL(href);
  var query = url.search.slice(1).split('&').filter(function(part) {
    if (!part) return false;
    var key = new URLSearchParams(part).keys().next().value;
    return key !== 'tab' && key !== 'filter';
  });
  query.push('tab=' + encodeURIComponent(tabName));
  if (filter) query.push('filter=' + encodeURIComponent(filter));
  url.search = query.join('&');
  return url.href;
}

// Mirrors the visible selection into the current history entry without adding entries.
function syncDatabaseUrl(doc) {
  var tab = doc.querySelector('.db-pane-nav [role="tab"][aria-selected="true"]');
  if (!tab) return;
  var pressed = doc.querySelector('.db-legend-filter[aria-pressed="true"]');
  var href = databaseUrl(location.href, databaseTabName(tab), pressed && pressed.getAttribute('data-db-filter'));
  if (href !== location.href) history.replaceState(history.state, '', href);
}

document.addEventListener('astro:before-swap', function(event) {
  restoreDatabaseSelection(event.newDocument, event.to.search);
});
