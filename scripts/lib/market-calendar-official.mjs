import {
  DAY_MS, EN_DATE, MONTH_WORD, OBSERVATION_LOOKBACK_MS, calendarError, clockValue, englishDay, englishMonth,
  isoDay, localDay, numberText, priorMonth, release, rounded, rows, scheduledAt, shiftDay, textOf
} from './market-calendar-utils.mjs';

const BLS = 'https://www.bls.gov';
const CENSUS = 'https://www.census.gov';
const BEA = 'https://www.bea.gov';
const FED = 'https://www.federalreserve.gov';
const FHFA = 'https://www.fhfa.gov';
const NAR = 'https://www.nar.realtor';
const NAHB = 'https://www.nahb.org/news-and-economics/housing-economics/indices/NAHB-Wells-Fargo-Housing-Market-Index-Release-Dates';
const PMMS = 'https://www.freddiemac.com/pmms';
const MICH = 'https://www.sca.isr.umich.edu/';
const NAHB_HMI = 'https://www.nahb.org/News-and-Economics/Housing-Economics/Indices/Housing-Market-Index';
const MBA = 'https://www.mba.org';
const MBA_NEWS = MBA + '/news-and-research/newsroom/weekly-applications-survey/1';
// MBA's dated December 2 notice (repeated Dec 16 and Dec 23) reschedules
// these two weeks together. Day-only observation, not a confirmed clock or
// measurement basis. Begin using it only after the notice's ET calendar day.
const MBA_HOLIDAY_NOTICE = MBA + '/news-and-research/newsroom/news/2026/12/02/mortgage-applications-decrease-in-latest-mba-weekly-survey/';
const MBA_HOLIDAY_DAY = '2027-01-06';
const MBA_HOLIDAY_PERIODS = ['2026-12-25', '2027-01-01'];
const MBA_HOLIDAY_KNOWN_AT = scheduledAt('2026-12-03', '00:00');
export function supersededMbaHolidayFx(row, now) {
  return now >= MBA_HOLIDAY_KNOWN_AT && row?.code === 'mba'
    && (MBA_HOLIDAY_PERIODS.includes(row.period)
      || (!row.period && Number.isFinite(row.scheduled_at) && ['2026-12-30', MBA_HOLIDAY_DAY].includes(localDay(row.scheduled_at))))
    && (row.schedule_source ?? row.source) === 'FX678';
}
function mbaHolidayNoticeRows(now) {
  return now >= MBA_HOLIDAY_KNOWN_AT
    ? MBA_HOLIDAY_PERIODS.map(period => release('mba', {
        day: MBA_HOLIDAY_DAY, clock: '00:00', period, source: 'MBA', url: MBA_HOLIDAY_NOTICE,
        series: 'release', time_precision: 'day', release_day: MBA_HOLIDAY_DAY,
        name_zh: 'MBA 按揭申请调查', name_en: 'MBA Mortgage Applications Survey'
      }))
    : [];
}

const APARTMENT_LIST = 'https://www.apartmentlist.com/research/national-rent-data';
const CENSUS_SOC = CENSUS + '/construction/soc/schedule.html';
const FHFA_DATES = FHFA + '/data/hpi#ReleaseDates';
const FED_CALENDAR = FED + '/monetarypolicy/fomccalendars.htm';
const NAR_DATES = NAR + '/node/161270';
const BEA_DATES = BEA + '/news/schedule/full';
const BLS_CODES = {
  cpi: ['cpi', 'core-cpi'], empsit: ['payrolls', 'unemployment'], ppi: ['ppi'], jolts: ['jolts']
};

function published(event, { actual, previous = null, url = event.source_url, ...fields }) {
  return { ...event, actual, previous, actual_url: url, ...fields };
}

export function parseBlsCalendar(html, kind, url) {
  return rows(html).flatMap(({ cells: [reference, date, clock] }) => {
    const period = englishMonth(reference);
    const day = englishDay(date);
    return period && day && clockValue(clock) != null
      ? BLS_CODES[kind].map(code => release(code, { day, clock, period, source: 'BLS', url }))
      : [];
  });
}

export function parseCensusCalendar(html, url) {
  return rows(html).flatMap(({ cells: [name, date, clock, reference] }) => {
    const codes = /^New Residential Construction/i.test(name) ? ['starts', 'permits', 'completions']
      : /^New Residential Sales/i.test(name) ? ['new-sales']
        : /^Advance Monthly Sales for Retail and Food Services/i.test(name) ? ['retail'] : [];
    const day = englishDay(date);
    const period = englishMonth(reference);
    return period && day && clockValue(clock) != null
      ? codes.map(code => release(code, {
        day, clock, period, source: 'U.S. Census Bureau', url,
        ...(['starts', 'permits', 'completions'].includes(code) && { stage: 'preliminary' })
      }))
      : [];
  });
}

function parseCensusSoc(html) {
  return rows(html).flatMap(({ cells: [reference, construction, sales] }) => {
    const period = englishMonth(reference);
    const buildDay = englishDay(construction);
    const salesDay = englishDay(sales);
    if (!period || !buildDay || !salesDay) return [];
    const source = 'U.S. Census Bureau';
    const url = CENSUS_SOC;
    return [
      ...['starts', 'permits', 'completions'].map(code => release(code, {
        day: buildDay, clock: '08:30', period, source, url, priority: 32, stage: 'preliminary'
      })),
      release('new-sales', { day: salesDay, clock: '10:00', period, source, url, priority: 32 }),
      release('permits', { day: salesDay, clock: '08:00', period, source, url, priority: 32, stage: 'revised' })
    ];
  });
}

