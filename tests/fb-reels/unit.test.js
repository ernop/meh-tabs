'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const common = require('../../fb-reels-common.js');

test('isFacebookWebHost matches consumer Facebook hosts and excludes shims/dev', () => {
  const allowed = [
    'facebook.com',
    'www.facebook.com',
    'WWW.FACEBOOK.COM',
    'm.facebook.com',
    'mbasic.facebook.com',
    'web.facebook.com',
    'touch.facebook.com',
    'en-gb.facebook.com',
    'es-la.facebook.com',
  ];
  for (const host of allowed) {
    assert.equal(common.isFacebookWebHost(host), true, `expected ${host} to match`);
  }

  const excluded = [
    '',
    'example.com',
    'notfacebook.com',
    'developers.facebook.com',
    'business.facebook.com',
    'l.facebook.com',
    'lm.facebook.com',
    'graph.facebook.com',
    'api.facebook.com',
    'about.facebook.com',
  ];
  for (const host of excluded) {
    assert.equal(common.isFacebookWebHost(host), false, `expected ${host} not to match`);
  }
});

test('isFacebookReelsUrl matches all Facebook Reels URL variants', () => {
  const blocked = [
    'https://www.facebook.com/reel',
    'https://www.facebook.com/reel/',
    'https://www.facebook.com/reel/1234567890/',
    'https://www.facebook.com/reel/1234567890?s=ifu_see_more',
    'https://www.facebook.com/reels',
    'https://www.facebook.com/reels/',
    'https://www.facebook.com/reels/987654321/',
    'https://www.facebook.com/reels/create',
    'https://www.facebook.com/reels/audio/555/',
    'https://facebook.com/reel/123',
    'http://www.facebook.com/reel/123',
    'https://m.facebook.com/reel/123',
    'https://web.facebook.com/reels/',
    'https://en-gb.facebook.com/reel/123',
    'https://www.facebook.com/somepage/reels',
    'https://www.facebook.com/somepage/reels/',
    'https://www.facebook.com/people/Alice/10001/reels/',
    'https://www.facebook.com/groups/12345/reels/',
    'https://www.facebook.com/watch/reels/',
    'https://www.facebook.com/search/reels?q=cats',
    'https://www.facebook.com/share/r/1AbCdEfG/',
    'https://www.facebook.com/share/r/1AbCdEfG',
    'https://www.facebook.com/profile.php?id=10001&sk=reels_tab',
    'https://www.facebook.com/profile.php?id=10001&sk=reels',
    'https://www.facebook.com/somepage/?tab=reels',
    'https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Freel%2F12345',
    'https://m.facebook.com/#!/reel/12345',
    'https://m.facebook.com/#/reels/',
  ];
  for (const url of blocked) {
    assert.equal(common.isFacebookReelsUrl(url), true, `expected blocked: ${url}`);
  }

  // Relative URLs resolved against facebook.com
  assert.equal(common.isFacebookReelsUrl('/reel/12345', 'https://www.facebook.com/'), true);
  assert.equal(common.isFacebookReelsUrl('/share/r/xyz', 'https://www.facebook.com/'), true);
  assert.equal(common.isFacebookReelsUrl('reel/12345', 'https://m.facebook.com/'), true);
});

test('isFacebookReelsUrl allows normal Facebook pages and non-Facebook URLs', () => {
  const allowed = [
    '',
    'javascript:void(0)',
    'https://example.com/reel/123',
    'https://www.facebook.com/',
    'https://www.facebook.com/watch/?v=123456789',
    'https://www.facebook.com/stories/123456789',
    'https://www.facebook.com/share/p/1AbCdEfG/',
    'https://www.facebook.com/share/v/1AbCdEfG/',
    'https://www.facebook.com/my-fishing-reel/posts/123',
    'https://www.facebook.com/reeltime/',
    'https://www.facebook.com/search/top/?q=fishing+reel',
    'https://www.facebook.com/messages/t/12345',
    'https://www.facebook.com/marketplace/item/12345',
    'https://www.facebook.com/plugins/video.php?href=https%3A%2F%2Fwww.facebook.com%2Fwatch%2F%3Fv%3D123',
    'https://developers.facebook.com/docs/video-api/guides/reels-publishing/',
    'https://l.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Freel%2F123',
    'https://lm.facebook.com/l.php?u=https%3A%2F%2Fexample.com%2Freel%2F123',
  ];
  for (const url of allowed) {
    assert.equal(common.isFacebookReelsUrl(url), false, `expected allowed: ${url}`);
  }
});

test('getFacebookHomeRedirectUrl always produces a non-Reels origin root', () => {
  const redirect = common.getFacebookHomeRedirectUrl('https://www.facebook.com/reel/12345?s=foo');
  assert.equal(redirect, 'https://www.facebook.com/');
  assert.equal(common.isFacebookReelsUrl(redirect), false);

  const mobileRedirect = common.getFacebookHomeRedirectUrl('https://m.facebook.com/reels/999');
  assert.equal(mobileRedirect, 'https://m.facebook.com/');
  assert.equal(common.isFacebookReelsUrl(mobileRedirect), false);
});

test('isReelsHeadingText and isReelsAriaLabel avoid false positives', () => {
  for (const txt of ['Reels', '  reels  ', 'Reels and short videos', 'Reels for you']) {
    assert.equal(common.isReelsHeadingText(txt), true, `expected heading match: ${txt}`);
  }
  for (const txt of ['', 'Stories', 'Fishing reels', 'Reels of steel', 'Video']) {
    assert.equal(common.isReelsHeadingText(txt), false, `expected heading non-match: ${txt}`);
  }

  for (const label of [
    'Reels',
    'Reel',
    'Reels tray',
    'Reels and short videos',
    'Reels Viewer',
    'Open reel in Reels Viewer',
    'Watch Reels',
    'See more reels',
    'Create reel',
    'Reel by Alice',
    'Reel video player',
  ]) {
    assert.equal(common.isReelsAriaLabel(label), true, `expected aria match: ${label}`);
  }
  for (const label of [
    '',
    'Stories',
    'Comment by Alice',
    'Actions for this post',
    'Fishing reel review',
  ]) {
    assert.equal(common.isReelsAriaLabel(label), false, `expected aria non-match: ${label}`);
  }
});
