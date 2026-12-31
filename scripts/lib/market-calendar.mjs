import { collectFxCalendar } from './fx-calendar.mjs';
import { officialActuals, officialSchedules, supersededMbaHolidayFx } from './market-calendar-official.mjs';
import { fredActuals, fredSchedules } from './market-calendar-fred.mjs';
import {
  DAY_MS, MONTHS, OBSERVATION_LOOKBACK_MS, beijingDateStr, calendarError, createCalendarReader, isoDay, localDay, numberText, scheduledAt, shiftDay
} from './market-calendar-utils.mjs';

const DEFAULTS = {
  fed: ['美联储利率决议', 'FOMC Rate Decision', 'target-range', '%'],
  'fomc-minutes': ['FOMC 会议纪要', 'FOMC Minutes', 'release', null],
  cpi: ['CPI', 'CPI', 'mom', '%', 'sa'],
  'core-cpi': ['核心 CPI', 'Core CPI', 'mom', '%', 'sa'],
  pce: ['PCE 物价指数', 'PCE Price Index', 'mom', '%', 'sa'],
  'core-pce': ['核心 PCE 物价指数', 'Core PCE Price Index', 'mom', '%', 'sa'],
  ppi: ['PPI', 'PPI', 'mom', '%', 'sa'],
  payrolls: ['非农就业变动', 'Nonfarm Payrolls Change', 'change', '千人', 'sa'],
  unemployment: ['失业率', 'Unemployment Rate', 'rate', '%', 'sa'],
  jolts: ['JOLTS 职位空缺', 'JOLTS Job Openings', 'level', '千个', 'sa'],
  claims: ['初请失业金人数', 'Initial Jobless Claims', 'initial', '千人', 'sa'],
  gdp: ['实际 GDP', 'Real GDP', 'annualized-qoq', '%', 'sa'],
  retail: ['零售销售', 'Retail Sales', 'mom', '%', 'sa'],
  sentiment: ['消费者信心指数', 'Consumer Sentiment', 'index', '点'],
  starts: ['新屋开工', 'Housing Starts', 'annualized-level', '千户', 'sa'],
  permits: ['营建许可', 'Building Permits', 'annualized-level', '千户', 'sa'],
  completions: ['新屋竣工', 'Housing Completions', 'annualized-level', '千户', 'sa'],
  'new-sales': ['新屋销售', 'New Home Sales', 'annualized-level', '千户', 'sa'],
  'existing-sales': ['成屋销售', 'Existing-Home Sales', 'annualized-level', '千户', 'sa'],
  'pending-sales': ['成屋签约销售', 'Pending Home Sales', 'mom', '%', 'sa'],
  'case-shiller': ['Case-Shiller 房价指数', 'Case-Shiller Home Price Index', '20-city-yoy', '%', 'nsa'],
  fhfa: ['FHFA 房价指数', 'FHFA House Price Index', 'mom', '%', 'sa'],
  nahb: ['NAHB 住房市场指数', 'NAHB Housing Market Index', 'index', '点'],
  mba: ['MBA 按揭申请', 'MBA Mortgage Applications', 'applications-wow', '%', 'sa'],
  pmms: ['房地美 PMMS 按揭利率', 'Freddie Mac PMMS Mortgage Rate', '30-year-rate', '%'],
  zillow: ['Zillow 住房价值指数', 'Zillow Home Value Index', 'home-value-level', '美元'],
  apartmentlist: ['Apartment List 租金指数', 'Apartment List Rent Index', 'mom', '%']
};
export const MARKET_CALENDAR_CODES = Object.freeze(Object.keys(DEFAULTS));
const HOUSING_COUNTS = new Set(['starts', 'permits', 'completions', 'new-sales', 'existing-sales']);
const PERIOD = /^(?:\d{4}-(?:0[1-9]|1[0-2])|\d{4}-Q[1-4])$/;
const SERIES_LABELS = {
  mom: ['环比', 'MoM'], yoy: ['同比', 'YoY'], qoq: ['季环比', 'QoQ'],
  'annualized-qoq': ['年化季环比', 'Annualized QoQ'], 'annualized-level': ['季调年率', 'SAAR'],
  '20-city-yoy': ['20 城同比', '20-City YoY'], '20-city-mom': ['20 城环比', '20-City MoM'],
  '30-year-rate': ['30 年期', '30-Year'], '15-year-rate': ['15 年期', '15-Year'],
  '1-year-inflation-expectations': ['1 年通胀预期', '1-Year Inflation Expectations'],
  '5-year-inflation-expectations': ['5 年通胀预期', '5-Year Inflation Expectations'],
  'applications-wow': ['周环比', 'WoW'], 'applications-2wow': ['两周变动', 'Two-Week Change'], 'upper-bound': ['上限', 'Upper Bound'],
  'lower-bound': ['下限', 'Lower Bound']
};
const STAGE_LABELS = {
  preliminary: ['初值', 'Preliminary'], second: ['第二次估算', 'Second Estimate'],
  final: ['终值', 'Final'], revised: ['修正值', 'Revised']
};
const caches = new WeakMap();
const FACTORS = {
  '户': [0.001, '千户'], '套': [0.001, '千户'], '千套': [1, '千户'],
  '万户': [10, '千户'], '万套': [10, '千户'], '百万户': [1000, '千户'], '百万套': [1000, '千户'],
  '人': [0.001, '千人'], '万人': [10, '千人'], '百万人': [1000, '千人'],
  '千人': [1, '千人'], '千个': [1, '千个'], '万个': [10, '千个']
};