function parseCensusCurrent(html, events, now) {
  const out = [];
  for (const [key, code] of [['MARTS', 'retail'], ['RESCONST', 'starts'], ['RESSALES', 'new-sales']]) {
    const payload = new RegExp('"' + key + '":(\\{[^{}]+\\})').exec(html)?.[1];
    if (!payload) continue;
    let data;
    try { data = JSON.parse(payload); } catch { continue; }
    const period = englishMonth(data.statPeriod);
    const day = englishDay(data.relDate);
    const clock = code === 'new-sales' ? '10:00' : '08:30';
    const observed = events.find(event => event.code === code && event.period === period && localDay(event.scheduled_at) === day);
    if (!period || !day || scheduledAt(day, clock) > now) continue;
    const schedule = observed ?? release(code, { day, clock, period, source: 'U.S. Census Bureau', url: CENSUS + '/economic-indicators/' });
    const url = new URL(data.title_link ?? '/economic-indicators/', CENSUS).href;
    if (code === 'retail') {
      const previous = priorMonth(period) === englishMonth(data.comparisonStatPeriod)
        ? numberText(data.brPrevVal?.replace(/[＊*]/g, '')) : null;
      const actual = numberText(data.change);
      if (actual != null) out.push(published(schedule, { actual, previous, url, series: 'mom', adjustment: 'sa' }));
    } else if (numberText(data.value) != null) {
      out.push(published(schedule, {
        actual: String(Number(data.value) / 1000),
        previous: priorMonth(period) === englishMonth(data.comparisonStatPeriod) && numberText(data.compValue) != null
          ? String(Number(data.compValue) / 1000) : null,
        url, unit: '千户', series: 'annualized-level', adjustment: 'sa'
      }));
    }
  }
  return out;
}

function parseCensusConstruction(html, events, now, url) {
  const body = textOf(html);
  const reference = new RegExp('New Residential Construction(?: in|,) (' + MONTH_WORD + '\\.?\\s+\\d{4})', 'i').exec(body)?.[1];
  const period = englishMonth(reference);
  if (!period) return [];
  const date = englishDay(textOf(/<time\b[^>]*itemprop="datePublished"[^>]*>([\s\S]*?)<\/time>/i.exec(html)?.[1]));
  const schedule = events.find(event => ['starts', 'permits', 'completions'].includes(event.code)
    && event.stage !== 'revised' && event.period === period && event.scheduled_at <= now
    && localDay(event.scheduled_at) === date);
  if (!schedule) return [];
  return [
    ['starts', 'Privately-owned housing starts'],
    ['permits', 'Privately-owned housing units authorized by building permits'],
    ['completions', 'Privately-owned housing completions']
  ].flatMap(([code, headline]) => {
    const pattern = new RegExp(headline + ' in (' + MONTH_WORD
      + ') were at a seasonally adjusted annual rate of ([\\d,]+)\\.\\s*((?:(?!\\.\\s|[!?]).){0,400})', 'i');
    const match = pattern.exec(body);
    const observedPeriod = englishMonth(match?.[1], period.slice(0, 4));
    const value = numberText(match?.[2]);
    const previousParagraph = /(?:revised |unrevised )?([A-Za-z]+)\s*(?:\d{4}\s*)?(?:estimate|rate) of ([\d,]+)/i.exec(match?.[3] ?? '');
    const previousPeriod = priorMonth(period);
    const previous = englishMonth(previousParagraph?.[1], previousPeriod.slice(0, 4)) === previousPeriod
      ? numberText(previousParagraph[2]) : null;
    return observedPeriod !== period || value == null ? [] : [published({ ...schedule, code, source: 'U.S. Census Bureau', priority: 34 }, {
      actual: String(Number(value) / 1000), previous: previous == null ? null : String(Number(previous) / 1000),
      url, unit: '千户', series: 'annualized-level', adjustment: 'sa'
    })];
  });
}

function parseBeaCalendar(html, url, year) {
  const scheduleYear = /<th\b[^>]*>\s*Year\s+(\d{4})\s*</i.exec(html)?.[1] ?? year;
  return rows(html).flatMap(({ html: row, cells: [date, , name] }) => {
    const clock = /\d{1,2}:\d{2}\s*[AP]M/i.exec(date ?? '')?.[0];
    const day = englishDay(date?.replace(clock ?? '', ''), scheduleYear);
    if (!day || !clock) return [];
    const common = { day, clock, source: 'BEA', url, article: /href="(\/news\/\d{4}\/[^"]+)"/.exec(row)?.[1] };
    if (/^Personal Income and Outlays,/i.test(name)) {
      const period = englishMonth(name.split(',')[1]);
      return period ? ['pce', 'core-pce'].map(code => release(code, { ...common, period })) : [];
    }
    const gdp = /^GDP \((Advance|Second|Third) Estimate\).*?([1-4])(?:st|nd|rd|th) Quarter(?: and Year)?[,]? (\d{4})/i.exec(name);
    if (!gdp) return [];
    const stage = { Advance: 'preliminary', Second: 'second', Third: 'final' }[gdp[1]];
    return [release('gdp', { ...common, period: gdp[3] + '-Q' + gdp[2], stage, series: 'annualized-qoq', adjustment: 'sa' })];
  });
}

function parseBeaActual(html, event, url) {
  const body = textOf(html);
  if (event.code === 'gdp') {
    const quarter = /Real gross domestic product \(GDP\) (increased|decreased) at an annual rate of ([\d.]+) percent in the (first|second|third|fourth) quarter of (\d{4})/i.exec(body);
    if (!quarter) return [];
    const period = quarter[4] + '-Q' + (['first', 'second', 'third', 'fourth'].indexOf(quarter[3].toLowerCase()) + 1);
    return period === event.period ? [published(event, { actual: (quarter[1].toLowerCase() === 'decreased' ? '-' : '') + quarter[2], url })] : [];
  }
  const month = englishMonth(/Personal Income and Outlays,\s*([^|:]+?)\s*(?:\||<)/i.exec(html)?.[1]);
  if (month !== event.period) return [];
  const label = event.code === 'pce' ? 'PCE price index' : 'PCE price index excluding food and energy';
  const monthly = rows(html).find(({ cells }) => cells[0]?.toLowerCase() === label.toLowerCase() && cells.length === 3);
  const previous = numberText(monthly?.cells[1]);
  const actual = numberText(monthly?.cells[2]);
  const yearSection = body.split(/From the same month one year ago,/i)[1]?.split(/Personal Income and Related Measures/i)[0] ?? '';
  const yoy = (event.code === 'pce'
    ? /the PCE price index for [A-Za-z]+ (increased|decreased) ([\d.]+) percent/i
    : /Excluding food and energy, the PCE price index (increased|decreased) ([\d.]+) percent/i).exec(yearSection);
  return [
    ...(actual == null ? [] : [published(event, { actual, previous, url, series: 'mom', adjustment: 'sa' })]),
    ...(yoy ? [published(event, { actual: (yoy[1].toLowerCase() === 'decreased' ? '-' : '') + yoy[2],
      url, series: 'yoy', adjustment: 'sa' })] : [])
  ];
}

