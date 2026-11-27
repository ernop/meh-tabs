// Shared Facebook Reels URL and label matchers used by background.js,
// fb-reels-blocker.js, and Node tests.
(function (root) {
  'use strict';

  const FACEBOOK_CONSUMER_HOSTS = new Set([
    'facebook.com',
    'www.facebook.com',
    'm.facebook.com',
    'mbasic.facebook.com',
    'web.facebook.com',
    'touch.facebook.com',
  ]);

  // Locale subdomains like en-gb.facebook.com or es-la.facebook.com; excludes
  // non-consumer shims such as l.facebook.com and lm.facebook.com.
  const LOCALE_FACEBOOK_HOST_RE = /^[a-z]{2}-[a-z]{2}\.facebook\.com$/;

  const REELS_SEGMENT_RE = /(?:^|\/)reels?(?:\/|$)/i;
  const SHARE_REEL_PATH_RE = /^\/share\/r(?:\/|$)/i;
  const REELS_QUERY_VALUE_RE = /^reels?(?:_tab)?$/i;
  const REELS_HEADING_RE = /^reels(?:\s+and\s+short\s+videos|\s+for\s+you)?$/i;
  const REELS_ARIA_LABEL_RE =
    /^(?:reels?(?:\s+and\s+short\s+videos|\s+tray|\s+for\s+you|\s+viewer|\s+video\s+player)?|(?:open|watch|play|see\s+more|create)\s+reels?|reel\s+by\s+.+)$|\breels\s+viewer$/i;

  function normalizeText(value) {
    return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  }

  function isFacebookWebHost(hostname) {
    if (typeof hostname !== 'string' || !hostname) return false;
    const host = hostname.toLowerCase();
    return FACEBOOK_CONSUMER_HOSTS.has(host) || LOCALE_FACEBOOK_HOST_RE.test(host);
  }

  function isFacebookReelsPath(pathname, searchParams, allowPluginLookup) {
    if (typeof pathname !== 'string') return false;
    if (REELS_SEGMENT_RE.test(pathname) || SHARE_REEL_PATH_RE.test(pathname)) {
      return true;
    }
    if (searchParams) {
      const sk = searchParams.get('sk');
      if (sk && REELS_QUERY_VALUE_RE.test(sk)) return true;
      const tab = searchParams.get('tab');
      if (tab && REELS_QUERY_VALUE_RE.test(tab)) return true;
      if (allowPluginLookup && /^\/plugins\/video\.php$/i.test(pathname)) {
        const embeddedHref = searchParams.get('href');
        if (embeddedHref && isFacebookReelsUrl(embeddedHref, undefined, false)) {
          return true;
        }
      }
    }
    return false;
  }

  function isFacebookReelsUrl(rawUrl, baseUrl, allowPluginLookup = true) {
    if (typeof rawUrl !== 'string' || !rawUrl) return false;
    let parsed;
    try {
      parsed = baseUrl ? new URL(rawUrl, baseUrl) : new URL(rawUrl);
    } catch (_) {
      return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    if (!isFacebookWebHost(parsed.hostname)) {
      return false;
    }
    if (isFacebookReelsPath(parsed.pathname, parsed.searchParams, allowPluginLookup)) {
      return true;
    }
    if (parsed.hash && (parsed.hash.startsWith('#!/') || parsed.hash.startsWith('#/'))) {
      const hashRoute = parsed.hash.startsWith('#!') ? parsed.hash.slice(2) : parsed.hash.slice(1);
      try {
        const hashParsed = new URL(hashRoute, parsed.origin);
        return isFacebookReelsPath(hashParsed.pathname, hashParsed.searchParams, false);
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  function getFacebookHomeRedirectUrl(rawUrl) {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}/`;
  }

  function isReelsHeadingText(text) {
    const normalized = normalizeText(text);
    return normalized.length > 0 && REELS_HEADING_RE.test(normalized);
  }

  function isReelsAriaLabel(label) {
    const normalized = normalizeText(label);
    return normalized.length > 0 && REELS_ARIA_LABEL_RE.test(normalized);
  }

  const api = {
    isFacebookWebHost,
    isFacebookReelsPath,
    isFacebookReelsUrl,
    getFacebookHomeRedirectUrl,
    isReelsHeadingText,
    isReelsAriaLabel,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.FbReelsCommon = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : self);
