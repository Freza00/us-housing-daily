import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildWindow, etMidnight } from '../lib/calendar.mjs';
import { usHolidaysInWindow, dailyWindowContext } from '../lib/release-calendar.mjs';
import { dailySelectionHealth } from '../lib/editorial-coverage.mjs';
import { checkPublication } from '../check-publication.mjs';
import { buildWeeklyHealth, formatWeeklyHealth } from '../weekly-health.mjs';
import { digest, validateIssue } from '../lib/issue-contract.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const archive = async date => JSON.parse(await fs.readFile(new URL('../../data/' + date + '.json', import.meta.url)));
const dailyWindow = date => buildWindow('daily', new Date(date + 'T09:00:00+08:00'));
const fixture = (window, selected, coverage_status = 'complete', coverage_reasons = []) => ({
  kind: 'daily', window, selection_target: 20, selection_count: selected, selection_shortfall: 20 - selected,
  items: Array.from({ length: selected }, () => ({})), coverage_status, coverage_reasons,
});

test('actual Christmas week: federal closure on the 24th and Christmas Day on the 25th, not Beijing issue dates', async () => {
  const eve = await archive('2026-12-25');
  const monday = await archive('2026-12-28');
  assert.equal(dailySelectionHealth(eve).calendar, 'holiday');
  assert.equal(dailySelectionHealth(eve).status, 'holiday_shortfall');
  assert.deepEqual(dailySelectionHealth(eve).holidays.map(h => h.date), ['2026-12-24']);
  assert.equal(dailySelectionHealth(monday).calendar, 'holiday');
  assert.deepEqual(dailySelectionHealth(monday).holidays.map(h => h.date), ['2026-12-25']);
  assert.equal(dailySelectionHealth(monday).business_days, 0);
  assert.equal(dailySelectionHealth(monday).weekend_days, 2);
  assert.equal(dailySelectionHealth(monday).target, 20);
  assert.equal(dailySelectionHealth(monday).selected, 5);
  assert.equal(dailySelectionHealth(monday).shortfall, 15);
  assert.equal(dailySelectionHealth(monday).status, 'coverage_incomplete');
  assert.deepEqual(dailySelectionHealth(monday).coverage_reasons, ['snapshot_gap', 'required_source']);
  assert.equal(monday.publication_status, 'degraded');
  assert.equal(monday.content_status, 'passed');
  assert.equal(usHolidaysInWindow(dailyWindow('2027-12-24')), null);
  // The 2027 observed Christmas holiday is already covered by the regular rule; no annual extra closure.
  assert.deepEqual(usHolidaysInWindow(dailyWindow('2027-12-27')).holidays.map(h => h.name), ['Christmas Day']);
});

test('normal weekday and ordinary Monday retain the 20-item target; a weekend-only interval is distinct', () => {
  for (const date of ['2026-12-21', '2026-12-29']) {
    const issue = fixture(dailyWindow(date), 5);
    assert.equal(dailySelectionHealth(issue).calendar, 'regular');
    assert.equal(dailySelectionHealth(issue).status, 'ordinary_shortfall');
    assert.equal(dailySelectionHealth(issue).shortfall, 15);
    assert.equal(dailySelectionHealth(issue).business_days, 1);
  }
  const weekend = fixture({ lower: etMidnight('2026-12-19'), upper: etMidnight('2026-12-21') }, 5);
  assert.equal(dailySelectionHealth(weekend).calendar, 'weekend');
  assert.equal(dailySelectionHealth(weekend).status, 'weekend_shortfall');
  const holidayNoon = etMidnight('2026-12-25') + 12 * 3600000;
  assert.equal(dailyWindowContext({ lower: holidayNoon - 3600000, upper: holidayNoon }).calendar, 'unknown');
  assert.equal(dailyWindowContext({ lower: holidayNoon, upper: holidayNoon + 3600000 }).calendar, 'holiday');
});

test('holiday cannot erase any real coverage defect or missing evidence, on-target cannot erase a source defect', () => {
  const holiday = dailyWindow('2026-12-28');
  assert.equal(dailySelectionHealth(fixture(holiday, 5)).status, 'holiday_shortfall');
  assert.equal(dailySelectionHealth(fixture(holiday, 5, 'degraded', ['required_source'])).status, 'coverage_incomplete');
  const mixed = { ...fixture(holiday, 5), _diagnostics: { required_source_problems: ['har'] } };
  assert.equal(dailySelectionHealth(mixed).status, 'coverage_incomplete');
  const full = dailySelectionHealth(fixture(holiday, 20, 'degraded', ['required_source']));
  assert.equal(full.status, 'target_met'); assert.equal(full.coverage, 'incomplete');
  assert.equal(dailySelectionHealth(fixture(holiday, 5, undefined, null)).status, 'unverified_shortfall');
  assert.equal(dailySelectionHealth({ ...fixture(holiday, 5), selection_shortfall: 0 }), null);
  assert.equal(dailySelectionHealth({ ...fixture(holiday, 5), kind: 'weekly' }), null);
});

test('daily publication check exposes exact archived counts and holiday context without changing delivery or issue', async () => {
  const issue = await archive('2026-12-28');
  validateIssue(issue);
  const before = digest(issue);
  const result = await checkPublication({ candidate: issue, now: new Date('2026-12-28T09:00:00+08:00'), host: 'https://fixture.invalid',
    fetchImpl: async url => new Response(new URL(url).pathname === '/' ? '<script id="initial-data" type="application/json">' + JSON.stringify(issue) + '</script>'
      : url.endsWith('/dates.json') ? JSON.stringify([issue.date]) : JSON.stringify(issue)) });
  assert.equal(result.state, 'online_verified'); assert.equal(result.action, 'none');
  assert.deepEqual(result.selection_health, dailySelectionHealth(issue));
  assert.equal(digest(issue), before);
  const stale = await checkPublication({ candidate: issue, now: new Date('2026-12-29T09:00:00+08:00'), runs: [] });
  assert.equal(stale.latest_state, 'stale'); assert.equal(stale.selection_health, null);
});

test('weekly health distinguishes an actual holiday shortage from the lagging required-source coverage', async () => {
  const prev = await buildWeeklyHealth({ root: ROOT, now: Date.parse('2026-12-28T16:00:00+08:00'), week: '2026-12-21' });
  const current = await buildWeeklyHealth({ root: ROOT, now: Date.parse('2026-12-28T16:00:00+08:00'), week: '2026-12-28' });
  assert.equal(prev.issues.find(row => row.kind === 'daily' && row.period === '2026-12-25').metrics.selection_health.status, 'holiday_shortfall');
  assert.match(formatWeeklyHealth(prev), /12-25 假期 平安夜（联邦机构休假） 17\/20（假期窗口低于软目标/);
  assert.match(formatWeeklyHealth(current), /12-28 假期 美国圣诞节 5\/20（存在覆盖缺口，不能将短缺仅归因于日历/);
});
