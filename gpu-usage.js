// ============================================================================
// GPU USAGE TIMELINE (optional local card on the Firefox new-tab page)
// Fetches http://home.localhost/api/gpu-usage (proxied by Caddy on machines
// with the local GPU gate; returns 404 on machines without one, in which case
// the card is omitted). Built with DOM + SVG methods only (no innerHTML, no
// inline styles, no remote scripts) to satisfy AMO extension policies.
// ============================================================================
(function () {
  'use strict';

  const GPU_USAGE_URL = 'http://home.localhost/api/gpu-usage';
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const VIEW_WIDTH = 1000;
  const LANE_HEIGHT = 16;
  const BAR_HEIGHT = 12;
  const TRACK_PAD = 4;
  const MIN_BAR_UNITS = 4;
  const RANGES = [7, 14, 30];

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function svgEl(tag, attrs, className) {
    const node = document.createElementNS(SVG_NS, tag);
    if (className) node.setAttribute('class', className);
    if (attrs) {
      Object.keys(attrs).forEach(key => {
        node.setAttribute(key, String(attrs[key]));
      });
    }
    return node;
  }

  function isSafeLocalUrl(raw) {
    if (!raw || typeof raw !== 'string') return false;
    try {
      const u = new URL(raw);
      return u.protocol === 'http:' && (
        u.hostname === 'localhost' ||
        u.hostname === '127.0.0.1' ||
        u.hostname.endsWith('.localhost')
      );
    } catch (e) {
      return false;
    }
  }

  function fmtDuration(seconds) {
    const secs = Math.round(Math.max(0, seconds || 0));
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const remS = secs % 60;
    if (mins < 60) return remS ? `${mins}m ${String(remS).padStart(2, '0')}s` : `${mins}m`;
    const hrs = Math.floor(mins / 60);
    const remM = mins % 60;
    return remM ? `${hrs}h ${String(remM).padStart(2, '0')}m` : `${hrs}h`;
  }

  function fmtClock(iso) {
    if (!iso) return 'now';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(11, 19);
    return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }

  function fmtRecordingSince(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    const mon = d.toLocaleDateString('en-US', { month: 'short' });
    const hm = d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit' });
    return `${mon} ${d.getDate()} ${hm}`;
  }

  function fmtVram(span) {
    const parts = [];
    if (span.alone) {
      parts.push(`alone (${span.gb.toFixed(1)} GB)`);
    } else if (span.gb > 0) {
      parts.push(`${span.gb.toFixed(1)} GB claimed`);
    }
    if (span.peak_gb !== null && span.peak_gb !== undefined) {
      parts.push(`peak ${span.peak_gb.toFixed(1)} GB`);
    }
    return parts.join(', ');
  }

  function describeSpan(span) {
    const whoWhat = span.who === span.what || !span.what ? span.who : `${span.who} \u2014 ${span.what}`;
    const range = `${fmtClock(span.since)}\u2013${span.active ? 'now' : fmtClock(span.ended)}`;
    const bits = [whoWhat, `${range} (${fmtDuration(span.total_seconds)})`];
    const vram = fmtVram(span);
    if (vram) bits.push(vram);
    bits.push(span.lane === 'outside' ? 'outside gate' : `lane ${span.lane}`);
    if (span.waited_s >= 1) bits.push(`waited ${fmtDuration(span.waited_s)}`);
    if (span.active) bits.push('running now');
    return bits.join(' \u00b7 ');
  }

  function seriesClass(idx) {
    return 'gpu-series-' + (((idx || 0) % 12 + 12) % 12);
  }

  function initGpuUsageCard() {
    const container = document.getElementById('gpu-usage-container');
    if (!container) return;

    let currentDays = 7;
    let selectedGroup = null;
    let expandedDate = null;
    let lastData = null;

    async function fetchUsage(days) {
      const res = await fetch(`${GPU_USAGE_URL}?days=${days}`, { cache: 'no-store' });
      if (res.status === 404) return null; // Machine without local GPU gate
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }

    async function load(isRefresh) {
      try {
        const data = await fetchUsage(currentDays);
        if (!data) {
          container.textContent = '';
          return;
        }
        lastData = data;
        render();
      } catch (err) {
        if (!isRefresh && !lastData) {
          // Caddy or local GPU service unavailable; stay out of the way on non-GPU boxes.
          container.textContent = '';
          return;
        }
        renderError(err.message);
      }
    }

    function renderError(message) {
      container.textContent = '';
      const card = el('div', 'card mb-4');
      const header = el('div', 'card-header d-flex justify-content-between align-items-center');
      header.appendChild(el('h5', 'mb-0', 'RTX 3090 Usage'));
      const retryBtn = el('button', 'btn btn-sm btn-outline-secondary', 'Retry');
      retryBtn.type = 'button';
      retryBtn.addEventListener('click', () => load(true));
      header.appendChild(retryBtn);
      card.appendChild(header);
      const body = el('div', 'card-body');
      body.appendChild(el('div', 'gpu-error', `Could not load GPU usage: ${message}`));
      card.appendChild(body);
      container.appendChild(card);
    }

    function setInspector(box, span) {
      box.textContent = '';
      if (!span) {
        const msg = lastData && lastData.totals && lastData.totals.runs > 0
          ? 'Hover a bar for details \u00b7 click any day row to expand its sessions'
          : 'Recording active \u2014 GPU holds appear here as programs use the 3090';
        box.appendChild(el('span', '', msg));
        return;
      }
      box.appendChild(el('span', `gpu-swatch ${seriesClass(span.color_index)}${span.outside ? ' is-outside' : ''}`));
      box.appendChild(el('span', '', describeSpan(span)));
    }

    function buildDayDetail(day) {
      const box = el('div', 'gpu-day-detail');
      const head = el('div', 'gpu-day-detail-head');
      const spans = selectedGroup
        ? day.spans.filter(s => s.group === selectedGroup)
        : day.spans;
      const countLabel = `${spans.length} ${spans.length === 1 ? 'session' : 'sessions'}`;
      head.appendChild(el('strong', '', `${day.label} (${day.date}) \u2014 ${countLabel}`));
      if (day.by_group && day.by_group.length > 0 && !selectedGroup) {
        const summary = day.by_group.map(g => `${g.name}: ${fmtDuration(g.seconds)}`).join(' \u00b7 ');
        head.appendChild(el('span', 'gpu-num', summary));
      }
      box.appendChild(head);

      if (!spans.length) {
        box.appendChild(el('div', 'small', day.recorded ? 'No GPU sessions recorded on this day.' : 'Before history recording started.'));
        return box;
      }

      const tableWrap = el('div', 'table-responsive');
      const table = el('table', 'table table-sm gpu-detail-table mb-0');
      const thead = el('thead');
      const trHead = el('tr');
      ['Time', 'Duration', 'Program', 'Goal / Model', 'VRAM', 'Lane'].forEach((label, idx) => {
        trHead.appendChild(el('th', idx === 1 ? 'text-end' : '', label));
      });
      thead.appendChild(trHead);
      table.appendChild(thead);

      const tbody = el('tbody');
      const ordered = spans.slice().sort((a, b) => b.start_s - a.start_s);
      ordered.forEach(span => {
        const tr = el('tr');
        tr.appendChild(el('td', 'gpu-num gpu-mono text-nowrap', `${fmtClock(span.since)}\u2013${span.active ? 'now' : fmtClock(span.ended)}`));
        tr.appendChild(el('td', 'gpu-num text-end text-nowrap', fmtDuration(span.total_seconds)));
        const whoCell = el('td', 'text-nowrap');
        whoCell.appendChild(el('span', `gpu-swatch ${seriesClass(span.color_index)}${span.outside ? ' is-outside' : ''}`));
        whoCell.appendChild(document.createTextNode(' ' + span.who));
        tr.appendChild(whoCell);
        const whatCell = el('td', 'gpu-what-cell', span.what);
        whatCell.title = span.what;
        tr.appendChild(whatCell);
        tr.appendChild(el('td', 'gpu-num text-nowrap', fmtVram(span)));
        const laneText = span.active ? `${span.lane} (running)` : span.lane;
        tr.appendChild(el('td', `text-nowrap${span.outside ? ' gpu-outside-text' : ''}`, laneText));
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      tableWrap.appendChild(table);
      box.appendChild(tableWrap);
      return box;
    }

    function render() {
      const data = lastData;
      if (!data) return;

      if (selectedGroup && !data.groups.some(g => g.name === selectedGroup)) {
        selectedGroup = null;
      }

      container.textContent = '';
      const card = el('div', 'card mb-4 gpu-card');

      // Card header: title + live GPU status + range switcher + Refresh + Status link
      const header = el('div', 'card-header gpu-card-header');
      const left = el('div', 'gpu-header-left');
      left.appendChild(el('h5', 'mb-0', 'RTX 3090 Usage'));

      const gpuInfo = data.gpu || {};
      const holders = gpuInfo.holders || [];
      const waiting = gpuInfo.waiting || [];
      const livePill = el('span', 'gpu-live-status gpu-num');
      livePill.appendChild(el('span', `svc-dot ${holders.length > 0 ? 'up' : 'down'}`));
      if (gpuInfo.error) {
        livePill.appendChild(el('span', 'gpu-error', `Unreadable: ${gpuInfo.error}`));
      } else {
        const memText = `${(gpuInfo.used_gb || 0).toFixed(1)} / ${(gpuInfo.total_gb || 0).toFixed(1)} GB`;
        if (holders.length > 0) {
          const names = holders.map(h => `${h.who} (${h.what})`).join(', ');
          livePill.appendChild(el('span', 'gpu-live-active', `Active: ${names} \u00b7 ${memText}`));
        } else {
          livePill.appendChild(el('span', '', `Idle \u00b7 ${memText}`));
        }
        if (waiting.length > 0) {
          livePill.appendChild(el('span', 'gpu-live-warn', `\u00b7 ${waiting.length} waiting`));
        }
        if (gpuInfo.booked_minutes > 0) {
          livePill.appendChild(el('span', '', `\u00b7 ${fmtDuration(gpuInfo.booked_minutes * 60)} booked`));
        }
      }
      left.appendChild(livePill);
      header.appendChild(left);

      const right = el('div', 'gpu-header-right');
      const rangeGroup = el('div', 'btn-group btn-group-sm');
      RANGES.forEach(d => {
        const btn = el('button', `btn btn-outline-secondary gpu-range-btn${currentDays === d ? ' is-active' : ''}`, `${d}d`);
        btn.type = 'button';
        btn.setAttribute('aria-pressed', currentDays === d ? 'true' : 'false');
        btn.addEventListener('click', () => {
          if (currentDays === d) return;
          currentDays = d;
          load(true);
        });
        rangeGroup.appendChild(btn);
      });
      right.appendChild(rangeGroup);

      const refreshBtn = el('button', 'btn btn-sm btn-outline-secondary', 'Refresh');
      refreshBtn.type = 'button';
      refreshBtn.addEventListener('click', () => {
        refreshBtn.textContent = 'Refreshing\u2026';
        refreshBtn.disabled = true;
        load(true);
      });
      right.appendChild(refreshBtn);

      if (isSafeLocalUrl(data.status_url)) {
        const link = el('a', 'btn btn-sm btn-outline-secondary', 'Status');
        link.href = data.status_url;
        right.appendChild(link);
      }
      header.appendChild(right);
      card.appendChild(header);

      const body = el('div', 'card-body');

      if (data.history_error) {
        body.appendChild(el('div', 'gpu-error mb-2', data.history_error));
      }

      const summaryBits = [
        `${fmtDuration(data.totals.active_seconds)} active`,
        `${data.totals.runs} ${data.totals.runs === 1 ? 'run' : 'runs'}`,
      ];
      if (data.recording_since) {
        summaryBits.push(`recording since ${fmtRecordingSince(data.recording_since)}`);
      }
      body.appendChild(el('div', 'gpu-summary-line gpu-num', summaryBits.join(' \u00b7 ')));

      if (data.groups && data.groups.length > 0) {
        const legend = el('div', 'gpu-legend');
        data.groups.forEach(grp => {
          const isSelected = selectedGroup === grp.name;
          const cls = `gpu-legend-btn${isSelected ? ' is-selected' : (selectedGroup ? ' is-dim' : '')}`;
          const btn = el('button', cls);
          btn.type = 'button';
          btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
          btn.appendChild(el('span', `gpu-swatch ${seriesClass(grp.color_index)}${grp.outside ? ' is-outside' : ''}`));
          btn.appendChild(el('span', '', grp.name));
          btn.appendChild(el('strong', 'gpu-num', fmtDuration(grp.seconds)));
          btn.addEventListener('click', () => {
            selectedGroup = selectedGroup === grp.name ? null : grp.name;
            render();
          });
          legend.appendChild(btn);
        });
        body.appendChild(legend);
      }

      const inspector = el('div', 'gpu-inspector');
      setInspector(inspector, null);

      const grid = el('div', 'gpu-grid');
      const axisRow = el('div', 'gpu-axis-row');
      axisRow.appendChild(el('div'));
      const ticks = el('div', 'gpu-axis-ticks gpu-mono gpu-num');
      [0, 3, 6, 9, 12, 15, 18, 21, 24].forEach(h => {
        ticks.appendChild(el('span', `gpu-tick gpu-tick-${h}`, String(h).padStart(2, '0')));
      });
      axisRow.appendChild(ticks);
      axisRow.appendChild(el('div', 'gpu-day-total', 'Total'));
      grid.appendChild(axisRow);

      data.days.forEach((day, dayIdx) => {
        const isToday = dayIdx === 0;
        const isExpanded = expandedDate === day.date;
        const row = el('div', 'gpu-day-row');

        const toggleDay = () => {
          expandedDate = expandedDate === day.date ? null : day.date;
          render();
        };

        const dayBtn = el('button', `gpu-day-btn${isToday ? ' is-today' : ''}`);
        dayBtn.type = 'button';
        dayBtn.setAttribute('aria-expanded', isExpanded ? 'true' : 'false');
        dayBtn.appendChild(el('span', 'gpu-day-chevron gpu-mono', isExpanded ? '\u25be' : '\u25b8'));
        dayBtn.appendChild(el('span', '', day.label));
        dayBtn.addEventListener('click', toggleDay);
        row.appendChild(dayBtn);

        const trackWrap = el('div', `gpu-track-wrap${day.recorded ? '' : ' is-unrecorded'}`);
        const rowsCount = Math.max(1, day.row_count || 1);
        const svgHeight = rowsCount * LANE_HEIGHT + TRACK_PAD * 2;
        const svg = svgEl('svg', {
          viewBox: `0 0 ${VIEW_WIDTH} ${svgHeight}`,
          height: svgHeight,
          preserveAspectRatio: 'none',
          role: 'img',
          'aria-label': `${day.label} GPU timeline`,
        }, 'gpu-day-svg');

        const dayLen = day.day_seconds || 86400;
        if (isToday && data.now_seconds < dayLen) {
          const nowX = (data.now_seconds / dayLen) * VIEW_WIDTH;
          svg.appendChild(svgEl('rect', {
            x: nowX.toFixed(2),
            y: 0,
            width: Math.max(0, VIEW_WIDTH - nowX).toFixed(2),
            height: svgHeight,
          }, 'gpu-future-bg'));
        }

        for (let h = 1; h < 24; h += 1) {
          const gx = ((h / 24) * VIEW_WIDTH).toFixed(2);
          svg.appendChild(svgEl('line', {
            x1: gx, y1: 0, x2: gx, y2: svgHeight,
            'vector-effect': 'non-scaling-stroke',
          }, h % 3 === 0 ? 'gpu-grid-major' : 'gpu-grid-minor'));
        }

        day.spans.forEach(span => {
          const x = (span.start_s / dayLen) * VIEW_WIDTH;
          const rawW = (span.duration_s / dayLen) * VIEW_WIDTH;
          const w = Math.max(MIN_BAR_UNITS, rawW);
          const clampedX = Math.min(x, VIEW_WIDTH - w);
          const y = TRACK_PAD + (span.row || 0) * LANE_HEIGHT + Math.floor((LANE_HEIGHT - BAR_HEIGHT) / 2);
          const dim = selectedGroup && span.group !== selectedGroup;
          const cls = [
            'gpu-span-bar',
            seriesClass(span.color_index),
            span.active ? 'is-active' : '',
            span.outside ? 'is-outside' : '',
            dim ? 'is-dim' : '',
          ].filter(Boolean).join(' ');
          const rect = svgEl('rect', {
            x: clampedX.toFixed(2),
            y: y,
            width: w.toFixed(2),
            height: BAR_HEIGHT,
            rx: 1.5,
            'vector-effect': 'non-scaling-stroke',
          }, cls);
          const titleEl = svgEl('title');
          titleEl.textContent = describeSpan(span);
          rect.appendChild(titleEl);
          rect.addEventListener('mouseenter', () => setInspector(inspector, span));
          rect.addEventListener('mouseleave', () => setInspector(inspector, null));
          svg.appendChild(rect);
        });

        if (isToday && data.now_seconds <= dayLen) {
          const nowX = ((data.now_seconds / dayLen) * VIEW_WIDTH).toFixed(2);
          svg.appendChild(svgEl('line', {
            x1: nowX, y1: 0, x2: nowX, y2: svgHeight,
            'vector-effect': 'non-scaling-stroke',
          }, 'gpu-now-line'));
        }

        trackWrap.appendChild(svg);
        trackWrap.addEventListener('click', toggleDay);
        row.appendChild(trackWrap);

        let totalText;
        if (!day.recorded && day.runs === 0) {
          totalText = 'unrecorded';
        } else if (selectedGroup) {
          const match = (day.by_group || []).find(g => g.name === selectedGroup);
          totalText = match ? fmtDuration(match.seconds) : '\u2014';
        } else {
          totalText = day.runs > 0 ? fmtDuration(day.active_seconds) : 'idle';
        }
        row.appendChild(el('div', 'gpu-day-total gpu-num', totalText));
        grid.appendChild(row);

        if (isExpanded) {
          grid.appendChild(buildDayDetail(day));
        }
      });

      body.appendChild(grid);
      body.appendChild(inspector);
      card.appendChild(body);
      container.appendChild(card);
    }

    load(false);
  }

  document.addEventListener('DOMContentLoaded', initGpuUsageCard);
})();