function parseFhfaCalendar(html) {
  return [...html.matchAll(/(\d{4}) HPI Release Dates<\/h[2-6]>\s*(<table\b[\s\S]*?<\/table>)/gi)].flatMap(([, year, table]) =>
    rows(table).flatMap(({ cells: [date, type, reference] }) => {
      const day = englishDay(date, year);
      const monthly = englishMonth(reference);
      if (!day || !monthly) return [];
      const common = { day, clock: '09:00', source: 'FHFA', url: FHFA_DATES };
      const quarter = /\b(\d{4})Q([1-4])\b/.exec(reference);
      return [
        release('fhfa', { ...common, period: monthly }),
        ...(type?.includes('Quarterly') && quarter
          ? [release('fhfa', { ...common, period: quarter[1] + '-Q' + quarter[2], series: 'qoq', adjustment: 'sa' })]
          : [])
      ];
    }));
}

function parseNahbCalendar(html) {
  return rows(html).flatMap(({ cells: [reference, date] }) => {
    const day = englishDay(date);
    const period = englishMonth(reference);
    return day && period ? [release('nahb', { day, clock: '10:00', period, source: 'NAHB', url: NAHB })] : [];
  });
}

function parseNarCalendar(html, url) {
  return [...html.matchAll(/(\d{4}) Statistical News Release Schedule<\/h[2-6]>[\s\S]*?(<table\b[\s\S]*?<\/table>)/gi)].flatMap(([, year, table]) =>
    rows(table).flatMap(({ cells: [date, description] }) => {
      const day = englishDay(date, year);
      const code = /Existing.Home Sales/i.test(description) ? 'existing-sales'
        : /Pending Home Sales/i.test(description) ? 'pending-sales' : null;
      const releaseMonth = day?.slice(5, 7);
      const dataMonth = englishMonth(description, year);
      const period = dataMonth && releaseMonth && dataMonth.slice(5, 7) > releaseMonth
        ? String(Number(year) - 1) + dataMonth.slice(4) : dataMonth;
      return day && code && period
        ? [release(code, { day, clock: '10:00', period, source: 'NAR', url, priority: 32 })] : [];
    }));
}

function parseNarLanding(html, code, url) {
  const body = textOf(html);
  const next = new RegExp('(?:Existing.Home Sales|Pending Home Sales) for (' + MONTH_WORD
    + '\\.?\\s+\\d{4}) will be released on (?:\\w+,\\s*)?(' + EN_DATE + ')\\s+at\\s+(\\d{1,2}(?::\\d{2})?\\s*(?:a\\.m\\.|p\\.m\\.))', 'i').exec(body);
  const period = englishMonth(next?.[1]);
  const day = englishDay(next?.[2]);
  return period && day ? [release(code, { day, clock: next[3], period, source: 'NAR', url, priority: 35 })] : [];
}

