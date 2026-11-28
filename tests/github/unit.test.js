'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const GC = require('../../github-common.js');

test('normalizeGithubUsername strips URLs, @ prefixes, and trailing slashes', () => {
  assert.equal(GC.normalizeGithubUsername('ernop'), 'ernop');
  assert.equal(GC.normalizeGithubUsername('@ernop'), 'ernop');
  assert.equal(GC.normalizeGithubUsername('https://github.com/DarraghGriffin/'), 'DarraghGriffin');
  assert.equal(GC.normalizeGithubUsername('http://github.com/zeux?tab=repositories'), 'zeux');
  assert.equal(GC.normalizeGithubUsername('   '), '');
});

test('extractContribWindow aligns to 53-week Sunday grid and preserves all-years totals', () => {
  // 2026-11-28 is a Saturday (dow=6), so 52 weeks + 7 days = 371 days starting 2025-11-23.
  const payload = {
    total: { '2024': 100, '2025': 300, '2026': 500 },
    contributions: [
      { date: '2026-11-28', count: 12, level: 2 },
      { date: '2026-11-27', count: 8, level: 1 },
      { date: '2025-11-23', count: 5, level: 1 },
      { date: '2025-11-22', count: 99, level: 4 }, // 1 day before window -> excluded from lastYear
      { date: '2026-12-31', count: 77, level: 4 }, // future -> excluded from lastYear
    ],
  };

  const now = new Date('2026-11-28T19:00:00Z');
  const win = GC.extractContribWindow(payload, now);

  assert.equal(win.startDate, '2025-11-23');
  assert.equal(win.endDate, '2026-11-28');
  assert.equal(win.dailyCounts.length, 371);
  assert.equal(win.dailyCounts[0], 5);
  assert.equal(win.dailyCounts[369], 8);
  assert.equal(win.dailyCounts[370], 12);
  assert.equal(win.lastYear, 25);
  assert.equal(win.allTime, 900);
  assert.deepEqual(win.yearlyTotals, { '2024': 100, '2025': 300, '2026': 500 });
});

test('computeUserMetrics derives streaks, trends, peak day, weekday averages, and weekly buckets', () => {
  // 21 days (3 full Sunday-Saturday weeks)
  const dailyCounts = [
    // Week 0: 0, 2, 0, 4, 0, 0, 0 -> sum 6
    0, 2, 0, 4, 0, 0, 0,
    // Week 1: 1, 1, 1, 1, 1, 0, 0 -> sum 5 (longest streak so far: 5)
    1, 1, 1, 1, 1, 0, 0,
    // Week 2: 0, 3, 5, 10, 4, 2, 0 -> sum 24 (today=0, yesterday=2 -> current streak 5!)
    0, 3, 5, 10, 4, 2, 0,
  ];
  const m = GC.computeUserMetrics({
    startDate: '2026-11-08', // Sunday
    dailyCounts,
    lastYear: 35,
    allTime: 120,
  });

  assert.equal(m.today, 0);
  assert.equal(m.d7, 24);
  assert.equal(m.prevD7, 5);
  assert.equal(m.d7Trend, 1);
  assert.equal(m.d30, 35);
  assert.equal(m.activeDays, 12);
  assert.equal(m.currentStreak, 5); // tolerates today=0 when yesterday was active
  assert.equal(m.longestStreak, 5);
  assert.equal(m.peakDay, 10);
  assert.equal(m.peakDate, '2026-11-25'); // index 17 from 2026-11-08
  assert.equal(m.weeklyBuckets.length, 3);
  assert.deepEqual(m.weeklyBuckets.map(b => b.count), [6, 5, 24]);
  assert.equal(m.weekdayTotals[3], 15); // Wednesdays: 4 + 1 + 10
});

