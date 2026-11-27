// Added to the packaged extension only during tests/fb-reels/run.py.
// Exercises webRequest redirect, sub_frame cancel, content-script CSS/JS
// hiding, click prevention, dynamic mutation, self-healing, and SPA pushState.
'use strict';

const RESULT_URL = 'http://127.0.0.1:__RESULT_PORT__/result';
const HOME_URL = 'http://www.facebook.com/';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForTabComplete(tabId, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await browser.tabs.get(tabId);
    if (tab.status === 'complete' && tab.url && tab.url !== 'about:blank') {
      return tab;
    }
    await sleep(50);
  }
  throw new Error(`Timed out waiting for tab ${tabId} to load`);
}

async function waitForTabUrl(tabId, expectedUrl, timeoutMs = 10000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const tab = await browser.tabs.get(tabId);
    if (tab.url === expectedUrl && tab.status === 'complete') {
      return tab;
    }
    await sleep(50);
  }
  const finalTab = await browser.tabs.get(tabId);
  throw new Error(`Expected tab ${tabId} at ${expectedUrl}, still at ${finalTab.url} (${finalTab.status})`);
}

async function openAndWait(url) {
  const tab = await browser.tabs.create({ url });
  return waitForTabComplete(tab.id);
}

async function runTests() {
  const report = {};

  // 1. Top-level Reels URLs must be redirected to home before hitting the server.
  const reelTab = await openAndWait('http://www.facebook.com/reel/123456');
  report.reelRedirectUrl = reelTab.url;

  const shareTab = await openAndWait('http://www.facebook.com/share/r/abcXYZ');
  report.shareRedirectUrl = shareTab.url;

  const skTab = await openAndWait('http://www.facebook.com/profile.php?id=100&sk=reels_tab');
  report.skRedirectUrl = skTab.url;

  // 2. Non-Reels Facebook routes must NOT be redirected.
  const watchTab = await openAndWait('http://www.facebook.com/watch/?v=999');
  report.watchUrl = watchTab.url;

  const storiesTab = await openAndWait('http://www.facebook.com/stories/42');
  report.storiesUrl = storiesTab.url;

  // 3. Home page DOM blocking, media silencing, click guard, mutation observer, self-heal.
  const homeTab = await openAndWait(HOME_URL);
  await sleep(300);

  const [domCheck] = await browser.tabs.executeScript(homeTab.id, {
    code: `
      (async () => {
        const wait = (ms) => new Promise((r) => setTimeout(r, ms));
        const info = (id) => {
          const el = document.getElementById(id);
          if (!el) return null;
          const cs = getComputedStyle(el);
          const rect = el.getBoundingClientRect();
          return {
            hiddenAttr: el.getAttribute('data-meh-fb-reels-hidden'),
            display: cs.display,
            visibility: cs.visibility,
            height: rect.height,
          };
        };

        const initial = {
          normalPost: info('unit-normal'),
          reelShelf: info('unit-reel-shelf'),
          reelPost: info('unit-reel-post'),
          headingOnlyShelf: info('unit-heading-only-shelf'),
          normalWithComment: info('unit-normal-with-comment'),
          commentReelLink: info('comment-reel-link'),
          navFriends: info('nav-friends'),
          navReelsLink: info('nav-reels-link'),
          navReelsBtn: info('nav-reels-btn'),
          tabStories: info('tab-stories'),
          tabReels: info('tab-reels'),
          messengerBox: info('messenger-box'),
          chatReelLink: info('chat-reel-link'),
          shelfVideoMuted: document.getElementById('reel-shelf-video').muted,
          postVideoMuted: document.getElementById('reel-post-video').muted,
        };

        // Test synchronous capture-phase click block on a freshly inserted Reel link
        const freshLink = document.createElement('a');
        freshLink.id = 'fresh-reel-link';
        freshLink.href = '/reel/888888';
        freshLink.textContent = 'Fresh Reel';
        document.body.appendChild(freshLink);
        const clickEvent = new MouseEvent('click', { bubbles: true, cancelable: true });
        freshLink.dispatchEvent(clickEvent);
        const freshClickPrevented = clickEvent.defaultPrevented;

        // Test MutationObserver hides a dynamically appended Reels feed unit
        const feed = document.querySelector('[role="feed"]');
        const dynamicUnit = document.createElement('div');
        dynamicUnit.id = 'unit-dynamic-reel';
        dynamicUnit.setAttribute('aria-posinset', '6');
        const dynLink = document.createElement('a');
        dynLink.href = '/reels/777777';
        dynLink.textContent = 'Dynamic Reel';
        dynamicUnit.appendChild(dynLink);
        feed.appendChild(dynamicUnit);

        await wait(200);
        const dynamicAfter = info('unit-dynamic-reel');

        // Test self-healing: replacing Reel child inside dynamicUnit with normal post clears hidden attr
        dynLink.remove();
        const normalText = document.createElement('p');
        normalText.textContent = 'Recycled normal post';
        dynamicUnit.appendChild(normalText);

        await wait(200);
        const dynamicSelfHealed = info('unit-dynamic-reel');

        return { initial, freshClickPrevented, dynamicAfter, dynamicSelfHealed };
      })();
    `,
  });
  report.dom = domCheck;

  // 4. Page-world SPA history.pushState('/reel/999999') must redirect back to home.
  await browser.tabs.executeScript(homeTab.id, {
    code: `document.getElementById('trigger-spa-reel').click();`,
  });
  const afterSpaTab = await waitForTabUrl(homeTab.id, HOME_URL, 10000);
  report.afterSpaUrl = afterSpaTab.url;

  return report;
}

async function main() {
  let payload;
  try {
    payload = await runTests();
  } catch (error) {
    payload = { error: String(error), stack: error && error.stack ? error.stack : '' };
  }
  await fetch(RESULT_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

main();
