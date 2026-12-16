import { createHash } from 'node:crypto';
import { beijingDateStr } from './dates.mjs';

const DAY = 86_400_000;
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const numberPresent = value => (typeof value === 'string' || typeof value === 'number')
  && /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?%?$/.test(String(value).trim())
  && Number.isFinite(Number(String(value).trim().replaceAll(',', '').replace(/%$/, '')));
const validUrl = url => {
  try {
    const u = new URL(url);
    return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password
      && ![...u.searchParams.keys()].some(key => /token|api.?key|secret|password/i.test(key));
  } catch { return false; }
};
function safeEvent(row) {
  return row && ['id','code','name_zh','name_en','source','source_url'].every(k => typeof row[k] === 'string' && row[k].trim())
    && validUrl(row.source_url) && (!row.schedule_source_url || validUrl(row.schedule_source_url))
    && Number.isFinite(row.scheduled_at) && row.scheduled_at > 0;
}
function confirmed(row) {
  const bounds = row.code === 'fed' && row.series === 'target-range' && /^(\d+(?:\.\d+)?)–(\d+(?:\.\d+)?)$/.exec(row.actual);
  return row.status === 'published' && (numberPresent(row.actual) || (bounds && +bounds[1] <= +bounds[2])
    || (row.code === 'fomc-minutes' && row.actual == null));
}
const sameRelease = (a,b) => a.code === b.code && a.series === b.series && a.unit === b.unit
  && (a.adjustment === b.adjustment || (b.adjustment == null && a.scheduled_at === b.scheduled_at))
  && a.stage === b.stage
  && (a.period && b.period ? a.period === b.period : a.scheduled_at === b.scheduled_at);
const unavailable = { text: '重要数据发布日程暂未核实。', text_en: 'The upcoming release schedule could not be verified.' };

// A separate edition section keeps every reported observation out of model selection and news quotas.
export async function freezeMarket({window, previous, collect, outlook}) {
  const upper = window.upper;
  // An acquisition watermark can have advanced during an unsuccessful build. Use the last delivered cutoff.
  const last = previous?.edition?.cutoff_upper ?? previous?.window?.upper;
  const normalLower = upper - (new Date(upper + 8 * 3600_000).getUTCDay() === 1 ? 3 : 1) * DAY;
  const lower = Math.min(normalLower, Number.isFinite(last) && last < upper ? last : window.lower);
  const priorPending = (previous?.data_pending || []).filter(safeEvent).filter(x => x.scheduled_at < upper);
  const pendingIds = new Set(priorPending.map(x => x.id));
  // Never expire an unconfirmed release. Query recent dates first and isolate older gaps
  // so that one stale series cannot invalidate the provider's 120-day request window.
  const raw = [], failures = [];
  const read = async (from, to) => {
    let result;
    const recheck = priorPending.filter(x => x.scheduled_at >= from && x.scheduled_at <= to);
    try { result = await collect({ from:beijingDateStr(from), to:beijingDateStr(to), now:upper-1, recheck }); }
    catch { result = null; }
    if (Array.isArray(result?.events)) raw.push(...result.events);
    else failures.push({source:'calendar', code:'unavailable'});
    if (Array.isArray(result?.errors)) failures.push(...result.errors);
  };
  const first = Math.min(lower, ...priorPending.map(x => x.scheduled_at));
  let start = Math.max(first, upper - 37 * DAY);
  await read(start, upper + 30 * DAY);
  const recentVisible = raw.length > 0;
  while (first < start) {
    const before = start;
    const needs = priorPending.filter(x => x.scheduled_at < before).map(x => x.scheduled_at);
    const end = lower < before ? before - 1 : Math.max(...needs);
    start = Math.max(first, end - 37 * DAY);
    await read(start, end);
  }
  let errors = failures.length;
  const problems = [...new Set(failures.map(e => {
    const source = /^[\w .&-]{1,55}$/.test(e?.source || '') ? e.source : 'calendar';
    const code = /^[a-z_0-9]{1,45}$/.test(e?.code || '') ? e.code : 'unavailable';
    return source + '/' + code;
  }))];
  const events = new Map();
  for (const row of raw) {
    if (!safeEvent(row)) { errors++; if (!problems.includes('calendar/invalid_event')) problems.push('calendar/invalid_event'); continue; }
    const prior = events.get(row.id);
    if (prior && confirmed(prior) && !confirmed(row)) continue;
    events.set(row.id, row);
  }
  // Previously announced events stay visible as pending when a provider is temporarily unavailable.
  for (const row of [...priorPending, ...(previous?.release_schedule || [])]) {
    if (!safeEvent(row) || events.has(row.id) || row.scheduled_at >= upper) continue;
    const matches = [...events.values()].filter(x => sameRelease(x,row));
    const replacement = matches.length === 1 ? matches[0] : null;
    if (replacement && pendingIds.has(row.id)) pendingIds.add(replacement.id);
    if (!replacement) events.set(row.id, { ...row, actual: null, status: 'pending' });
  }
  const hard_data = [], data_pending = [], release_schedule = [];
  for (const row of [...events.values()].sort((a,b) => a.scheduled_at - b.scheduled_at || a.id.localeCompare(b.id))) {
    if (row.scheduled_at >= upper) {
      if (row.scheduled_at < upper + 30 * DAY && row.status === 'scheduled') release_schedule.push({ ...row, actual: null });
      continue;
    }
    if (row.scheduled_at < lower && !pendingIds.has(row.id)) continue;
    if (confirmed(row)) hard_data.push({ ...row, ...(row.scheduled_at < lower ? { late_confirmation: true } : {}) });
    else data_pending.push({ ...row, actual: null, status: 'pending' });
  }
  const status = !recentVisible || !events.size ? 'unavailable' : (errors || !release_schedule.length || data_pending.length) ? 'partial' : 'complete';
  const fixedOutlook = release_schedule.length ? outlook(release_schedule, { now: upper - 1 }) : unavailable;
  const data_quality = { status, lower, cutoff: upper, errors, problems, confirmed: hard_data.length, pending: data_pending.length,
    fingerprint: digest([hard_data, data_pending, release_schedule, fixedOutlook]) };
  return { hard_data, data_pending, release_schedule, data_quality, fixedOutlook };
}

