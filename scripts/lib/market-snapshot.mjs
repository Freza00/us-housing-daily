import { createHash } from 'node:crypto';
import { safeEvent, confirmed } from '../../public/daily-cards.mjs';
import { beijingDateStr } from './dates.mjs';
import { supersededMbaHolidayFx } from './market-calendar-official.mjs';

const DAY = 86_400_000;
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const sameMeasure = (a,b) => a.code === b.code && a.series === b.series && a.unit === b.unit;
const samePeriod = (a,b) => a.period && b.period ? a.period === b.period : a.scheduled_at === b.scheduled_at;
const sameRelease = (a,b) => sameMeasure(a,b)
  && (a.adjustment === b.adjustment || (b.adjustment == null && a.scheduled_at === b.scheduled_at))
  && a.stage === b.stage && samePeriod(a,b);
const sameConfirmedSeries = (a,b) => sameMeasure(a,b)
  && (a.adjustment ?? null) === (b.adjustment ?? null)
  && (a.stage ?? null) === (b.stage ?? null) && samePeriod(a,b);
const unavailable = { text: '重要数据发布日程暂未核实。', text_en: 'The upcoming release schedule could not be verified.' };

const releaseDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });
const monthNames = 'January February March April May June July August September October November December'.split(' ');
const monthWord = monthNames.map(month => month.length > 3 ? month.slice(0,3) + '(?:' + month.slice(3) + ')?' : month).join('|');

// A late official confirmation can add precision without constituting new news.
// Only recognize an exact weekly MBA observation if the source excerpt AND the
// published Chinese card both contain the same period, signed value and SA basis.
// This is intentionally limited to the observed recurring Market Composite case.
export function verifiedMbaApplicationCard(item) {
  if (!item || !Number.isFinite(item.published_at) || !/\b(?:mortgage|loan) applications?\b/i.test(item.title || '')) return null;
  const source = String(item.description || '').slice(0, 1800);
  const pattern = new RegExp('\\b(?:for the )?week ending (' + monthWord + ')\\.?\\s+(\\d{1,2})(?:,?\\s+(20\\d{2}))?,?\\s+the Mortgage Bankers Association[’\']s Market Composite Index(?:\\s*[—–-]\\s*a measure of total mortgage loan application volume\\s*[—–-]|\\s*\\(a measure of total mortgage loan application volume\\))?\\s*(decreased|increased|fell|rose)\\s+(\\d+(?:\\.\\d+)?)\\s*(?:%|percent\\b)\\s+on a seasonally adjusted basis from one week earlier\\b','i');
  const match = pattern.exec(source);
  if (!match) return null;
  const published = releaseDay.format(item.published_at), month = monthNames.findIndex(name=>name.toLowerCase().startsWith(match[1].toLowerCase()))+1;
  const day = Number(match[2]);
  let year = Number(match[3] || published.slice(0,4));
  const iso = y => [y,String(month).padStart(2,'0'),String(day).padStart(2,'0')].join('-');
  if (!match[3] && iso(year)>published) year--;
  const period = iso(year), parsed = Date.parse(period);
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString().slice(0,10)!==period || period>=published) return null;
  const value = Number(match[5]) * (/decreased|fell/i.test(match[4]) ? -1:1);
  const rendered = (String(item.title_zh||'')+' '+String(item.summary_zh||'')).replace(/\s+/g,'');
  const zh = new RegExp('(?:截至)?'+month+'月'+day+'日当周[，,]?(?:美国)?(?:按揭|房贷|抵押贷款)申请(?:总量|总数|量)经季调(?:较前周|环比)(下降|减少|下跌|降|上涨|增加|上升|涨)(\\d+(?:\\.\\d+)?)%');
  const chinese = zh.exec(rendered);
  if (!chinese || Number(chinese[2]) * (/下降|减少|下跌|降/.test(chinese[1])?-1:1)!==value) return null;
  return { code:'mba', series:'applications-wow', period, adjustment:'sa', unit:'%', actual:value, release_day:published };
}

export function previouslyCoveredLateMarketRows(rows = [], recent = []) {
  const covered = [];
  for (const row of rows) {
    if (row?.code!=='mba' || row.series!=='applications-wow' || row.adjustment!=='sa'
        || row.stage!=null || row.unit!=='%' || row.late_confirmation!==true || row.source!=='MBA' || !confirmed(row)) continue;
    let url;
    try { url = new URL(row.source_url); } catch { continue; }
    const date = /^\/news-and-research\/newsroom\/news\/(\d{4})\/(\d{2})\/(\d{2})\/mortgage-applications-[^/]+\/?$/i.exec(url.pathname);
    if (!/(^|\.)mba\.org$/.test(url.hostname) || !date || date.slice(1).join('-')!==row.release_day) continue;
    const prior=recent.find(item=>item.verified_market_observation &&
      ['code','series','period','adjustment','unit','release_day'].every(key=>item.verified_market_observation[key]===row[key])
      && item.verified_market_observation.actual===Number(row.actual));
    if (prior) covered.push({ row_id:row.id, prior_date:prior.date, prior_item_id:prior.id });
  }
  return covered;
}