function parseNarActual(html, code, url, now) {
  const articleDate = /<meta\b[^>]*property=["']article:published_time["'][^>]*content=["']([^"']+)/i.exec(html)?.[1];
  const timestamp = Date.parse(articleDate ?? '');
  if (!Number.isFinite(timestamp) || timestamp > now) return [];
  const articleDay = localDay(timestamp);
  const source = 'NAR';
  const body = textOf(html);
  const latest = code === 'existing-sales'
    ? new RegExp('Existing.home sales (?:decreased|fell|increased|rose|jumped|slid|dropped|remained).*? in (' + MONTH_WORD + '\\s+\\d{4})', 'i').exec(body)
    : new RegExp('Pending home sales (?:decreased|fell|increased|rose|jumped|slid|dropped|remained).*? in (' + MONTH_WORD + '\\s+\\d{4})', 'i').exec(body);
  const period = englishMonth(latest?.[1]);
  const quote = /class="callout__block-number"[^>]*>\s*([+−-]?\d+(?:\.\d+)?)%/.exec(html)?.[1];
  if (!period || numberText(quote) == null) return [];
  const event = release(code, { day: articleDay, clock: '10:00', period, source, url, priority: 36, series: 'mom', adjustment: 'sa' });
  const summary = [published(event, { actual: numberText(quote), unit: '%' })];
  if (code === 'existing-sales') {
    const headline = /Total existing.home sales.{0,550}?seasonally adjusted annual rate of ([\d.]+) million/i.exec(body);
    if (headline) summary.push(published(event, {
      actual: String(Math.round(Number(headline[1]) * 1000)), unit: '千户', series: 'annualized-level'
    }));
  }
  return summary;
}

function parseMichigan(html) {
  const body = textOf(html);
  const next = new RegExp('Next data release:\\s*(?:\\w+,\\s*)?(' + EN_DATE + ')\\s+for\\s+(Final|Preliminary) (' + MONTH_WORD + ') data at (\\d{1,2}(?::\\d{2})?\\s*[ap]m) ET', 'i').exec(body);
  const day = englishDay(next?.[1]);
  const period = englishMonth(next?.[3], day?.slice(0, 4));
  return day && period ? [release('sentiment', {
    day, clock: next[4], period, stage: next[2].toLowerCase(), source: 'University of Michigan', url: MICH
  })] : [];
}

function parseMichiganActual(html, events, errors) {
  const title = new RegExp('<h1[^>]*>\\s*(Preliminary|Final) Results for (' + MONTH_WORD + '\\s+\\d{4})\\s*</h1>', 'i').exec(html);
  if (!title) return [];
  const period = englishMonth(title[2]);
  const stage = title[1].toLowerCase();
  const schedules = events.filter(event => event.code === 'sentiment' && event.period === period && event.stage === stage
    && event.time_precision === 'minute' && ['University of Michigan', 'FRED', 'FRED API'].includes(event.source));
  // A current summary does not carry a publication date. Require a single
  // release clock for its labeled period and stage before binding any readings.
  if (new Set(schedules.map(event => event.scheduled_at)).size !== 1) return [];
  const scheduled = schedules[0];
  const series = { 'Index of Consumer Sentiment': 'index', 'Index of Consumer Expectations': 'expectations-index', 'Current Economic Conditions': 'current-index' };
  const reading = (key, actual, previous, unit) => published(
    schedules.find(event => event.series === key) ?? { ...scheduled, name_zh: null, name_en: null }, {
      actual, previous, url: MICH, series: key, unit,
      actual_source: 'University of Michigan', priority: 34, source: 'University of Michigan'
    }
  );
  const indexes = rows(html).flatMap(({ cells: [name, actual, previous] }) =>
    series[name] && numberText(actual) != null ? [reading(series[name], numberText(actual), numberText(previous), '点')] : []);
  // The headline table contains sentiment indexes. The two inflation
  // expectations are published separately in the director's release note.
  const note = textOf(/<div\b[^>]*\bid=["']richnote["'][^>]*>\s*<h2\b[^>]*>[^<]*<\/h2>\s*<div\b[^>]*>([\s\S]*?)<\/div>/i.exec(html)?.[1]);
  const expectations = [['year-ahead', '1-year-inflation-expectations'], ['long-run', '5-year-inflation-expectations']];
  const sentences = note.split(/(?<=[.!?])\s+/);
  const surveyMonth = title[2].split(/\s+/)[0];
  const verb = '(?:ticked (?:up|down)|(?:inched|edged|moved) (?:up|down)|rose|fell|increased|decreased|declined|eased|dropped)';
  const value = '([+-]?\\d+(?:\\.\\d+)?)%';
  const unchanged = '(?:(?:remained|were|stayed|held) (?:unchanged|steady|stable) at|(?:were|came in) at)';
  // A complete clause may end at the current reading, identify the current
  // month, or append a clearly labeled comparison range. Do not accept a
  // numeric prefix followed by an earlier or projected period.
  const end = '(?: this month| in ' + surveyMonth + ')?'
    + '(?:, (?:within a [\\d.]+% to [\\d.]+% range|landing at the top of the \\d{4} range of [\\d.]+% to [\\d.]+%))?\\.?$';
  for (const [label, key] of expectations) {
    const prefix = '^' + label + ' inflation expectations ';
    const fromTo = new RegExp(prefix + verb + ' from ' + value + '( last month)? to ' + value + end, 'i');
    const current = new RegExp(prefix + '(?:' + verb + '(?: slightly)? to|' + unchanged + ') ' + value + end, 'i');
    const matches = sentences.flatMap(sentence => {
      const movement = fromTo.exec(sentence);
      if (movement) return [[movement[3], movement[2] ? movement[1] : null]];
      const reading = current.exec(sentence);
      return reading ? [[reading[1], null]] : [];
    });
    if (!matches.length) continue;
    const [[actual, previous]] = matches;
    if (new Set(matches.map(([current]) => Number(current))).size > 1) {
      errors.push({ ...calendarError('University of Michigan', 'actual_conflict', MICH), event: key, period });
      indexes.push({ ...reading(key, null, null, '%'), actual_conflict: true });
      continue;
    }
    indexes.push(reading(key, numberText(actual), numberText(previous), '%'));
  }
  return indexes;
}

function parseNahbActual(html, events) {
  const body = textOf(html);
  const header = new RegExp('HMI Key Findings:\\s*(' + MONTH_WORD + '\\s+\\d{4})', 'i').exec(body);
  const period = englishMonth(header?.[1]);
  const scheduled = events.find(event => event.code === 'nahb' && event.period === period);
  const headline = /Builder confidence in the market for newly built single.family homes (?:fell|rose|increased|decreased|ticked (?:up|down)|\s*remained (?:unchanged)?).{0,48}?\b(?:to|at) (\d{1,3})/i.exec(body);
  if (!scheduled || !headline || Number(headline[1]) > 100) return [];
  return [published(scheduled, { actual: headline[1], url: NAHB_HMI, series: 'index', unit: '点' })];
}

function parseMbaArticle(html, url) {
  const day = /^\/news-and-research\/newsroom\/news\/(\d{4})\/(\d{2})\/(\d{2})\//.exec(new URL(url).pathname)?.slice(1).join('-');
  const body = textOf(html);
  const releaseDate = englishDay(new RegExp('WASHINGTON[^()]*\\((' + EN_DATE + ')\\)', 'i').exec(body)?.[1]);
  const horizon = day === MBA_HOLIDAY_DAY ? '(one week|two weeks)' : '(one week)';
  const reading = new RegExp('Mortgage applications (decreased|dropped|fell|increased|rose|jumped) ([\\d.]+) percent from ' + horizon + ' earlier.{0,115}week ending (' + EN_DATE + ')', 'i').exec(body);
  const period = englishDay(reading?.[4]);
  if (!day || day !== releaseDate || !period) return [];
  const twoWeeks = /^two weeks$/i.test(reading[3]);
  if (day === MBA_HOLIDAY_DAY && (!MBA_HOLIDAY_PERIODS.includes(period) || (twoWeeks && period !== MBA_HOLIDAY_PERIODS[1]))) return [];
  const actual = (/decreased|dropped|fell/i.test(reading[1]) ? '-' : '') + reading[2];
  const readingRow = published(release('mba', {
    day, clock: '00:00', period, source: 'MBA', url, series: twoWeeks ? 'applications-2wow' : 'applications-wow', adjustment: 'sa',
    time_precision: 'day', release_day: day, unit: '%'
  }), { actual });
  if (day !== MBA_HOLIDAY_DAY) return [readingRow];
  // An explicit two-week reading ending Jan 1 evidences both survey weeks,
  // but is only ONE numeric observation; never infer the intervening week's change.
  const covered = twoWeeks ? MBA_HOLIDAY_PERIODS : [period];
  return [readingRow, ...mbaHolidayNoticeRows(scheduledAt(day, '00:00'))
    .filter(row => covered.includes(row.period))
    .map(row => ({ ...row, source_url: url, actual_url: url, published_document: true, priority: 35 }))];
}

function parseApartmentList(html) {
  const article = textOf(html).split(/Apartment List National Rent Report/i).at(-1)?.slice(0, 6000) ?? '';
  const day = englishDay(new RegExp('^.{0,60}?(' + EN_DATE + ')', 'i').exec(article)?.[1]);
  if (!day) return [];
  const result = new RegExp('Rents (fell|rose|increased|decreased) by ([\\d.]+) percent in (' + MONTH_WORD + ')\\b', 'i').exec(article);
  const dataMonth = englishMonth(result?.[3], day.slice(0, 4));
  if (!result || !dataMonth) return [];
  const period = dataMonth > day.slice(0, 7) ? String(Number(day.slice(0, 4)) - 1) + dataMonth.slice(4) : dataMonth;
  const base = release('apartmentlist', { day, clock: '00:00', period, source: 'Apartment List', url: APARTMENT_LIST,
    time_precision: 'day', release_day: day });
  const actual = (/fell|decreased/i.test(result[1]) ? '-' : '') + result[2];
  const level = /national median monthly rent now stands at \$([\d,]+)/i.exec(article)?.[1];
  return [
    published(base, { actual, series: 'mom', unit: '%' }),
    ...(numberText(level) != null ? [published(base, { actual: numberText(level), series: 'level', unit: '美元' })] : [])
  ];
}

function parsePmms(html, url) {
  return rows(html).flatMap(({ cells: [date, rate, change, rate15, change15] }) => {
    const day = englishDay(date);
    if (!day) return [];
    const base = { day, clock: '12:00', period: day, source: 'Freddie Mac', url, unit: '%' };
    return [[rate, change, '30-year-rate'], [rate15, change15, '15-year-rate']].flatMap(([current, delta, series]) => {
      const actual = numberText(/([+−-]?\d+(?:\.\d+)?)\s*%$/.exec(current ?? '')?.[1]);
      const changeNumber = numberText(/([+−-]?\d+(?:\.\d+)?)\s*%$/.exec(delta ?? '')?.[1]);
      if (actual == null) return [];
      return [published(release('pmms', { ...base, series }), {
        actual, previous: changeNumber == null ? null : rounded(Number(actual) - Number(changeNumber), 2)
      })];
    });
  });
}

function parseFedMeetings(html) {
  return [...html.matchAll(/(\d{4}) FOMC Meetings<\/a><\/h[2-6]>([\s\S]*?)(?:<div class="panel-footer">|$)/gi)].flatMap(([, year, panel]) =>
    [...panel.matchAll(/class="(?:fomc-meeting--shaded )?row fomc-meeting"([\s\S]*?)(?=class="(?:fomc-meeting--shaded )?row fomc-meeting"|$)/gi)].flatMap(([, block]) => {
      const month = /fomc-meeting__month[^>]*>([\s\S]*?)<\/div>/i.exec(block);
      const rawDays = /fomc-meeting__date[^>]*>([\s\S]*?)<\/div>/i.exec(block);
      const finalDay = textOf(rawDays?.[1]).match(/(?:[-–]\s*)?(\d{1,2})\s*\*?$/)?.[1];
      const day = finalDay && englishDay(textOf(month?.[1]) + ' ' + finalDay, year);
      if (!day) return [];
      const minutesDay = englishDay(new RegExp('Released (' + EN_DATE + ')', 'i').exec(textOf(block))?.[1]);
      const statement = /href="(\/newsevents\/pressreleases\/monetary\d{8}[a-z]\.htm)"/i.exec(block)?.[1];
      const minutesUrl = /href="(\/monetarypolicy\/fomcminutes\d{8}\.htm)"/i.exec(block)?.[1];
      const common = { clock: '14:00', period: day, source: 'Federal Reserve', url: FED_CALENDAR };
      return [
        release('fed', { ...common, day, article: statement, series: 'target-range', unit: '%' }),
        ...(minutesDay ? [release('fomc-minutes', { ...common, day: minutesDay, series: 'release',
          ...(minutesUrl ? { published_document: true, actual_url: FED + minutesUrl, priority: 37 } : {})
        })] : [])
      ];
    }));
}

function parseFedMonth(html, year, month, url) {
  return [...html.matchAll(/<div class="panel-body">([\s\S]*?)(?=<div class="panel-body">|$)/gi)].flatMap(([, panel]) => {
    const paragraphs = [...panel.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].map(match => textOf(match[1])).filter(Boolean);
    const index = paragraphs.findIndex(value => /^FOMC Minutes$/i.test(value));
    if (index < 1) return [];
    const releaseDay = /^\d{1,2}$/.test(paragraphs[index + 2]) ? paragraphs[index + 2] : null;
    const meeting = new RegExp('^Meeting of (' + MONTH_WORD + ') (?:\\d{1,2}[-–])?(\\d{1,2})$', 'i').exec(paragraphs[index + 1]);
    if (!releaseDay || !meeting) return [];
    const day = englishDay(month + ' ' + releaseDay, year);
    let period = englishDay(meeting[1] + ' ' + meeting[2], year);
    if (period > day) period = englishDay(meeting[1] + ' ' + meeting[2], Number(year) - 1);
    return [release('fomc-minutes', {
      day, clock: paragraphs[index - 1], period, source: 'Federal Reserve', url, series: 'release'
    })];
  });
}

function rateNumber(value) {
  const mixed = /^(\d+)(?:[- ](\d+)\/(\d+))$/.exec(value) ?? /^(\d+)\/(\d+)$/.exec(value);
  if (mixed?.length === 4) return String(Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3]));
  if (mixed) return String(Number(mixed[1]) / Number(mixed[2]));
  return numberText(value);
}

function parseFedStatement(html, event, url) {
  const articleDay = englishDay(textOf(/class="article__time"[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1]));
  if (articleDay !== localDay(event.scheduled_at)
    || (event.period && !articleDay.startsWith(event.period))) return [];
  const range = /target range for the federal funds rate.{0,95}?(\d+(?:\.\d+|[- ]\d+\/\d+)?)\s+(?:to|[-–])\s+(\d+(?:\.\d+|[- ]\d+\/\d+)?)\s+percent/i.exec(textOf(html));
  const low = rateNumber(range?.[1]);
  const high = rateNumber(range?.[2]);
  if (low == null || high == null || Number(low) > Number(high)) return [];
  const policy = /decided to (raise|lower) the target range for the federal funds rate by (\d+(?:\.\d+|[- ]\d+\/\d+|\/\d+)?) percentage point/i.exec(textOf(html));
  const movement = policy && Number(rateNumber(policy[2])) * (policy[1].toLowerCase() === 'raise' ? 1 : -1);
  const maintained = /decided to maintain the target range for the federal funds rate/i.test(textOf(html));
  const previous = movement ? String(Number(rounded(Number(low) - movement, 2))) + '–' + Number(rounded(Number(high) - movement, 2))
    : maintained ? low + '–' + high : null;
  const bound = event.series === 'lower-bound' ? 0 : event.series === 'upper-bound' ? 1 : null;
  return [published({ ...event, source: 'Federal Reserve', priority: 37 }, {
    actual: bound == null ? low + '–' + high : [low, high][bound],
    previous: bound == null ? previous : previous?.split('–')[bound] ?? null, url
  })];
}

function parseFedRevised(html, url) {
  const body = textOf(html);
  if (!/announced a revised tentative schedule of Federal Open Market Committee meetings in 2027/i.test(body)) return [];
  return [...body.matchAll(new RegExp('(' + MONTH_WORD + ') (?:\\d{1,2}-)?(\\d{1,2})\\s*\\([\\w-]+\\)', 'gi'))].flatMap(([, month, end]) => {
    if (month === 'October') return [];  // Revision states this meeting has no policy decision.
    const day = englishDay(month + ' ' + end, '2027');
    return day ? [release('fed', {
      day, clock: '14:00', period: day, source: 'Federal Reserve', url, series: 'target-range', unit: '%', priority: 37
    })] : [];
  });
}

const readHtml = (read, source, url, pattern, options = {}) =>
  read(source, url, { validate: body => pattern.test(body), ...options });

export async function officialSchedules({ lower, upper, now, read, errors }) {
  const first = localDay(lower);
  const last = localDay(upper - 1);
  const years = Array.from({ length: +last.slice(0, 4) - +first.slice(0, 4) + 1 }, (_, i) => +first.slice(0, 4) + i);
  const months = [...new Set([first.slice(0, 7), ...Array.from({ length: Math.ceil((upper - lower) / DAY_MS) + 1 },
    (_, i) => shiftDay(first, i).slice(0, 7))])].filter(key => key <= last.slice(0, 7));
  const tasks = [
    ...Object.keys(BLS_CODES).map(async kind => {
      let url = BLS + '/schedule/news_release/' + kind + '.htm';
      let html = await readHtml(read, 'BLS', url, /Reference Month/i);
      if (!html) {
        url = 'https://data.bls.gov/schedule/news_release/' + kind + '.htm';
        html = await readHtml(read, 'BLS', url, /Reference Month/i);
      }
      return parseBlsCalendar(html, kind, url);
    }),
    ...years.map(async year => {
      const url = CENSUS + '/economic-indicators/calendar-listview-' + year + '.html';
      const inYear = events => events.filter(event => localDay(event.scheduled_at).startsWith(String(year)));
      const annual = inYear(parseCensusCalendar(await readHtml(read, 'U.S. Census Bureau', url, /New Residential Construction/i), url));
      if (annual.length) return annual;
      const current = CENSUS + '/economic-indicators/calendar-listview.html';
      return inYear(parseCensusCalendar(await readHtml(read, 'U.S. Census Bureau', current, /New Residential Construction/i), current));
    }),
    readHtml(read, 'U.S. Census Bureau', CENSUS_SOC, /Survey of Construction Release Schedule/i).then(parseCensusSoc),
    ...years.map(async year => {
      const currentYear = Number(localDay(Date.now()).slice(0, 4));
      const url = year > currentYear ? BEA + '/news/schedule/next-year' : BEA_DATES;
      return parseBeaCalendar(await readHtml(read, 'BEA', url, /Personal Income and Outlays/i), url, year);
    }),
    readHtml(read, 'FHFA', FHFA_DATES, /id="ReleaseDates"/i).then(parseFhfaCalendar),
    readHtml(read, 'NAHB', NAHB, /Reporting Period/i).then(parseNahbCalendar),
    readHtml(read, 'NAR', NAR_DATES, /Statistical News Release Schedule/i).then(html => parseNarCalendar(html, NAR_DATES)),
    ...['existing-sales', 'pending-sales'].map(async code => {
      const url = NAR + '/research-and-statistics/housing-statistics/' + (code === 'existing-sales' ? 'existing-home-sales' : 'pending-home-sales');
      const html = await readHtml(read, 'NAR', url, /Latest News/i);
      const actuals = parseNarActual(html, code, url, now);
      const headline = actuals[0];
      if (code === 'existing-sales' && headline && headline.scheduled_at >= lower - 3 * DAY_MS) {
        const link = /href="(?:https:\/\/(?:www\.)?nar\.realtor)?(\/newsroom\/existing-home-sales-[^"#?]+)"/i.exec(html)?.[1];
        if (link) {
          const releaseUrl = NAR + link;
          const article = await readHtml(read, 'NAR', releaseUrl, /Existing.home sales/i);
          const articleDate = Date.parse(/<meta\b[^>]*property=["']article:published_time["'][^>]*content=["']([^"']+)/i.exec(article)?.[1] ?? '');
          const quote = new RegExp('existing.home sales to a seasonally adjusted annual rate of ([\\d.]+) million in (' + MONTH_WORD + ')', 'i').exec(textOf(article));
          if (Number.isFinite(articleDate) && articleDate <= now && localDay(articleDate) === localDay(headline.scheduled_at)
              && englishMonth(quote?.[2], headline.period.slice(0, 4)) === headline.period) {
            actuals.push(published({ ...headline, series: 'annualized-level', unit: '千户' }, {
              actual: String(Math.round(Number(quote[1]) * 1000)), url: releaseUrl
            }));
          }
        }
      }
      return [...parseNarLanding(html, code, url), ...actuals];
    }),
    readHtml(read, 'University of Michigan', MICH, /Index of Consumer Sentiment/i).then(parseMichigan),
    readHtml(read, 'Apartment List', APARTMENT_LIST, /Apartment List National Rent Report/i).then(parseApartmentList),
    (async () => {
      const html = await readHtml(read, 'MBA', MBA_NEWS, /Mortgage Applications/i);
      const links = [...new Set([...html.matchAll(/href="(?:https:\/\/www\.mba\.org)?(\/news-and-research\/newsroom\/news\/\d{4}\/\d{2}\/\d{2}\/[^"#?]*mortgage-applications[^"#?]*)"/gi)]
        .map(match => match[1]))].slice(0, 5);
      return (await Promise.all(links.map(async link => {
        const url = MBA + link;
        return parseMbaArticle(await readHtml(read, 'MBA', url, /Weekly Mortgage Applications Survey/i), url);
      }))).flat();
    })(),
    readHtml(read, 'Freddie Mac', PMMS + '/pmms_archives', /30.{0,12}Yr|30.year/i).then(html => parsePmms(html, PMMS + '/pmms_archives')),
    (async () => {
      const html = await readHtml(read, 'Federal Reserve', FED_CALENDAR, /FOMC Meetings/i);
      const schedule = parseFedMeetings(html);
      // The Board's revised notice supersedes the older 2027 meeting panel.
      if (!years.includes(2027) || now < Date.parse('2026-11-12T17:45:00Z')) return schedule;
      const url = FED + '/newsevents/pressreleases/monetary20261112a.htm';
      const revision = parseFedRevised(await readHtml(read, 'Federal Reserve', url, /revised tentative schedule/i), url);
      if (!revision.length) return schedule;
      const statements = new Map(schedule.filter(event => event.code === 'fed' && event.article)
        .map(event => [event.period, event.article]));
      return [
        ...schedule.filter(event => event.code !== 'fed' || !event.period.startsWith('2027')),
        ...revision.map(event => ({ ...event, article: statements.get(event.period) }))
      ];
    })(),
    ...months.map(async key => {
      const [year, month] = key.split('-');
      const name = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(new Date(key + '-01T00:00:00Z'));
      const url = FED + '/newsevents/' + year + '-' + name.toLowerCase() + '.htm';
      return parseFedMonth(await readHtml(read, 'Federal Reserve', url, /Calendar/i), year, name, url);
    })
  ];
  const settled = await Promise.allSettled(tasks);
  for (const result of settled) {
    if (result.status === 'rejected') errors.push(calendarError('Official calendars', 'invalid_payload', null));
  }
  return [...settled.flatMap(result => result.status === 'fulfilled' ? result.value : []), ...mbaHolidayNoticeRows(now)]
    .filter(event => Number.isFinite(event.scheduled_at) && event.scheduled_at >= lower - 3 * DAY_MS && event.scheduled_at < upper + 3 * DAY_MS)
    .map(event => ({ priority: 34, ...event }));
}

const BLS_SERIES = {
  cpi: { mom: 'CUSR0000SA0', yoy: 'CUUR0000SA0' },
  'core-cpi': { mom: 'CUSR0000SA0L1E', yoy: 'CUUR0000SA0L1E' },
  ppi: { mom: 'WPSFD4', yoy: 'WPUFD4' },
  payrolls: { change: 'CES0000000001' },
  unemployment: { rate: 'LNS14000000' },
  jolts: { level: 'JTS000000000000000JOL' }
};

async function readBlsActual(event, series, id, read) {
  const period = event.period;
  const year = Number(period.slice(0, 4));
  const clock = series === 'yoy' ? 12 : 1;
  const api = 'https://api.bls.gov/publicAPI/v2/timeseries/data/' + id
    + '?startyear=' + (series === 'yoy' || period.endsWith('-01') || period.endsWith('-02') ? year - 1 : year) + '&endyear=' + year;
  const body = await read('BLS', api, { validate: value => /"status"\s*:\s*"REQUEST_SUCCEEDED"/.test(value) });
  if (!body) return null;
  const result = JSON.parse(body).Results?.series?.find(item => item.seriesID === id);
  const values = new Map((result?.data ?? []).filter(row => /^M(?:0[1-9]|1[0-2])$/.test(row.period) && numberText(row.value) != null)
    .map(row => [row.year + '-' + row.period.slice(1), Number(row.value)]));
  // The public BLS series are current datasets. Restrict them to their latest
  // observation instead of assigning today’s revised history to old releases.
  if ([...values.keys()].sort().at(-1) !== period) return null;
  const value = values.get(period);
  const previousPeriod = priorMonth(period);
  const prior = values.get(previousPeriod);
  let actual;
  let previous;
  let unit;
  if (series === 'mom' || series === 'yoy') {
    actual = rounded((value / values.get(priorMonth(period, clock)) - 1) * 100);
    previous = rounded((prior / values.get(priorMonth(previousPeriod, clock)) - 1) * 100);
    unit = '%';
  } else if (event.code === 'payrolls') {
    actual = value - prior;
    previous = prior - values.get(priorMonth(period, 2));
    unit = '千人';
  } else {
    actual = value;
    previous = prior;
    unit = event.code === 'jolts' ? '千个' : '%';
  }
  if (numberText(actual) == null) return null;
  return published({ ...event, source: 'BLS', priority: 34 }, {
    actual: numberText(actual), previous: numberText(previous), series, adjustment: series === 'yoy' ? 'nsa' : 'sa',
    url: 'https://data.bls.gov/timeseries/' + id, unit
  });
}

export async function officialActuals({ events, confirmed, now, read, errors }) {
  const recent = events.filter(event => event.scheduled_at <= now && now - event.scheduled_at <= OBSERVATION_LOOKBACK_MS);
  const due = [...recent, ...events.filter(event => event.recheck && event.scheduled_at <= now && event.actual == null && !event.published_document)];
  const tasks = [];
  if (recent.some(event => ['starts', 'permits', 'completions', 'new-sales', 'retail'].includes(event.code))) {
    const url = CENSUS + '/economic-indicators/';
    tasks.push(readHtml(read, 'U.S. Census Bureau', url, /"RESCONST"/).then(html => parseCensusCurrent(html, recent, now)));
  }
  if (due.some(event => ['starts', 'permits', 'completions'].includes(event.code) && event.stage !== 'revised')) {
    const constructionUrl = CENSUS + '/construction/nrc/current/index.html';
    tasks.push(readHtml(read, 'U.S. Census Bureau', constructionUrl, /New Residential Construction/i).then(html =>
      parseCensusConstruction(html, due, now, constructionUrl)));
  }
  if (recent.some(event => event.code === 'sentiment')) {
    tasks.push(readHtml(read, 'University of Michigan', MICH, /Index of Consumer Sentiment/i).then(html => parseMichiganActual(html, recent, errors)));
  }
  if (recent.some(event => event.code === 'nahb')) {
    tasks.push(readHtml(read, 'NAHB', NAHB_HMI, /HMI Key Findings/i).then(html => parseNahbActual(html, recent)));
  }
  for (const event of due) {
    if (event.source === 'BEA' && event.article) {
      const url = BEA + event.article;
      tasks.push(readHtml(read, 'BEA', url, /Bureau of Economic Analysis/i).then(html => parseBeaActual(html, event, url)));
    }
    // A meeting notice can precede the publication of its statement.
    // Only follow a statement actually linked by the Board's meeting page.
    if (event.code === 'fed' && event.article) {
      const url = FED + event.article;
      tasks.push(readHtml(read, 'Federal Reserve', url, /FOMC statement/i).then(html => parseFedStatement(html, event, url)));
    }
    if (event.code === 'fomc-minutes' && !event.published_document && isoDay(event.period)
      && (event.source === 'Federal Reserve' || event.recheck)) {
      const url = FED + '/monetarypolicy/fomcminutes' + event.period.replace(/-/g, '') + '.htm';
      tasks.push(readHtml(read, 'Federal Reserve', url, /Minutes of the Federal Open Market Committee/i)
        .then(html => html ? [{ ...event, source: 'Federal Reserve', published_document: true, actual_url: url, priority: 37 }] : []));
    }
    if (event.code === 'fhfa' && (event.source === 'FHFA' || event.recheck) && /^\d{4}-\d{2}$/.test(event.period ?? '')) {
      const [year, month] = localDay(event.scheduled_at).split('-');
      const url = FHFA + '/reports/house-price-index/' + year + '/' + Number(month);
      tasks.push(readHtml(read, 'FHFA', url, /House Price Index/i).then(html => {
        const dated = /"datePublished"\s*:\s*"(\d{4}-\d{2}-\d{2})T/.exec(html)?.[1];
        if (event.recheck && dated !== localDay(event.scheduled_at)) return [];
        const main = /class="[^"]*field--name-body[^"]*"[^>]*>([\s\S]*?)<\/div>/i.exec(html)?.[1];
        const body = textOf(main);
        const yearOverYear = new RegExp('house prices (rose|increased|fell|decreased) ([\\d.]+) percent from '
          + MONTH_WORD + ' \\d{4} to (' + MONTH_WORD + ' \\d{4})', 'i').exec(body);
        const period = englishMonth(yearOverYear?.[3]);
        if (period !== event.period) return [];
        const mom = /(?:up|down) ([\d.]+) percent from the previous month/i.exec(body);
        const yearly = (/(fell|decreased)/i.test(yearOverYear[1]) ? '-' : '') + yearOverYear[2];
        const monthly = mom ? (/^down/i.test(mom[0]) ? '-' : '') + mom[1]
          : /house prices were unchanged from the previous month/i.test(body) ? '0.0' : null;
        const observation = { ...event, source: 'FHFA', priority: 34 };
        return [
          published(observation, { actual: yearly, url, series: 'yoy', adjustment: 'sa', unit: '%' }),
          ...(monthly == null ? [] : [published(observation, { actual: monthly, url, series: 'mom', adjustment: 'sa', unit: '%' })])
        ];
      }));
    }
  }
  const checked = new Set();
  for (const event of recent) {
    if (!BLS_SERIES[event.code] || !/^\d{4}-\d{2}$/.test(event.period ?? '')
      || !(event.source === 'BLS' || confirmed.has(event.scheduled_at + '|' + event.code))) continue;
    const key = event.scheduled_at + '|' + event.code + '|' + event.period;
    if (checked.has(key)) continue;
    checked.add(key);
    for (const [series, id] of Object.entries(BLS_SERIES[event.code])) tasks.push(readBlsActual(event, series, id, read));
  }
  const settled = await Promise.allSettled(tasks);
  for (const result of settled) {
    if (result.status === 'rejected') errors.push(calendarError('Official values', 'invalid_payload', null));
  }
  return settled.flatMap(result => result.status === 'fulfilled' ? result.value ?? [] : []);
}