export function assertMarketSnapshot(issue, frozen) {
  const {hard_data, data_pending, data_quality:q, release_schedule, market_outlook} = issue;
  if (frozen && (q?.fingerprint !== frozen.data_quality?.fingerprint || digest(q ?? null) !== digest(frozen.data_quality ?? null))) {
    throw new Error('Missing or modified frozen daily market snapshot');
  }
  if ([hard_data, data_pending, q, release_schedule, market_outlook].every(x => x === undefined)) return;
  if (issue.kind !== 'daily' || !q || !['complete','partial','unavailable'].includes(q.status)
      || !Number.isFinite(q.lower) || q.lower >= q.cutoff || q.cutoff !== issue.window.upper
      || ![hard_data, data_pending, release_schedule].every(Array.isArray)
      || hard_data.length !== q.confirmed || data_pending.length !== q.pending
      || !market_outlook?.text?.trim() || !market_outlook?.text_en?.trim()
      || (issue.executive_summary && digest(issue.executive_summary.outlook || null) !== digest(market_outlook))
      || digest([hard_data, data_pending, release_schedule, market_outlook]) !== q.fingerprint) {
    throw new Error('Daily market snapshot or outlook does not match the frozen edition');
  }
  const ids = new Set();
  for (const rows of [hard_data, data_pending, release_schedule]) for (const row of rows) {
    if (!safeEvent(row) || ids.has(row.id) ||
        (rows === release_schedule ? row.scheduled_at < q.cutoff || row.scheduled_at >= q.cutoff + 30 * DAY || row.status !== 'scheduled'
          : row.scheduled_at >= q.cutoff || (rows === hard_data && row.scheduled_at < q.lower && row.late_confirmation !== true))
        || (rows === data_pending && row.status !== 'pending')
        || (rows === hard_data ? !confirmed(row) : row.actual !== null)) throw new Error('Invalid daily market observation');
    ids.add(row.id);
  }
}