function validSameCutoff(previous, upper) {
  if (previous?.kind !== 'daily' || previous.window?.upper !== upper
      || (previous.edition?.cutoff_upper ?? upper) !== upper || !previous.data_quality) return null;
  try { assertMarketSnapshot(previous); }
  catch { return null; }
  return previous;
}

// Freeze all observations before reserving daily slots by release, independently of model output.
export async function freezeMarket({window, previous, collect, outlook}) {
  const upper = window.upper;
  // An acquisition watermark can have advanced during an unsuccessful build. Use the last delivered cutoff.
  const last = previous?.edition?.cutoff_upper ?? previous?.window?.upper;
  const normalLower = upper - (new Date(upper + 8 * 3600_000).getUTCDay() === 1 ? 3 : 1) * DAY;
  const sameCutoff = last === upper || previous?.window?.upper === upper;
  const retained = validSameCutoff(previous, upper);
  const previousForPending = sameCutoff ? retained : previous;
  const lower = Math.min(normalLower, Number.isFinite(last) && last < upper ? last : window.lower,
    retained?.data_quality.lower ?? upper);
  const priorPending = (previousForPending?.data_pending || []).filter(safeEvent).filter(x => x.scheduled_at < upper && !supersededMbaHolidayFx(x, upper - 1));
  const priorLate = (retained?.hard_data || []).filter(x => x.late_confirmation === true);
  const rechecks = [...priorPending, ...priorLate];
  const pendingIds = new Set(priorPending.map(x => x.id));
  // Never expire an unconfirmed release. Query recent dates first and isolate older gaps
  // so that one stale series cannot invalidate the provider's 120-day request window.
  const raw = [], failures = [];
  const read = async (from, to) => {
    let result;
    const recheck = rechecks.filter(x => x.scheduled_at >= from && x.scheduled_at <= to);
    try { result = await collect({ from:beijingDateStr(from), to:beijingDateStr(to), now:upper-1, recheck }); }
    catch { result = null; }
    if (Array.isArray(result?.events)) raw.push(...result.events);
    else failures.push({source:'calendar', code:'unavailable'});
    if (Array.isArray(result?.errors)) failures.push(...result.errors);
  };
  const first = Math.min(lower, ...rechecks.map(x => x.scheduled_at));
  let start = Math.max(first, upper - 37 * DAY);
  await read(start, upper + 30 * DAY);
  const recentVisible = raw.length > 0;
  while (first < start) {
    const before = start;
    const needs = rechecks.filter(x => x.scheduled_at < before).map(x => x.scheduled_at);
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
  for (const row of [...priorPending, ...(previousForPending?.release_schedule || [])]) {
    if (!safeEvent(row) || events.has(row.id) || row.scheduled_at >= upper || supersededMbaHolidayFx(row, upper - 1)) continue;
    const matches = [...events.values()].filter(x => sameRelease(x,row));
    const replacement = matches.length === 1 ? matches[0] : null;
    if (replacement && pendingIds.has(row.id)) pendingIds.add(replacement.id);
    if (!replacement) events.set(row.id, { ...row, actual: null, status: 'pending' });
  }
  // A retry can lose individual observations even when the provider still returns some rows.
  // Keep confirmed values with their own series, adjustment and release stage.
  const lateIds = new Set();
  let carried = false;
  const saved = retained ? [...retained.hard_data, ...retained.release_schedule] : [];
  const reservedIds = new Set(saved.map(x => x.id));
  for (const row of saved) {
    const matches = [...events.values()].filter(x =>
      (x.id === row.id || !reservedIds.has(x.id)) && sameConfirmedSeries(x, row));
    const eligible = matches.filter(x => row.status === 'scheduled'
      ? (x.status === 'scheduled' && x.scheduled_at >= upper && x.scheduled_at < upper + 30 * DAY)
        || (confirmed(x) && x.scheduled_at >= lower && x.scheduled_at < upper)
      : confirmed(x) && x.scheduled_at < upper && (x.scheduled_at >= lower || row.late_confirmation === true));
    const newer = eligible.find(x => x.id === row.id) ?? eligible[0];
    const chosen = newer ?? row;
    for (const match of matches) events.delete(match.id);
    events.set(chosen.id, chosen);
    reservedIds.add(chosen.id);
    if (!newer) carried = true;
    if (row.late_confirmation === true) lateIds.add(chosen.id);
  }
  if (carried) problems.push('calendar/retained_same_cutoff');
  const hard_data = [], data_pending = [], release_schedule = [];
  for (const row of [...events.values()].sort((a,b) => a.scheduled_at - b.scheduled_at || a.id.localeCompare(b.id))) {
    if (row.scheduled_at >= upper) {
      if (row.scheduled_at < upper + 30 * DAY && row.status === 'scheduled') release_schedule.push({ ...row, actual: null });
      continue;
    }
    if (row.scheduled_at < lower && !pendingIds.has(row.id) && !lateIds.has(row.id)) continue;
    if (confirmed(row)) hard_data.push({ ...row, ...(row.scheduled_at < lower || lateIds.has(row.id) ? { late_confirmation: true } : {}) });
    else data_pending.push({ ...row, actual: null, status: 'pending' });
  }
  const status = !carried && (!recentVisible || !events.size) ? 'unavailable'
    : (errors || carried || !release_schedule.length || data_pending.length) ? 'partial' : 'complete';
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
