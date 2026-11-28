// ============================================================================
// github-activity.js — Rich, compact GitHub Activity card for Custom New Tab.
// Renders purely from the background-maintained browser.storage.local cache
// (no direct network fetches from new-tab opens). Built strictly with DOM +
// SVG methods (no innerHTML, no inline styles, no remote scripts) to satisfy
// Firefox MV2 / AMO extension security rules.
// ============================================================================
(function () {
  'use strict';

  const GH_CACHE_KEY = 'githubContrib';
  const PREFS_KEY = 'mehTabsGithubUiPrefs';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const WEEKDAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const api = window.browser || window.chrome;
  const GC = window.GithubCommon;

  const state = Object.assign({
    view: 'overview',         // 'overview' | 'charts' | 'repos'
    stripMode: 'heatmap',     // 'heatmap' | 'weekly' | 'yearly'
    scaleMode: 'self',        // 'self' | 'group'
    sortBy: 'lastYear',       // 'lastYear' | 'd7' | 'd30' | 'streak' | 'recentPush' | 'user'
    sortDir: 'desc',          // 'desc' | 'asc'
    expandedUser: null,
    drawerRepoFilter: 'recent', // 'recent' | 'stars' | 'original'
    chartsSelectedUser: null,
    chartsWeeks: 26,          // 26 | 52
    chartsScale: 'log',       // 'log' | 'linear'
    reposMode: 'balanced',    // 'balanced' | 'all' | 'stars'
    reposFilterUser: null,
    reposOriginalOnly: false,
  }, loadPrefs());

  let watchList = [];
  let currentCache = null;
  let refreshingAll = false;
  let refreshingUser = null;

  function loadPrefs() {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function savePrefs() {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({
        view: state.view,
        stripMode: state.stripMode,
        scaleMode: state.scaleMode,
        sortBy: state.sortBy,
        sortDir: state.sortDir,
        drawerRepoFilter: state.drawerRepoFilter,
        chartsWeeks: state.chartsWeeks,
        chartsScale: state.chartsScale,
        reposMode: state.reposMode,
        reposOriginalOnly: state.reposOriginalOnly,
      }));
    } catch (e) { /* ignore quota */ }
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs, className) {
    const node = document.createElementNS(SVG_NS, tag);
    if (className) node.setAttribute('class', className);
    if (attrs) {
      for (const key of Object.keys(attrs)) {
        node.setAttribute(key, String(attrs[key]));
      }
    }
    return node;
  }

  function isSafeGithubUrl(raw) {
    if (!raw || typeof raw !== 'string') return false;
    try {
      const u = new URL(raw);
      return u.protocol === 'https:' && (u.hostname === 'github.com' || u.hostname.endsWith('.github.com'));
    } catch (e) {
      return false;
    }
  }

  function isSafeAvatarUrl(raw) {
    if (!raw || typeof raw !== 'string') return false;
    try {
      const u = new URL(raw);
      return u.protocol === 'https:' && u.hostname === 'avatars.githubusercontent.com';
    } catch (e) {
      return false;
    }
  }

  function seriesClass(idx) {
    return 'gh-series-' + (((idx || 0) % 12 + 12) % 12);
  }

  function githubTimeAgo(ts) {
    if (!ts) return '';
    const mins = Math.round((Date.now() - ts) / 60000);
    if (mins < 1) return 'just now';
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.round(hrs / 24)}d ago`;
  }

  function fmtClockHM(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  }

  async function readGithubCache() {
    try {
      if (!api || !api.storage || !api.storage.local) return null;
      const result = await api.storage.local.get(GH_CACHE_KEY);
      return result[GH_CACHE_KEY] || null;
    } catch (e) {
      return null;
    }
  }

  function requestGithubRefresh(force = false, username = null) {
    return new Promise(resolve => {
      try {
        if (!api || !api.runtime || !api.runtime.sendMessage) {
          resolve(null);
          return;
        }
        api.runtime.sendMessage({ action: 'refreshGithub', force, username }, resp => resolve(resp));
      } catch (e) {
        resolve(null);
      }
    });
  }

  async function loadWatchList() {
    if (window.mehTabsConfig) {
      try {
        const cfg = await window.mehTabsConfig.ensureRemoteConfig();
        watchList = Array.isArray(cfg.githubWatch) ? cfg.githubWatch : [];
      } catch (e) {
        watchList = [];
      }
    }
    return watchList;
  }

  async function saveWatchList(nextList) {
    watchList = nextList;
    if (window.mehTabsConfig) {
      const cfg = window.mehTabsConfig.getRemoteConfig();
      cfg.githubWatch = nextList;
      try {
        await window.mehTabsConfig.saveRemoteConfig();
      } catch (e) {
        console.error('Failed to save github watch list:', e);
      }
    }
  }

  async function addGithubUser(raw) {
    const name = GC.normalizeGithubUsername(raw);
    if (!name) return;
    if (watchList.some(n => n.toLowerCase() === name.toLowerCase())) return;
    await saveWatchList([...watchList, name]);
    render();
    refreshingUser = name;
    render();
    const resp = await requestGithubRefresh(false, name);
    refreshingUser = null;
    if (resp && resp.data) currentCache = resp.data;
    else currentCache = await readGithubCache();
    render();
  }

  async function removeGithubUser(name) {
    if (state.expandedUser === name) state.expandedUser = null;
    if (state.chartsSelectedUser === name) state.chartsSelectedUser = null;
    if (state.reposFilterUser === name) state.reposFilterUser = null;
    await saveWatchList(watchList.filter(n => n !== name));
    render();
  }

  // Build normalized per-user view models from watchList + cache.
  function buildModels() {
    const usersMap = (currentCache && currentCache.users) ? currentCache.users : {};
    const nowMs = Date.now();
    const currentYear = new Date().getFullYear();

    // Assign stable series colors based on watchList order (so sorting never shuffles colors).
    const models = watchList.map((name, watchIdx) => {
      const info = usersMap[name] || null;
      const metrics = info ? GC.computeUserMetrics(info) : null;
      const repos = (info && Array.isArray(info.repos)) ? info.repos : [];
      const events = (info && Array.isArray(info.events)) ? info.events : [];
      const profile = (info && info.profile) ? info.profile : null;
      const repoStats = (info && info.repoStats) ? info.repoStats : null;
      const latestRepo = repos.length > 0 ? repos[0] : null;
      const latestEvent = events.length > 0 ? events[0] : null;
      const latestPushTs = latestRepo && latestRepo.pushedAt ? Date.parse(latestRepo.pushedAt) : 0;
      const latestEventTs = latestEvent && latestEvent.at ? Date.parse(latestEvent.at) : 0;
      const latestPublicTs = Math.max(latestPushTs || 0, latestEventTs || 0);

      // Detect active private/org work: strong recent contributions without a public push in >30d.
      const recentContrib = metrics ? metrics.d30 : 0;
      const publicQuietDays = latestPublicTs > 0 ? (nowMs - latestPublicTs) / 86400000 : Infinity;
      const mostlyPrivate = recentContrib >= 20 && publicQuietDays > 30;

      return {
        name,
        watchIdx,
        seriesCls: seriesClass(watchIdx),
        info,
        metrics,
        profile,
        repoStats,
        repos,
        events,
        latestRepo,
        latestEvent,
        latestPushTs: latestPushTs || 0,
        mostlyPrivate,
        hasRich: !!(info && info.schemaVersion === GC.GH_SCHEMA_VERSION && info.dailyCounts && info.dailyCounts.length > 0),
        avatarUrl: profile && isSafeAvatarUrl(profile.avatarUrl) ? profile.avatarUrl : null,
      };
    });

    // Shared group thresholds across all users' daily counts (for Group scale mode).
    const allCounts = [];
    for (const m of models) {
      if (m.info && Array.isArray(m.info.dailyCounts)) {
        for (const c of m.info.dailyCounts) {
          if (c > 0) allCounts.push(c);
        }
      }
    }
    const groupThresholds = GC.computeScaleThresholds(allCounts);

    // Group maxima for inline magnitude bars & aligned charts.
    const maxD7 = Math.max(1, ...models.map(m => (m.metrics ? m.metrics.d7 : 0)));
    const maxD30 = Math.max(1, ...models.map(m => (m.metrics ? m.metrics.d30 : 0)));
    const maxYear = Math.max(1, ...models.map(m => (m.metrics ? m.metrics.lastYear : 0)));
    const maxWeekly = Math.max(
      1,
      ...models.flatMap(m => (m.metrics ? m.metrics.weeklyBuckets.map(w => w.count) : [0]))
    );

    // Aligned 10-year window for comparative yearly charts & inline yearly strips.
    const alignedYears = [];
    for (let y = currentYear - 9; y <= currentYear; y++) alignedYears.push(String(y));
    const maxSingleYear = Math.max(
      1,
      ...models.flatMap(m => alignedYears.map(y => Number(m.info && m.info.yearlyTotals && m.info.yearlyTotals[y]) || 0))
    );

    const totals = {
      people: models.length,
      activeWeek: models.filter(m => m.metrics && m.metrics.d7 > 0).length,
      d7: models.reduce((s, m) => s + (m.metrics ? m.metrics.d7 : 0), 0),
      d30: models.reduce((s, m) => s + (m.metrics ? m.metrics.d30 : 0), 0),
      lastYear: models.reduce((s, m) => s + (m.metrics ? m.metrics.lastYear : 0), 0),
    };

    return {
      models,
      groupThresholds,
      maxD7,
      maxD30,
      maxYear,
      maxWeekly,
      alignedYears,
      maxSingleYear,
      totals,
    };
  }

  function sortModels(models) {
    const dir = state.sortDir === 'asc' ? 1 : -1;
    return models.slice().sort((a, b) => {
      let diff = 0;
      if (state.sortBy === 'user') {
        diff = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
      } else if (state.sortBy === 'd7') {
        diff = (a.metrics ? a.metrics.d7 : -1) - (b.metrics ? b.metrics.d7 : -1);
      } else if (state.sortBy === 'd30') {
        diff = (a.metrics ? a.metrics.d30 : -1) - (b.metrics ? b.metrics.d30 : -1);
      } else if (state.sortBy === 'streak') {
        diff = (a.metrics ? a.metrics.currentStreak : -1) - (b.metrics ? b.metrics.currentStreak : -1);
      } else if (state.sortBy === 'recentPush') {
        diff = (a.latestPushTs || 0) - (b.latestPushTs || 0);
      } else {
        diff = (a.metrics ? a.metrics.lastYear : -1) - (b.metrics ? b.metrics.lastYear : -1);
      }
      if (diff !== 0) return diff * dir;
      const ay = a.metrics ? a.metrics.lastYear : -1;
      const by = b.metrics ? b.metrics.lastYear : -1;
      if (ay !== by) return by - ay;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  }

  function makeAvatar(model, sizeClass) {
    const cls = sizeClass || 'gh-avatar-sm';
    if (model.avatarUrl) {
      const img = el('img', `gh-avatar ${cls}`);
      img.src = model.avatarUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.addEventListener('error', () => {
        const fallback = el('span', `gh-avatar-fallback ${cls} ${model.seriesCls}`, model.name.slice(0, 2).toUpperCase());
        if (img.parentNode) img.parentNode.replaceChild(fallback, img);
      }, { once: true });
      return img;
    }
    const initials = model.name.slice(0, 2).toUpperCase();
    return el('span', `gh-avatar-fallback ${cls} ${model.seriesCls}`, initials);
  }

  function makeLangDot(lang) {
    return el('span', `gh-lang-dot ${GC.langClass(lang)}`);
  }

  function makeMagnitudeCell(displayText, ratio, exactTitle, extraClass) {
    const cell = el('div', `gh-num-cell gh-num ${extraClass || ''}`);
    cell.title = exactTitle;
    const clamped = Math.max(0, Math.min(1, ratio || 0));
    if (clamped > 0) {
      const barW = Math.max(2, clamped * 100);
      const svg = svgEl('svg', {
        viewBox: '0 0 100 10',
        preserveAspectRatio: 'none',
        'aria-hidden': 'true',
      }, 'gh-mag-svg');
      svg.appendChild(svgEl('rect', {
        x: (100 - barW).toFixed(2),
        y: 0,
        width: barW.toFixed(2),
        height: 10,
        rx: 1.5,
      }, 'gh-mag-fill'));
      cell.appendChild(svg);
    }
    cell.appendChild(el('span', 'gh-mag-val', displayText));
    return cell;
  }

  function setInspector(box, contentFn, defaultMsg) {
    box.textContent = '';
    if (!contentFn) {
      box.appendChild(el('span', 'gh-inspector-muted', defaultMsg));
      return;
    }
    contentFn(box);
  }

  // --------------------------------------------------------------------------
  // Inline Activity Strip SVGs (for each Overview row)
  // --------------------------------------------------------------------------
  function buildInlineHeatmap(model, ctx, inspector, defaultMsg) {
    const counts = model.info.dailyCounts;
    const startObj = GC.parseIsoDateUTC(model.info.startDate);
    const totalWeeks = Math.ceil(counts.length / 7);
    const showWeeks = Math.min(36, totalWeeks);
    const firstWeek = totalWeeks - showWeeks;
    const thresholds = state.scaleMode === 'group' ? ctx.groupThresholds : model.metrics.thresholds;

    const cell = 4.6;
    const gap = 1.1;
    const step = cell + gap;
    const vbW = showWeeks * step - gap;
    const vbH = 7 * step - gap;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW.toFixed(1)} ${vbH.toFixed(1)}`,
      role: 'img',
      'aria-label': `${model.name} last ${showWeeks} weeks activity heatmap`,
    }, 'gh-strip-svg gh-strip-heatmap');

    for (let w = 0; w < showWeeks; w++) {
      const absWeek = firstWeek + w;
      for (let d = 0; d < 7; d++) {
        const idx = absWeek * 7 + d;
        if (idx >= counts.length) continue;
        const c = counts[idx] || 0;
        const lvl = GC.computeLevel(c, thresholds);
        const rect = svgEl('rect', {
          x: (w * step).toFixed(2),
          y: (d * step).toFixed(2),
          width: cell,
          height: cell,
          rx: 0.9,
        }, `gh-cell gh-lvl-${lvl}`);
        const dateIso = startObj ? GC.toIsoDateUTC(GC.addDaysUTC(startObj, idx)) : '';
        const dateLabel = dateIso ? GC.fmtShortDate(dateIso) : `Day ${idx + 1}`;
        const label = `${model.name} \u00b7 ${dateLabel} \u00b7 ${GC.fmtExactCount(c)} ${c === 1 ? 'contribution' : 'contributions'}`;
        rect.appendChild(svgEl('title', null)).textContent = label;
        rect.addEventListener('mouseenter', () => {
          setInspector(inspector, box => {
            box.appendChild(el('span', `gh-swatch ${model.seriesCls}`));
            box.appendChild(el('strong', '', model.name));
            box.appendChild(el('span', '', ` \u00b7 ${dateLabel} \u00b7 `));
            box.appendChild(el('strong', 'gh-num', `${GC.fmtExactCount(c)}`));
            box.appendChild(el('span', '', c === 1 ? ' contribution' : ' contributions'));
          }, defaultMsg);
        });
        svg.appendChild(rect);
      }
    }
    svg.addEventListener('mouseleave', () => setInspector(inspector, null, defaultMsg));
    return svg;
  }

  function buildInlineWeeklyBars(model, ctx, inspector, defaultMsg) {
    const weeks = model.metrics.weeklyBuckets.slice(-52);
    const maxVal = state.scaleMode === 'group'
      ? ctx.maxWeekly
      : Math.max(1, ...weeks.map(w => w.count));

    const vbW = 208;
    const vbH = 32;
    const padBottom = 2;
    const plotH = vbH - padBottom - 2;
    const slot = vbW / Math.max(1, weeks.length);
    const barW = Math.max(1.8, slot - 1.1);

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW} ${vbH}`,
      role: 'img',
      'aria-label': `${model.name} 52-week contribution trend`,
    }, 'gh-strip-svg');

    svg.appendChild(svgEl('line', {
      x1: 0, y1: vbH - padBottom, x2: vbW, y2: vbH - padBottom,
    }, 'gh-axis-baseline'));

    weeks.forEach((wk, i) => {
      const h = wk.count > 0 ? Math.max(1.8, (wk.count / maxVal) * plotH) : 0;
      const x = i * slot;
      const isRecent = i >= weeks.length - 4;
      if (h > 0) {
        svg.appendChild(svgEl('rect', {
          x: x.toFixed(2),
          y: (vbH - padBottom - h).toFixed(2),
          width: barW.toFixed(2),
          height: h.toFixed(2),
          rx: 0.7,
        }, `gh-spark-bar ${model.seriesCls}${isRecent ? ' is-recent' : ''}`));
      }
      // Full-height transparent hit target so hovering even small bars feels effortless.
      const hit = svgEl('rect', {
        x: x.toFixed(2),
        y: 0,
        width: slot.toFixed(2),
        height: vbH,
      }, 'gh-hit-rect');
      const wkLabel = wk.weekStart ? `Wk of ${GC.fmtMonthDay(wk.weekStart)}` : `Week ${i + 1}`;
      hit.appendChild(svgEl('title')).textContent = `${model.name} \u00b7 ${wkLabel} \u00b7 ${GC.fmtExactCount(wk.count)}`;
      hit.addEventListener('mouseenter', () => {
        setInspector(inspector, box => {
          box.appendChild(el('span', `gh-swatch ${model.seriesCls}`));
          box.appendChild(el('strong', '', model.name));
          box.appendChild(el('span', '', ` \u00b7 ${wkLabel} \u00b7 `));
          box.appendChild(el('strong', 'gh-num', GC.fmtExactCount(wk.count)));
          box.appendChild(el('span', '', ' contributions'));
        }, defaultMsg);
      });
      svg.appendChild(hit);
    });

    svg.addEventListener('mouseleave', () => setInspector(inspector, null, defaultMsg));
    return svg;
  }

  function buildInlineYearlyBars(model, ctx, inspector, defaultMsg) {
    const years = ctx.alignedYears;
    const totals = (model.info && model.info.yearlyTotals) ? model.info.yearlyTotals : {};
    const vals = years.map(y => Number(totals[y]) || 0);
    const maxVal = state.scaleMode === 'group'
      ? ctx.maxSingleYear
      : Math.max(1, ...vals);

    const vbW = 208;
    const vbH = 32;
    const padBottom = 2;
    const plotH = vbH - padBottom - 2;
    const slot = vbW / years.length;
    const barW = slot - 4;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW} ${vbH}`,
      role: 'img',
      'aria-label': `${model.name} 10-year contribution history`,
    }, 'gh-strip-svg');

    svg.appendChild(svgEl('line', {
      x1: 0, y1: vbH - padBottom, x2: vbW, y2: vbH - padBottom,
    }, 'gh-axis-baseline'));

    years.forEach((yr, i) => {
      const v = vals[i];
      const h = v > 0 ? Math.max(2, (v / maxVal) * plotH) : 0;
      const x = i * slot + 2;
      const isCurYear = i === years.length - 1;
      if (h > 0) {
        svg.appendChild(svgEl('rect', {
          x: x.toFixed(2),
          y: (vbH - padBottom - h).toFixed(2),
          width: barW.toFixed(2),
          height: h.toFixed(2),
          rx: 1.5,
        }, `gh-spark-bar ${model.seriesCls}${isCurYear ? ' is-recent' : ''}`));
      } else {
        svg.appendChild(svgEl('rect', {
          x: x.toFixed(2),
          y: (vbH - padBottom - 1).toFixed(2),
          width: barW.toFixed(2),
          height: 1,
        }, 'gh-spark-zero'));
      }
      const hit = svgEl('rect', {
        x: (i * slot).toFixed(2),
        y: 0,
        width: slot.toFixed(2),
        height: vbH,
      }, 'gh-hit-rect');
      const suf = isCurYear ? ' (YTD)' : '';
      hit.appendChild(svgEl('title')).textContent = `${model.name} \u00b7 ${yr}${suf}: ${GC.fmtExactCount(v)}`;
      hit.addEventListener('mouseenter', () => {
        setInspector(inspector, box => {
          box.appendChild(el('span', `gh-swatch ${model.seriesCls}`));
          box.appendChild(el('strong', '', model.name));
          box.appendChild(el('span', '', ` \u00b7 ${yr}${suf}: `));
          box.appendChild(el('strong', 'gh-num', GC.fmtExactCount(v)));
          box.appendChild(el('span', '', ` (all-time: ${GC.fmtExactCount(model.metrics.allTime)})`));
        }, defaultMsg);
      });
      svg.appendChild(hit);
    });

    svg.addEventListener('mouseleave', () => setInspector(inspector, null, defaultMsg));
    return svg;
  }

  // --------------------------------------------------------------------------
  // Expandable Per-Person Detail Drawer
  // --------------------------------------------------------------------------
  function buildFullHeatmap(model, ctx, readoutEl) {
    const counts = model.info.dailyCounts;
    const startObj = GC.parseIsoDateUTC(model.info.startDate);
    const totalWeeks = Math.ceil(counts.length / 7);
    const thresholds = state.scaleMode === 'group' ? ctx.groupThresholds : model.metrics.thresholds;

    const leftPad = 26;
    const topPad = 14;
    const cell = 11;
    const gap = 2.5;
    const step = cell + gap;
    const vbW = leftPad + totalWeeks * step + 2;
    const vbH = topPad + 7 * step + 2;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW.toFixed(1)} ${vbH.toFixed(1)}`,
      role: 'img',
      'aria-label': `${model.name} full 52-week contribution calendar`,
    }, 'gh-full-heatmap-svg');

    // Weekday labels (Mon, Wed, Fri)
    [1, 3, 5].forEach(d => {
      const txt = svgEl('text', {
        x: 0,
        y: (topPad + d * step + cell - 2).toFixed(1),
      }, 'gh-svg-label');
      txt.textContent = WEEKDAY_SHORT[d];
      svg.appendChild(txt);
    });

    // Month labels at the first week containing a new month
    let lastMonth = -1;
    for (let w = 0; w < totalWeeks; w++) {
      if (!startObj) break;
      const dObj = GC.addDaysUTC(startObj, w * 7);
      const mon = dObj.getUTCMonth();
      if (mon !== lastMonth) {
        lastMonth = mon;
        if (w < totalWeeks - 1) {
          const txt = svgEl('text', {
            x: (leftPad + w * step).toFixed(1),
            y: 10,
          }, 'gh-svg-label');
          txt.textContent = MONTH_SHORT[mon];
          svg.appendChild(txt);
        }
      }
    }

    const defaultReadout = `${GC.fmtExactCount(model.metrics.lastYear)} contributions in the last year \u00b7 hover any day`;
    readoutEl.textContent = defaultReadout;

    for (let i = 0; i < counts.length; i++) {
      const w = Math.floor(i / 7);
      const d = i % 7;
      const c = counts[i] || 0;
      const lvl = GC.computeLevel(c, thresholds);
      const rect = svgEl('rect', {
        x: (leftPad + w * step).toFixed(1),
        y: (topPad + d * step).toFixed(1),
        width: cell,
        height: cell,
        rx: 2,
      }, `gh-cell gh-lvl-${lvl}`);
      const dateIso = startObj ? GC.toIsoDateUTC(GC.addDaysUTC(startObj, i)) : '';
      const dateStr = dateIso ? GC.fmtShortDate(dateIso) : `Day ${i + 1}`;
      const desc = `${dateStr} \u2014 ${GC.fmtExactCount(c)} ${c === 1 ? 'contribution' : 'contributions'}`;
      rect.appendChild(svgEl('title')).textContent = desc;
      rect.addEventListener('mouseenter', () => { readoutEl.textContent = desc; });
      svg.appendChild(rect);
    }

    svg.addEventListener('mouseleave', () => { readoutEl.textContent = defaultReadout; });
    return svg;
  }

  function buildDrawerYearlyChart(model, readoutEl) {
    const totals = (model.info && model.info.yearlyTotals) ? model.info.yearlyTotals : {};
    const years = Object.keys(totals).filter(k => /^\d{4}$/.test(k)).sort();
    const currentYearStr = String(new Date().getFullYear());
    if (!years.length) {
      return el('div', 'gh-empty-note', 'No multi-year history yet.');
    }

    const vals = years.map(y => Number(totals[y]) || 0);
    const maxVal = Math.max(1, ...vals);
    const vbW = 420;
    const vbH = 112;
    const padTop = 16;
    const padBottom = 18;
    const plotH = vbH - padTop - padBottom;
    const slot = vbW / years.length;
    const barW = Math.max(6, Math.min(26, slot - 4));

    const defaultMsg = `${years[0]}\u2013${years[years.length - 1]} \u00b7 ${GC.fmtExactCount(model.metrics.allTime)} total`;
    readoutEl.textContent = defaultMsg;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW} ${vbH}`,
      role: 'img',
      'aria-label': `${model.name} yearly contributions`,
    }, 'gh-drawer-chart-svg');

    // Subtle mid + top reference lines
    [0.5, 1].forEach(frac => {
      const y = padTop + plotH * (1 - frac);
      svg.appendChild(svgEl('line', { x1: 0, y1: y.toFixed(1), x2: vbW, y2: y.toFixed(1) }, 'gh-grid-line'));
    });
    svg.appendChild(svgEl('line', { x1: 0, y1: vbH - padBottom, x2: vbW, y2: vbH - padBottom }, 'gh-axis-baseline'));

    const peakVal = Math.max(...vals);
    const labelEvery = years.length > 12 ? 2 : 1;

    years.forEach((yr, i) => {
      const v = vals[i];
      const h = v > 0 ? Math.max(2, (v / maxVal) * plotH) : 0;
      const cx = i * slot + slot / 2;
      const x = cx - barW / 2;
      const y = vbH - padBottom - h;
      const isCur = yr === currentYearStr;

      if (h > 0) {
        svg.appendChild(svgEl('rect', {
          x: x.toFixed(1),
          y: y.toFixed(1),
          width: barW.toFixed(1),
          height: h.toFixed(1),
          rx: 2,
        }, `gh-year-bar ${model.seriesCls}${isCur ? ' is-current' : ''}`));
      }

      // Print value label on peak bar and current year bar (if distinct)
      if (v > 0 && (v === peakVal || isCur)) {
        const valTxt = svgEl('text', {
          x: cx.toFixed(1),
          y: Math.max(10, y - 3).toFixed(1),
          'text-anchor': 'middle',
        }, 'gh-svg-val-label');
        valTxt.textContent = GC.fmtCompactCount(v);
        svg.appendChild(valTxt);
      }

      if (i % labelEvery === 0 || i === years.length - 1) {
        const lbl = svgEl('text', {
          x: cx.toFixed(1),
          y: vbH - 4,
          'text-anchor': 'middle',
        }, 'gh-svg-label');
        lbl.textContent = years.length > 9 ? yr.slice(2) : yr;
        svg.appendChild(lbl);
      }

      const hit = svgEl('rect', {
        x: (i * slot).toFixed(1),
        y: 0,
        width: slot.toFixed(1),
        height: vbH,
      }, 'gh-hit-rect');
      const desc = `${yr}${isCur ? ' (YTD)' : ''}: ${GC.fmtExactCount(v)} contributions`;
      hit.appendChild(svgEl('title')).textContent = desc;
      hit.addEventListener('mouseenter', () => { readoutEl.textContent = desc; });
      svg.appendChild(hit);
    });

    svg.addEventListener('mouseleave', () => { readoutEl.textContent = defaultMsg; });
    return svg;
  }

  function buildDrawerWeekdayChart(model, readoutEl) {
    const avgs = model.metrics.weekdayAvgs;
    const totals = model.metrics.weekdayTotals;
    const maxAvg = Math.max(0.01, ...avgs);
    const totalSum = Math.max(1, totals.reduce((a, b) => a + b, 0));

    // Find busiest weekday
    let bestDow = 0;
    for (let d = 1; d < 7; d++) {
      if (avgs[d] > avgs[bestDow]) bestDow = d;
    }
    const weekendShare = Math.round(((totals[0] + totals[6]) / totalSum) * 100);
    const defaultMsg = totals[bestDow] > 0
      ? `Peak: ${WEEKDAY_SHORT[bestDow]} (${avgs[bestDow].toFixed(1)}/day) \u00b7 ${weekendShare}% weekend`
      : 'No activity recorded';
    readoutEl.textContent = defaultMsg;

    const vbW = 240;
    const vbH = 74;
    const padTop = 10;
    const padBottom = 16;
    const plotH = vbH - padTop - padBottom;
    const slot = vbW / 7;
    const barW = slot - 10;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW} ${vbH}`,
      role: 'img',
      'aria-label': `${model.name} day of week coding rhythm`,
    }, 'gh-drawer-weekday-svg');

    svg.appendChild(svgEl('line', { x1: 0, y1: vbH - padBottom, x2: vbW, y2: vbH - padBottom }, 'gh-axis-baseline'));

    avgs.forEach((avg, d) => {
      const h = avg > 0 ? Math.max(2, (avg / maxAvg) * plotH) : 0;
      const cx = d * slot + slot / 2;
      const x = cx - barW / 2;
      const isWeekend = d === 0 || d === 6;
      if (h > 0) {
        svg.appendChild(svgEl('rect', {
          x: x.toFixed(1),
          y: (vbH - padBottom - h).toFixed(1),
          width: barW.toFixed(1),
          height: h.toFixed(1),
          rx: 2,
        }, `gh-dow-bar ${model.seriesCls}${isWeekend ? ' is-weekend' : ''}`));
      }
      const lbl = svgEl('text', {
        x: cx.toFixed(1),
        y: vbH - 3,
        'text-anchor': 'middle',
      }, 'gh-svg-label');
      lbl.textContent = WEEKDAY_SHORT[d];
      svg.appendChild(lbl);

      const hit = svgEl('rect', { x: (d * slot).toFixed(1), y: 0, width: slot.toFixed(1), height: vbH }, 'gh-hit-rect');
      const pct = Math.round((totals[d] / totalSum) * 100);
      const desc = `${WEEKDAY_SHORT[d]}: avg ${avg.toFixed(1)}/day \u00b7 ${GC.fmtExactCount(totals[d])} total (${pct}%)`;
      hit.appendChild(svgEl('title')).textContent = desc;
      hit.addEventListener('mouseenter', () => { readoutEl.textContent = desc; });
      svg.appendChild(hit);
    });

    svg.addEventListener('mouseleave', () => { readoutEl.textContent = defaultMsg; });
    return svg;
  }

  function buildLanguageBar(languages) {
    const wrap = el('div', 'gh-lang-wrap');
    if (!languages || !languages.length) {
      wrap.appendChild(el('div', 'gh-empty-note', 'No public repo languages yet.'));
      return wrap;
    }
    const total = Math.max(1, languages.reduce((s, l) => s + l.count, 0));
    const svg = svgEl('svg', {
      viewBox: '0 0 1000 10',
      preserveAspectRatio: 'none',
      role: 'img',
      'aria-label': 'Language distribution',
    }, 'gh-lang-bar-svg');
    let curX = 0;
    languages.forEach((l, i) => {
      const w = i === languages.length - 1 ? Math.max(0, 1000 - curX) : (l.count / total) * 1000;
      const rect = svgEl('rect', {
        x: curX.toFixed(1),
        y: 0,
        width: Math.max(2, w - 3).toFixed(1),
        height: 10,
        rx: 1.5,
      }, `gh-lang-seg ${GC.langClass(l.name)}`);
      rect.appendChild(svgEl('title')).textContent = `${l.name}: ${l.count} (${Math.round((l.count / total) * 100)}%)`;
      svg.appendChild(rect);
      curX += w;
    });
    wrap.appendChild(svg);

    const chips = el('div', 'gh-lang-chips');
    languages.slice(0, 6).forEach(l => {
      const chip = el('span', 'gh-lang-chip gh-num');
      chip.appendChild(makeLangDot(l.name));
      chip.appendChild(el('span', '', l.name));
      chip.appendChild(el('span', 'gh-muted', String(l.count)));
      chips.appendChild(chip);
    });
    wrap.appendChild(chips);
    return wrap;
  }

  function buildPersonDrawer(model, ctx) {
    const drawer = el('div', 'gh-drawer');

    // Top profile bar
    const head = el('div', 'gh-drawer-head');
    const headLeft = el('div', 'gh-drawer-identity');
    headLeft.appendChild(makeAvatar(model, 'gh-avatar-md'));
    const idText = el('div', 'gh-drawer-idtext');
    const titleLine = el('div', 'gh-drawer-titleline');
    const profLink = el('a', 'gh-drawer-name', (model.profile && model.profile.name) || model.name);
    profLink.href = `https://github.com/${encodeURIComponent(model.name)}`;
    titleLine.appendChild(profLink);
    if (model.profile && model.profile.name && model.profile.name.toLowerCase() !== model.name.toLowerCase()) {
      titleLine.appendChild(el('span', 'gh-drawer-handle', `@${model.name}`));
    }
    const metaBits = [];
    if (model.profile && model.profile.company) metaBits.push(model.profile.company.replace(/^@/, ''));
    if (model.profile && model.profile.location) metaBits.push(model.profile.location);
    if (model.profile && model.profile.createdAt) metaBits.push(`since ${model.profile.createdAt.slice(0, 4)}`);
    if (model.profile && typeof model.profile.followers === 'number') {
      metaBits.push(`${GC.fmtCompactCount(model.profile.followers)} followers`);
    }
    if (model.repoStats) {
      const repoCount = (model.profile && model.profile.publicRepos) || model.repoStats.ownedCount;
      metaBits.push(`${repoCount} repos`);
      if (model.repoStats.totalStars > 0) metaBits.push(`\u2605 ${GC.fmtCompactCount(model.repoStats.totalStars)}`);
    }
    if (metaBits.length) {
      titleLine.appendChild(el('span', 'gh-drawer-meta gh-num', metaBits.join(' \u00b7 ')));
    }
    idText.appendChild(titleLine);
    if (model.profile && model.profile.bio) {
      idText.appendChild(el('div', 'gh-drawer-bio', model.profile.bio));
    }
    headLeft.appendChild(idText);
    head.appendChild(headLeft);

    const headRight = el('div', 'gh-drawer-actions');
    const refOneBtn = el(
      'button',
      'btn btn-sm btn-outline-secondary',
      refreshingUser === model.name ? 'Refreshing\u2026' : 'Refresh'
    );
    refOneBtn.type = 'button';
    refOneBtn.disabled = refreshingAll || refreshingUser === model.name;
    refOneBtn.addEventListener('click', async () => {
      refreshingUser = model.name;
      render();
      const resp = await requestGithubRefresh(true, model.name);
      refreshingUser = null;
      if (resp && resp.data) currentCache = resp.data;
      else currentCache = await readGithubCache();
      render();
    });
    headRight.appendChild(refOneBtn);

    const closeBtn = el('button', 'btn btn-sm btn-outline-secondary', 'Close');
    closeBtn.type = 'button';
    closeBtn.addEventListener('click', () => {
      state.expandedUser = null;
      render();
    });
    headRight.appendChild(closeBtn);
    head.appendChild(headRight);
    drawer.appendChild(head);

    if (model.info && (model.info.contribError || model.info.apiError)) {
      const errs = [];
      if (model.info.contribError) errs.push(`Contributions: ${model.info.contribError}`);
      if (model.info.apiError) errs.push(`GitHub API: ${model.info.apiError}`);
      drawer.appendChild(el('div', 'gh-drawer-warn', errs.join(' \u00b7 ')));
    }

    // KPI strip
    if (model.metrics) {
      const m = model.metrics;
      const kpis = el('div', 'gh-kpi-strip');
      const addKpi = (label, value, sub) => {
        const box = el('div', 'gh-kpi-box');
        box.appendChild(el('div', 'gh-kpi-label', label));
        const valRow = el('div', 'gh-kpi-val gh-num', value);
        if (sub) valRow.appendChild(el('span', 'gh-kpi-sub', sub));
        box.appendChild(valRow);
        kpis.appendChild(box);
      };
      addKpi('Today', GC.fmtExactCount(m.today));
      addKpi('7d', GC.fmtExactCount(m.d7), m.prevD7 > 0 ? `prev ${m.prevD7}` : null);
      addKpi('30d', GC.fmtExactCount(m.d30), m.prevD30 > 0 ? `prev ${m.prevD30}` : null);
      addKpi('Last Year', GC.fmtExactCount(m.lastYear));
      const yrCount = Object.keys((model.info && model.info.yearlyTotals) || {}).length;
      addKpi('All-time', GC.fmtExactCount(m.allTime), yrCount > 0 ? `${yrCount}y` : null);
      addKpi('Active Days', `${m.activeDays}`, `${m.activePct}%`);
      addKpi('Streak', m.currentStreak > 0 ? `${m.currentStreak}d` : '\u2014', m.longestStreak > 0 ? `best ${m.longestStreak}d` : null);
      addKpi('Peak Day', m.peakDay > 0 ? GC.fmtExactCount(m.peakDay) : '\u2014', m.peakDate ? GC.fmtMonthDay(m.peakDate) : null);
      drawer.appendChild(kpis);
    }

    // Full 52-week contribution heatmap
    if (model.hasRich) {
      const calSec = el('div', 'gh-drawer-section');
      const calHead = el('div', 'gh-subhead');
      calHead.appendChild(el('span', 'gh-subhead-title', '52-Week Contribution Calendar'));
      const calReadout = el('span', 'gh-subhead-readout gh-num');
      calHead.appendChild(calReadout);
      calSec.appendChild(calHead);
      calSec.appendChild(buildFullHeatmap(model, ctx, calReadout));
      drawer.appendChild(calSec);

      // Side-by-side: Yearly History + Weekday Rhythm & Languages
      const chartsRow = el('div', 'gh-drawer-two-col gh-drawer-charts-row');

      const yrCard = el('div', 'gh-subpanel');
      const yrHead = el('div', 'gh-subhead');
      yrHead.appendChild(el('span', 'gh-subhead-title', 'Yearly History'));
      const yrReadout = el('span', 'gh-subhead-readout gh-num');
      yrHead.appendChild(yrReadout);
      yrCard.appendChild(yrHead);
      yrCard.appendChild(buildDrawerYearlyChart(model, yrReadout));
      chartsRow.appendChild(yrCard);

      const rightCard = el('div', 'gh-subpanel');
      const dowHead = el('div', 'gh-subhead');
      dowHead.appendChild(el('span', 'gh-subhead-title', 'Weekday Rhythm'));
      const dowReadout = el('span', 'gh-subhead-readout gh-num');
      dowHead.appendChild(dowReadout);
      rightCard.appendChild(dowHead);
      rightCard.appendChild(buildDrawerWeekdayChart(model, dowReadout));

      const langHead = el('div', 'gh-subhead gh-lang-subhead');
      langHead.appendChild(el('span', 'gh-subhead-title', 'Languages'));
      if (model.repoStats) {
        langHead.appendChild(el(
          'span',
          'gh-subhead-readout gh-num',
          `${model.repoStats.originalCount} original / ${model.repoStats.ownedCount} owned`
        ));
      }
      rightCard.appendChild(langHead);
      rightCard.appendChild(buildLanguageBar(model.repoStats && model.repoStats.languages));
      chartsRow.appendChild(rightCard);

      drawer.appendChild(chartsRow);
    }

    // Side-by-side: Repos + Recent Public Activity
    const listsRow = el('div', 'gh-drawer-two-col');

    // Repos panel
    const repoPanel = el('div', 'gh-subpanel');
    const repoHead = el('div', 'gh-subhead');
    repoHead.appendChild(el('span', 'gh-subhead-title', 'Repositories'));
    const filterGrp = el('div', 'btn-group btn-group-sm gh-mini-toggle');
    [
      ['recent', 'Recent'],
      ['stars', 'Top \u2605'],
      ['original', 'Original'],
    ].forEach(([key, label]) => {
      const btn = el('button', `btn btn-outline-secondary gh-mini-btn${state.drawerRepoFilter === key ? ' is-active' : ''}`, label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.drawerRepoFilter = key;
        savePrefs();
        render();
      });
      filterGrp.appendChild(btn);
    });
    repoHead.appendChild(filterGrp);
    repoPanel.appendChild(repoHead);

    let filteredRepos = model.repos.slice();
    if (state.drawerRepoFilter === 'original') {
      filteredRepos = filteredRepos.filter(r => !r.fork);
    } else if (state.drawerRepoFilter === 'stars') {
      filteredRepos = filteredRepos.filter(r => !r.fork)
        .sort((a, b) => (b.stars - a.stars) || String(b.pushedAt || '').localeCompare(String(a.pushedAt || '')));
    }
    const shownRepos = filteredRepos.slice(0, 8);
    if (!shownRepos.length) {
      repoPanel.appendChild(el('div', 'gh-empty-note', 'No matching public repositories.'));
    } else {
      const repoList = el('div', 'gh-detail-list');
      shownRepos.forEach(r => {
        const item = el('div', 'gh-repo-item');
        const top = el('div', 'gh-repo-top');
        const titleWrap = el('div', 'gh-repo-title-wrap');
        const link = el('a', 'gh-repo-name', r.name);
        link.href = isSafeGithubUrl(r.url) ? r.url : `https://github.com/${encodeURIComponent(model.name)}`;
        titleWrap.appendChild(link);
        if (r.fork) titleWrap.appendChild(el('span', 'gh-badge-fork', 'fork'));
        if (r.archived) titleWrap.appendChild(el('span', 'gh-badge-fork', 'archived'));
        top.appendChild(titleWrap);

        const rightMeta = el('span', 'gh-repo-meta gh-num');
        if (r.lang) {
          const langTag = el('span', 'gh-repo-lang');
          langTag.appendChild(makeLangDot(r.lang));
          langTag.appendChild(el('span', '', r.lang));
          rightMeta.appendChild(langTag);
        }
        if (r.stars > 0) {
          rightMeta.appendChild(el('span', 'gh-repo-stars', `\u2605 ${GC.fmtCompactCount(r.stars)}`));
        }
        if (r.pushedAt) {
          const age = el('span', `gh-age ${GC.recencyClass(r.pushedAt)}`, GC.fmtRelTime(r.pushedAt));
          age.title = `Pushed ${r.pushedAt}`;
          rightMeta.appendChild(age);
        }
        top.appendChild(rightMeta);
        item.appendChild(top);
        if (r.desc) {
          item.appendChild(el('div', 'gh-repo-desc', r.desc));
        }
        repoList.appendChild(item);
      });
      repoPanel.appendChild(repoList);
    }
    listsRow.appendChild(repoPanel);

    // Recent Public Activity panel
    const evPanel = el('div', 'gh-subpanel');
    const evHead = el('div', 'gh-subhead');
    evHead.appendChild(el('span', 'gh-subhead-title', 'Recent Public Activity'));
    if (model.mostlyPrivate) {
      evHead.appendChild(el('span', 'gh-badge-private', 'mostly private/org'));
    }
    evPanel.appendChild(evHead);

    if (!model.events.length) {
      const note = (model.metrics && model.metrics.d30 > 0)
        ? `No public events in last 90d (${GC.fmtExactCount(model.metrics.d30)} contributions in last 30d were private/org).`
        : 'No recent public events in the last 90 days.';
      evPanel.appendChild(el('div', 'gh-empty-note', note));
    } else {
      const evList = el('div', 'gh-detail-list');
      model.events.slice(0, 8).forEach(ev => {
        const row = el('div', 'gh-event-item');
        const main = el('div', 'gh-event-main');
        main.appendChild(el('span', `gh-event-verb gh-ev-${ev.type.toLowerCase()}`, ev.verb));
        const repoShort = ev.repo.startsWith(model.name + '/') ? ev.repo.slice(model.name.length + 1) : ev.repo;
        const link = el('a', 'gh-event-repo', repoShort);
        link.href = isSafeGithubUrl(ev.url) ? ev.url : `https://github.com/${ev.repo}`;
        link.title = ev.repo + (ev.detail ? ` \u2014 ${ev.detail}` : '');
        main.appendChild(link);
        if (ev.detail) {
          main.appendChild(el('span', 'gh-event-detail', ev.detail));
        }
        row.appendChild(main);
        const age = el('span', `gh-age gh-num ${GC.recencyClass(ev.at)}`, GC.fmtRelTime(ev.at));
        age.title = ev.at;
        row.appendChild(age);
        evList.appendChild(row);
      });
      evPanel.appendChild(evList);
    }
    listsRow.appendChild(evPanel);

    drawer.appendChild(listsRow);
    return drawer;
  }

  // --------------------------------------------------------------------------
  // View 1: Overview (Compact Leaderboard + Inline Strips + Expandable Drawers)
  // --------------------------------------------------------------------------
  function buildOverviewView(ctx) {
    const wrap = el('div', 'gh-overview');

    if (ctx.models.length === 0) {
      wrap.appendChild(el('p', 'text-muted small mb-2', 'No GitHub users watched yet. Add a username below.'));
      return wrap;
    }

    // Slim sub-toolbar
    const toolbar = el('div', 'gh-subbar');
    const leftControls = el('div', 'gh-subbar-left');

    const stripGrp = el('div', 'btn-group btn-group-sm');
    [
      ['heatmap', '36w Map'],
      ['weekly', '52w Bars'],
      ['yearly', '10y Trend'],
    ].forEach(([mode, label]) => {
      const btn = el('button', `btn btn-outline-secondary gh-mini-btn${state.stripMode === mode ? ' is-active' : ''}`, label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', state.stripMode === mode ? 'true' : 'false');
      btn.addEventListener('click', () => {
        state.stripMode = mode;
        savePrefs();
        render();
      });
      stripGrp.appendChild(btn);
    });
    leftControls.appendChild(stripGrp);

    const scaleGrp = el('div', 'btn-group btn-group-sm');
    [
      ['self', 'Self scale'],
      ['group', 'Group scale'],
    ].forEach(([mode, label]) => {
      const btn = el('button', `btn btn-outline-secondary gh-mini-btn${state.scaleMode === mode ? ' is-active' : ''}`, label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', state.scaleMode === mode ? 'true' : 'false');
      btn.addEventListener('click', () => {
        state.scaleMode = mode;
        savePrefs();
        render();
      });
      scaleGrp.appendChild(btn);
    });
    leftControls.appendChild(scaleGrp);
    toolbar.appendChild(leftControls);

    // Right legend
    const rightLegend = el('div', 'gh-subbar-right');
    if (state.stripMode === 'heatmap') {
      rightLegend.appendChild(el('span', 'gh-muted-sm', 'Less'));
      for (let l = 0; l <= 4; l++) {
        rightLegend.appendChild(el('span', `gh-legend-sq gh-lvl-${l}`));
      }
      rightLegend.appendChild(el('span', 'gh-muted-sm', 'More'));
    } else if (state.stripMode === 'yearly') {
      const yrs = ctx.alignedYears;
      rightLegend.appendChild(el('span', 'gh-muted-sm gh-num', `${yrs[0]}\u2013${yrs[yrs.length - 1]} aligned`));
    } else {
      rightLegend.appendChild(el('span', 'gh-muted-sm', 'Weekly totals (last 4w accented)'));
    }
    toolbar.appendChild(rightLegend);
    wrap.appendChild(toolbar);

    const defaultMsg = 'Hover any strip cell for exact counts \u00b7 click any row to expand full heatmap, yearly history, repos, and activity';
    const inspector = el('div', 'gh-inspector');
    setInspector(inspector, null, defaultMsg);

    const table = el('div', 'gh-table');

    // Sortable column header row
    const headRow = el('div', 'gh-table-head');
    const makeSortCol = (key, label, alignClass) => {
      const btn = el('button', `gh-sort-btn ${alignClass || ''}${state.sortBy === key ? ' is-sorted' : ''}`);
      btn.type = 'button';
      btn.appendChild(el('span', '', label));
      if (state.sortBy === key) {
        btn.appendChild(el('span', 'gh-sort-arrow', state.sortDir === 'desc' ? ' \u25be' : ' \u25b4'));
      }
      btn.addEventListener('click', () => {
        if (state.sortBy === key) {
          state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          state.sortBy = key;
          state.sortDir = key === 'user' ? 'asc' : 'desc';
        }
        savePrefs();
        render();
      });
      return btn;
    };

    headRow.appendChild(makeSortCol('user', 'Person', 'gh-col-person'));
    const stripTitle = state.stripMode === 'heatmap'
      ? 'Last 36 Weeks'
      : (state.stripMode === 'weekly' ? '52-Week Trend' : `${ctx.alignedYears[0]}\u2013${ctx.alignedYears[ctx.alignedYears.length - 1]}`);
    headRow.appendChild(el('div', 'gh-col-strip gh-head-label', stripTitle));
    headRow.appendChild(makeSortCol('d7', '7d', 'gh-col-num'));
    headRow.appendChild(makeSortCol('d30', '30d', 'gh-col-num'));
    headRow.appendChild(makeSortCol('lastYear', '1y', 'gh-col-num'));
    headRow.appendChild(makeSortCol('streak', 'Streak', 'gh-col-streak'));
    headRow.appendChild(makeSortCol('recentPush', 'Latest Public Repo', 'gh-col-repo'));
    headRow.appendChild(el('div', 'gh-col-del'));
    table.appendChild(headRow);

    const sorted = sortModels(ctx.models);
    sorted.forEach(model => {
      const isExpanded = state.expandedUser === model.name;
      const m = model.metrics;
      const row = el('div', `gh-user-row${isExpanded ? ' is-expanded' : ''}`);

      const toggleExpand = () => {
        state.expandedUser = isExpanded ? null : model.name;
        render();
      };

      // Col 1: Person
      const personCell = el('div', 'gh-col-person gh-person-cell');
      personCell.appendChild(el('span', 'gh-chevron gh-mono', isExpanded ? '\u25be' : '\u25b8'));
      const avWrap = el('span', 'gh-av-wrap');
      avWrap.appendChild(makeAvatar(model, 'gh-avatar-sm'));
      const activeDot = el('span', `gh-active-pip ${m && m.d7 > 0 ? 'is-hot' : (m && m.d30 > 0 ? 'is-warm' : 'is-quiet')}`);
      avWrap.appendChild(activeDot);
      personCell.appendChild(avWrap);

      const userLink = el('a', 'gh-user-link', model.name);
      userLink.href = `https://github.com/${encodeURIComponent(model.name)}`;
      userLink.title = (model.profile && model.profile.name)
        ? `${model.profile.name} (@${model.name})`
        : model.name;
      userLink.addEventListener('click', e => e.stopPropagation());
      personCell.appendChild(userLink);
      row.appendChild(personCell);

      // Col 2: Inline activity strip
      const stripCell = el('div', 'gh-col-strip');
      if (!model.info) {
        stripCell.appendChild(el('span', 'gh-muted-sm', 'loading\u2026'));
      } else if (!model.hasRich) {
        stripCell.appendChild(el(
          'span',
          model.info.ok ? 'gh-muted-sm' : 'github-error small',
          model.info.ok ? 'syncing history\u2026' : (model.info.contribError || 'unavailable')
        ));
      } else if (state.stripMode === 'weekly') {
        stripCell.appendChild(buildInlineWeeklyBars(model, ctx, inspector, defaultMsg));
      } else if (state.stripMode === 'yearly') {
        stripCell.appendChild(buildInlineYearlyBars(model, ctx, inspector, defaultMsg));
      } else {
        stripCell.appendChild(buildInlineHeatmap(model, ctx, inspector, defaultMsg));
      }
      row.appendChild(stripCell);

      // Col 3: 7d
      const d7Cell = el('div', 'gh-col-num gh-num gh-d7-cell');
      if (model.hasRich) {
        d7Cell.title = `Last 7d: ${GC.fmtExactCount(m.d7)} (prior 7d: ${GC.fmtExactCount(m.prevD7)})`;
        if (m.d7Trend > 0) d7Cell.appendChild(el('span', 'gh-trend-up', '\u25b2'));
        else if (m.d7Trend < 0) d7Cell.appendChild(el('span', 'gh-trend-dn', '\u25bc'));
        d7Cell.appendChild(el('span', m.d7 === 0 ? 'gh-zero' : '', GC.fmtCompactCount(m.d7)));
      } else {
        d7Cell.appendChild(el('span', 'gh-zero', '\u2014'));
      }
      row.appendChild(d7Cell);

      // Col 4: 30d with magnitude bar
      if (model.hasRich) {
        row.appendChild(makeMagnitudeCell(
          GC.fmtCompactCount(m.d30),
          m.d30 / ctx.maxD30,
          `Last 30d: ${GC.fmtExactCount(m.d30)} (prior 30d: ${GC.fmtExactCount(m.prevD30)})`,
          `gh-col-num${m.d30 === 0 ? ' gh-zero' : ''}`
        ));
      } else {
        row.appendChild(el('div', 'gh-col-num gh-num gh-zero', '\u2014'));
      }

      // Col 5: 1y with magnitude bar
      if (model.info && (model.hasRich || typeof model.info.lastYear === 'number')) {
        const yrVal = m ? m.lastYear : model.info.lastYear;
        row.appendChild(makeMagnitudeCell(
          GC.fmtCompactCount(yrVal),
          yrVal / ctx.maxYear,
          `Last year: ${GC.fmtExactCount(yrVal)}${m ? ` \u00b7 All-time: ${GC.fmtExactCount(m.allTime)}` : ''}`,
          `gh-col-num gh-year-col${yrVal === 0 ? ' gh-zero' : ''}`
        ));
      } else {
        row.appendChild(el('div', 'gh-col-num gh-num gh-zero', '\u2014'));
      }

      // Col 6: Current streak
      const streakCell = el('div', 'gh-col-streak gh-num');
      if (model.hasRich) {
        streakCell.title = `Current streak: ${m.currentStreak}d \u00b7 Longest (1y): ${m.longestStreak}d \u00b7 Active: ${m.activeDays}/${m.totalDays}d (${m.activePct}%)`;
        if (m.currentStreak >= 3) {
          streakCell.appendChild(el('span', 'gh-streak-hot', `${m.currentStreak}d`));
        } else if (m.currentStreak > 0) {
          streakCell.appendChild(el('span', '', `${m.currentStreak}d`));
        } else {
          streakCell.appendChild(el('span', 'gh-zero', '\u2014'));
        }
      } else {
        streakCell.appendChild(el('span', 'gh-zero', '\u2014'));
      }
      row.appendChild(streakCell);

      // Col 7: Latest public repo
      const repoCell = el('div', 'gh-col-repo gh-latest-repo-cell');
      if (model.latestRepo) {
        const r = model.latestRepo;
        if (r.lang) repoCell.appendChild(makeLangDot(r.lang));
        const rLink = el('a', 'gh-latest-repo-link', r.name);
        rLink.href = isSafeGithubUrl(r.url) ? r.url : `https://github.com/${encodeURIComponent(model.name)}`;
        rLink.title = [r.fullName, r.lang, r.stars ? `\u2605${r.stars}` : '', r.desc].filter(Boolean).join(' \u00b7 ');
        rLink.addEventListener('click', e => e.stopPropagation());
        repoCell.appendChild(rLink);
        if (r.pushedAt) {
          const age = el('span', `gh-age gh-num ${GC.recencyClass(r.pushedAt)}`, GC.fmtRelTime(r.pushedAt));
          age.title = `Pushed ${r.pushedAt}`;
          repoCell.appendChild(age);
        }
        if (model.mostlyPrivate) {
          const pv = el('span', 'gh-badge-private', '+private');
          pv.title = `${GC.fmtExactCount(m.d30)} contributions in last 30d with no recent public repo push`;
          repoCell.appendChild(pv);
        }
      } else if (model.mostlyPrivate) {
        repoCell.appendChild(el('span', 'gh-badge-private', 'private / org'));
      } else if (model.info && model.info.apiError) {
        repoCell.appendChild(el('span', 'gh-muted-sm', model.info.apiRateLimited ? 'rate-limited' : 'no repos'));
      } else {
        repoCell.appendChild(el('span', 'gh-zero', '\u2014'));
      }
      row.appendChild(repoCell);

      // Col 8: Remove button
      const delCell = el('div', 'gh-col-del');
      const removeBtn = el('button', 'github-remove-btn', '\u00d7');
      removeBtn.type = 'button';
      removeBtn.title = `Stop watching ${model.name}`;
      removeBtn.addEventListener('click', e => {
        e.stopPropagation();
        removeGithubUser(model.name);
      });
      delCell.appendChild(removeBtn);
      row.appendChild(delCell);

      row.addEventListener('click', toggleExpand);
      table.appendChild(row);

      if (isExpanded) {
        table.appendChild(buildPersonDrawer(model, ctx));
      }
    });

    wrap.appendChild(table);
    wrap.appendChild(inspector);
    return wrap;
  }

  // --------------------------------------------------------------------------
  // View 2: Charts (Multi-Person Comparative Analytics Dashboard)
  // --------------------------------------------------------------------------
  function buildWeeklyVelocityChart(richModels, inspector, defaultMsg) {
    const weeksCount = state.chartsWeeks;
    const useLog = state.chartsScale === 'log';
    const vbW = 460;
    const vbH = 166;
    const padL = 32;
    const padR = 10;
    const padT = 16;
    const padB = 20;
    const plotW = vbW - padL - padR;
    const plotH = vbH - padT - padB;

    const series = richModels.map(m => {
      const buckets = m.metrics.weeklyBuckets.slice(-weeksCount);
      return { model: m, buckets };
    });
    const maxLen = Math.max(1, ...series.map(s => s.buckets.length));
    const activeSeries = state.chartsSelectedUser
      ? series.filter(s => s.model.name === state.chartsSelectedUser)
      : series;
    const rawMax = Math.max(
      4,
      ...activeSeries.flatMap(s => s.buckets.map(b => b.count))
    );
    const scaleTop = useLog ? rawMax * 1.15 : rawMax * 1.08;

    const scaleY = v => {
      const frac = useLog
        ? Math.log1p(Math.max(0, v)) / Math.log1p(scaleTop)
        : Math.max(0, v) / scaleTop;
      return padT + plotH * (1 - frac);
    };

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW} ${vbH}`,
      role: 'img',
      'aria-label': 'Weekly contributions across watched users',
    }, 'gh-chart-svg');

    // Horizontal grid & Y-axis ticks
    const yTicks = useLog
      ? [0, 3, 10, 30, 100, 300, 1000].filter(v => v <= scaleTop)
      : [0, Math.round(rawMax * 0.25), Math.round(rawMax * 0.5), Math.round(rawMax * 0.75), rawMax];

    yTicks.forEach(t => {
      const y = scaleY(t);
      svg.appendChild(svgEl('line', { x1: padL, y1: y.toFixed(1), x2: vbW - padR, y2: y.toFixed(1) }, t === 0 ? 'gh-axis-baseline' : 'gh-grid-line'));
      const txt = svgEl('text', { x: padL - 5, y: (y + 3).toFixed(1), 'text-anchor': 'end' }, 'gh-svg-label');
      txt.textContent = GC.fmtCompactCount(t);
      svg.appendChild(txt);
    });

    // Month labels along X-axis using the longest bucket sequence, avoiding overlaps
    const refBuckets = series.reduce((best, s) => (s.buckets.length > best.length ? s.buckets : best), []);
    let lastMon = -1;
    let lastLabelX = -100;
    refBuckets.forEach((b, i) => {
      if (!b.weekStart) return;
      const d = GC.parseIsoDateUTC(b.weekStart);
      if (!d) return;
      const mon = d.getUTCMonth();
      if (mon !== lastMon) {
        lastMon = mon;
        const x = padL + (maxLen > 1 ? (i / (maxLen - 1)) * plotW : 0);
        if (x - lastLabelX >= 28 && x < vbW - padR - 14) {
          lastLabelX = x;
          const txt = svgEl('text', { x: x.toFixed(1), y: vbH - 4 }, 'gh-svg-label');
          txt.textContent = MONTH_SHORT[mon];
          svg.appendChild(txt);
        }
      }
    });

    // Plot dimmed lines first, selected/active lines on top
    const orderedSeries = series.slice().sort((a, b) => {
      const aSel = state.chartsSelectedUser === a.model.name ? 1 : 0;
      const bSel = state.chartsSelectedUser === b.model.name ? 1 : 0;
      return aSel - bSel;
    });

    orderedSeries.forEach(s => {
      const isDim = state.chartsSelectedUser && state.chartsSelectedUser !== s.model.name;
      const isSel = state.chartsSelectedUser === s.model.name;
      const offset = maxLen - s.buckets.length;
      const pts = s.buckets.map((b, i) => {
        const x = padL + (maxLen > 1 ? ((offset + i) / (maxLen - 1)) * plotW : 0);
        const y = scaleY(b.count);
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      });
      if (!pts.length) return;

      if (isSel) {
        const firstX = padL + (maxLen > 1 ? (offset / (maxLen - 1)) * plotW : 0);
        const lastX = padL + plotW;
        const areaD = `M ${firstX.toFixed(1)},${(padT + plotH).toFixed(1)} L ${pts.join(' L ')} L ${lastX.toFixed(1)},${(padT + plotH).toFixed(1)} Z`;
        svg.appendChild(svgEl('path', { d: areaD }, `gh-line-area ${s.model.seriesCls}`));
      }

      svg.appendChild(svgEl('polyline', {
        points: pts.join(' '),
        'vector-effect': 'non-scaling-stroke',
      }, `gh-vel-line ${s.model.seriesCls}${isDim ? ' is-dim' : ''}${isSel ? ' is-selected' : ''}`));
    });

    // Hover crosshair + invisible per-week hit columns
    const crosshair = svgEl('line', {
      x1: -10, y1: padT, x2: -10, y2: padT + plotH,
    }, 'gh-crosshair');
    svg.appendChild(crosshair);

    const colW = plotW / Math.max(1, maxLen);
    for (let i = 0; i < maxLen; i++) {
      const cx = padL + (maxLen > 1 ? (i / (maxLen - 1)) * plotW : 0);
      const hit = svgEl('rect', {
        x: Math.max(padL, cx - colW / 2).toFixed(1),
        y: padT,
        width: colW.toFixed(1),
        height: plotH,
      }, 'gh-hit-rect');

      hit.addEventListener('mouseenter', () => {
        crosshair.setAttribute('x1', cx.toFixed(1));
        crosshair.setAttribute('x2', cx.toFixed(1));
        crosshair.classList.add('is-visible');
        const wkStart = refBuckets[i] && refBuckets[i].weekStart;
        const wkLabel = wkStart ? `Wk of ${GC.fmtMonthDay(wkStart)}` : `Week ${i + 1}`;
        const entries = series.map(s => {
          const offset = maxLen - s.buckets.length;
          const b = s.buckets[i - offset];
          return { model: s.model, count: b ? b.count : 0 };
        }).sort((a, b) => b.count - a.count);

        setInspector(inspector, box => {
          box.appendChild(el('strong', 'gh-num', `${wkLabel}: `));
          entries.forEach((e, idx) => {
            if (idx > 0) box.appendChild(el('span', 'gh-sep', ' \u00b7 '));
            const wrap = el('span', 'gh-insp-item');
            wrap.appendChild(el('span', `gh-swatch ${e.model.seriesCls}`));
            wrap.appendChild(el('span', '', `${e.model.name} `));
            wrap.appendChild(el('strong', 'gh-num', String(e.count)));
            box.appendChild(wrap);
          });
        }, defaultMsg);
      });
      svg.appendChild(hit);
    }

    svg.addEventListener('mouseleave', () => {
      crosshair.classList.remove('is-visible');
      setInspector(inspector, null, defaultMsg);
    });

    return svg;
  }

  function buildCrewYearlyChart(richModels, ctx, inspector, defaultMsg) {
    const years = ctx.alignedYears;
    const currentYearStr = String(new Date().getFullYear());
    const sel = state.chartsSelectedUser;
    const active = sel ? richModels.filter(m => m.name === sel) : richModels;

    const yearStacks = years.map(yr => {
      const parts = active.map(m => ({
        model: m,
        count: Number(m.info && m.info.yearlyTotals && m.info.yearlyTotals[yr]) || 0,
      })).filter(p => p.count > 0);
      const total = parts.reduce((s, p) => s + p.count, 0);
      return { yr, parts, total };
    });

    const maxTot = Math.max(1, ...yearStacks.map(y => y.total));
    const vbW = 460;
    const vbH = 164;
    const padL = 34;
    const padR = 8;
    const padT = 18;
    const padB = 20;
    const plotW = vbW - padL - padR;
    const plotH = vbH - padT - padB;
    const slot = plotW / years.length;
    const barW = Math.min(28, slot - 8);

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW} ${vbH}`,
      role: 'img',
      'aria-label': 'Multi-year contributions across watched users',
    }, 'gh-chart-svg');

    [0, 0.5, 1].forEach(frac => {
      const y = padT + plotH * (1 - frac);
      svg.appendChild(svgEl('line', { x1: padL, y1: y.toFixed(1), x2: vbW - padR, y2: y.toFixed(1) }, frac === 0 ? 'gh-axis-baseline' : 'gh-grid-line'));
      const txt = svgEl('text', { x: padL - 5, y: (y + 3).toFixed(1), 'text-anchor': 'end' }, 'gh-svg-label');
      txt.textContent = GC.fmtCompactCount(Math.round(maxTot * frac));
      svg.appendChild(txt);
    });

    yearStacks.forEach((ys, i) => {
      const cx = padL + i * slot + slot / 2;
      const x = cx - barW / 2;
      let curY = padT + plotH;

      ys.parts.forEach(p => {
        const segH = (p.count / maxTot) * plotH;
        curY -= segH;
        svg.appendChild(svgEl('rect', {
          x: x.toFixed(1),
          y: curY.toFixed(1),
          width: barW.toFixed(1),
          height: Math.max(1, segH).toFixed(1),
        }, `gh-stack-seg ${p.model.seriesCls}`));
      });

      if (ys.total > 0) {
        const topTxt = svgEl('text', {
          x: cx.toFixed(1),
          y: Math.max(10, curY - 3).toFixed(1),
          'text-anchor': 'middle',
        }, 'gh-svg-val-label');
        topTxt.textContent = GC.fmtCompactCount(ys.total);
        svg.appendChild(topTxt);
      }

      const yrTxt = svgEl('text', {
        x: cx.toFixed(1),
        y: vbH - 4,
        'text-anchor': 'middle',
      }, 'gh-svg-label');
      yrTxt.textContent = ys.yr === currentYearStr ? `${ys.yr.slice(2)}*` : ys.yr;
      svg.appendChild(yrTxt);

      const hit = svgEl('rect', {
        x: (padL + i * slot).toFixed(1),
        y: padT,
        width: slot.toFixed(1),
        height: plotH + padB,
      }, 'gh-hit-rect');
      hit.addEventListener('mouseenter', () => {
        const sortedParts = ys.parts.slice().sort((a, b) => b.count - a.count);
        setInspector(inspector, box => {
          box.appendChild(el('strong', 'gh-num', `${ys.yr}${ys.yr === currentYearStr ? ' YTD' : ''} (${GC.fmtExactCount(ys.total)}): `));
          sortedParts.forEach((p, idx) => {
            if (idx > 0) box.appendChild(el('span', 'gh-sep', ' \u00b7 '));
            const item = el('span', 'gh-insp-item');
            item.appendChild(el('span', `gh-swatch ${p.model.seriesCls}`));
            item.appendChild(el('span', '', `${p.model.name} `));
            item.appendChild(el('strong', 'gh-num', GC.fmtExactCount(p.count)));
            box.appendChild(item);
          });
        }, defaultMsg);
      });
      svg.appendChild(hit);
    });

    svg.addEventListener('mouseleave', () => setInspector(inspector, null, defaultMsg));
    return svg;
  }

  function buildWeekdayMatrixChart(richModels, inspector, defaultMsg) {
    const rowH = 19;
    const topPad = 16;
    const leftPad = 114;
    const rightPad = 40;
    const cellGap = 3;
    const vbW = 460;
    const gridW = vbW - leftPad - rightPad;
    const colW = (gridW - cellGap * 6) / 7;
    const vbH = topPad + richModels.length * rowH + 6;

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW} ${vbH}`,
      role: 'img',
      'aria-label': 'Day-of-week coding rhythm per user',
    }, 'gh-chart-svg');

    WEEKDAY_SHORT.forEach((dLabel, d) => {
      const cx = leftPad + d * (colW + cellGap) + colW / 2;
      const txt = svgEl('text', { x: cx.toFixed(1), y: 11, 'text-anchor': 'middle' }, 'gh-svg-label');
      txt.textContent = dLabel;
      svg.appendChild(txt);
    });
    const wkndHdr = svgEl('text', { x: vbW - 2, y: 11, 'text-anchor': 'end' }, 'gh-svg-label');
    wkndHdr.textContent = 'Wknd';
    svg.appendChild(wkndHdr);

    richModels.forEach((m, rIdx) => {
      const y = topPad + rIdx * rowH;
      const isDim = state.chartsSelectedUser && state.chartsSelectedUser !== m.name;
      const g = svgEl('g', null, isDim ? 'gh-dim-group' : '');

      g.appendChild(svgEl('circle', {
        cx: 6, cy: (y + rowH / 2 - 1).toFixed(1), r: 3.5,
      }, `gh-dot-fill ${m.seriesCls}`));

      const nameTxt = svgEl('text', {
        x: 15, y: (y + rowH / 2 + 2.5).toFixed(1),
      }, 'gh-svg-row-label');
      nameTxt.textContent = m.name.length > 16 ? m.name.slice(0, 15) + '\u2026' : m.name;
      g.appendChild(nameTxt);

      const avgs = m.metrics.weekdayAvgs;
      const totals = m.metrics.weekdayTotals;
      const maxAvg = Math.max(0.01, ...avgs);
      const sumTot = Math.max(1, totals.reduce((a, b) => a + b, 0));

      avgs.forEach((avg, d) => {
        const ratio = avg / maxAvg;
        const lvl = avg <= 0 ? 0 : (ratio >= 0.85 ? 4 : (ratio >= 0.6 ? 3 : (ratio >= 0.35 ? 2 : 1)));
        const x = leftPad + d * (colW + cellGap);
        const rect = svgEl('rect', {
          x: x.toFixed(1),
          y: (y + 2).toFixed(1),
          width: colW.toFixed(1),
          height: (rowH - 5).toFixed(1),
          rx: 2.5,
        }, `gh-cell gh-lvl-${lvl}`);
        const pct = Math.round((totals[d] / sumTot) * 100);
        rect.appendChild(svgEl('title')).textContent = `${m.name} \u00b7 ${WEEKDAY_SHORT[d]}: avg ${avg.toFixed(1)}/day (${pct}%)`;
        rect.addEventListener('mouseenter', () => {
          setInspector(inspector, box => {
            box.appendChild(el('span', `gh-swatch ${m.seriesCls}`));
            box.appendChild(el('strong', '', m.name));
            box.appendChild(el('span', '', ` \u00b7 ${WEEKDAY_SHORT[d]}: avg `));
            box.appendChild(el('strong', 'gh-num', `${avg.toFixed(1)}/day`));
            box.appendChild(el('span', 'gh-num', ` \u00b7 ${GC.fmtExactCount(totals[d])} total (${pct}% of year)`));
          }, defaultMsg);
        });
        g.appendChild(rect);
      });

      const wkndPct = Math.round(((totals[0] + totals[6]) / sumTot) * 100);
      const wkTxt = svgEl('text', {
        x: vbW - 2,
        y: (y + rowH / 2 + 2.5).toFixed(1),
        'text-anchor': 'end',
      }, 'gh-svg-label');
      wkTxt.textContent = `${wkndPct}%`;
      g.appendChild(wkTxt);

      svg.appendChild(g);
    });

    svg.addEventListener('mouseleave', () => setInspector(inspector, null, defaultMsg));
    return svg;
  }

  function buildConsistencyScatterChart(richModels, inspector, defaultMsg) {
    const vbW = 460;
    const vbH = 164;
    const padL = 34;
    const padR = 16;
    const padT = 14;
    const padB = 24;
    const plotW = vbW - padL - padR;
    const plotH = vbH - padT - padB;

    const maxIntensity = Math.max(
      5,
      ...richModels.map(m => m.metrics.avgPerActiveDay)
    );
    const scaleX = days => padL + (Math.min(365, Math.max(0, days)) / 365) * plotW;
    const scaleY = avg => padT + plotH * (1 - Math.log1p(Math.max(0, avg)) / Math.log1p(maxIntensity * 1.15));

    const svg = svgEl('svg', {
      viewBox: `0 0 ${vbW} ${vbH}`,
      role: 'img',
      'aria-label': 'Active days versus average contributions per active day',
    }, 'gh-chart-svg');

    // Gridlines
    [0, 90, 180, 270, 365].forEach(d => {
      const x = scaleX(d);
      svg.appendChild(svgEl('line', { x1: x.toFixed(1), y1: padT, x2: x.toFixed(1), y2: padT + plotH }, 'gh-grid-line'));
      const txt = svgEl('text', { x: x.toFixed(1), y: vbH - 9, 'text-anchor': 'middle' }, 'gh-svg-label');
      txt.textContent = `${d}d`;
      svg.appendChild(txt);
    });
    const xCaption = svgEl('text', { x: (padL + plotW / 2).toFixed(1), y: vbH - 0.5, 'text-anchor': 'middle' }, 'gh-svg-caption');
    xCaption.textContent = 'Active days in last year';
    svg.appendChild(xCaption);

    [1, 3, 10, 25].filter(v => v <= maxIntensity * 1.15).forEach(v => {
      const y = scaleY(v);
      svg.appendChild(svgEl('line', { x1: padL, y1: y.toFixed(1), x2: vbW - padR, y2: y.toFixed(1) }, 'gh-grid-line'));
      const txt = svgEl('text', { x: padL - 5, y: (y + 3).toFixed(1), 'text-anchor': 'end' }, 'gh-svg-label');
      txt.textContent = `${v}/d`;
      svg.appendChild(txt);
    });
    svg.appendChild(svgEl('line', { x1: padL, y1: padT + plotH, x2: vbW - padR, y2: padT + plotH }, 'gh-axis-baseline'));

    // Precompute points and resolve label collisions cleanly against dots & prior labels.
    const pts = richModels.map(m => {
      const cx = scaleX(m.metrics.activeDays);
      const cy = scaleY(m.metrics.avgPerActiveDay);
      const r = Math.max(4.5, Math.min(9.5, 3.5 + Math.log10(Math.max(1, m.metrics.lastYear)) * 1.65));
      return { m, cx, cy, r };
    });

    const occupied = pts.map(p => ({
      x1: p.cx - p.r - 2,
      y1: p.cy - p.r - 2,
      x2: p.cx + p.r + 2,
      y2: p.cy + p.r + 2,
    }));

    const overlaps = (a, b) => !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
    const inBounds = b => b.x1 >= padL - 2 && b.x2 <= vbW - 4 && b.y1 >= 4 && b.y2 <= padT + plotH + 2;

    const placeLabel = p => {
      const w = Math.max(24, p.m.name.length * 5.4);
      const h = 11;
      const candidates = [
        { x: p.cx + p.r + 4, y: p.cy + 3, anchor: 'start', box: { x1: p.cx + p.r + 3, y1: p.cy - 6, x2: p.cx + p.r + 4 + w, y2: p.cy + 5 } },
        { x: p.cx, y: p.cy - p.r - 4, anchor: 'middle', box: { x1: p.cx - w / 2, y1: p.cy - p.r - 4 - h, x2: p.cx + w / 2, y2: p.cy - p.r - 2 } },
        { x: p.cx, y: p.cy + p.r + 11, anchor: 'middle', box: { x1: p.cx - w / 2, y1: p.cy + p.r + 2, x2: p.cx + w / 2, y2: p.cy + p.r + 13 } },
        { x: p.cx - p.r - 4, y: p.cy + 3, anchor: 'end', box: { x1: p.cx - p.r - 4 - w, y1: p.cy - 6, x2: p.cx - p.r - 3, y2: p.cy + 5 } },
        { x: p.cx + p.r + 4, y: p.cy - p.r - 3, anchor: 'start', box: { x1: p.cx + p.r + 3, y1: p.cy - p.r - 12, x2: p.cx + p.r + 4 + w, y2: p.cy - p.r - 1 } },
        { x: p.cx + p.r + 4, y: p.cy + p.r + 10, anchor: 'start', box: { x1: p.cx + p.r + 3, y1: p.cy + p.r + 1, x2: p.cx + p.r + 4 + w, y2: p.cy + p.r + 12 } },
      ];
      let best = candidates[0];
      let bestScore = Infinity;
      for (const c of candidates) {
        let score = inBounds(c.box) ? 0 : 100;
        for (const o of occupied) {
          if (overlaps(c.box, o)) score += 10;
        }
        if (score < bestScore) {
          bestScore = score;
          best = c;
          if (score === 0) break;
        }
      }
      occupied.push(best.box);
      return best;
    };

    // Place highest-activity labels first so leaders get prime placement
    const orderedPts = pts.slice().sort((a, b) => b.m.metrics.lastYear - a.m.metrics.lastYear);
    orderedPts.forEach(p => {
      const m = p.m;
      const isDim = state.chartsSelectedUser && state.chartsSelectedUser !== m.name;
      const placed = placeLabel(p);

      const g = svgEl('g', null, `gh-scatter-pt${isDim ? ' is-dim' : ''}`);
      g.appendChild(svgEl('circle', { cx: p.cx.toFixed(1), cy: p.cy.toFixed(1), r: p.r.toFixed(1) }, `gh-scatter-dot ${m.seriesCls}`));

      const lbl = svgEl('text', {
        x: placed.x.toFixed(1),
        y: placed.y.toFixed(1),
        'text-anchor': placed.anchor,
      }, 'gh-svg-point-label');
      lbl.textContent = m.name;
      g.appendChild(lbl);

      g.appendChild(svgEl('title')).textContent =
        `${m.name}: ${m.metrics.activeDays} active days (${m.metrics.activePct}%) \u00b7 avg ${m.metrics.avgPerActiveDay.toFixed(1)}/active day \u00b7 ${GC.fmtExactCount(m.metrics.lastYear)}/yr`;

      g.addEventListener('mouseenter', () => {
        setInspector(inspector, box => {
          box.appendChild(el('span', `gh-swatch ${m.seriesCls}`));
          box.appendChild(el('strong', '', m.name));
          box.appendChild(el('span', 'gh-num', ` \u00b7 ${m.metrics.activeDays} active days (${m.metrics.activePct}%) \u00b7 avg `));
          box.appendChild(el('strong', 'gh-num', `${m.metrics.avgPerActiveDay.toFixed(1)}/active day`));
          box.appendChild(el('span', 'gh-num', ` \u00b7 peak ${m.metrics.peakDay} \u00b7 ${GC.fmtExactCount(m.metrics.lastYear)}/yr`));
        }, defaultMsg);
      });
      g.addEventListener('click', () => {
        state.chartsSelectedUser = state.chartsSelectedUser === m.name ? null : m.name;
        render();
      });
      svg.appendChild(g);
    });

    svg.addEventListener('mouseleave', () => setInspector(inspector, null, defaultMsg));
    return svg;
  }

  function buildChartsView(ctx) {
    const wrap = el('div', 'gh-charts-view');
    const richModels = ctx.models.filter(m => m.hasRich);

    if (!richModels.length) {
      wrap.appendChild(el('div', 'gh-empty-note', 'Waiting for contribution history to load\u2026'));
      return wrap;
    }

    if (state.chartsSelectedUser && !richModels.some(m => m.name === state.chartsSelectedUser)) {
      state.chartsSelectedUser = null;
    }

    // Legend + chart controls
    const topBar = el('div', 'gh-charts-topbar');
    const legend = el('div', 'gh-legend');
    richModels.slice().sort((a, b) => b.metrics.lastYear - a.metrics.lastYear).forEach(m => {
      const isSel = state.chartsSelectedUser === m.name;
      const cls = `gh-legend-btn${isSel ? ' is-selected' : (state.chartsSelectedUser ? ' is-dim' : '')}`;
      const btn = el('button', cls);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', isSel ? 'true' : 'false');
      btn.appendChild(el('span', `gh-swatch ${m.seriesCls}`));
      btn.appendChild(el('span', '', m.name));
      btn.appendChild(el('strong', 'gh-num', GC.fmtCompactCount(m.metrics.lastYear)));
      btn.addEventListener('click', () => {
        state.chartsSelectedUser = isSel ? null : m.name;
        render();
      });
      legend.appendChild(btn);
    });
    topBar.appendChild(legend);

    const ctrls = el('div', 'gh-charts-ctrls');
    const wkGrp = el('div', 'btn-group btn-group-sm');
    [26, 52].forEach(w => {
      const btn = el('button', `btn btn-outline-secondary gh-mini-btn${state.chartsWeeks === w ? ' is-active' : ''}`, `${w}w`);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.chartsWeeks = w;
        savePrefs();
        render();
      });
      wkGrp.appendChild(btn);
    });
    ctrls.appendChild(wkGrp);

    const scGrp = el('div', 'btn-group btn-group-sm');
    [['log', 'Log'], ['linear', 'Linear']].forEach(([sc, label]) => {
      const btn = el('button', `btn btn-outline-secondary gh-mini-btn${state.chartsScale === sc ? ' is-active' : ''}`, label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.chartsScale = sc;
        savePrefs();
        render();
      });
      scGrp.appendChild(btn);
    });
    ctrls.appendChild(scGrp);
    topBar.appendChild(ctrls);
    wrap.appendChild(topBar);

    const defaultMsg = 'Hover any chart to inspect exact figures \u00b7 click a person pill above to isolate them across all charts';
    const inspector = el('div', 'gh-inspector');
    setInspector(inspector, null, defaultMsg);

    const grid = el('div', 'gh-charts-grid');

    const makePanel = (title, subtitle, chartNode) => {
      const panel = el('div', 'gh-chart-panel');
      const head = el('div', 'gh-subhead');
      head.appendChild(el('span', 'gh-subhead-title', title));
      if (subtitle) head.appendChild(el('span', 'gh-subhead-readout', subtitle));
      panel.appendChild(head);
      panel.appendChild(chartNode);
      return panel;
    };

    grid.appendChild(makePanel(
      `Weekly Velocity (${state.chartsWeeks}w)`,
      state.chartsScale === 'log' ? 'log scale' : 'linear scale',
      buildWeeklyVelocityChart(richModels, inspector, defaultMsg)
    ));

    grid.appendChild(makePanel(
      `Yearly Trajectory (${ctx.alignedYears[0]}\u2013${ctx.alignedYears[ctx.alignedYears.length - 1]})`,
      state.chartsSelectedUser ? state.chartsSelectedUser : 'stacked crew total (* YTD)',
      buildCrewYearlyChart(richModels, ctx, inspector, defaultMsg)
    ));

    grid.appendChild(makePanel(
      'Weekday Rhythm',
      'per-person normalized + weekend %',
      buildWeekdayMatrixChart(
        richModels.slice().sort((a, b) => b.metrics.lastYear - a.metrics.lastYear),
        inspector,
        defaultMsg
      )
    ));

    grid.appendChild(makePanel(
      'Consistency vs. Intensity',
      'active days vs avg/active day (1y)',
      buildConsistencyScatterChart(richModels, inspector, defaultMsg)
    ));

    wrap.appendChild(grid);

    // Full-width compact Crew Language Mix strip
    const langCounts = new Map();
    const activeForLang = state.chartsSelectedUser
      ? ctx.models.filter(m => m.name === state.chartsSelectedUser)
      : ctx.models;
    activeForLang.forEach(m => {
      if (m.repoStats && Array.isArray(m.repoStats.languages)) {
        m.repoStats.languages.forEach(l => {
          langCounts.set(l.name, (langCounts.get(l.name) || 0) + l.count);
        });
      }
    });
    const crewLangs = Array.from(langCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    if (crewLangs.length) {
      const langPanel = el('div', 'gh-chart-panel gh-crew-lang-panel');
      const head = el('div', 'gh-subhead');
      head.appendChild(el('span', 'gh-subhead-title', state.chartsSelectedUser ? `${state.chartsSelectedUser} Languages` : 'Crew Language Mix'));
      head.appendChild(el('span', 'gh-subhead-readout', 'original public repos'));
      langPanel.appendChild(head);
      langPanel.appendChild(buildLanguageBar(crewLangs));
      wrap.appendChild(langPanel);
    }

    wrap.appendChild(inspector);
    return wrap;
  }

  // --------------------------------------------------------------------------
  // View 3: Repos & Live Public Activity Radar
  // --------------------------------------------------------------------------
  function buildReposView(ctx) {
    const wrap = el('div', 'gh-repos-view');

    // Filter bar
    const bar = el('div', 'gh-subbar');
    const left = el('div', 'gh-subbar-left');

    const modeGrp = el('div', 'btn-group btn-group-sm');
    [
      ['balanced', 'Balanced (3/user)'],
      ['all', 'All Recent'],
      ['stars', 'Top \u2605'],
    ].forEach(([key, label]) => {
      const btn = el('button', `btn btn-outline-secondary gh-mini-btn${state.reposMode === key ? ' is-active' : ''}`, label);
      btn.type = 'button';
      btn.addEventListener('click', () => {
        state.reposMode = key;
        savePrefs();
        render();
      });
      modeGrp.appendChild(btn);
    });
    left.appendChild(modeGrp);

    const origBtn = el('button', `btn btn-sm btn-outline-secondary gh-mini-btn${state.reposOriginalOnly ? ' is-active' : ''}`, 'Original only');
    origBtn.type = 'button';
    origBtn.setAttribute('aria-pressed', state.reposOriginalOnly ? 'true' : 'false');
    origBtn.addEventListener('click', () => {
      state.reposOriginalOnly = !state.reposOriginalOnly;
      savePrefs();
      render();
    });
    left.appendChild(origBtn);
    bar.appendChild(left);

    // Person filter pills
    const pills = el('div', 'gh-person-pills');
    const allBtn = el('button', `gh-pill-btn${!state.reposFilterUser ? ' is-selected' : ''}`, 'All');
    allBtn.type = 'button';
    allBtn.addEventListener('click', () => {
      state.reposFilterUser = null;
      render();
    });
    pills.appendChild(allBtn);

    ctx.models.forEach(m => {
      const isSel = state.reposFilterUser === m.name;
      const btn = el('button', `gh-pill-btn${isSel ? ' is-selected' : ''}`);
      btn.type = 'button';
      btn.appendChild(el('span', `gh-swatch ${m.seriesCls}`));
      btn.appendChild(el('span', '', m.name));
      btn.addEventListener('click', () => {
        state.reposFilterUser = isSel ? null : m.name;
        render();
      });
      pills.appendChild(btn);
    });
    bar.appendChild(pills);
    wrap.appendChild(bar);

    const activeModels = state.reposFilterUser
      ? ctx.models.filter(m => m.name === state.reposFilterUser)
      : ctx.models;

    // Collect repos
    let repoRows = [];
    if (state.reposMode === 'balanced' && !state.reposFilterUser) {
      activeModels.forEach(m => {
        const list = m.repos.filter(r => !state.reposOriginalOnly || !r.fork).slice(0, 3);
        list.forEach(r => repoRows.push({ model: m, repo: r }));
      });
      repoRows.sort((a, b) => String(b.repo.pushedAt || '').localeCompare(String(a.repo.pushedAt || '')));
    } else {
      activeModels.forEach(m => {
        m.repos.filter(r => !state.reposOriginalOnly || !r.fork).forEach(r => {
          repoRows.push({ model: m, repo: r });
        });
      });
      if (state.reposMode === 'stars') {
        repoRows.sort((a, b) => (b.repo.stars - a.repo.stars) || String(b.repo.pushedAt || '').localeCompare(String(a.repo.pushedAt || '')));
      } else {
        repoRows.sort((a, b) => String(b.repo.pushedAt || '').localeCompare(String(a.repo.pushedAt || '')));
      }
      repoRows = repoRows.slice(0, 20);
    }

    // Collect public events
    let eventRows = [];
    activeModels.forEach(m => {
      m.events.forEach(ev => eventRows.push({ model: m, ev }));
    });
    eventRows.sort((a, b) => String(b.ev.at || '').localeCompare(String(a.ev.at || '')));
    eventRows = eventRows.slice(0, 18);

    const cols = el('div', 'gh-repos-two-col');

    // Left: Active Repos
    const repoPanel = el('div', 'gh-subpanel');
    const rHead = el('div', 'gh-subhead');
    rHead.appendChild(el('span', 'gh-subhead-title', state.reposMode === 'stars' ? 'Top Starred Repositories' : 'Recently Pushed Repositories'));
    rHead.appendChild(el('span', 'gh-subhead-readout gh-num', `${repoRows.length} shown`));
    repoPanel.appendChild(rHead);

    if (!repoRows.length) {
      repoPanel.appendChild(el('div', 'gh-empty-note', 'No public repositories cached yet.'));
    } else {
      const list = el('div', 'gh-detail-list');
      repoRows.forEach(({ model, repo }) => {
        const item = el('div', 'gh-repo-item');
        const top = el('div', 'gh-repo-top');

        const leftInfo = el('div', 'gh-repo-title-wrap');
        leftInfo.appendChild(makeAvatar(model, 'gh-avatar-xs'));
        const link = el('a', 'gh-repo-name', `${model.name}/${repo.name}`);
        link.href = isSafeGithubUrl(repo.url) ? repo.url : `https://github.com/${encodeURIComponent(model.name)}`;
        leftInfo.appendChild(link);
        if (repo.fork) leftInfo.appendChild(el('span', 'gh-badge-fork', 'fork'));
        top.appendChild(leftInfo);

        const rightMeta = el('span', 'gh-repo-meta gh-num');
        if (repo.lang) {
          const langTag = el('span', 'gh-repo-lang');
          langTag.appendChild(makeLangDot(repo.lang));
          langTag.appendChild(el('span', '', repo.lang));
          rightMeta.appendChild(langTag);
        }
        if (repo.stars > 0) {
          rightMeta.appendChild(el('span', 'gh-repo-stars', `\u2605 ${GC.fmtCompactCount(repo.stars)}`));
        }
        if (repo.pushedAt) {
          const age = el('span', `gh-age ${GC.recencyClass(repo.pushedAt)}`, GC.fmtRelTime(repo.pushedAt));
          age.title = `Pushed ${repo.pushedAt}`;
          rightMeta.appendChild(age);
        }
        top.appendChild(rightMeta);
        item.appendChild(top);
        if (repo.desc) {
          item.appendChild(el('div', 'gh-repo-desc', repo.desc));
        }
        list.appendChild(item);
      });
      repoPanel.appendChild(list);
    }
    cols.appendChild(repoPanel);

    // Right: Public Activity Feed
    const evPanel = el('div', 'gh-subpanel');
    const eHead = el('div', 'gh-subhead');
    eHead.appendChild(el('span', 'gh-subhead-title', 'Public Activity Feed'));
    eHead.appendChild(el('span', 'gh-subhead-readout gh-num', `${eventRows.length} events`));
    evPanel.appendChild(eHead);

    if (!eventRows.length) {
      evPanel.appendChild(el('div', 'gh-empty-note', 'No recent public events in the last 90 days.'));
    } else {
      const list = el('div', 'gh-detail-list');
      eventRows.forEach(({ model, ev }) => {
        const row = el('div', 'gh-event-item');
        const main = el('div', 'gh-event-main');
        main.appendChild(makeAvatar(model, 'gh-avatar-xs'));
        main.appendChild(el('strong', 'gh-event-who', model.name));
        main.appendChild(el('span', `gh-event-verb gh-ev-${ev.type.toLowerCase()}`, ev.verb));
        const prefix = model.name.toLowerCase() + '/';
        const repoLabel = ev.repo.toLowerCase().startsWith(prefix) ? ev.repo.slice(prefix.length) : ev.repo;
        const link = el('a', 'gh-event-repo', repoLabel);
        link.href = isSafeGithubUrl(ev.url) ? ev.url : `https://github.com/${ev.repo}`;
        link.title = ev.repo + (ev.detail ? ` \u2014 ${ev.detail}` : '');
        main.appendChild(link);
        if (ev.detail) {
          main.appendChild(el('span', 'gh-event-detail', ev.detail));
        }
        row.appendChild(main);
        const age = el('span', `gh-age gh-num ${GC.recencyClass(ev.at)}`, GC.fmtRelTime(ev.at));
        age.title = ev.at;
        row.appendChild(age);
        list.appendChild(row);
      });
      evPanel.appendChild(list);
    }
    cols.appendChild(evPanel);

    wrap.appendChild(cols);
    return wrap;
  }

  // --------------------------------------------------------------------------
  // Main Card Render
  // --------------------------------------------------------------------------
  function render() {
    const container = document.getElementById('github-container');
    if (!container) return;

    const ctx = buildModels();
    container.textContent = '';

    const card = el('div', 'card mb-4 gh-card');

    // Header
    const header = el('div', 'card-header gh-card-header');
    const hLeft = el('div', 'gh-header-left');
    hLeft.appendChild(el('h5', 'mb-0', 'GitHub Activity'));

    if (ctx.models.length > 0) {
      const summary = el('span', 'gh-header-summary gh-num');
      summary.appendChild(el('span', `svc-dot ${ctx.totals.activeWeek > 0 ? 'up' : 'down'}`));
      summary.appendChild(el(
        'span',
        '',
        `${ctx.totals.people} watched \u00b7 ${GC.fmtCompactCount(ctx.totals.d7)} 7d \u00b7 ${GC.fmtCompactCount(ctx.totals.d30)} 30d \u00b7 ${GC.fmtCompactCount(ctx.totals.lastYear)} 1y`
      ));
      if (refreshingAll || refreshingUser) {
        summary.appendChild(el('span', 'gh-sync-pill', refreshingUser ? `syncing ${refreshingUser}\u2026` : 'syncing\u2026'));
      }
      hLeft.appendChild(summary);
    }
    header.appendChild(hLeft);

    const hRight = el('div', 'gh-header-right');
    const viewGrp = el('div', 'btn-group btn-group-sm');
    [
      ['overview', 'Overview'],
      ['charts', 'Charts'],
      ['repos', 'Repos'],
    ].forEach(([key, label]) => {
      const btn = el('button', `btn btn-outline-secondary gh-tab-btn${state.view === key ? ' is-active' : ''}`, label);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', state.view === key ? 'true' : 'false');
      btn.addEventListener('click', () => {
        if (state.view === key) return;
        state.view = key;
        savePrefs();
        render();
      });
      viewGrp.appendChild(btn);
    });
    hRight.appendChild(viewGrp);

    const refreshBtn = el('button', 'btn btn-sm btn-outline-secondary', refreshingAll ? 'Refreshing\u2026' : 'Refresh');
    refreshBtn.type = 'button';
    refreshBtn.disabled = refreshingAll;
    refreshBtn.addEventListener('click', async () => {
      refreshingAll = true;
      render();
      const resp = await requestGithubRefresh(true);
      refreshingAll = false;
      if (resp && resp.data) currentCache = resp.data;
      else currentCache = await readGithubCache();
      render();
    });
    hRight.appendChild(refreshBtn);

    header.appendChild(hRight);
    card.appendChild(header);

    // Body
    const body = el('div', 'card-body gh-card-body');
    if (state.view === 'charts') {
      body.appendChild(buildChartsView(ctx));
    } else if (state.view === 'repos') {
      body.appendChild(buildReposView(ctx));
    } else {
      body.appendChild(buildOverviewView(ctx));
    }

    // Slim Footer: Updated timestamp + rate-limit notice + compact Add User input
    const footer = el('div', 'gh-footer');
    const meta = el('div', 'gh-footer-meta gh-num');
    const bits = [];
    if (currentCache && currentCache.updatedAt) {
      bits.push(`Updated ${githubTimeAgo(currentCache.updatedAt)}`);
    }
    const rl = currentCache && currentCache.rateLimit;
    if (rl && typeof rl.remaining === 'number' && rl.resetAt && Date.now() < rl.resetAt) {
      if (rl.remaining <= 1) {
        meta.appendChild(el('span', 'gh-rate-warn', `GitHub API rate limit resets at ${fmtClockHM(rl.resetAt)} (contribution history still live)`));
      } else if (rl.remaining <= 20) {
        bits.push(`API quota ${rl.remaining}/${rl.limit || 60}`);
      }
    }
    if (bits.length) {
      meta.appendChild(el('span', '', bits.join(' \u00b7 ')));
    }
    footer.appendChild(meta);

    const addGroup = el('div', 'input-group input-group-sm gh-add-group');
    const input = el('input', 'form-control');
    input.type = 'text';
    input.placeholder = 'Add GitHub username or URL\u2026';
    input.autocomplete = 'off';
    const addBtn = el('button', 'btn btn-primary', 'Add');
    addBtn.type = 'button';
    const submit = () => {
      const val = input.value;
      input.value = '';
      if (val.trim()) addGithubUser(val);
    };
    addBtn.addEventListener('click', submit);
    input.addEventListener('keypress', e => { if (e.key === 'Enter') submit(); });
    addGroup.appendChild(input);
    addGroup.appendChild(addBtn);
    footer.appendChild(addGroup);

    body.appendChild(footer);
    card.appendChild(body);
    container.appendChild(card);
  }

  async function loadAndRender() {
    const container = document.getElementById('github-container');
    if (!container) return;

    await loadWatchList();
    currentCache = await readGithubCache();
    render();

    // Ask background to hydrate any missing or pre-v2 users (coalesced in background.js).
    const users = (currentCache && currentCache.users) ? currentCache.users : {};
    const needsFetch = watchList.some(n => {
      const u = users[n];
      return !u || u.schemaVersion !== GC.GH_SCHEMA_VERSION;
    });
    if (needsFetch) {
      refreshingAll = true;
      render();
      const resp = await requestGithubRefresh(false);
      refreshingAll = false;
      if (resp && resp.data) currentCache = resp.data;
      else currentCache = await readGithubCache();
      render();
    }
  }

  // Live progressive updates as background.js writes each user to storage.local.
  if (api && api.storage && api.storage.onChanged) {
    api.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[GH_CACHE_KEY] && changes[GH_CACHE_KEY].newValue) {
        currentCache = changes[GH_CACHE_KEY].newValue;
        render();
      }
    });
  }

  window.githubActivity = {
    loadAndRender,
    getWatchList() { return watchList; },
    async onConfigImported(nextList) {
      watchList = Array.isArray(nextList) ? nextList : [];
      currentCache = await readGithubCache();
      render();
      const resp = await requestGithubRefresh(false);
      if (resp && resp.data) currentCache = resp.data;
      else currentCache = await readGithubCache();
      render();
    },
    // Test / preview hook so local verification harnesses can render with fixture data.
    renderWithData(list, cache) {
      watchList = Array.isArray(list) ? list : [];
      currentCache = cache || null;
      render();
    },
  };
})();