function validSource(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password
      && ![...parsed.searchParams.keys()].some(key => /token|api.?key|secret|password/i.test(key));
  } catch {
    return false;
  }
}

function normalizedSeries(event, fallback) {
  if (HOUSING_COUNTS.has(event.code) && event.series === 'level' && /万|户|套/.test(event.unit ?? '')) return 'annualized-level';
  return event.series || fallback;
}

function safeValue(value, allowRange) {
  const number = numberText(value);
  if (number != null) return number;
  const range = allowRange && /^(\d+(?:\.\d+)?)\s*[–-]\s*(\d+(?:\.\d+)?)$/.exec(String(value));
  return range && Number(range[1]) <= Number(range[2]) ? range[1] + '–' + range[2] : null;
}

function normalize(event, defaultPriority = 10) {
  const config = DEFAULTS[event?.code];
  if (!config || !Number.isFinite(event.scheduled_at) || !validSource(event.source_url)) return null;
  const [zh, en, fallback, defaultUnit, defaultAdjustment] = config;
  const series = normalizedSeries(event, fallback);
  const adjustment = event.adjustment ?? (series === 'mom' || series === fallback ? defaultAdjustment : null) ?? null;
  const period = PERIOD.test(event.period ?? '') || isoDay(event.period) ? event.period : null;
  let rawUnit = event.code === 'mba' && series === 'release' ? null : event.unit ?? (event.source === 'FX678' ? null : defaultUnit);
  if (rawUnit === '万' && ['payrolls', 'claims'].includes(event.code)) rawUnit = '万人';
  if (rawUnit === '万' && event.code === 'jolts') rawUnit = '万个';
  const [factor, unit] = FACTORS[rawUnit] ?? [1, rawUnit];
  const allowRange = event.code === 'fed' && series === 'target-range';
  const value = input => {
    const parsed = safeValue(input, allowRange);
    return parsed == null || factor === 1 ? parsed : String(Math.round(Number(parsed) * factor * 1e8) / 1e8);
  };
  const stage = STAGE_LABELS[event.stage] ? event.stage : null;
  const labels = [SERIES_LABELS[series], STAGE_LABELS[stage]].filter(Boolean);
  const names = labels.length ? [zh + '（' + labels.map(label => label[0]).join('、') + '）',
    en + ' (' + labels.map(label => label[1]).join(', ') + ')'] : [zh, en];
  return {
    priority: defaultPriority, time_precision: 'minute', ...event, series, adjustment, period, unit, stage,
    actual: value(event.actual), previous: value(event.previous), forecast: value(event.forecast),
    actual_unrevised: value(event.actual_unrevised),
    name_zh: event.name_zh || names[0], name_en: event.name_en || names[1]
  };
}

