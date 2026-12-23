import { CT, EN_DATE, MONTH_WORD, OBSERVATION_LOOKBACK_MS, calendarError, clockValue, englishDay, englishMonth, isoDay, localDay, numberText,
  priorMonth, release, rounded, rows, scheduledAt, shiftDay } from './market-calendar-utils.mjs';

const FRED = 'https://fred.stlouisfed.org';
const CALENDAR = FRED + '/releases/calendar';
const API = 'https://api.stlouisfed.org/fred';
const RELEASES = new Map([
  [9, ['retail']], [10, ['cpi', 'core-cpi']], [27, ['starts', 'permits', 'completions']],
  [46, ['ppi']], [50, ['payrolls', 'unemployment']], [53, ['gdp']], [54, ['pce', 'core-pce']],
  [91, ['sentiment']], [97, ['new-sales']], [171, ['fhfa']], [180, ['claims']], [190, ['pmms']],
  [192, ['jolts']], [199, ['case-shiller']], [291, ['existing-sales']], [503, ['zillow']]
]);

const SERIES = {
  'cpi:mom': ['CPIAUCSL', '%', 1, 1],
  'cpi:yoy': ['CPIAUCNS', '%', 1, 12],
  'core-cpi:mom': ['CPILFESL', '%', 1, 1],
  'core-cpi:yoy': ['CPILFENS', '%', 1, 12],
  'unemployment:rate': ['UNRATE', '%'],
  'payrolls:change': ['PAYEMS', '千人', 1, 'difference'],
  'starts:annualized-level': ['HOUST', '千户'],
  'permits:annualized-level': ['PERMIT', '千户'],
  'completions:annualized-level': ['COMPUTSA', '千户'],
  'new-sales:annualized-level': ['HSN1F', '千户'],
  'existing-sales:annualized-level': ['EXHOSLUSM495S', '千户', 1000],
  'claims:initial': ['ICSA', '千人', 1000],
  'claims:continuing': ['CCSA', '千人', 1000],
  'claims:four-week-average': ['IC4WSA', '千人', 1000],
  'case-shiller:20-city-yoy': ['SPCS20RNSA', '%', 1, 12],
  'case-shiller:20-city-mom': ['SPCS20RSA', '%', 1, 1],
  'case-shiller:10-city-yoy': ['SPCS10RNSA', '%', 1, 12],
  'case-shiller:national-yoy': ['CSUSHPINSA', '%', 1, 12],
  'fhfa:mom': ['HPIPONM226S', '%', 1, 1],
  'pmms:30-year-rate': ['MORTGAGE30US', '%'],
  'pmms:15-year-rate': ['MORTGAGE15US', '%'],
  'zillow:home-value-level': ['USAUCSFRCONDOSMSAMID', '美元']
};

export function parseFredCalendar(html, url) {
  let date = null;
  return rows(html).flatMap(({ html: row, cells: [first, second] }) => {
    const rid = Number(/\/release\?rid=(\d+)/.exec(row)?.[1]);
    if (!rid) {
      const value = englishDay(first);
      if (value) date = value;
      return [];
    }
    if (!date || !RELEASES.has(rid)) return [];
    const clock = second && clockValue(first) != null ? first : null;
    return RELEASES.get(rid).map(code => release(code, {
      day: date, clock: clock ?? '00:00', source: 'FRED', url, zone: CT, priority: 20,
      time_precision: clock ? 'minute' : 'day', release_day: date, rid,
      ...(code === 'pmms' ? { period: date, series: '30-year-rate', unit: '%' } : {}),
      ...(code === 'claims' ? { series: 'initial', unit: '千人' } : {}),
      ...(code === 'zillow' ? { series: 'home-value-level', unit: '美元' } : {})
    }));
  });
}

function datesUrl(params) {
  return API + '/releases/dates?' + new URLSearchParams(params);
}