test('summarizeRepos extracts languages from original repos, total stars, and top pushed + starred', () => {
  const raw = [
    { name: 'a', full_name: 'u/a', html_url: 'https://github.com/u/a', description: 'Alpha', language: 'Python', stargazers_count: 2, forks_count: 1, fork: false, pushed_at: '2026-11-28T00:00:00Z', owner: { avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' } },
    { name: 'b', full_name: 'u/b', html_url: 'https://github.com/u/b', description: 'Forked', language: 'Rust', stargazers_count: 999, forks_count: 50, fork: true, pushed_at: '2026-11-27T00:00:00Z' },
    { name: 'c', full_name: 'u/c', html_url: 'https://github.com/u/c', description: 'Big', language: 'Python', stargazers_count: 500, forks_count: 20, fork: false, pushed_at: '2024-01-01T00:00:00Z' },
    { name: 'd', full_name: 'u/d', html_url: 'https://github.com/u/d', description: 'JS tool', language: 'JavaScript', stargazers_count: 10, forks_count: 0, fork: false, pushed_at: '2026-11-20T00:00:00Z' },
  ];
  const res = GC.summarizeRepos(raw);
  assert.equal(res.avatarUrl, 'https://avatars.githubusercontent.com/u/1?v=4');
  assert.equal(res.repoStats.ownedCount, 4);
  assert.equal(res.repoStats.originalCount, 3);
  assert.equal(res.repoStats.totalStars, 512); // excludes fork's 999 stars
  assert.deepEqual(res.repoStats.languages, [
    { name: 'Python', count: 2 },
    { name: 'JavaScript', count: 1 },
  ]);
  assert.equal(res.repos[0].name, 'a');
  assert.ok(res.repos.some(r => r.name === 'c'));
});

test('summarizeEvents sorts newest-first and groups same-day pushes to the same repo/branch', () => {
  const raw = [
    { type: 'PushEvent', created_at: '2026-11-26T12:00:00Z', repo: { name: 'u/r1' }, payload: { ref: 'refs/heads/main', before: 'aaaaaaa1111', head: 'bbbbbbb2222' } },
    { type: 'PushEvent', created_at: '2026-11-26T15:00:00Z', repo: { name: 'u/r1' }, payload: { ref: 'refs/heads/main', before: 'bbbbbbb2222', head: 'ccccccc3333' } },
    { type: 'PullRequestEvent', created_at: '2026-11-27T10:00:00Z', repo: { name: 'org/r2' }, payload: { action: 'closed', number: 42, pull_request: { merged: true, title: 'Fix renderer', html_url: 'https://github.com/org/r2/pull/42' } } },
  ];
  const events = GC.summarizeEvents(raw);
  assert.equal(events.length, 2);
  assert.equal(events[0].verb, 'Merged PR');
  assert.equal(events[0].detail, '#42 Fix renderer');
  assert.equal(events[1].verb, 'Pushed 2\u00d7');
  assert.equal(events[1].count, 2);
  assert.equal(events[1].url, 'https://github.com/u/r1/compare/aaaaaaa...ccccccc');
});

test('fmtCompactCount preserves magnitude decimals for thousands', () => {
  assert.equal(GC.fmtCompactCount(0), '0');
  assert.equal(GC.fmtCompactCount(570), '570');
  assert.equal(GC.fmtCompactCount(1000), '1.0k');
  assert.equal(GC.fmtCompactCount(1438), '1.4k');
  assert.equal(GC.fmtCompactCount(6044), '6.0k');
});

test('fmtRelTime distinguishes minutes (min) from months (mo)', () => {
  const now = Date.parse('2026-11-28T19:00:00Z');
  assert.equal(GC.fmtRelTime('2026-11-28T18:45:00Z', now), '15min');
  assert.equal(GC.fmtRelTime('2026-11-28T16:00:00Z', now), '3h');
  assert.equal(GC.fmtRelTime('2026-11-25T19:00:00Z', now), '3d');
  assert.equal(GC.fmtRelTime('2026-09-20T19:00:00Z', now), '2mo');
});

test('AMO security hygiene: no innerHTML, no inline styles, no inline event handlers in new GitHub scripts', () => {
  const root = path.resolve(__dirname, '..', '..');
  for (const rel of ['github-common.js', 'github-activity.js', 'background.js']) {
    const src = fs.readFileSync(path.join(root, rel), 'utf8');
    const codeOnly = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal(/\binnerHTML\b/.test(codeOnly), false, `${rel} must not use innerHTML`);
    assert.equal(/\.style\./.test(codeOnly), false, `${rel} must not set inline .style.*`);
    assert.equal(/setAttribute\(\s*['"]style['"]/.test(codeOnly), false, `${rel} must not set style attribute`);
  }
});
