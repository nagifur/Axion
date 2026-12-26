
function motionEnabled() {
  return !(document.body && document.body.classList.contains('animations-off'))
    && document.documentElement.getAttribute('data-animations') !== 'off'
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// JS-driven animations read the same tokens as style.css so timing stays in one place.
function motionToken(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

function motionMs(name) {
  return parseFloat(motionToken(name)) || 0;
}

// FLIP: measure, change the layout, then slide each element from its old spot.
// Nested elements subtract their animated ancestor's offset so subtrees move once.
function flipLayout(elements, mutate, duration) {
  var before = new Map();
  elements.forEach(function (el) {
    before.set(el, el.getBoundingClientRect());
    el.getAnimations().forEach(function (animation) {
      if (animation.id === 'flip') animation.cancel();
    });
  });

  mutate();
  if (!motionEnabled()) return;

  var deltas = new Map();
  elements.forEach(function (el) {
    var after = el.getBoundingClientRect();
    if (!after.width && !after.height) return;
    var start = before.get(el);
    if (!start.width && !start.height) return;
    deltas.set(el, { x: start.left - after.left, y: start.top - after.top });
  });

  var easing = motionToken('--ease-out');
  deltas.forEach(function (delta, el) {
    var parent = el.parentElement;
    while (parent && !deltas.has(parent)) parent = parent.parentElement;
    var x = delta.x - (parent ? deltas.get(parent).x : 0);
    var y = delta.y - (parent ? deltas.get(parent).y : 0);
    if (Math.abs(x) < 0.5 && Math.abs(y) < 0.5) return;
    el.animate(
      [{ transform: 'translate(' + x + 'px, ' + y + 'px)' }, { transform: 'none' }],
      { duration: duration, easing: easing, id: 'flip' }
    );
  });
}

// Retrieval bar: shown only when a client-side navigation actually takes a moment.
(function () {
  var bar = null;
  var showTimer = null;
  var hideTimer = null;

  function getBar() {
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'retrieval-bar';
      bar.setAttribute('aria-hidden', 'true');
    }
    // Lives beside <body> so the router's body swap does not remove it mid-load.
    if (!bar.isConnected) document.documentElement.appendChild(bar);
    return bar;
  }

  document.addEventListener('astro:before-preparation', function () {
    window.clearTimeout(showTimer);
    window.clearTimeout(hideTimer);
    if (bar) bar.className = 'retrieval-bar';
    showTimer = window.setTimeout(function () {
      var el = getBar();
      void el.offsetWidth;
      el.classList.add('is-loading');
    }, 150);
  });

  document.addEventListener('astro:after-swap', function () {
    window.clearTimeout(showTimer);
    if (!bar || !bar.classList.contains('is-loading')) return;
    getBar().classList.add('is-done');
    hideTimer = window.setTimeout(function () {
      bar.className = 'retrieval-bar';
    }, motionMs('--dur-micro') + motionMs('--dur-exit'));
  });
})();

// Carry the current theme onto the incoming document before a view transition
// swap so client-side navigation never briefly flashes the default theme.
document.addEventListener('astro:before-swap', function (event) {
  var current = document.documentElement.getAttribute('data-theme');
  if (current) event.newDocument.documentElement.setAttribute('data-theme', current);
  event.newDocument.documentElement.setAttribute('data-animations', document.documentElement.getAttribute('data-animations') || 'on');
  if (document.documentElement.hasAttribute('data-boot')) event.newDocument.documentElement.setAttribute('data-boot', '');
  // The incoming document's <html> is fresh (no 'js' class yet), so the inline
  // .tooltip-bubble fallback would flash alongside the JS portal without this.
  event.newDocument.documentElement.classList.add('js');
});

// Shared "portal" bubble for .hover-tooltip: appended directly to <body> so tooltips render
// above every div instead of being clipped by whichever ancestor has overflow:hidden. View
// transitions can remove/replace this node, so it's always re-fetched via getTooltipPortal()
// rather than cached in a closure.
function getTooltipPortal() {
  var portal = document.querySelector('.tooltip-bubble-portal');
  if (!portal) {
    portal = document.createElement('div');
    portal.className = 'tooltip-bubble-portal';
    portal.setAttribute('aria-hidden', 'true');
    document.body.appendChild(portal);
  }
  return portal;
}

function positionTooltipPortal(trigger, portal) {
  const rect = trigger.getBoundingClientRect();
  const gap = 8;
  const bubbleRect = portal.getBoundingClientRect();
  const margin = 8;

  const centerX = Math.min(
    Math.max(rect.left + rect.width / 2, bubbleRect.width / 2 + margin),
    window.innerWidth - bubbleRect.width / 2 - margin
  );

  const fitsAbove = rect.top - gap - bubbleRect.height >= margin;
  const top = fitsAbove ? rect.top - gap : rect.bottom + gap;
  const translateY = fitsAbove ? '-100%' : '0%';

  portal.style.left = `${centerX}px`;
  portal.style.top = `${top}px`;
  portal.style.transform = `translate(-50%, ${translateY})`;
}

// Keep the active bubble aligned with its trigger while the page scrolls/resizes. Bound once
// at script load (not inside astro:page-load) so it never gets duplicated across navigations.
function repositionActiveTooltip() {
  const active = document.querySelector('.hover-tooltip.is-tooltip-active');
  if (active) positionTooltipPortal(active, getTooltipPortal());
}
window.addEventListener('scroll', repositionActiveTooltip, { passive: true, capture: true });
window.addEventListener('resize', repositionActiveTooltip);

// Return to the page that opened database content; the href remains a fallback for direct visits.
document.addEventListener('click', function (event) {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  var link = event.target.closest('.article-return a, .article-return-top a');
  if (!link || window.history.length <= 1) return;

  event.preventDefault();
  window.history.back();
}, true);

// Backspace triggers the page's Back button, unless the user is typing in a field.
document.addEventListener('keydown', function (event) {
  if (event.key !== 'Backspace' || event.repeat || event.defaultPrevented) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  var target = event.target;
  if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;

  var link = document.querySelector('.article-return-top a, .article-return a');
  if (!link) return;

  event.preventDefault();
  link.click();
});

// Boot log: the home console's status lines come up once per session, the first time it is shown.
document.addEventListener('astro:page-load', function () {
  var root = document.documentElement;
  if (!root.hasAttribute('data-boot') || !document.querySelector('[data-terminal]')) return;
  try { sessionStorage.setItem('axion-boot-seen', '1'); } catch (_) {}
  window.setTimeout(function () {
    root.removeAttribute('data-boot');
  }, motionMs('--dur-reveal') + 80 + motionMs('--dur-micro') + 100);
});

// Access gate: mark the lock as seated so moving the card (fullscreen, floating) never replays it.
document.addEventListener('astro:page-load', function () {
  document.querySelectorAll('.access-gate:not(.is-locked)').forEach(function (gate) {
    var verdict = gate.querySelector(':scope > h2');
    if (!verdict || !motionEnabled()) {
      gate.classList.add('is-locked');
      return;
    }
    var seat = function () { gate.classList.add('is-locked'); };
    verdict.addEventListener('animationend', seat, { once: true });
    verdict.addEventListener('animationcancel', seat, { once: true });
  });
});

// Astro view transitions swap the document without reloading script.js, so all
// DOM bindings must be re-run after every navigation via astro:page-load.
document.addEventListener('astro:page-load', function () {
  var topWindowZ = 9996;

  function windowExitDelay(card) {
    return parseFloat(getComputedStyle(card).getPropertyValue('--dur-exit')) + 50;
  }

  function getOwnFullscreenButton(card) {
    return card.querySelector(':scope > .window-controls .window-control-fullscreen');
  }

  function rememberWindowTint(card) {
    var profileTint = getComputedStyle(card).getPropertyValue('--profile-tint').trim();
    if (profileTint) {
      card.style.setProperty('--window-fullscreen-tint', profileTint);
    }
  }

  function rememberWindowSurface(card) {
    var cardStyle = getComputedStyle(card);
    var titleBarStyle = getComputedStyle(card, '::after');
    card.style.setProperty('--window-floating-background', cardStyle.backgroundColor);
    card.style.setProperty('--window-floating-border', cardStyle.borderColor);
    card.style.setProperty('--window-floating-header', titleBarStyle.backgroundColor);
    card.style.setProperty('--window-floating-header-border', titleBarStyle.borderBottomColor);
  }

  function preserveContinuousAnimationProgress(card) {
    if (typeof card.getAnimations !== 'function') return function() {};

    var snapshots = card.getAnimations({ subtree: true }).map(function(animation) {
      var timing = animation.effect && animation.effect.getComputedTiming();
      var target = animation.effect && animation.effect.target;
      if (!timing || timing.iterations !== Infinity || !target || animation.currentTime === null) return null;

      return {
        element: target,
        name: animation.animationName,
        currentTime: animation.currentTime,
        playState: animation.playState,
      };
    }).filter(Boolean);

    return function() {
      window.requestAnimationFrame(function() {
        snapshots.forEach(function(snapshot) {
          var animation = snapshot.element.getAnimations().find(function(candidate) {
            return candidate.animationName === snapshot.name;
          });
          if (!animation) return;

          animation.currentTime = snapshot.currentTime;
          if (snapshot.playState === 'paused') animation.pause();
        });
      });
    };
  }

  function createWindowPlaceholder(card, cardRect) {
    if (card._windowPlaceholder && card._windowPlaceholder.parentNode) return card._windowPlaceholder;
    if (!card.parentNode) return null;

    var rect = cardRect || card.getBoundingClientRect();
    var placeholder = document.createElement('div');
    placeholder.className = 'window-placeholder';
    placeholder.setAttribute('aria-hidden', 'true');
    placeholder.style.setProperty('--window-placeholder-width', Math.round(rect.width) + 'px');
    placeholder.style.setProperty('--window-placeholder-height', Math.round(rect.height) + 'px');
    card.parentNode.insertBefore(placeholder, card);
    card._windowPlaceholder = placeholder;
    return placeholder;
  }

  function setFloatingPosition(card, left, top) {
    card.style.setProperty('--window-x', Math.round(left) + 'px');
    card.style.setProperty('--window-y', Math.round(top) + 'px');
  }

  function enterFloatingWindow(card, left, top) {
    var rect = card.getBoundingClientRect();
    var restoreAnimationProgress = preserveContinuousAnimationProgress(card);
    rememberWindowSurface(card);
    createWindowPlaceholder(card, rect);
    rememberWindowTint(card);

    card.dataset.windowIntroduced = 'true';
    card.style.setProperty('--window-width', Math.round(rect.width) + 'px');
    document.body.appendChild(card);
    card.classList.add('is-window-floating');
    card.style.zIndex = String(++topWindowZ);
    setFloatingPosition(card, left, top);
    restoreAnimationProgress();
  }

  function restoreWindowPlacement(card) {
    var restoreAnimationProgress = preserveContinuousAnimationProgress(card);
    var placeholder = card._windowPlaceholder;
    if (placeholder && placeholder.parentNode) {
      placeholder.parentNode.insertBefore(card, placeholder);
      placeholder.remove();
    }
    card._windowPlaceholder = null;
    card.classList.remove('is-window-floating', 'is-window-dragging');
    card.style.removeProperty('--window-x');
    card.style.removeProperty('--window-y');
    card.style.removeProperty('--window-width');
    card.style.removeProperty('--window-floating-background');
    card.style.removeProperty('--window-floating-border');
    card.style.removeProperty('--window-floating-header');
    card.style.removeProperty('--window-floating-header-border');
    card.style.zIndex = '';
    restoreAnimationProgress();
  }

  function discardWindowPlacement(card) {
    var placeholder = card._windowPlaceholder;
    if (placeholder) placeholder.remove();
    card._windowPlaceholder = null;
    card.style.removeProperty('--window-x');
    card.style.removeProperty('--window-y');
    card.style.removeProperty('--window-width');
    card.style.removeProperty('--window-floating-background');
    card.style.removeProperty('--window-floating-border');
    card.style.removeProperty('--window-floating-header');
    card.style.removeProperty('--window-floating-header-border');
    card.style.zIndex = '';
  }

  function enterFullscreenWindow(card) {
    var rect = card.getBoundingClientRect();
    var restoreAnimationProgress = preserveContinuousAnimationProgress(card);
    rememberWindowSurface(card);
    createWindowPlaceholder(card, rect);
    rememberWindowTint(card);
    card.dataset.windowIntroduced = 'true';
    document.body.appendChild(card);
    card.classList.remove('is-window-floating', 'is-window-dragging');
    card.classList.add('is-window-fullscreen');
    card.style.zIndex = '';
    restoreAnimationProgress();
  }

  function exitFullscreenWindow(card) {
    var animationsOff = !motionEnabled();
    var exitTimer = null;
    function restoreWindow() {
      if (!card.classList.contains('is-window-fullscreen')) return;
      if (exitTimer) window.clearTimeout(exitTimer);
      card.classList.remove('is-window-restoring', 'is-window-fullscreen');
      restoreWindowPlacement(card);
    }

    document.body.classList.remove('has-fullscreen-window');
    if (animationsOff) {
      restoreWindow();
      return;
    }

    card.classList.add('is-window-restoring');
    card.addEventListener('transitionend', function(event) {
      if (event.target === card && event.propertyName === 'opacity') restoreWindow();
    }, { once: true });
    exitTimer = window.setTimeout(restoreWindow, windowExitDelay(card));
  }

  function clearFullscreenWindow(activeCard) {
    document.querySelectorAll('.card.is-window-fullscreen').forEach(function(card){
      if (!activeCard || card !== activeCard) {
        card.classList.remove('is-window-fullscreen');
        restoreWindowPlacement(card);
        var fullscreenButton = getOwnFullscreenButton(card);
        if (fullscreenButton) fullscreenButton.setAttribute('aria-pressed', 'false');
      }
    });

    if (!activeCard) {
      document.body.classList.remove('has-fullscreen-window');
    }
  }

  function initializeWindowControls() {
    document.querySelectorAll('.card').forEach(function(card){
      if (card.dataset.windowControlsBound === 'true') return;
      card.dataset.windowControlsBound = 'true';

      var controls = document.createElement('div');
      controls.className = 'window-controls';
      controls.setAttribute('aria-label', 'Window controls');

      var dragHandle = document.createElement('div');
      dragHandle.className = 'window-drag-handle';
      dragHandle.setAttribute('aria-hidden', 'true');

      var closeButton = document.createElement('button');
      closeButton.className = 'window-control window-control-close';
      closeButton.type = 'button';
      closeButton.setAttribute('aria-label', 'Close window');
      closeButton.title = 'Close window';

      var minimizeButton = document.createElement('button');
      minimizeButton.className = 'window-control window-control-minimize';
      minimizeButton.type = 'button';
      minimizeButton.setAttribute('aria-label', 'Minimize window');
      minimizeButton.setAttribute('aria-pressed', 'false');
      minimizeButton.title = 'Minimize window';

      var fullscreenButton = document.createElement('button');
      fullscreenButton.className = 'window-control window-control-fullscreen';
      fullscreenButton.type = 'button';
      fullscreenButton.setAttribute('aria-label', 'Toggle fullscreen window');
      fullscreenButton.setAttribute('aria-pressed', 'false');
      fullscreenButton.title = 'Toggle fullscreen window';

      controls.append(closeButton, minimizeButton, fullscreenButton);
      card.prepend(dragHandle);
      card.prepend(controls);

      function beginWindowDrag(event) {
        if (event.pointerType === 'touch') return;
        if (card._windowDragActive || event.button !== 0) return;
        if (card.classList.contains('is-window-fullscreen') || card.classList.contains('is-window-closing') || card.classList.contains('is-window-closed')) return;

        event.preventDefault();
        card._windowDragActive = true;
        var rect = card.getBoundingClientRect();
        var offsetX = event.clientX - rect.left;
        var offsetY = event.clientY - rect.top;
        var startLeft = rect.left + window.scrollX;
        var startTop = rect.top + window.scrollY;

        enterFloatingWindow(card, startLeft, startTop);
        card.classList.add('is-window-dragging');

        function moveWindow(moveEvent) {
          setFloatingPosition(card, moveEvent.clientX + window.scrollX - offsetX, moveEvent.clientY + window.scrollY - offsetY);
        }

        function shouldSnapToPlaceholder(dropEvent) {
          var placeholder = card._windowPlaceholder;
          if (!placeholder || !placeholder.parentNode) return false;

          var rect = placeholder.getBoundingClientRect();
          var snapMargin = 28;
          return dropEvent.clientX >= rect.left - snapMargin
            && dropEvent.clientX <= rect.right + snapMargin
            && dropEvent.clientY >= rect.top - snapMargin
            && dropEvent.clientY <= rect.bottom + snapMargin;
        }

        function stopDragging(dropEvent) {
          card._windowDragActive = false;
          card.classList.remove('is-window-dragging');
          document.removeEventListener('pointermove', moveWindow);
          document.removeEventListener('pointerup', stopDragging);
          document.removeEventListener('pointercancel', stopDragging);
          document.removeEventListener('mousemove', moveWindow);
          document.removeEventListener('mouseup', stopDragging);
          try { dragHandle.releasePointerCapture(event.pointerId); } catch (_) {}

          if (dropEvent && shouldSnapToPlaceholder(dropEvent)) {
            restoreWindowPlacement(card);
          }
        }

        if (event.type === 'pointerdown') {
          try { dragHandle.setPointerCapture(event.pointerId); } catch (_) {}
          document.addEventListener('pointermove', moveWindow);
          document.addEventListener('pointerup', stopDragging, { once: true });
          document.addEventListener('pointercancel', stopDragging, { once: true });
        } else {
          document.addEventListener('mousemove', moveWindow);
          document.addEventListener('mouseup', stopDragging, { once: true });
        }
      }

      dragHandle.addEventListener('pointerdown', beginWindowDrag);
      dragHandle.addEventListener('mousedown', beginWindowDrag);

      closeButton.addEventListener('click', function(event){
        event.preventDefault();
        event.stopPropagation();
        var animationsOff = !motionEnabled();
        var closeTimer = null;
        function closeWindow() {
          if (card.classList.contains('is-window-closed')) return;
          if (closeTimer) window.clearTimeout(closeTimer);
          discardWindowPlacement(card);
          card.classList.add('is-window-closed');
          card.classList.remove('is-window-closing', 'is-window-minimized', 'is-window-minimizing', 'is-window-expanding', 'is-window-floating', 'is-window-fullscreen');
        }
        if (animationsOff) {
          closeWindow();
        } else {
          card.classList.add('is-window-closing');
          card.addEventListener('transitionend', function(event){
            if (event.target === card && event.propertyName === 'opacity') closeWindow();
          }, { once: true });
          closeTimer = window.setTimeout(closeWindow, windowExitDelay(card));
        }
        if (card.classList.contains('is-window-fullscreen')) {
          document.body.classList.remove('has-fullscreen-window');
        }
      });

      function collapseWindow() {
        card.classList.remove('is-window-minimizing');
        var followers = card.parentElement
          ? Array.prototype.filter.call(card.parentElement.children, function(el) {
            return el !== card && (card.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
          })
          : [];
        flipLayout(followers, function() {
          card.classList.add('is-window-minimized');
        }, motionMs('--dur-exit'));
      }

      minimizeButton.addEventListener('click', function(event){
        event.preventDefault();
        event.stopPropagation();
        var wasFullscreen = card.classList.contains('is-window-fullscreen');
        var wasCollapsed = card.classList.contains('is-window-minimized');
        var isMinimized = !wasCollapsed && !card.classList.contains('is-window-minimizing');
        window.clearTimeout(card._minimizeTimer);
        card.classList.remove('is-window-expanding');

        if (isMinimized) {
          card.classList.remove('is-window-fullscreen');
          if (wasFullscreen) restoreWindowPlacement(card);
          fullscreenButton.setAttribute('aria-pressed', 'false');
          if (!document.querySelector('.card.is-window-fullscreen')) {
            document.body.classList.remove('has-fullscreen-window');
          }
          if (motionEnabled() && !wasFullscreen) {
            // Contents retract toward the title bar first, then the frame collapses.
            card.classList.add('is-window-minimizing');
            card._minimizeTimer = window.setTimeout(collapseWindow, motionMs('--dur-micro'));
          } else {
            card.classList.add('is-window-minimized');
          }
        } else {
          card.classList.remove('is-window-minimizing', 'is-window-minimized');
          if (motionEnabled()) {
            void card.offsetWidth;
            card.classList.add('is-window-expanding');
            card._minimizeTimer = window.setTimeout(function() {
              card.classList.remove('is-window-expanding');
            }, motionMs('--dur-reveal'));
          }
        }
        minimizeButton.setAttribute('aria-pressed', isMinimized ? 'true' : 'false');
        minimizeButton.title = isMinimized ? 'Restore window' : 'Minimize window';
      });

      fullscreenButton.addEventListener('click', function(event){
        event.preventDefault();
        event.stopPropagation();
        var willFullscreen = !card.classList.contains('is-window-fullscreen');
        window.clearTimeout(card._minimizeTimer);
        card.classList.remove('is-window-minimizing', 'is-window-expanding');
        clearFullscreenWindow(card);
        if (willFullscreen) {
          enterFullscreenWindow(card);
        } else {
          exitFullscreenWindow(card);
        }
        card.classList.remove('is-window-minimized');
        minimizeButton.setAttribute('aria-pressed', 'false');
        minimizeButton.title = 'Minimize window';
        fullscreenButton.setAttribute('aria-pressed', willFullscreen ? 'true' : 'false');
        document.body.classList.toggle('has-fullscreen-window', willFullscreen);
      });
    });
  }

  initializeWindowControls();

  function setImageState(img) {
    if (!img || !img.getAttribute('src') || img.dataset.imageStateBound === 'true') return;
    img.dataset.imageStateBound = 'true';
    img.classList.add('image-loading');

    function finish(state) {
      img.classList.remove('image-loading');
      img.classList.toggle('image-error', state === 'error');
      img.dataset.imageState = state;
    }

    img.addEventListener('load', () => finish('loaded'), { once: true });
    img.addEventListener('error', () => finish('error'), { once: true });
    if (img.complete) finish(img.naturalWidth > 0 ? 'loaded' : 'error');
  }

  document.querySelectorAll('img').forEach(setImageState);

  document.querySelectorAll('.hover-tooltip').forEach((tooltip) => {
    const setActive = () => {
      tooltip.classList.add('is-tooltip-active');
      const portal = getTooltipPortal();
      portal.textContent = tooltip.dataset.tooltip || '';
      positionTooltipPortal(tooltip, portal);
      portal.classList.add('is-active');
    };
    const setInactive = () => {
      tooltip.classList.remove('is-tooltip-active');
      getTooltipPortal().classList.remove('is-active');
    };
    tooltip.addEventListener('mouseenter', setActive);
    tooltip.addEventListener('mouseleave', setInactive);
    tooltip.addEventListener('focus', setActive);
    tooltip.addEventListener('blur', setInactive);
  });

  const lightboxSelector = [
    '.gallery-grid img',
    '.level-preview img',
    '.pixelart-profile',
    '.article-body img',
  ].join(', ');
  const lightboxTargets = Array.from(document.querySelectorAll(lightboxSelector)).filter((img) => {
    if (img.closest('#lightbox, [data-no-lightbox]')) return false;
    const src = img.getAttribute('src') || '';
    return !/(^|\/)icons\//.test(src) && !/\.svg(\?|#|$)/i.test(src);
  });

  // Pages without lightbox markup get one injected when they have zoomable images.
  if (lightboxTargets.length && !document.getElementById('lightbox')) {
    const lb = document.createElement('div');
    lb.id = 'lightbox';
    lb.className = 'lightbox-overlay';
    lb.setAttribute('role', 'dialog');
    lb.setAttribute('aria-modal', 'true');
    lb.hidden = true;
    lb.tabIndex = -1;
    lb.innerHTML = '<div class="lightbox-content"><button id="lightbox-close" class="lightbox-close" aria-label="Close image">×</button><img class="lightbox-img" alt="" /></div>';
    document.body.appendChild(lb);
  }

  const overlay = document.getElementById('lightbox');
  const overlayImg = overlay ? overlay.querySelector('img') : null;
  const closeBtn = document.getElementById('lightbox-close');
  let lightboxOrigin = null;
  let lightboxClosing = false;

  // Transform that places the full-size image over the thumbnail it opened from.
  function thumbnailTransform(origin) {
    if (!origin || !origin.isConnected) return null;
    const from = origin.getBoundingClientRect();
    const to = overlayImg.getBoundingClientRect();
    const onScreen = from.bottom > 0 && from.top < window.innerHeight && from.width > 0;
    if (!onScreen || !to.width || !to.height) return null;
    const scale = Math.min(from.width / to.width, from.height / to.height);
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    return `translate(${dx}px, ${dy}px) scale(${scale})`;
  }

  function openLightbox(src, alt, origin) {
    if (!overlay || !overlayImg) return;
    overlay.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
    lightboxClosing = false;
    lightboxOrigin = origin || null;
    overlayImg.src = src;
    overlayImg.alt = alt || '';
    setImageState(overlayImg);
    overlay.hidden = false;
    overlay.focus();
    if (!motionEnabled()) return;

    const easing = motionToken('--ease-out');
    const reveal = motionMs('--dur-reveal');
    overlay.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motionMs('--dur-micro'), easing });
    if (closeBtn) closeBtn.animate([{ opacity: 0 }, { opacity: 1 }], { duration: motionMs('--dur-micro'), delay: reveal / 2, easing, fill: 'backwards' });
    const grow = () => {
      if (overlay.hidden || lightboxClosing) return;
      const from = thumbnailTransform(lightboxOrigin);
      if (from) overlayImg.animate([{ transform: from }, { transform: 'none' }], { duration: reveal, easing });
    };
    overlayImg.decode().then(grow, grow);
  }

  function closeLightbox() {
    if (!overlay || !overlayImg || overlay.hidden || lightboxClosing) return;
    const finish = () => {
      lightboxClosing = false;
      overlay.hidden = true;
      overlayImg.src = '';
      overlayImg.alt = '';
      overlay.getAnimations({ subtree: true }).forEach((animation) => animation.cancel());
    };
    if (!motionEnabled()) {
      finish();
      return;
    }

    lightboxClosing = true;
    const easing = motionToken('--ease-out');
    const exit = motionMs('--dur-exit');
    overlayImg.getAnimations().forEach((animation) => animation.cancel());
    const to = thumbnailTransform(lightboxOrigin);
    if (to) overlayImg.animate([{ transform: 'none' }, { transform: to }], { duration: exit, easing, fill: 'forwards' });
    overlay.animate([{ opacity: 1 }, { opacity: 0 }], { duration: exit, easing, fill: 'forwards' }).finished.then(finish, finish);
  }

  // Make profile, gallery, level and embedded report images clickable
  lightboxTargets.forEach((img) => {
    img.style.cursor = 'zoom-in';
    img.addEventListener('click', () => {
      // Prefer currentSrc when srcset is in use
      const src = img.currentSrc || img.src;
      openLightbox(src, img.alt, img);
    });
    // Keyboard accessibility
    img.tabIndex = 0;
    img.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const src = img.currentSrc || img.src;
        openLightbox(src, img.alt, img);
      }
    });
  });


  // Close interactions (only if lightbox exists)
  if (overlay && closeBtn) {
    closeBtn.addEventListener('click', closeLightbox);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) closeLightbox();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !overlay.hidden) closeLightbox();
    });
  }

  // Theme toggle: apply and persist light/dark mode
  (function(){
    var themeSwitchTimer = null;

    function beginThemeTransition(){
      if (!document.body) return;
      if (themeSwitchTimer) {
        clearTimeout(themeSwitchTimer);
      }

      document.documentElement.classList.add('theme-switching');
      document.body.classList.add('theme-switching');

      themeSwitchTimer = window.setTimeout(function(){
        document.documentElement.classList.remove('theme-switching');
        document.body.classList.remove('theme-switching');
        themeSwitchTimer = null;
      }, 230);
    }

    function applyTheme(theme){
      document.documentElement.setAttribute('data-theme', theme);
    }

    function updateToggle(theme){
      var btn = document.getElementById('theme-toggle');
      if (!btn) return;
      var isLight = theme === 'light';
      btn.setAttribute('aria-pressed', isLight ? 'true' : 'false');
      btn.textContent = isLight ? 'Dark Mode' : 'Light Mode';
      btn.title = btn.textContent;
    }

    var stored = null;
    try { stored = localStorage.getItem('theme'); } catch (_) {}
    var lightMediaQuery = null;
    try { lightMediaQuery = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)'); } catch (_) {}
    var prefersLight = lightMediaQuery ? lightMediaQuery.matches : false;
    var initial = stored || (prefersLight ? 'light' : 'dark');
    applyTheme(initial);
    updateToggle(initial);

    // Follow the OS theme live until the user picks one manually.
    if (lightMediaQuery){
      var handleOsThemeChange = function(e){
        if (stored) return;
        var next = e.matches ? 'light' : 'dark';
        beginThemeTransition();
        applyTheme(next);
        updateToggle(next);
      };
      if (lightMediaQuery.addEventListener) {
        lightMediaQuery.addEventListener('change', handleOsThemeChange);
      } else if (lightMediaQuery.addListener) {
        lightMediaQuery.addListener(handleOsThemeChange);
      }
    }

    var toggle = document.getElementById('theme-toggle');
    if (toggle){
      toggle.addEventListener('click', function(){
        var currentIsLight = document.documentElement.getAttribute('data-theme') === 'light';
        var next = currentIsLight ? 'dark' : 'light';
        beginThemeTransition();
        applyTheme(next);
        updateToggle(next);
        stored = next;
        try { localStorage.setItem('theme', next); } catch (_) {}
      });
    }
  })();

  // Header intro animation: run once per browser until the visit flag is cleared.
  (function(){
    if (!document.body) return;

    var introSeenKey = 'axion-intro-seen';
    var introSeen = false;
    try { introSeen = localStorage.getItem(introSeenKey) === '1'; } catch (_) {}

    var shouldRunIntro = !introSeen;
    document.body.classList.toggle('header-intro', shouldRunIntro);

    if (!introSeen) {
      try { localStorage.setItem(introSeenKey, '1'); } catch (_) {}
    }
  })();

  // Database tablist: instant in-page panel switching
  (function(){
    var tablist = document.querySelector('.db-pane-nav[role="tablist"]');
    if (!tablist) return;

    var tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
    var panels = Array.prototype.slice.call(document.querySelectorAll('.db-panel[role="tabpanel"]'));
    if (!tabs.length || !panels.length) return;
    var applyFilters = initDatabaseFilters();
    panels.forEach(function(panel){
      panel.addEventListener('animationend', function(event){
        if (event.target === panel) panel.removeAttribute('data-motion-reveal');
      });
    });

    function updateScrollCue(){
      var maxScroll = tablist.scrollWidth - tablist.clientWidth;
      var progress = maxScroll > 0 ? tablist.scrollLeft / maxScroll : 0;
      var scrollWrap = tablist.parentElement;
      if (scrollWrap) {
        scrollWrap.style.setProperty('--scroll-cue-opacity', String(maxScroll - tablist.scrollLeft > 1 ? Math.max(0.25, 1 - progress * 0.7) : 0));
      }
    }

    tablist.addEventListener('scroll', updateScrollCue, { passive: true });
    window.addEventListener('resize', updateScrollCue);
    updateScrollCue();

    var tabStorageKey = 'db-active-tab';

    // Selection marker: one bar that travels to the selected tab, so the eye follows the change.
    var indicator = document.createElement('span');
    indicator.className = 'db-tab-indicator';
    indicator.setAttribute('aria-hidden', 'true');
    tablist.appendChild(indicator);

    function placeIndicator(){
      var tab = tablist.querySelector('[role="tab"][aria-selected="true"]');
      if (!tab || !tab.offsetWidth) return;
      var inset = 8;
      var style = getComputedStyle(tablist);
      var horizontal = style.flexDirection === 'row';
      // Reveal restored or partially clipped folders without moving the page.
      var gutter = parseFloat(style.scrollPaddingInlineStart) || 0;
      if (horizontal && (tab.offsetLeft < tablist.scrollLeft ||
          tab.offsetLeft + tab.offsetWidth > tablist.scrollLeft + tablist.clientWidth - gutter)) {
        tablist.scrollLeft = tab.offsetLeft - gutter;
      }
      var x = horizontal ? tab.offsetLeft + inset : tab.offsetLeft;
      var y = horizontal ? tab.offsetTop + tab.offsetHeight - 2 : tab.offsetTop + inset;
      var length = (horizontal ? tab.offsetWidth : tab.offsetHeight) - inset * 2;
      indicator.classList.toggle('is-horizontal', horizontal);
      indicator.style.transform = 'translate(' + x + 'px,' + y + 'px) ' + (horizontal ? 'scaleX(' : 'scaleY(') + Math.max(length, 0) + ')';
    }

    // Layout changes (resize, font load, breakpoint switch) re-seat the marker without animating it.
    var settleFrame = 0;
    function resettleIndicator(){
      indicator.classList.remove('is-ready');
      placeIndicator();
      cancelAnimationFrame(settleFrame);
      settleFrame = requestAnimationFrame(function(){
        settleFrame = requestAnimationFrame(function(){ indicator.classList.add('is-ready'); });
      });
    }
    if (window.ResizeObserver) {
      var indicatorObserver = new ResizeObserver(resettleIndicator);
      indicatorObserver.observe(tablist);
      tabs.forEach(function(tab){ indicatorObserver.observe(tab); });
    } else {
      window.addEventListener('resize', resettleIndicator);
    }

    function setActiveTab(tab, shouldFocus, reveal){
      var controlsId = tab.getAttribute('aria-controls');

      tabs.forEach(function(item){
        var isActive = item === tab;
        item.setAttribute('aria-selected', isActive ? 'true' : 'false');
        item.setAttribute('tabindex', isActive ? '0' : '-1');
      });

      panels.forEach(function(panel){
        var isTarget = panel.id === controlsId;
        var wasHidden = panel.hidden;
        panel.toggleAttribute('data-motion-reveal', !!(reveal && isTarget && wasHidden && motionEnabled()));
        panel.hidden = !isTarget;
        panel.classList.toggle('db-panel-active', isTarget);
      });
      if (applyFilters) applyFilters();

      try { localStorage.setItem(tabStorageKey, tab.id); } catch (_) {}
      placeIndicator();

      if (shouldFocus) {
        tab.focus();
      }
    }

    tabs.forEach(function(tab){
      tab.addEventListener('click', function(){
        setActiveTab(tab, false, true);
      });

      tab.addEventListener('keydown', function(event){
        var currentIndex = tabs.indexOf(tab);
        if (currentIndex < 0) return;

        var nextIndex = currentIndex;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
          nextIndex = (currentIndex + 1) % tabs.length;
        } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
          nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
        } else if (event.key === 'Home') {
          nextIndex = 0;
        } else if (event.key === 'End') {
          nextIndex = tabs.length - 1;
        } else {
          return;
        }

        event.preventDefault();
        setActiveTab(tabs[nextIndex], true, true);
      });
    });

    // Selection was restored before paint; consume the deep link only after it was applied.
    var params = new URLSearchParams(window.location.search);
    if (params.get('tab')) {
      params.delete('tab');
      var query = params.toString();
      history.replaceState(history.state, '', window.location.pathname + (query ? '?' + query : '') + window.location.hash);
    }

    var initial = tabs.find(function(tab){ return tab.getAttribute('aria-selected') === 'true'; }) || tabs[0];
    setActiveTab(initial, false);
  })();

  // Database link legend: filter listed entries by link color
  function initDatabaseFilters(){
    var buttons = Array.prototype.slice.call(document.querySelectorAll('.db-legend-filter'));
    var panelList = document.querySelector('.db-panels');
    if (!buttons.length || !panelList) return;

    var clearButton = document.querySelector('[data-db-filter-clear]');
    var emptyState = panelList.querySelector('[data-db-filter-empty]');
    var status = panelList.querySelector('[data-db-filter-status]');
    var unfilteredNote = panelList.querySelector('[data-db-unfiltered]');
    var items = Array.prototype.slice.call(panelList.querySelectorAll('.db-list > li'));
    var groups = Array.prototype.slice.call(panelList.querySelectorAll('.db-group, .db-tree-list'));
    var activeFilter = null;
    var pendingTimer = null;

    function categoryOf(link){
      if (!link) return null;
      if (link.classList.contains('patreon')) return 'patreon';
      if (link.classList.contains('restricted')) return 'restricted';
      if (link.classList.contains('inactive')) return 'unavailable';
      if (link.classList.contains('active')) return 'canon';
      return null;
    }

    function itemMatches(item){
      return !activeFilter || categoryOf(item.querySelector('a')) === activeFilter;
    }

    function groupMatches(group){
      var groupItems = Array.prototype.slice.call(group.querySelectorAll('.db-list > li'));
      return groupItems.some(itemMatches);
    }

    function syncButtons(){
      clearButton.hidden = !activeFilter;
      buttons.forEach(function(button){
        button.setAttribute('aria-pressed', button.dataset.dbFilter === activeFilter ? 'true' : 'false');
      });
    }

    function apply(){
      if (pendingTimer !== null) {
        window.clearTimeout(pendingTimer);
        pendingTimer = null;
        panelList.querySelectorAll('.db-filter-dimming').forEach(function(el){ el.classList.remove('db-filter-dimming'); });
      }

      items.forEach(function(item){
        item.classList.toggle('db-filter-hidden', !itemMatches(item));
      });

      groups.forEach(function(group){
        group.classList.toggle('db-filter-hidden', !groupMatches(group));
      });

      syncButtons();
      if (unfilteredNote) unfilteredNote.hidden = !!activeFilter;

      var branch = panelList.querySelector('.db-panel-active .db-section-branch');
      emptyState.hidden = !activeFilter || !branch || !!branch.querySelector('.db-list > li:not(.db-filter-hidden)');
      if (!emptyState.hidden && emptyState.parentElement !== branch) branch.appendChild(emptyState);
      var message = emptyState.hidden ? '' : emptyState.querySelector('p').textContent;
      if (status.textContent !== message) status.textContent = message;
    }

    function shown(el){
      return !el.classList.contains('db-filter-hidden') && !el.closest('.db-filter-hidden');
    }

    // Records being excluded dim first, then the list closes up around the ones that remain.
    function applyAnimated(){
      var panel = panelList.querySelector('.db-panel.db-panel-active');
      if (!panel || !motionEnabled()) {
        apply();
        return;
      }

      var panelItems = items.filter(function(item){ return panel.contains(item); });
      var panelGroups = groups.filter(function(group){ return panel.contains(group); });
      var leavingGroups = panelGroups.filter(function(group){ return shown(group) && !groupMatches(group); });
      var leaving = leavingGroups.concat(panelItems.filter(function(item){
        return shown(item) && !itemMatches(item) && !leavingGroups.some(function(group){ return group.contains(item); });
      }));
      var wasHidden = panelItems.concat(panelGroups).filter(function(el){ return !shown(el); });

      syncButtons();
      leaving.forEach(function(el){ el.classList.add('db-filter-dimming'); });

      pendingTimer = window.setTimeout(function(){
        pendingTimer = null;
        var moving = panelItems.concat(panelGroups).filter(function(el){ return shown(el) && leaving.indexOf(el) < 0; });
        flipLayout(moving, function(){
          leaving.forEach(function(el){ el.classList.remove('db-filter-dimming'); });
          apply();
        }, motionMs(leaving.length ? '--dur-exit' : '--dur-reveal'));

        var fade = { duration: motionMs('--dur-reveal'), easing: motionToken('--ease-out') };
        wasHidden.forEach(function(el){
          if (!shown(el)) return;
          if (el.parentElement && wasHidden.indexOf(el.parentElement.closest('li, .db-group, .db-tree-list')) >= 0) return;
          el.animate([{ opacity: 0 }, { opacity: 1 }], fade);
        });
      }, leaving.length ? motionMs('--dur-micro') : 0);
    }

    buttons.forEach(function(button){
      button.addEventListener('click', function(){
        var value = button.dataset.dbFilter;
        activeFilter = activeFilter === value ? null : value;
        if (pendingTimer !== null) {
          apply();
          return;
        }
        applyAnimated();
      });
    });

    function clearFilter(){
      var pressed = buttons.find(function(button){ return button.dataset.dbFilter === activeFilter; });
      if (pressed) {
        pressed.focus();
        pressed.click();
      }
    }

    clearButton.addEventListener('click', clearFilter);
    emptyState.querySelector('button').addEventListener('click', clearFilter);

    return apply;
  }

  // Animation toggle: apply and persist motion preference
  (function(){
    var storageKey = 'animations';
    var toggle = document.getElementById('animations-toggle');
    var mediaQuery = null;
    var userEnabled = true;

    try {
      mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    } catch (_) {
      mediaQuery = null;
    }

    function systemForcesOff(){
      return !!(mediaQuery && mediaQuery.matches);
    }

    function applyAnimations(enabled, lockedBySystem){
      if (!document.body) return;
      document.body.classList.toggle('animations-off', !enabled);
      document.documentElement.setAttribute('data-animations', enabled ? 'on' : 'off');

      if (!toggle) return;
      toggle.setAttribute('aria-pressed', enabled ? 'true' : 'false');
      toggle.textContent = enabled ? 'Animations On' : 'Animations Off';

      if (lockedBySystem) {
        toggle.disabled = true;
        toggle.setAttribute('aria-disabled', 'true');
        toggle.title = 'Animations disabled by system reduced-motion preference';
      } else {
        toggle.disabled = false;
        toggle.removeAttribute('aria-disabled');
        toggle.title = enabled ? 'Turn animations off' : 'Turn animations on';
      }
    }

    function updateEffectiveState(){
      var lockedBySystem = systemForcesOff();
      var enabled = lockedBySystem ? false : userEnabled;
      applyAnimations(enabled, lockedBySystem);
    }

    var stored = null;
    try { stored = localStorage.getItem(storageKey); } catch (_) {}
    userEnabled = stored !== 'off';
    updateEffectiveState();

    if (toggle) {
      toggle.addEventListener('click', function(){
        if (systemForcesOff()) return;
        userEnabled = !userEnabled;
        updateEffectiveState();
        try { localStorage.setItem(storageKey, userEnabled ? 'on' : 'off'); } catch (_) {}
      });
    }

    if (mediaQuery) {
      var onChange = function(){ updateEffectiveState(); };
      if (typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', onChange);
      } else if (typeof mediaQuery.addListener === 'function') {
        mediaQuery.addListener(onChange);
      }
    }
  })();
});

// Briefly highlight the sector heading a visitor jumped to (e.g. from the facility map).
document.addEventListener('astro:page-load', function () {
  var id = '';
  try { id = decodeURIComponent(window.location.hash.slice(1)); } catch (_) { return; }
  if (!id) return;
  var heading = document.getElementById(id);
  if (!heading || !heading.matches('.article-body h3')) return;
  heading.classList.remove('facility-target');
  void heading.offsetWidth;
  heading.classList.add('facility-target');
  heading.addEventListener('animationend', function () {
    heading.classList.remove('facility-target');
  }, { once: true });
});