async function fredApiDates({ read, fredApiKey, first, last }) {
  if (!fredApiKey) return [];
  const publicUrl = FRED + '/docs/api/fred/releases_dates.html';
  const records = [];
  for (let offset = 0; offset <= 4000; offset += 1000) {
    const uri = datesUrl({
      api_key: fredApiKey, file_type: 'json', include_release_dates_with_no_data: 'true',
      realtime_start: first, realtime_end: last, offset: String(offset), limit: '1000'
    });
    const body = await read('FRED API', uri, {
      key: 'fred-api-calendar:' + first + ':' + last + ':' + offset,
      publicUrl, validate: text => /"release_dates"\s*:\s*\[/.test(text), cacheable: false
    });
    if (!body) break;
    const data = JSON.parse(body);
    records.push(...data.release_dates.filter(row => isoDay(row.date) && row.date >= first && row.date <= last
      && RELEASES.has(Number(row.release_id))));
    if (data.release_dates.length < 1000 || offset + 1000 >= Number(data.count)) break;
  }
  return records.flatMap(row => {
    const rid = Number(row.release_id);
    return RELEASES.get(rid).map(code => release(code, {
      day: row.date, clock: '00:00', zone: CT, source: 'FRED API',
      url: CALENDAR + '?rid=' + rid + '&vs=' + first + '&ve=' + last,
      priority: 18, time_precision: 'day', release_day: row.date, rid
    }));
  });
}

export async function fredSchedules({ lower, upper, read, fredApiKey, errors }) {
  const first = shiftDay(localDay(lower, CT), -2);
  const last = shiftDay(localDay(upper - 1, CT), 2);
  const jobs = [...RELEASES.keys()].map(async rid => {
    const url = CALENDAR + '?' + new URLSearchParams({ rid: String(rid), vs: first, ve: last });
    return parseFredCalendar(await read('FRED', url, {
      validate: body => /id="release-calendar-form"/.test(body)
    }), url);
  });
  const settled = await Promise.allSettled([...jobs, fredApiDates({ read, fredApiKey, first, last })]);
  for (const result of settled) {
    if (result.status === 'rejected') errors.push(calendarError('FRED', 'invalid_payload', CALENDAR));
  }
  return settled.flatMap(result => result.status === 'fulfilled' ? result.value : []);
}

function observationDate(period) {
  if (/^\d{4}-\d{2}$/.test(period ?? '')) return period + '-01';
  return isoDay(period);
}

function parseCsv(body, id) {
  const lines = body.trim().split(/\r?\n/);
  if (!new RegExp('^(?:observation_date|DATE),' + id + '$', 'i').test(lines[0])) return new Map();
  return new Map(lines.slice(1).flatMap(line => {
    const [date, value] = line.split(',');
    return isoDay(date) && numberText(value) != null ? [[date, Number(value)]] : [];
  }));
}

async function fredCurrentMetadata({ link, id, event, day, read, now }) {
  const html = await read('FRED', link, { validate: value => value.includes('series-meta-updated-date'), cacheable: false });
  const update = new RegExp('title="(' + EN_DATE + ')\\s+(\\d{1,2}:\\d{2}\\s+[AP]M)\\s+C[DS]T"\\s*>\\s*<span\\b[^>]*class="series-meta-updated-date\\b', 'i').exec(html);
  const publishedDay = englishDay(update?.[1]);
  const updated = scheduledAt(publishedDay, update?.[2], CT);
  if (!Number.isFinite(updated) || publishedDay !== day || updated > now) return null;
  const endpoint = '\\d{4}-\\d{2}-\\d{2}|' + EN_DATE + '|' + MONTH_WORD + '\\s+\\d{4}';
  const description = new RegExp('\\(' + id + '\\) from (?:' + endpoint + ') to (' + endpoint + ')\\b', 'i').exec(html)?.[1];
  const date = isoDay(description) || englishDay(description);
  const period = ['claims', 'pmms'].includes(event.code) ? date : (date?.slice(0, 7) || englishMonth(description));
  if (!period || (event.period && event.period !== period)) return null;
  const displayed = numberText(/<span\b[^>]*class="series-meta-observation-value"[^>]*>([^<]+)<\/span>/i.exec(html)?.[1]);
  if (event.code === 'zillow' && displayed == null) return null;
  return { period, updated, displayed };
}

function matchesDisplayedValue(value, displayed) {
  return displayed != null && Number.isFinite(value)
    && Number(value.toFixed(displayed.split('.')[1]?.length ?? 0)) === Number(displayed);
}

async function fredObservations({ id, event, day, read, fredApiKey, now }) {
  const link = FRED + '/series/' + id;
  // A current CSV can change in place. Older rechecks need a dated vintage or
  // the publisher's dated release document to rule out later revisions.
  if (event.recheck && !fredApiKey) return { link, values: new Map() };
  const sameDayCutoff = now < scheduledAt(shiftDay(day, 1), '00:00', CT);
  const current = !event.recheck && (!event.period || !fredApiKey || sameDayCutoff)
    ? await fredCurrentMetadata({ link, id, event, day, read, now }) : null;
  let period = event.period ?? current?.period;
  const observation = observationDate(period);
  if (!observation && !event.recheck) return { link, values: new Map() };
  // The API's closed vintage interval has date precision. An incomplete
  // release day needs independent proof of the current reading and its time.
  if (fredApiKey && sameDayCutoff && current?.displayed == null) return { link, period, values: new Map() };

  const end = observation ?? day;
  const first = shiftDay(end, event.series.endsWith('yoy') ? (observation ? -420 : -510) : (observation ? -65 : -150));
  if (fredApiKey) {
    const vintageStart = event.recheck ? shiftDay(day, -1) : day;
    const target = API + '/series/observations?' + new URLSearchParams({
      api_key: fredApiKey, series_id: id, file_type: 'json',
      observation_start: first, observation_end: end, realtime_start: vintageStart, realtime_end: day
    });
    const body = await read('FRED API', target, {
      key: 'fred-series:' + id + ':' + vintageStart + ':' + day + ':' + end,
      publicUrl: link, validate: value => /"observations"\s*:\s*\[/.test(value), cacheable: false
    });
    if (body) {
      const data = JSON.parse(body);
      let observations = data.observations;
      if (event.recheck) {
        const validWindow = data.realtime_start === vintageStart && data.realtime_end === day;
        observations = validWindow ? observations.filter(row => isoDay(row.realtime_start)
          && isoDay(row.realtime_end) && row.realtime_start <= day && row.realtime_end >= day
          && isoDay(row.date) && row.date >= first && row.date <= end && numberText(row.value) != null) : [];
        const latest = observations.map(row => row.date).sort().at(-1);
        const recorded = observation ?? latest;
        // The named observation must enter this vintage on release day.
        // Observations already present the previous day could belong to a
        // different estimate or a release whose publication date changed.
        if (!observations.some(row => row.date === recorded && row.realtime_start === day)) observations = [];
        if (!period && observations.length) period = ['claims', 'pmms'].includes(event.code) ? recorded : recorded.slice(0, 7);
      }
      const values = new Map(observations.filter(row => numberText(row.value) != null)
        .map(row => [row.date, Number(row.value)]));
      if (sameDayCutoff) {
        const value = values.get(observation);
        // The page timestamps its headline. Other observations in the daily
        // vintage can include earlier-period revisions made after the cutoff.
        return { link, period, updated: current.updated, vintage: day,
          values: matchesDisplayedValue(value, current.displayed) ? new Map([[observation, value]]) : new Map() };
      }
      return { link, period, updated: current?.updated, values, vintage: day };
    }
  }
  if (!current || event.recheck) return { link, period, values: new Map() };
  const graph = FRED + '/graph/fredgraph.csv?' + new URLSearchParams({ id, cosd: first });
  const body = await read('FRED', graph, { cacheable: false, validate: text => /^(?:observation_date|DATE),/i.test(text.trim()) });
  const values = parseCsv(body, id);
  // Today's public CSV is suitable only when its latest period matches the
  // dated page. Compare at the page's displayed precision so a new CSV
  // revision of that same period cannot inherit the previously checked time.
  const displayed = current.displayed;
  const sameValue = displayed == null || matchesDisplayedValue(values.get(observation), displayed);
  if (!sameValue || [...values.keys()].at(-1) !== observation) values.clear();
  else if (fredApiKey && sameDayCutoff) {
    const actual = values.get(observation);
    values.clear();
    values.set(observation, actual);
  }
  return { link, period, updated: current.updated, values, vintage: null };
}

export async function fredActuals({ events, confirmed, now, read, fredApiKey, errors }) {
  const seen = new Set();
  const requests = events.flatMap(event => {
    const spec = SERIES[event.code + ':' + event.series];
    if (!spec || event.scheduled_at > now
      || (now - event.scheduled_at > OBSERVATION_LOOKBACK_MS && !event.recheck)
      || (event.recheck && (!fredApiKey || event.actual != null || event.published_document))) return [];
    if (event.schedule_priority < 20 && !confirmed.has(event.scheduled_at + '|' + event.code)) return [];
    if (event.code !== 'pmms' && event.adjustment
      && event.adjustment !== (event.series.endsWith('yoy') ? 'nsa' : 'sa')) return [];
    const key = event.code + ':' + event.series + ':' + event.period + ':' + event.scheduled_at;
    if (seen.has(key)) return [];
    seen.add(key);
    return [[event, spec]];
  });
  const settled = await Promise.allSettled(requests.map(async ([event, [id, unit, divisor = 1, lag = 0]]) => {
    const day = event.release_day ?? localDay(event.scheduled_at);
    const result = await fredObservations({ id, event, day, read, fredApiKey, now });
    const date = observationDate(result.period);
    const value = result.values.get(date);
    if (!Number.isFinite(value)) return null;
    const old = [...result.values.keys()].filter(key => key < date).at(-1);
    const previous = result.values.get(old);
    let actual;
    let prior;
    if (lag === 'difference') {
      const before = result.values.get(priorMonth(result.period, 2) + '-01');
      const priorPeriod = result.values.get(priorMonth(result.period) + '-01');
      actual = numberText(value - priorPeriod);
      prior = numberText(priorPeriod - before);
    } else if (lag) {
      actual = rounded((value / result.values.get(priorMonth(result.period, lag) + '-01') - 1) * 100, event.code === 'case-shiller' && lag === 12 ? 2 : 1);
      prior = old && rounded((previous / result.values.get(priorMonth(old.slice(0, 7), lag) + '-01') - 1) * 100, event.code === 'case-shiller' && lag === 12 ? 2 : 1);
    } else {
      actual = String(value / divisor);
      prior = Number.isFinite(previous) ? String(previous / divisor) : null;
    }
    if (actual == null) return null;
    return {
      ...event, period: result.period, confirmed_at: result.updated, source: 'FRED', priority: result.vintage ? 27 : 23, actual_url: result.link,
      actual, previous: prior, unit,
      adjustment: event.adjustment ?? (event.series.endsWith('yoy') ? 'nsa' : null),
      adjustment_verified: Boolean(result.vintage)
    };
  }));
  for (const result of settled) {
    if (result.status === 'rejected') errors.push(calendarError('FRED values', 'invalid_payload', CALENDAR));
  }
  return settled.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
}