function eventDay(event) {
  return event.release_day ?? localDay(event.scheduled_at);
}

function samePeriod(a, b) {
  if (a.period === b.period) return Boolean(a.period);
  return a.code === 'fed' && a.period && b.period
    && a.period.slice(0, 7) === b.period.slice(0, 7)
    && (a.period.length === 7 || b.period.length === 7);
}

function compatibleStage(a, b) {
  if (a.stage && b.stage && a.stage !== b.stage) return a.code === 'gdp'
    && (a.stage === 'revised' || b.stage === 'revised') && a.scheduled_at === b.scheduled_at;
  return true;
}

function matchingSchedule(schedules, event) {
  const matches = schedules.filter(candidate => candidate.code === event.code
    && compatibleStage(candidate, event)
    && ((samePeriod(candidate, event) && (candidate.priority >= 30 || eventDay(candidate) === eventDay(event)))
      || (eventDay(candidate) === eventDay(event) && (!candidate.period || !event.period))));
  return matches.find(candidate => candidate.priority >= 30 && event.stage && candidate.stage === event.stage)
    ?? matches[0];
}

function evidenceScore(event) {
  if (event.actual != null || event.published_document) return event.priority;
  return -1;
}

function approximatelyEqual(a, b) {
  if (a === b) return true;
  if (a.includes('–') || b.includes('–')) {
    return a.split('–').map(Number).join(':') === b.split('–').map(Number).join(':');
  }
  return Math.abs(Number(a) - Number(b)) < 1e-8;
}

function canonicalId(event) {
  if (event.recheck_id) return event.recheck_id;
  const date = beijingDateStr(event.scheduled_at);
  return [event.code, event.period || date, event.stage, event.series, event.adjustment,
    // With an explicit reference period the identity survives schedule changes.
    event.period ? null : new Date(event.scheduled_at).toISOString().slice(0, 16)]
    .filter(Boolean).join(':');
}

function sanitize(event, now) {
  const publishedAt = event.time_precision === 'day'
    ? scheduledAt(shiftDay(eventDay(event), 1), '00:00', event.zone) : event.scheduled_at;
  const future = now < (event.confirmed_at ?? publishedAt);
  const actual = future || event.actual_conflict ? null : event.actual;
  const published = !future && (actual != null || event.published_document);
  return {
    id: canonicalId(event), code: event.code, name_zh: event.name_zh, name_en: event.name_en,
    period: event.period, scheduled_at: event.scheduled_at, actual,
    previous: future && event.actual != null ? null : event.previous, forecast: event.forecast,
    unit: event.unit, series: event.series, adjustment: event.adjustment, stage: event.stage,
    source: published ? (event.actual_source ?? event.source) : event.source,
    source_url: published ? (event.actual_url ?? event.source_url) : event.source_url,
    schedule_source: event.source, schedule_source_url: event.source_url,
    time_precision: event.time_precision,
    ...(event.time_precision === 'day' && { release_day: eventDay(event) }),
    status: future ? 'scheduled' : published ? 'published' : 'pending'
  };
}

function addEvent(output, event, errors) {
  const id = canonicalId(event);
  const prior = output.get(id);
  if (!prior) {
    output.set(id, event);
    return;
  }
  const first = evidenceScore(event) > evidenceScore(prior) ? event : prior;
  const second = first === event ? prior : event;
  const compatible = !first.unit || !second.unit || first.unit === second.unit;
  const observation = row => row.actual_source === 'FX678' ? (row.actual_unrevised ?? row.actual) : row.actual;
  const conflict = compatible && first.actual != null && second.actual != null
    && !approximatelyEqual(observation(first), observation(second));
  if (conflict) {
    errors.push({ ...calendarError(first.actual_source ?? first.source, 'actual_conflict', first.actual_url ?? first.source_url),
      event: first.code, period: first.period });
  }
  output.set(id, { ...first,
    actual_conflict: Boolean(first.actual_conflict || second.actual_conflict || (conflict && eventDay(first) === eventDay(second))),
    previous: first.previous ?? (compatible ? second.previous : null),
    forecast: first.forecast ?? (compatible ? second.forecast : null)
  });
}

