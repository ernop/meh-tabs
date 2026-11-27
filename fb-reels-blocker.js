// Permanently blocks Facebook Reels: redirects Reels routes (including SPA
// transitions), blocks Reels link clicks, hides Reels shelves/posts/nav/tabs,
// and silences any media inside hidden Reels containers.
(function (root) {
  'use strict';

  const HIDDEN_ATTR = 'data-meh-fb-reels-hidden';
  const REDIRECTING_ATTR = 'data-meh-fb-reels-redirecting';
  const REEL_LINK_SELECTOR = 'a[href*="reel" i], a[href*="/share/r" i]';
  const NAV_CONTAINERS_SELECTOR = '[role="navigation"], [role="banner"], [role="tablist"]';
  const SCAN_DEBOUNCE_MS = 50;

  function createBlocker(win, doc, common) {
    let lastHref = '';
    let redirectingHref = '';
    let scanTimer = null;

    function isProtectedRoot(el) {
      if (!el || el === doc.documentElement || el === doc.body) return true;
      const role = el.getAttribute && el.getAttribute('role');
      return role === 'main' || role === 'feed' || role === 'navigation' || role === 'banner';
    }

    function silenceMedia(container) {
      if (!container) return;
      const nodes = [];
      if (container.tagName === 'VIDEO' || container.tagName === 'AUDIO') {
        nodes.push(container);
      }
      if (typeof container.querySelectorAll === 'function') {
        for (const media of container.querySelectorAll('video, audio')) {
          nodes.push(media);
        }
      }
      for (const media of nodes) {
        media.muted = true;
        media.autoplay = false;
        if (typeof media.pause === 'function') {
          media.pause();
        }
      }
    }

    function redirectIfReelsUrl() {
      const href = win.location && win.location.href;
      if (!href || !common.isFacebookReelsUrl(href)) {
        if (doc.documentElement && doc.documentElement.hasAttribute(REDIRECTING_ATTR)) {
          doc.documentElement.removeAttribute(REDIRECTING_ATTR);
        }
        redirectingHref = '';
        return false;
      }

      if (doc.documentElement) {
        doc.documentElement.setAttribute(REDIRECTING_ATTR, '1');
      }
      silenceMedia(doc);

      if (redirectingHref !== href) {
        redirectingHref = href;
        win.location.replace(common.getFacebookHomeRedirectUrl(href));
      }
      return true;
    }

    function isInsideComment(el) {
      return Boolean(el.closest('[role="article"][aria-label*="Comment" i]'));
    }

    function isInsideMessenger(el) {
      const pathname = (win.location && win.location.pathname) || '';
      if (pathname.startsWith('/messages')) return true;
      return Boolean(
        el.closest(
          '[aria-label*="Messenger" i], [aria-label*="Chat with" i], [data-pagelet*="MWChat" i], [data-pagelet*="ChatTab" i]'
        )
      );
    }

    function findNavContainer(el) {
      const tab = el.closest('[role="tab"]');
      if (tab) return tab;
      const menuItem = el.closest('[role="menuitem"]');
      if (menuItem) return menuItem;
      const li = el.closest('li');
      if (li && !li.querySelector('li')) return li;
      const listItem = el.closest('[role="listitem"]');
      if (listItem) return listItem;
      return el;
    }

    function findFeedUnit(el) {
      if (isInsideComment(el) || isInsideMessenger(el)) {
        return null;
      }

      const feed = el.closest('[role="feed"]');
      if (feed) {
        let node = el;
        while (node && node.parentElement && node.parentElement !== feed) {
          node = node.parentElement;
        }
        if (node && node.parentElement === feed) {
          return node;
        }
      }

      const posinset = el.closest('[aria-posinset]');
      if (posinset) return posinset;

      const feedUnitPagelet = el.closest('[data-pagelet^="FeedUnit"]');
      if (feedUnitPagelet) return feedUnitPagelet;

      const article = el.closest('[role="article"]');
      if (article) return article;

      return null;
    }

    function recordHidden(targetMap, el, mode) {
      if (!el || isProtectedRoot(el)) return;
      // Preserve 'feed' collapse mode over display:none when both match.
      if (targetMap.get(el) === 'feed') return;
      targetMap.set(el, mode);
    }

    function classifyAndRecord(targetMap, el) {
      if (!el) return;
      if (el.closest(NAV_CONTAINERS_SELECTOR)) {
        recordHidden(targetMap, findNavContainer(el), 'hide');
        return;
      }
      const feedUnit = findFeedUnit(el);
      if (feedUnit) {
        recordHidden(targetMap, feedUnit, 'feed');
        return;
      }
      const reelsPagelet = el.closest('[data-pagelet*="Reels" i]');
      if (reelsPagelet) {
        recordHidden(targetMap, reelsPagelet, 'hide');
        return;
      }
      recordHidden(targetMap, el, 'hide');
    }

    function scanAndHideReels() {
      if (redirectIfReelsUrl()) return 0;
      const scope = doc.body || doc.documentElement;
      if (!scope) return 0;

      const nextHidden = new Map();
      const baseHref = (win.location && win.location.href) || 'https://www.facebook.com/';

      // 1. Anchors pointing to any Facebook Reels URL.
      for (const anchor of scope.querySelectorAll(REEL_LINK_SELECTOR)) {
        const href = anchor.getAttribute('href');
        if (!href || !common.isFacebookReelsUrl(href, baseHref)) continue;
        classifyAndRecord(nextHidden, anchor);
      }

      // 2. Explicit Reels pagelets.
      for (const pagelet of scope.querySelectorAll('[data-pagelet*="Reels" i]')) {
        const feedUnit = findFeedUnit(pagelet);
        if (feedUnit) {
          recordHidden(nextHidden, feedUnit, 'feed');
        } else {
          recordHidden(nextHidden, pagelet, 'hide');
        }
      }

      // 3. Elements with Reels-specific ARIA labels.
      for (const labeled of scope.querySelectorAll('[aria-label*="reel" i]')) {
        if (!common.isReelsAriaLabel(labeled.getAttribute('aria-label'))) continue;
        classifyAndRecord(nextHidden, labeled);
      }

      // 4. Reels tabs (e.g. Stories/Reels switcher, profile/group/Watch Reels tab).
      for (const tab of scope.querySelectorAll('[role="tab"]')) {
        if (common.isReelsHeadingText(tab.textContent)) {
          recordHidden(nextHidden, tab, 'hide');
        }
      }

      // 5. Reels shelf headings in feed/regions (covers JS-only cards without <a> hrefs).
      for (const heading of scope.querySelectorAll('h2, h3, h4, [role="heading"]')) {
        if (!common.isReelsHeadingText(heading.textContent)) continue;
        const feedUnit = findFeedUnit(heading);
        if (feedUnit) {
          recordHidden(nextHidden, feedUnit, 'feed');
          continue;
        }
        if (!isInsideComment(heading) && !isInsideMessenger(heading)) {
          const region = heading.closest('[role="region"]');
          if (region && !isProtectedRoot(region)) {
            recordHidden(nextHidden, region, 'hide');
          }
        }
      }

      // 6. Navigation items whose visible label is exactly "Reels" (even without href).
      for (const navItem of scope.querySelectorAll(
        '[role="navigation"] a, [role="navigation"] [role="link"], [role="navigation"] [role="button"]'
      )) {
        if (common.isReelsHeadingText(navItem.textContent)) {
          recordHidden(nextHidden, findNavContainer(navItem), 'hide');
        }
      }

      // Self-heal if React reuses a DOM container for non-Reels content.
      for (const previous of scope.querySelectorAll(`[${HIDDEN_ATTR}]`)) {
        if (!nextHidden.has(previous)) {
          previous.removeAttribute(HIDDEN_ATTR);
        }
      }

      for (const [el, mode] of nextHidden.entries()) {
        if (el.getAttribute(HIDDEN_ATTR) !== mode) {
          el.setAttribute(HIDDEN_ATTR, mode);
        }
        silenceMedia(el);
      }

      return nextHidden.size;
    }

    function scheduleScan() {
      if (scanTimer !== null) return;
      scanTimer = win.setTimeout(() => {
        scanTimer = null;
        scanAndHideReels();
      }, SCAN_DEBOUNCE_MS);
    }

    function isBlockedClickTarget(target) {
      const el = target && target.nodeType === 1 ? target : target && target.parentElement;
      if (!el || typeof el.closest !== 'function') return false;

      if (el.closest(`[${HIDDEN_ATTR}]`)) return true;

      const baseHref = (win.location && win.location.href) || 'https://www.facebook.com/';
      const anchor = el.closest('a[href]');
      if (anchor && common.isFacebookReelsUrl(anchor.getAttribute('href'), baseHref)) {
        return true;
      }

      const labeled = el.closest('[aria-label*="reel" i]');
      if (labeled && common.isReelsAriaLabel(labeled.getAttribute('aria-label'))) {
        return true;
      }

      const tab = el.closest('[role="tab"]');
      if (tab && common.isReelsHeadingText(tab.textContent)) {
        return true;
      }

      return false;
    }

    function handleClick(event) {
      if (!isBlockedClickTarget(event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }

    function handlePlay(event) {
      const target = event.target;
      if (!target || (target.tagName !== 'VIDEO' && target.tagName !== 'AUDIO')) return;
      const href = win.location && win.location.href;
      if (
        (href && common.isFacebookReelsUrl(href)) ||
        (typeof target.closest === 'function' && target.closest(`[${HIDDEN_ATTR}]`))
      ) {
        silenceMedia(target);
      }
    }

    function handleUrlCheck() {
      const href = (win.location && win.location.href) || '';
      if (href !== lastHref) {
        lastHref = href;
        if (redirectIfReelsUrl()) return;
        scheduleScan();
      }
    }

    function start() {
      lastHref = (win.location && win.location.href) || '';
      if (redirectIfReelsUrl()) return null;

      doc.addEventListener('click', handleClick, true);
      doc.addEventListener('auxclick', handleClick, true);
      doc.addEventListener('play', handlePlay, true);
      win.addEventListener('popstate', handleUrlCheck);
      win.addEventListener('hashchange', handleUrlCheck);

      const observer = new win.MutationObserver(() => {
        handleUrlCheck();
        scheduleScan();
      });

      if (doc.documentElement) {
        observer.observe(doc.documentElement, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['href', 'aria-label'],
        });
      }

      if (doc.readyState === 'loading') {
        doc.addEventListener('DOMContentLoaded', () => scanAndHideReels(), { once: true });
      } else {
        scanAndHideReels();
      }

      return observer;
    }

    return {
      start,
      scanAndHideReels,
      redirectIfReelsUrl,
      handleClick,
      handlePlay,
      isBlockedClickTarget,
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { createBlocker };
  } else if (root.FbReelsCommon && typeof window !== 'undefined' && typeof document !== 'undefined') {
    const blocker = createBlocker(window, document, root.FbReelsCommon);
    blocker.start();
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
