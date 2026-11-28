// ============================================================================
// github-common.js — Pure helpers shared by background.js, github-activity.js,
// and unit tests. Computes contribution windows, streaks, trends, weekday
// rhythms, weekly buckets, repo summaries, grouped activity feeds, and
// formatting with zero DOM or browser-API dependencies.
// ============================================================================
(function (root) {
  'use strict';

  const GH_SCHEMA_VERSION = 2;

  const LANG_CLASSES = {
    python: 'gh-lang-python',
    javascript: 'gh-lang-javascript',
    typescript: 'gh-lang-typescript',
    'c#': 'gh-lang-csharp',
    'f#': 'gh-lang-fsharp',
    'c++': 'gh-lang-cpp',
    c: 'gh-lang-c',
    rust: 'gh-lang-rust',
    go: 'gh-lang-go',
    lua: 'gh-lang-lua',
    swift: 'gh-lang-swift',
    html: 'gh-lang-html',
    css: 'gh-lang-css',
    scss: 'gh-lang-css',
    shell: 'gh-lang-shell',
    powershell: 'gh-lang-powershell',
    java: 'gh-lang-java',
    kotlin: 'gh-lang-kotlin',
    ruby: 'gh-lang-ruby',
    pascal: 'gh-lang-pascal',
    'jupyter notebook': 'gh-lang-jupyter',
    php: 'gh-lang-php',
    zig: 'gh-lang-zig',
    gdscript: 'gh-lang-gdscript',
    vue: 'gh-lang-vue',
    svelte: 'gh-lang-svelte',
    dart: 'gh-lang-dart',
    nix: 'gh-lang-nix',
    glsl: 'gh-lang-glsl',
    hlsl: 'gh-lang-glsl',
  };

  function langClass(lang) {
    if (!lang || typeof lang !== 'string') return 'gh-lang-other';
    return LANG_CLASSES[lang.trim().toLowerCase()] || 'gh-lang-other';
  }

  function normalizeGithubUsername(raw) {
    let name = (raw || '').trim();
    const urlMatch = name.match(/github\.com\/([^/?#]+)/i);
    if (urlMatch) name = urlMatch[1];
    name = name.replace(/^@/, '').replace(/\/+$/, '');
    return name;
  }

  function toIsoDateUTC(dateObj) {
    const y = dateObj.getUTCFullYear();
    const m = String(dateObj.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function toIsoDateLocal(dateObj) {
    const y = dateObj.getFullYear();
    const m = String(dateObj.getMonth() + 1).padStart(2, '0');
    const d = String(dateObj.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function parseIsoDateUTC(iso) {
    const parts = String(iso || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
    return new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  }

  function addDaysUTC(dateObj, days) {
    return new Date(Date.UTC(
      dateObj.getUTCFullYear(),
      dateObj.getUTCMonth(),
      dateObj.getUTCDate() + days
    ));
  }

  // Extract a Sunday-aligned 53-week rolling contribution window ending on
  // today (matching GitHub's profile calendar) plus all-years yearly totals
  // from a jogruber v4 all-years payload (or ?y=last fallback payload).
  function extractContribWindow(payload, now = new Date()) {
    const contributions = Array.isArray(payload && payload.contributions)
      ? payload.contributions
      : [];
    const byDate = new Map();
    for (const entry of contributions) {
      if (entry && typeof entry.date === 'string') {
        byDate.set(entry.date, Number(entry.count) || 0);
      }
    }

    const localIso = toIsoDateLocal(now);
    const utcIso = toIsoDateUTC(now);
    // If UTC has already ticked to tomorrow and has recorded contributions, include it.
    let endIso = localIso;
    if (utcIso > localIso && (byDate.get(utcIso) || 0) > 0) {
      endIso = utcIso;
    }

    const endDate = parseIsoDateUTC(endIso);
    const endDow = endDate.getUTCDay(); // 0=Sun..6=Sat
    const startDate = addDaysUTC(endDate, -(52 * 7 + endDow));
    const startIso = toIsoDateUTC(startDate);

    const dailyCounts = [];
    let lastYear = 0;
    for (let cursor = startDate; cursor <= endDate; cursor = addDaysUTC(cursor, 1)) {
      const c = byDate.get(toIsoDateUTC(cursor)) || 0;
      dailyCounts.push(c);
      lastYear += c;
    }

    const yearlyTotals = {};
    let allTime = 0;
    const rawTotals = (payload && payload.total && typeof payload.total === 'object')
      ? payload.total
      : {};
    const yearKeys = Object.keys(rawTotals)
      .filter(k => /^\d{4}$/.test(k))
      .sort();
    for (const yr of yearKeys) {
      const v = Number(rawTotals[yr]) || 0;
      yearlyTotals[yr] = v;
      allTime += v;
    }
    if (yearKeys.length === 0) {
      allTime = lastYear;
    }

    return {
      startDate: startIso,
      endDate: endIso,
      dailyCounts,
      lastYear,
      allTime,
      yearlyTotals,
    };
  }

  // Compute GitHub-style intensity bucket 0..4 relative to a reference scale.
  // Uses a gentle power curve (sqrt-ish via quantiles / max) so a single giant
  // outlier day does not flatten the entire year into level 1.
  function computeScaleThresholds(counts) {
    const positives = (counts || []).filter(c => c > 0).sort((a, b) => a - b);
    if (!positives.length) return [1, 2, 4, 8];
    const p = q => positives[Math.min(positives.length - 1, Math.floor(q * (positives.length - 1)))];
    const t1 = Math.max(1, p(0.25));
    const t2 = Math.max(t1 + 1, p(0.55));
    const t3 = Math.max(t2 + 1, p(0.82));
    const t4 = Math.max(t3 + 1, p(0.95));
    return [t1, t2, t3, t4];
  }

  function computeLevel(count, thresholds) {
    if (!count || count <= 0) return 0;
    const t = thresholds || [1, 3, 6, 12];
    if (count >= t[3]) return 4;
    if (count >= t[2]) return 3;
    if (count >= t[1]) return 2;
    return 1;
  }

  function computeUserMetrics(userEntry) {
    const counts = Array.isArray(userEntry && userEntry.dailyCounts)
      ? userEntry.dailyCounts
      : [];
    const n = counts.length;
    const startObj = parseIsoDateUTC(userEntry && userEntry.startDate);

    const sliceSum = (endExcl, len) => {
      let s = 0;
      const from = Math.max(0, endExcl - len);
      for (let i = from; i < Math.min(n, endExcl); i++) s += counts[i] || 0;
      return s;
    };

    const today = n > 0 ? (counts[n - 1] || 0) : 0;
    const d7 = sliceSum(n, 7);
    const prevD7 = sliceSum(n - 7, 7);
    const d30 = sliceSum(n, 30);
    const prevD30 = sliceSum(n - 30, 30);
    const d90 = sliceSum(n, 90);
    const lastYear = typeof (userEntry && userEntry.lastYear) === 'number'
      ? userEntry.lastYear
      : sliceSum(n, n);

    let activeDays = 0;
    let peakDay = 0;
    let peakIdx = -1;
    let longestStreak = 0;
    let run = 0;
    const weekdayTotals = [0, 0, 0, 0, 0, 0, 0];
    const weekdayCounts = [0, 0, 0, 0, 0, 0, 0];

    for (let i = 0; i < n; i++) {
      const c = counts[i] || 0;
      if (c > 0) {
        activeDays++;
        run++;
        if (run > longestStreak) longestStreak = run;
        if (c > peakDay) {
          peakDay = c;
          peakIdx = i;
        }
      } else {
        run = 0;
      }
      const dow = i % 7; // dailyCounts always starts on Sunday
      weekdayTotals[dow] += c;
      weekdayCounts[dow]++;
    }

    // Current streak: count consecutive active days ending today; if today is 0
    // (day still in progress), allow streak ending yesterday.
    let currentStreak = 0;
    if (n > 0) {
      let idx = n - 1;
      if (counts[idx] === 0 && idx > 0 && counts[idx - 1] > 0) {
        idx--;
      }
      while (idx >= 0 && counts[idx] > 0) {
        currentStreak++;
        idx--;
      }
    }

    let peakDate = null;
    if (peakIdx >= 0 && startObj) {
      peakDate = toIsoDateUTC(addDaysUTC(startObj, peakIdx));
    }

    const weekdayAvgs = weekdayTotals.map((tot, d) => (
      weekdayCounts[d] > 0 ? tot / weekdayCounts[d] : 0
    ));

    // Weekly totals (up to 53 Sunday-aligned weeks)
    const weeklyBuckets = [];
    for (let w = 0; w * 7 < n; w++) {
      let sum = 0;
      const base = w * 7;
      const end = Math.min(n, base + 7);
      for (let i = base; i < end; i++) sum += counts[i] || 0;
      const weekStart = startObj ? toIsoDateUTC(addDaysUTC(startObj, base)) : null;
      weeklyBuckets.push({ weekStart, count: sum, days: end - base });
    }

    // Momentum ratio: compare 7d vs prev 7d, and 30d vs prev 30d.
    let d7Trend = 0; // -1 down, 0 flat, +1 up
    if (d7 > prevD7 && (d7 - prevD7) >= Math.max(3, prevD7 * 0.2)) d7Trend = 1;
    else if (prevD7 > d7 && (prevD7 - d7) >= Math.max(3, prevD7 * 0.25)) d7Trend = -1;

    const avgPerActiveDay = activeDays > 0 ? lastYear / activeDays : 0;
    const activePct = n > 0 ? Math.round((activeDays / n) * 100) : 0;

    return {
      today,
      d7,
      prevD7,
      d7Trend,
      d30,
      prevD30,
      d90,
      lastYear,
      allTime: (userEntry && typeof userEntry.allTime === 'number') ? userEntry.allTime : lastYear,
      totalDays: n,
      activeDays,
      activePct,
      avgPerActiveDay,
      currentStreak,
      longestStreak,
      peakDay,
      peakDate,
      weekdayTotals,
      weekdayAvgs,
      weeklyBuckets,
      thresholds: computeScaleThresholds(counts),
    };
  }

  function truncateText(text, maxLen) {
    if (!text) return '';
    const clean = String(text).replace(/\s+/g, ' ').trim();
    if (clean.length <= maxLen) return clean;
    return clean.slice(0, maxLen - 1).trimEnd() + '\u2026';
  }

  function summarizeRepos(rawRepos) {
    const list = Array.isArray(rawRepos) ? rawRepos : [];
    let totalStars = 0;
    let totalForks = 0;
    let originalCount = 0;
    const langCounts = new Map();

    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      if (!r.fork) {
        originalCount++;
        totalStars += Number(r.stargazers_count) || 0;
        totalForks += Number(r.forks_count) || 0;
        if (r.language) {
          langCounts.set(r.language, (langCounts.get(r.language) || 0) + 1);
        }
      }
    }

    // If a user only has forks, count fork languages so the language bar isn't empty.
    if (langCounts.size === 0) {
      for (const r of list) {
        if (r && r.language) {
          langCounts.set(r.language, (langCounts.get(r.language) || 0) + 1);
        }
      }
    }

    const languages = Array.from(langCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      .slice(0, 8);

    const byPushed = list.slice().sort((a, b) => (
      String(b.pushed_at || '').localeCompare(String(a.pushed_at || ''))
    ));
    const byStars = list.filter(r => !r.fork && (r.stargazers_count || 0) > 0)
      .sort((a, b) => (b.stargazers_count || 0) - (a.stargazers_count || 0));

    const picked = [];
    const seen = new Set();
    const addRepo = r => {
      if (!r || !r.full_name || seen.has(r.full_name)) return;
      seen.add(r.full_name);
      picked.push({
        name: r.name,
        fullName: r.full_name,
        url: r.html_url || `https://github.com/${r.full_name}`,
        desc: truncateText(r.description, 140),
        lang: r.language || null,
        stars: Number(r.stargazers_count) || 0,
        forks: Number(r.forks_count) || 0,
        fork: !!r.fork,
        archived: !!r.archived,
        pushedAt: r.pushed_at || r.updated_at || null,
        createdAt: r.created_at || null,
      });
    };

    for (const r of byPushed.slice(0, 14)) addRepo(r);
    for (const r of byStars.slice(0, 6)) addRepo(r);

    // Owner avatar URL is present on any owned repo even if /users/{u} wasn't fetched.
    const firstOwner = list.find(r => r && r.owner && r.owner.avatar_url);
    const avatarUrl = firstOwner ? firstOwner.owner.avatar_url : null;

    return {
      avatarUrl,
      repoStats: {
        ownedCount: list.length,
        originalCount,
        totalStars,
        totalForks,
        languages,
      },
      repos: picked,
    };
  }

  function cleanRefName(ref) {
    return String(ref || '').replace(/^refs\/heads\//, '').replace(/^refs\/tags\//, '');
  }

  // Sort events newest-first (GitHub's events API is occasionally out of order!)
  // and coalesce same-day PushEvents on the same repo+branch so the feed is crisp.
  function summarizeEvents(rawEvents, maxItems = 14) {
    const list = Array.isArray(rawEvents) ? rawEvents.slice() : [];
    list.sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));

    const items = [];
    const pushBuckets = new Map();

    for (const ev of list) {
      if (!ev || !ev.type || !ev.repo || !ev.repo.name) continue;
      const repo = ev.repo.name;
      const at = ev.created_at || '';
      const day = at.slice(0, 10);
      const p = ev.payload || {};

      if (ev.type === 'PushEvent') {
        const branch = cleanRefName(p.ref);
        const key = `${day}|${repo}|${branch}`;
        const existing = pushBuckets.get(key);
        if (existing) {
          existing.count++;
          if (p.before) existing.before = p.before;
          continue;
        }
        const head = p.head ? String(p.head) : '';
        const item = {
          type: 'PushEvent',
          verb: 'Pushed',
          repo,
          branch,
          head,
          before: p.before ? String(p.before) : '',
          count: 1,
          at,
          url: head
            ? `https://github.com/${repo}/commit/${head}`
            : `https://github.com/${repo}`,
          detail: branch ? `to ${branch}` : '',
        };
        pushBuckets.set(key, item);
        items.push(item);
        continue;
      }

      if (ev.type === 'PullRequestEvent') {
        const pr = p.pull_request || {};
        const action = p.action === 'closed' && pr.merged ? 'Merged' : capitalize(p.action || 'updated');
        const num = p.number || pr.number;
        items.push({
          type: ev.type,
          verb: `${action} PR`,
          repo,
          at,
          url: pr.html_url || (num ? `https://github.com/${repo}/pull/${num}` : `https://github.com/${repo}/pulls`),
          detail: truncateText(num ? `#${num} ${pr.title || ''}` : (pr.title || ''), 90),
        });
        continue;
      }

      if (ev.type === 'IssuesEvent') {
        const iss = p.issue || {};
        const num = iss.number;
        items.push({
          type: ev.type,
          verb: `${capitalize(p.action || 'updated')} issue`,
          repo,
          at,
          url: iss.html_url || `https://github.com/${repo}/issues`,
          detail: truncateText(num ? `#${num} ${iss.title || ''}` : (iss.title || ''), 90),
        });
        continue;
      }

      if (ev.type === 'IssueCommentEvent') {
        const iss = p.issue || {};
        const comment = p.comment || {};
        const kind = iss.pull_request ? 'PR' : 'issue';
        items.push({
          type: ev.type,
          verb: `Commented on ${kind}`,
          repo,
          at,
          url: comment.html_url || iss.html_url || `https://github.com/${repo}`,
          detail: truncateText(iss.number ? `#${iss.number} ${iss.title || ''}` : (iss.title || ''), 90),
        });
        continue;
      }

      if (ev.type === 'ReleaseEvent') {
        const rel = p.release || {};
        items.push({
          type: ev.type,
          verb: 'Released',
          repo,
          at,
          url: rel.html_url || `https://github.com/${repo}/releases`,
          detail: truncateText(rel.tag_name || rel.name || '', 60),
        });
        continue;
      }

      if (ev.type === 'CreateEvent') {
        const rt = p.ref_type || 'repo';
        const ref = p.ref ? ` ${p.ref}` : '';
        items.push({
          type: ev.type,
          verb: `Created ${rt}`,
          repo,
          at,
          url: `https://github.com/${repo}`,
          detail: truncateText(ref.trim(), 60),
        });
        continue;
      }

      if (ev.type === 'WatchEvent') {
        items.push({
          type: ev.type,
          verb: 'Starred',
          repo,
          at,
          url: `https://github.com/${repo}`,
          detail: '',
        });
        continue;
      }

      if (ev.type === 'ForkEvent') {
        const forkee = p.forkee || {};
        items.push({
          type: ev.type,
          verb: 'Forked',
          repo,
          at,
          url: forkee.html_url || `https://github.com/${repo}`,
          detail: forkee.full_name || '',
        });
      }
    }

    // Finalize grouped push details and compare links.
    const out = items.slice(0, maxItems).map(item => {
      if (item.type === 'PushEvent') {
        const times = item.count > 1 ? ` ${item.count}\u00d7` : '';
        const url = (item.count > 1 && item.before && item.head && !/^0+$/.test(item.before))
          ? `https://github.com/${item.repo}/compare/${item.before.slice(0, 7)}...${item.head.slice(0, 7)}`
          : item.url;
        return {
          type: item.type,
          verb: `Pushed${times}`,
          repo: item.repo,
          at: item.at,
          url,
          detail: item.branch || '',
          count: item.count,
        };
      }
      return item;
    });

    return out;
  }

  function capitalize(s) {
    if (!s) return '';
    return s.charAt(0).toUpperCase() + s.slice(1);
  }

  // Magnitude-preserving compact integer formatter:
  // Keeps 1 decimal place for >= 1000 (e.g. "6.0k", "1.4k", "12.3k") so larger
  // values never look visually shorter by dropping digits.
  function fmtCompactCount(n) {
    const num = Math.round(Number(n) || 0);
    if (num >= 100000) return `${(num / 1000).toFixed(0)}k`;
    if (num >= 1000) return `${(num / 1000).toFixed(1)}k`;
    return String(num);
  }

  function fmtExactCount(n) {
    return (Math.round(Number(n) || 0)).toLocaleString('en-US');
  }

  // Compact relative duration, distinguishing minutes ("min") from months ("mo").
  function fmtRelTime(isoOrMs, nowMs = Date.now()) {
    if (!isoOrMs) return '';
    const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
    if (Number.isNaN(ts)) return '';
    const diffSec = Math.max(0, Math.round((nowMs - ts) / 1000));
    if (diffSec < 60) return 'now';
    const mins = Math.round(diffSec / 60);
    if (mins < 60) return `${mins}min`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs}h`;
    const days = Math.round(hrs / 24);
    if (days < 30) return `${days}d`;
    const months = Math.round(days / 30.4);
    if (months < 12) return `${months}mo`;
    const years = (days / 365.25).toFixed(1).replace(/\.0$/, '');
    return `${years}y`;
  }

  // Semantic recency bucket for coloring relative timestamps consistently.
  function recencyClass(isoOrMs, nowMs = Date.now()) {
    if (!isoOrMs) return 'gh-age-old';
    const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
    if (Number.isNaN(ts)) return 'gh-age-old';
    const days = (nowMs - ts) / 86400000;
    if (days < 1) return 'gh-age-today';
    if (days < 7) return 'gh-age-week';
    if (days < 30) return 'gh-age-month';
    if (days < 180) return 'gh-age-quarter';
    return 'gh-age-old';
  }

  function fmtShortDate(iso) {
    const d = parseIsoDateUTC(iso);
    if (!d) return iso || '';
    const weekday = d.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    const mon = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
    return `${weekday} ${mon} ${d.getUTCDate()}, ${d.getUTCFullYear()}`;
  }

  function fmtMonthDay(iso) {
    const d = parseIsoDateUTC(iso);
    if (!d) return iso || '';
    const mon = d.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
    return `${mon} ${d.getUTCDate()}`;
  }

  const api = {
    GH_SCHEMA_VERSION,
    langClass,
    normalizeGithubUsername,
    toIsoDateUTC,
    toIsoDateLocal,
    parseIsoDateUTC,
    addDaysUTC,
    extractContribWindow,
    computeScaleThresholds,
    computeLevel,
    computeUserMetrics,
    summarizeRepos,
    summarizeEvents,
    fmtCompactCount,
    fmtExactCount,
    fmtRelTime,
    recencyClass,
    fmtShortDate,
    fmtMonthDay,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.GithubCommon = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window);