function mergeSchedules(official, fred, fx, errors) {
  const officialRows = official.sort((a, b) => b.priority - a.priority);
  const schedules = [...officialRows, ...fred].sort((a, b) => b.priority - a.priority);
  const result = new Map();
  for (const event of [...officialRows, ...fx, ...fred]) {
    const authoritativePeriods = officialRows.filter(row => row.code === event.code && row.period
      && row.scheduled_at === event.scheduled_at && compatibleStage(row, event)
      && row.period.length === event.period?.length
      && row.period.includes('-Q') === event.period?.includes('-Q'));
    if (event.source === 'FX678' && authoritativePeriods.length
      && !authoritativePeriods.some(row => samePeriod(row, event))) {
      errors.push({ ...calendarError(event.source, 'schedule_period_conflict', event.source_url),
        event: event.code, period: event.period });
      continue;
    }
    // FRED lists the Census family under a single release ID, including
    // dates on which Census publishes only revised building permits.
    if (event.rid === 27 && ['starts', 'completions'].includes(event.code)
      && officialRows.some(row => row.code === 'permits' && row.stage === 'revised' && eventDay(row) === eventDay(event))
      && !officialRows.some(row => row.code === event.code && eventDay(row) === eventDay(event))) continue;
    const schedule = matchingSchedule(schedules, event) ?? event;
    if (event.priority >= 18 && event.priority < 30 && !event.period && schedule === event
      && officialRows.some(row => row.code === event.code && Boolean(row.period)
        && Math.abs(row.scheduled_at - event.scheduled_at) <= 8 * DAY_MS)) {
      errors.push({ ...calendarError(event.source, 'unmatched_release_date', event.source_url), event: event.code });
      continue;
    }
    const agrees = schedule.scheduled_at === event.scheduled_at;
    const verifiedPeriod = samePeriod(schedule, event) || (!schedule.period && Boolean(event.period));
    const losesClock = schedule.time_precision === 'day' && event.time_precision === 'minute'
      && eventDay(schedule) === eventDay(event);
    const precision = losesClock ? 'minute' : schedule.time_precision;
    const moved = !agrees && !losesClock && schedule !== event;
    if (moved && event.source === 'FX678' && samePeriod(schedule, event)) {
      errors.push({ ...calendarError(event.source, 'schedule_conflict', event.source_url), event: event.code, period: event.period });
    }
    // An older calendar duplicate must not become a second release after an
    // official reschedule. Keep its reading only when the date/time agrees.
    if (moved && (event.source === 'FRED' || event.source === 'FRED API')) continue;
    const attached = {
      ...event, period: schedule.period ?? event.period, stage: schedule.stage ?? event.stage,
      scheduled_at: losesClock ? event.scheduled_at : schedule.scheduled_at,
      time_precision: precision, release_day: eventDay(schedule),
      source: losesClock ? event.source : schedule.source, source_url: losesClock ? event.source_url : schedule.source_url,
      schedule_priority: schedule.priority, actual_source: event.source, actual_url: event.actual_url ?? event.source_url,
      actual: !moved && (verifiedPeriod || (event === schedule && event.source !== 'FX678')) ? event.actual : null,
      previous: !moved && (verifiedPeriod || event === schedule) ? event.previous : null,
      forecast: !moved && (verifiedPeriod || event === schedule) ? event.forecast : null
    };
    // A date-only FRED schedule stands in when there is no timed publisher
    // row. A periodless lower-priority schedule adds no second hard-data card.
    const known = [...result.values()].find(other => other.code === attached.code && other.series === attached.series
      && compatibleStage(other, attached) && eventDay(other) === eventDay(attached)
      && (!other.period || !attached.period) && other.adjustment === attached.adjustment);
    if (known?.period && !attached.period) continue;
    if (known && !known.period && attached.period) result.delete(canonicalId(known));
    addEvent(result, attached, errors);
  }
  return result;
}

