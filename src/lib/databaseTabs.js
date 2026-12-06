function restoreDatabaseTab(doc, search) {
  var tablist = doc.querySelector('.db-pane-nav[role="tablist"]');
  if (!tablist) return;

  var tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
  var requestedName = new URLSearchParams(search).get('tab');
  var storedId = null;
  try {
    storedId = localStorage.getItem('db-active-tab');
  } catch (error) {
    console.warn('Unable to restore the saved database tab.', error);
  }

  var selected = (requestedName && tabs.find(function(tab) {
    return tab.id === 'db-tab-' + requestedName.toLowerCase();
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
}

document.addEventListener('astro:before-swap', function(event) {
  restoreDatabaseTab(event.newDocument, event.to.search);
});