function applyActuals(output, evidence, errors) {
  const schedules = [...output.values()];
  for (const observed of evidence) {
    const event = normalize(observed);
    if (!event) continue;
    const schedule = schedules.find(row => row.recheck && matchesRecheck(row, event))
      ?? schedules.find(row => !row.recheck && row.code === event.code && (row.period === event.period || !row.period)
        && row.scheduled_at === event.scheduled_at && compatibleStage(row, event)
        && row.series === event.series && (!row.adjustment || !event.adjustment || row.adjustment === event.adjustment));
    const base = schedule ?? event;
    const merged = {
      ...base, period: event.period ?? base.period, confirmed_at: event.confirmed_at,
      adjustment: base.adjustment ?? (schedule?.recheck && verifiedAdjustment(event) ? event.adjustment : null),
      priority: event.priority, actual: event.actual, previous: event.previous, actual_conflict: event.actual_conflict,
      actual_source: event.source, actual_url: event.actual_url ?? event.source_url,
      published_document: event.published_document, unit: event.unit,
      source: schedule?.source ?? observed.schedule_source ?? event.source,
      source_url: schedule?.source_url ?? observed.schedule_source_url ?? event.source_url
    };
    if (schedule?.recheck) {
      const duplicateId = canonicalId({ ...merged, recheck_id: null });
      const duplicate = output.get(duplicateId);
      if (duplicateId !== canonicalId(schedule) && duplicate && matchesRecheck(merged, duplicate)) output.delete(duplicateId);
    } else if (schedule && !schedule.period && event.period) {
      output.delete(canonicalId(schedule));
    }
    addEvent(output, merged, errors);
  }
}

function verifiedAdjustment(event) {
  return (event.adjustment === 'sa' || event.adjustment === 'nsa') && event.actual != null
    && (event.adjustment_verified || (event.priority >= 30 && event.source !== 'FX678'));
}

function matchesRecheck(target, event) {
  return target.scheduled_at === event.scheduled_at && target.code === event.code
    && target.series === event.series && target.stage === event.stage
    && (target.adjustment === event.adjustment || (!target.adjustment && verifiedAdjustment(event)))
    && (!target.period || target.period === event.period)
    && (!target.unit || !event.unit || target.unit === event.unit);
}

function originalReading(event) {
  const url = event.actual_url ?? '';
  if (event.published_document) return event.actual;
  if (event.actual_source === 'Freddie Mac' && url === 'https://www.freddiemac.com/pmms/pmms_archives') return event.actual;
  if (event.actual_source === 'NAR' && /^https:\/\/www\.nar\.realtor\/newsroom\//.test(url)) return event.actual;
  if (event.actual_source === 'MBA' && /^https:\/\/www\.mba\.org\/news-and-research\/newsroom\/news\/\d{4}\/\d{2}\/\d{2}\//.test(url)) return event.actual;
  if (event.actual_source === 'FX678' && event.actual != null) return event.actual_unrevised;
  return null;
}

function historicalRechecks({ rows, output, schedules, lower, upper, now }) {
  const selected = new Map();
  if (!Array.isArray(rows)) return selected;
  for (const row of rows) {
    if (row?.status !== 'pending' || row.scheduled_at < lower || row.scheduled_at >= upper
      || now - row.scheduled_at <= OBSERVATION_LOOKBACK_MS || typeof row.series !== 'string') continue;
    // The previously frozen row supplies identity and schedule only. Never
    // carry an article URL or any value from it into an observation request.
    const old = normalize({
      code: row.code, period: row.period, scheduled_at: row.scheduled_at,
      series: row.series, stage: row.stage, adjustment: row.adjustment, unit: row.unit,
      source: row.schedule_source ?? row.source, source_url: row.schedule_source_url ?? row.source_url,
      time_precision: row.time_precision === 'day' ? 'day' : 'minute',
      release_day: isoDay(row.release_day), forecast: row.forecast, previous: row.previous,
      name_zh: row.name_zh, name_en: row.name_en
    });
    if (!old || typeof old.source !== 'string' || !old.source || (row.period && !old.period)) continue;
    const id = canonicalId(old);
    const current = output.get(id) ?? [...output.values()].find(event => matchesRecheck(old, event));
    if (current && !matchesRecheck(old, current)) continue; // The publisher rescheduled this release.
    const announced = schedules.find(event => event.priority >= 30 && event.scheduled_at === old.scheduled_at
      && event.code === old.code && samePeriod(event, old) && compatibleStage(event, old));
    const target = {
      ...old, ...current, article: announced?.article, recheck_id: id,
      source: announced?.source ?? current?.source ?? old.source,
      source_url: announced?.source_url ?? current?.source_url ?? old.source_url,
      schedule_priority: current?.schedule_priority ?? announced?.priority ?? 20,
      actual: current ? originalReading(current) : null, recheck: true
    };
    if (target.actual == null && !target.published_document) {
      delete target.actual_source;
      delete target.actual_url;
    }
    if (current && canonicalId(current) !== id) output.delete(canonicalId(current));
    output.set(id, target);
    selected.set(id, target);
  }
  return selected;
}

async function collectFxRanges({ from, to, now, fetchImpl }) {
  const events = [];
  const errors = [];
  for (let start = from; start <= to; start = shiftDay(start, 38)) {
    const end = shiftDay(start, 37);
    const block = await collectFxCalendar({ from: start, to: end < to ? end : to, now, fetchImpl });
    events.push(...block.events);
    errors.push(...block.errors);
    if (block.errors.some(error => ['http_403', 'http_429'].includes(error.code))) break;
  }
  return { events, errors };
}

export async function collectMarketCalendar({
  from, to, now = Date.now(), fetchImpl = fetch, fredApiKey = process.env.FRED_API_KEY,
  cache, timeoutMs = 5_000, recheck = []
} = {}) {
  if (!isoDay(from) || !isoDay(to) || from > to) throw new TypeError('Expected inclusive Beijing YYYY-MM-DD calendar limits');
  now = Number(now);
  if (!Number.isFinite(now)) throw new TypeError('Invalid calendar cutoff');
  const lower = Date.parse(from + 'T00:00:00+08:00');
  const upper = Date.parse(shiftDay(to, 1) + 'T00:00:00+08:00');
  if (upper - lower > 120 * DAY_MS) throw new RangeError('Calendar window exceeds 120 days');
  const errors = [];
  if (!cache) {
    if (!caches.has(fetchImpl)) caches.set(fetchImpl, new Map());
    cache = caches.get(fetchImpl);
  }
  const read = createCalendarReader({ fetchImpl, cache, timeoutMs, errors });
  const context = { lower, upper, now, read, errors, fredApiKey };
  const [officialResult, fredResult, fxResult] = await Promise.allSettled([
    officialSchedules(context), fredSchedules(context), collectFxRanges({ from, to, now, fetchImpl })
  ]);
  const get = (result, name, fallback) => {
    if (result.status === 'fulfilled') return result.value;
    errors.push(calendarError(name, 'unavailable', null));
    return fallback;
  };
  const official = get(officialResult, 'Official calendars', []).map(event => normalize(event)).filter(Boolean);
  const fred = get(fredResult, 'FRED', []).map(event => normalize(event)).filter(Boolean);
  const fx = get(fxResult, 'FX678', { events: [], errors: [] });
  errors.push(...fx.errors);
  const timed = [...official, ...fred].filter(event => event.time_precision === 'minute');
  const confirmed = new Set(timed.map(event => event.scheduled_at + '|' + event.code));
  const fxRows = fx.events.filter(event => !supersededMbaHolidayFx(event, now)).map(event => normalize(event)).filter(Boolean);
  const result = mergeSchedules(official, fred, fxRows, errors);
  const historical = historicalRechecks({ rows: Array.isArray(recheck) ? recheck.filter(row => !supersededMbaHolidayFx(row, now)) : recheck, output: result, schedules: timed, lower, upper, now });
  const publishedDue = [...result.values()].filter(event => event.scheduled_at >= lower && event.scheduled_at < upper
    && event.scheduled_at <= now && (now - event.scheduled_at <= OBSERVATION_LOOKBACK_MS || event.recheck));
  const bestSchedules = timed.filter(event => now - event.scheduled_at <= OBSERVATION_LOOKBACK_MS
    && !publishedDue.some(row => samePeriod(row, event)
    && row.code === event.code && row.scheduled_at !== event.scheduled_at && row.schedule_priority > event.priority));
  const [officialValues, fredValues] = await Promise.allSettled([
    officialActuals({ ...context, events: [...publishedDue, ...bestSchedules.filter(event => event.priority >= 30)], confirmed }),
    fredActuals({ ...context, events: publishedDue, confirmed })
  ]);
  const isRequestedEvidence = evidence => {
    if (now - evidence.scheduled_at <= OBSERVATION_LOOKBACK_MS) return true;
    const event = normalize(evidence);
    return event && [...historical.values()].some(target => matchesRecheck(target, event));
  };
  applyActuals(result, get(officialValues, 'Official values', []).filter(isRequestedEvidence), errors);
  applyActuals(result, get(fredValues, 'FRED values', []).filter(isRequestedEvidence), errors);
  // A mismatched FX clock cannot supply an actual. Once independent evidence
  // arrives, still report disagreements about the same dated release version.
  for (const row of fxRows) {
    const observed = result.get(canonicalId(row));
    if (!observed || row.scheduled_at === observed.scheduled_at || row.scheduled_at > now
      || row.actual == null || observed.actual == null || row.unit !== observed.unit
      || approximatelyEqual(row.actual_unrevised ?? row.actual, observed.actual)) continue;
    errors.push({ ...calendarError('FX678', 'actual_conflict', row.source_url), event: row.code, period: row.period });
    if (eventDay(row) === eventDay(observed)) observed.actual_conflict = true;
  }
  return {
    events: [...result.values()].filter(event => event.scheduled_at >= lower && event.scheduled_at < upper)
      .map(event => sanitize(event, now))
      .sort((a, b) => a.scheduled_at - b.scheduled_at || a.id.localeCompare(b.id)),
    errors: errors.filter((error, i) => errors.findIndex(other => JSON.stringify(other) === JSON.stringify(error)) === i)
  };
}

const OUTLOOK_NAMES = {
  cpi: ['CPI', 'CPI'], 'core-cpi': ['CPI', 'CPI'], pce: ['PCE 通胀', 'PCE inflation'], 'core-pce': ['PCE 通胀', 'PCE inflation'],
  payrolls: ['非农就业报告', 'jobs report'], unemployment: ['非农就业报告', 'jobs report'],
  pmms: ['PMMS 房贷利率', 'PMMS mortgage rates']
};
const OUTLOOK_CODES = [
  'fed', 'fomc-minutes', 'cpi', 'core-cpi', 'payrolls', 'unemployment', 'pce', 'core-pce',
  'existing-sales', 'pending-sales', 'starts', 'permits', 'completions', 'new-sales', 'case-shiller',
  'fhfa', 'nahb', 'gdp', 'ppi', 'jolts', 'retail', 'sentiment', 'pmms', 'mba', 'claims', 'zillow', 'apartmentlist'
];

export function marketOutlook(events = [], { now = Date.now() } = {}) {
  now = Number(now);
  const end = Date.parse(shiftDay(beijingDateStr(now), 30) + 'T23:59:59.999+08:00');
  const future = new Map();
  // These official MBA dates are useful even without an intraday release time.
  // Do not place them in the Beijing-time heading or guess an intraday clock.
  const holidayPeriods = new Set(events.filter(e => e.code === 'mba' && e.series === 'release' && e.source === 'MBA'
    && e.time_precision === 'day' && e.release_day === '2027-01-06' && e.scheduled_at > now && e.scheduled_at <= end)
    .map(e => e.period));
  const mbaNotice = holidayPeriods.has('2026-12-25') && holidayPeriods.has('2027-01-01');
  const mbaZh = mbaNotice ? 'MBA 将于美东 1 月 6 日发布截至 12 月 25 日及 1 月 1 日两周的调查结果，时刻未确认。' : '';
  const mbaEn = mbaNotice ? 'MBA will release results for weeks ending Dec 25 and Jan 1 on Jan 6 (Eastern date; time unconfirmed).' : '';
  const construction = new Set(events.filter(event => event.code === 'starts').map(event => event.scheduled_at));
  const permits = new Set(events.filter(event => event.code === 'permits' && event.stage !== 'revised')
    .map(event => event.scheduled_at));
  for (const event of events) {
    if (!DEFAULTS[event.code] || !Number.isFinite(event.scheduled_at)
      || event.time_precision === 'day' || event.scheduled_at <= now || event.scheduled_at > end) continue;
    const date = beijingDateStr(event.scheduled_at);
    const combined = ['starts', 'permits', 'completions'].includes(event.code)
      && event.stage !== 'revised' && construction.has(event.scheduled_at) && permits.has(event.scheduled_at);
    const [zh, en] = combined ? ['新屋开工及营建许可', 'housing starts and permits']
      : event.code === 'permits' && event.stage === 'revised' ? ['修订后营建许可', 'revised building permits']
        : OUTLOOK_NAMES[event.code] ?? DEFAULTS[event.code];
    const key = date + '|' + en;
    if (!future.has(key)) future.set(key, { date, easternDate: localDay(event.scheduled_at), zh, en, rank: OUTLOOK_CODES.indexOf(event.code) });
  }
  if (!future.size) return {
    text: mbaZh || '当前可用日历未核实到未来 30 天的发布安排。',
    text_en: mbaEn || 'The available calendars provided no verified release times for the next 30 days.'
  };
  const seen = new Set();
  const chosen = [...future.values()].sort((a, b) => a.rank - b.rank || a.date.localeCompare(b.date))
    .filter(event => {
      if (seen.has(event.en)) return false;
      seen.add(event.en);
      return true;
    }).slice(0, 12).sort((a, b) => a.date.localeCompare(b.date) || a.rank - b.rank);
  // Select reports once. A U.S. afternoon release can fall on the next day in Beijing.
  const zhGroups = new Map(), enGroups = new Map();
  for (const event of chosen) {
    if (!zhGroups.has(event.date)) zhGroups.set(event.date, []);
    if (!enGroups.has(event.easternDate)) enGroups.set(event.easternDate, []);
    zhGroups.get(event.date).push(event.zh);
    enGroups.get(event.easternDate).push(event.en);
  }
  const zhParts = [...zhGroups].map(([date, names]) =>
    Number(date.slice(5, 7)) + ' 月 ' + Number(date.slice(8, 10)) + ' 日（' + names.join('、') + '）');
  const enParts = [...enGroups.keys()].sort().map(date =>
    MONTHS[Number(date.slice(5, 7)) - 1].slice(0, 3) + ' ' + Number(date.slice(8, 10)) + ' (' + enGroups.get(date).join(', ') + ')');
  let text = '未来 30 天关注 ' + zhParts.join('、') + '的发布安排，日期为北京时间。' + mbaZh;
  if (mbaNotice && [...text.replace(/\s/g, '')].length > 240) {
    // Keep the same twelve selected reports, including their exact labels.
    // Compact only the calendar punctuation and date notation in this holiday window.
    let priorMonth = '';
    const compact = [...zhGroups].map(([date, names]) => {
      const month = date.slice(0, 7);
      const prefix = priorMonth === month ? '' : Number(date.slice(5, 7)) + ' 月 ';
      priorMonth = month;
      return prefix + Number(date.slice(8, 10)) + ' 日 ' + names.join('、');
    });
    text = '未来 30 天（北京时间）：' + compact.join('；') + '。MBA 美东 1 月 6 日发布截至 12 月 25 日、1 月 1 日两周结果（时刻未确认）。';
  }
  return { text,
    text_en: 'Watch for releases on ' + enParts.join(', ') + '. All dates are in Eastern time.' + (mbaEn ? ' ' + mbaEn : '') };
}
