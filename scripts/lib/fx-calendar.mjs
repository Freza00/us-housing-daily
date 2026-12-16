import { createHash } from 'node:crypto';

const ORIGIN = 'https://rl.fx678.com';
const CURRENT_WEEK = `${ORIGIN}/Index_week.html`;
const SOURCE = 'FX678';
const DAY = 86_400_000;
const REQUEST_MS = 6_000;
const DETAIL_LIMIT = 9;
// The overviews cover headline, core and explicitly defined exclusion measures, without industry baskets.
const PRICE_PREFIX = '(?:未季调|季调后|季调|核心|最终需求|(?:扣除|剔除)(?:食品|食物)[、和及]?能源(?:[、和及]贸易)?的?)*';
const PRICE_SUFFIX = '(?:[\\s-]|年化季率|月率|年率|季率|同比|环比|读数|指数|初值|终值|修正值|修订值|未季调|季调后|季调|最终需求)*';
const headlinePrice = name => new RegExp(`^${PRICE_PREFIX}(?:${name})${PRICE_SUFFIX}$`, 'i');
const residentialDetails = /(?:独栋|单户|单家庭|多户|多家庭|公寓|联排|中西部|东北部|南部|西部|分项|销售库存|销售价格|中位价|待售量)/;
const RELEASES = [
  ['fed', /联邦基金利率目标|^(?:美联储)?(?:利率决议|联邦基金利率决议)|联储利率决议/, 'Federal Funds Target Rate'],
  ['fomc-minutes', /(?:FOMC|美联储).*(?:会议纪要|政策纪要)/i, 'FOMC Meeting Minutes'],
  ['cpi', headlinePrice('CPI|消费者(?:物价|价格)指数'), 'CPI'],
  ['pce', headlinePrice('PCE(?:物价|价格)指数|个人消费支出(?:物价|价格)指数'), 'PCE Price Index'],
  ['ppi', headlinePrice('PPI|生产者(?:物价|价格)指数'), 'Producer Price Index'],
  ['payrolls', /非农就业(?:人数|人口)变动/, 'Nonfarm Payrolls'],
  ['unemployment', /^失业率|^(?:季调后|季调|未季调)失业率/, 'Unemployment Rate'],
  ['jolts', /^(?:季调后|未季调)?(?:JOLTS)?(?:职位|工作岗位)空缺/i, 'JOLTS Job Openings'],
  ['claims', /^(?:季调后|未季调)?(?:初请|续请|初次申请|持续申请)失业金/, 'Unemployment Insurance Claims'],
  ['retail', /^(?:季调后|未季调)?(?:(?:核心|(?:剔除|扣除)汽车(?:[、及和]汽油)?的?)?(?:零售销售(?:额)?|零售额)|(?:关联GDP的)?零售额控制组)(?:[\s-]|月率|年率|同比|环比|季调后|未季调|初值|终值|修正值|修订值)*$/i, 'Retail Sales'],
  ['gdp', /^(?:季调后|实际)*(?:GDP|国内生产总值)(?:[\s-]|年化|年率|季率|季调后|初值|预估值|二次估算|第二次估算|终值|修正值|修订值|亿美元)*$/i, 'Real GDP'],
  ['sentiment', /密歇根大学.*(?:消费者信心|消费者预期|经济现况|通胀率预期)/, 'University of Michigan Consumer Sentiment'],
  ['starts', /新屋开工|新住宅开工/, 'Housing Starts'],
  ['permits', /营建许可|建筑许可/, 'Building Permits'],
  ['completions', /新屋(?:完工|竣工)|住宅(?:完工|竣工)/, 'Housing Completions'],
  ['new-sales', /新屋销售|新建住宅销售/, 'New Home Sales'],
  ['pending-sales', /成屋签约销售|待完成房屋销售/, 'Pending Home Sales'],
  ['existing-sales', /成屋销售|二手房(?:销售|销量)/, 'Existing Home Sales'],
  ['case-shiller', /Case[-\s]?Shiller|凯斯[·\s-]*席勒|(?:S&P\s*\/?\s*CS|标普(?:\/CS)?|[12]0座[^ ]*城市).*房价/i, 'Case-Shiller Home Price Index'],
  ['fhfa', /FHFA.*房价|联邦住房金融(?:局|署).*房价/i, 'FHFA House Price Index'],
  ['nahb', /NAHB.*(?:房产|住房|房屋)|(?:住房|房产)市场指数.*NAHB/i, 'NAHB Housing Market Index'],
  ['mba', /^MBA(?:.*(?:贷款|按揭).*(?:申请|购买|再融资)|(?:30|15)年期.*利率)/i, 'MBA Mortgage Applications Survey'],
  ['pmms', /(?:Freddie Mac|房地美|PMMS).*(?:抵押贷款|房贷|按揭|利率)/i, 'Freddie Mac Primary Mortgage Market Survey'],
  ['zillow', /\bZillow\b.*(?:房价|住房价值|房屋价值|租金)|\bZHVI\b|\bZORI\b/i, 'Zillow Housing Index'],
  ['apartmentlist', /Apartment\s*List.*(?:租金|\brent\b)/i, 'Apartment List Rent Index']
];

const SERIES_LABELS = {
  yoy: 'YoY', mom: 'MoM', wow: 'WoW', qoq: 'QoQ', 'annualized-qoq': 'Annualized QoQ',
  'annualized-level': 'Annualized Level', index: 'Index', level: 'Level', 'upper-bound': 'Upper Bound',
  'lower-bound': 'Lower Bound', 'target-range': 'Target Range', initial: 'Initial Claims',
  continuing: 'Continued Claims', 'four-week-average': 'Four-Week Average',
  'applications-index': 'Applications Index', 'applications-wow': 'Applications WoW',
  'purchase-index': 'Purchase Index', 'refinance-index': 'Refinance Index',
  '30-year-rate': '30-Year Fixed Rate', '15-year-rate': '15-Year Fixed Rate',
  'private-change': 'Private Payroll Change', 'manufacturing-change': 'Manufacturing Payroll Change',
  change: 'Change', rate: 'Rate', 'expectations-index': 'Expectations Index',
  'current-index': 'Current Conditions Index', '1-year-inflation-expectations': '1-Year Inflation Expectations',
  '5-year-inflation-expectations': '5-Year Inflation Expectations'
};

function seriesFor(code, title) {
  const basis = /年化季率/.test(title) ? 'annualized-qoq'
    : /同比|年率|年增率/.test(title) ? 'yoy'
      : /月率|月环比|环比月/.test(title) ? 'mom'
        : /周环比|周率/.test(title) ? 'wow'
          : /季率/.test(title) ? 'qoq'
            : /年化/.test(title) ? 'annualized-level'
              : /指数|读数/.test(title) ? 'index' : 'level';
  if (code === 'fed') return /上限/.test(title) ? 'upper-bound' : /下限/.test(title) ? 'lower-bound' : 'target-range';
  if (code === 'fomc-minutes') return 'release';
  if (code === 'claims') return /四周|4周/.test(title) ? 'four-week-average' : /续请|持续/.test(title) ? 'continuing' : 'initial';
  if (code === 'payrolls') return /私营/.test(title) ? 'private-change' : /制造/.test(title) ? 'manufacturing-change' : 'change';
  if (code === 'unemployment') return 'rate';
  if (code === 'mba' || code === 'pmms') {
    const term = title.match(/(30|15)年/);
    if (term && /利率/.test(title)) return `${term[1]}-year-rate`;
    if (/购买|购房/.test(title)) return 'purchase-index';
    if (/再融资/.test(title)) return 'refinance-index';
    return `applications-${basis}`;
  }
  if (code === 'case-shiller') {
    const geography = title.match(/(10|20)\s*(?:座|个)?(?:大)?城市/);
    return `${geography ? `${geography[1]}-city` : /全国/.test(title) ? 'national' : 'composite'}-${basis}`;
  }
  if (code === 'ppi' && /核心|扣除食品能源|剔除食品能源/.test(title)) {
    return `${/食品能源和贸易|食品能源及贸易/.test(title) ? 'ex-food-energy-trade' : 'core'}-${basis}`;
  }
  if (code === 'retail') {
    if (/控制组/.test(title)) return `control-group-${basis}`;
    if (/(?:剔除|扣除).*(?:汽车).*汽油/.test(title)) return `ex-autos-gas-${basis}`;
    if (/核心|(?:剔除|扣除).*汽车/.test(title)) return `ex-autos-${basis}`;
  }
  if (code === 'sentiment') {
    if (/经济现况/.test(title)) return 'current-index';
    if (/消费者预期/.test(title)) return 'expectations-index';
    const term = title.match(/([15])年期.*通胀/);
    if (term) return `${term[1]}-year-inflation-expectations`;
  }
  if (code === 'zillow') return `${/ZORI|租金/i.test(title) ? 'rent' : 'home-value'}-${basis}`;
  return basis;
}

function englishName(base, series, stage, adjustment) {
  const label = SERIES_LABELS[series] ?? (series === 'release' ? null : series.split('-').map(word => {
    return SERIES_LABELS[word] ?? word[0].toUpperCase() + word.slice(1);
  }).join(' '));
  const labels = [label, stage && stage[0].toUpperCase() + stage.slice(1), adjustment?.toUpperCase()].filter(Boolean);
  return labels.length ? `${base} (${labels.join(', ')})` : base;
}

const isoDay = ms => new Date(ms).toISOString().slice(0, 10);
const shanghaiDay = ms => isoDay(ms + 8 * 3_600_000);
const datedWeek = monday => `${ORIGIN}/index_week/${isoDay(monday).replace(/-/g, '')}.html`;

function validDate(date) {
  const ms = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
  return Number.isFinite(ms) && isoDay(ms) === date ? ms : NaN;
}

function textOf(html) {
  return html.replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/?(?:br|div|p|li)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&(#x[0-9a-f]+|#\d+|nbsp|amp|lt|gt|minus|ndash|mdash|quot);/gi, (entity, key) => {
      const entities = {nbsp: ' ', amp: '&', lt: '<', gt: '>', minus: '−', ndash: '–', mdash: '—', quot: '"'};
      if (key[0] !== '#') return entities[key.toLowerCase()] ?? entity;
      const point = /^#x/i.test(key) ? parseInt(key.slice(2), 16) : Number(key.slice(1));
      return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
    }).normalize('NFKC').replace(/\s+/g, ' ').trim();
}

const NUMBER = '[+−-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+|(?=\\.\\d))(?:\\.\\d+)?';
const NUMERIC = new RegExp(`^(${NUMBER})\\s*%?(?:\\s*[-–—~至]\\s*(${NUMBER})\\s*%?)?$`);
const REVISED = new RegExp(`^(${NUMBER})\\s*%?\\s*(?:[（(]?修正前[)）]?\\s*[:：]?)\\s*(${NUMBER})\\s*%?$`);

function observation(cell = '') {
  const text = textOf(cell);
  const revised = text.match(REVISED);
  const normalize = value => value.replace(/−/g, '-').replace(/,/g, '');
  if (revised) return {value: normalize(revised[2]), unrevised: normalize(revised[1])};
  const match = text.match(NUMERIC);
  return {value: match ? match.slice(1).filter(Boolean).map(normalize).join('–') : null};
}

function extractPeriod(label, releaseDate) {
  const full = label.match(/^(?:截至)?(?:(\d{4})年\s*)?(\d{1,2})月\s*(\d{1,2})(?:日|号)(?:当周)?\s*/);
  const quarter = label.match(/^(?:(\d{4})年\s*)?第?([一二三四1-4])季度\s*/);
  const month = label.match(/^(?:(\d{4})年\s*)?(\d{1,2})月\s*/);
  const [releaseYear, releaseMonth] = releaseDate.split('-').map(Number);
  const inferYear = periodMonth => periodMonth > releaseMonth ? releaseYear - 1 : releaseYear;
  if (full) {
    const date = `${full[1] ?? inferYear(Number(full[2]))}-${full[2].padStart(2, '0')}-${full[3].padStart(2, '0')}`;
    return {period: Number.isFinite(validDate(date)) ? date : null, title: label.slice(full[0].length)};
  }
  if (quarter) {
    const q = Number(quarter[2]) || '一二三四'.indexOf(quarter[2]) + 1;
    return {period: `${quarter[1] ?? inferYear(q * 3)}-Q${q}`, title: label.slice(quarter[0].length)};
  }
  if (month && Number(month[2]) >= 1 && Number(month[2]) <= 12) {
    return {period: `${month[1] ?? inferYear(Number(month[2]))}-${month[2].padStart(2, '0')}`, title: label.slice(month[0].length)};
  }
  return {period: null, title: label};
}

function rowsOf(html) {
  return html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
}

function cellsOf(row) {
  return [...row.matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)<\/t[dh]>/gi)];
}

function attr(attrs, name) {
  const match = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'));
  return match?.[1] ?? match?.[2] ?? match?.[3];
}

function expandCells(cells, rowspans) {
  const result = [];
  for (let i = 0; i < rowspans.length; i += 1) {
    if (rowspans[i]?.remaining > 0) {
      result[i] = rowspans[i].html;
      rowspans[i].remaining -= 1;
    }
  }
  let column = 0;
  for (const [, attrs, content] of cells) {
    const rowspan = Math.min(100, Number(attr(attrs, 'rowspan')) || 1);
    const colspan = Math.min(20, Number(attr(attrs, 'colspan')) || 1);
    for (let i = 0; i < colspan; i += 1) {
      while (result[column] !== undefined) column += 1;
      result[column] = content;
      if (rowspan > 1) rowspans[column] = {remaining: rowspan - 1, html: content};
      column += 1;
    }
  }
  return result;
}

function detailLink(cell) {
  const href = attr(cell.match(/<a\b([^>]*)>/i)?.[1] ?? '', 'href');
  if (!href) return null;
  try {
    const url = new URL(href, ORIGIN);
    return url.origin === ORIGIN && /^\/(?:content\/)?id\/\d+\.html$/i.test(url.pathname) ? `${ORIGIN}${url.pathname}` : null;
  } catch {
    return null;
  }
}

function makeEvent({label, date, time, url, previous = '', forecast = '', actual = '', detailUrl = null}) {
  const {period, title: labelWithoutPeriod} = extractPeriod(label, date);
  const unitMatch = labelWithoutPeriod.match(/\s*\((%|万(?:户|人|套)?|千(?:户|人|套)|百万(?:户|人|套)?|亿美元|美元|户|人|套|点|指数点|百分点|基点)\)(?=\s*(?:\(|$))/);
  const title = unitMatch ? labelWithoutPeriod.replace(unitMatch[0], '').trim() : labelWithoutPeriod;
  const compactTitle = title.replace(/\s+/g, '');
  const release = RELEASES.find(([, pattern]) => pattern.test(compactTitle) || pattern.test(title));
  if (!release) return null;
  let [code, , base] = release;
  if (['starts', 'permits', 'completions', 'new-sales', 'existing-sales', 'pending-sales'].includes(code) && residentialDetails.test(title)) return null;
  if (['cpi', 'pce'].includes(code) && /核心|(?:扣除|剔除)(?:食品|食物)[、和及]?能源/.test(title)) {
    code = `core-${code}`;
    base = `Core ${base}`;
  }
  const series = seriesFor(code, title);
  const stage = /初值|预估值/.test(title) ? 'preliminary' : /二次估算|第二次估算/.test(title) ? 'second'
    : /终值|最终值/.test(title) ? 'final' : /修正值|修订值/.test(title) ? 'revised' : null;
  const adjustment = /未季调|未经季调|未季节调整|非季调/.test(title) ? 'nsa' : /季调|季节调整/.test(title) ? 'sa' : null;
  const unit = unitMatch?.[1] ?? (series.endsWith('index') ? '点' : null);
  const timeMs = Date.parse(`${date}T${time}:00+08:00`);
  const previousObservation = observation(previous);
  const actualObservation = observation(actual);
  const identity = `${date}|${period}|${code}|${series}|${stage}|${adjustment}|${title}|${unit}`;
  return {
    id: `fx-${code}-${createHash('sha256').update(identity).digest('hex').slice(0, 16)}`,
    code, name_zh: title, name_en: englishName(base, series, stage, adjustment), period, series, stage, adjustment,
    scheduled_at: timeMs, actual: actualObservation.value, previous: previousObservation.value,
    forecast: observation(forecast).value, unit, source: SOURCE, source_url: url,
    ...(actualObservation.unrevised !== undefined && {actual_unrevised: actualObservation.unrevised}),
    ...(previousObservation.unrevised !== undefined && {previous_unrevised: previousObservation.unrevised}),
    ...(detailUrl && {detail_url: detailUrl})
  };
}

const CLOCK = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const DAY_HEADER = /^(\d{4}-\d{2}-\d{2})(?:\s*\((?:周|星期)[一二三四五六日天]\))?$/;
const column = (headings, pattern) => headings.findIndex(value => pattern.test(value));

function parseWeek(html, url) {
  const events = [];
  const days = new Set();
  let date, time, country, columns;
  let rowspans = [];
  for (const [, row] of rowsOf(html)) {
    const raw = cellsOf(row);
    if (!raw.length) continue;
    const marker = raw.length === 1 && textOf(raw[0][2]).match(DAY_HEADER);
    if (marker && Number.isFinite(validDate(marker[1]))) {
      date = marker[1];
      time = country = columns = null;
      rowspans = [];
      continue;
    }
    const cells = expandCells(raw, rowspans);
    const headings = cells.map(textOf);
    if (!date) continue;
    const timeIndex = headings.indexOf('时间');
    if (timeIndex >= 0) {
      const title = column(headings, /^(?:指标|指标名称|经济指标)$/);
      const previous = column(headings, /^(?:前值|前次公布值)$/);
      const forecast = column(headings, /^(?:预测值|预期值)$/);
      const actual = column(headings, /^(?:公布值|实际值|现值)$/);
      const region = column(headings, /^(?:区域|国家地区|国家\/地区|国家)$/);
      const event = headings.indexOf('事件');
      if ([title, previous, forecast, actual].every(index => index >= 0)) {
        columns = {time: timeIndex, region, title, previous, forecast, actual};
        days.add(date);
      } else if (event >= 0 && region >= 0) {
        columns = {time: timeIndex, region, event};
      } else {
        columns = null;
      }
      continue;
    }
    if (!columns) continue;
    const rowTime = headings[columns.time] ?? '';
    if (CLOCK.test(rowTime)) time = rowTime;
    else if (rowTime && !/^(?:\^|[–—-]+)$/.test(rowTime)) time = null;
    if (!time) continue;
    const region = headings[columns.region] ?? '';
    if (region && !/^(?:\^|[–—-]+)$/.test(region)) country = region;
    if (columns.event >= 0) {
      const text = headings[columns.event] ?? '';
      if (region === '美国' && /(?:美联储|FOMC)/i.test(text)) {
        const label = /(?:会议|政策)纪要/.test(text) ? 'FOMC 会议纪要' : /公布利率决议/.test(text) ? '利率决议' : null;
        const event = label && makeEvent({label, date, time, url});
        if (event) events.push(event);
      }
      continue;
    }
    const name = (headings[columns.title] ?? '').replace(/^[\s–—-]+/, '');
    if (name.startsWith('美国')) country = '美国';
    // Published indicator labels prefix the country. An explicit country cell also supports rowspan groups.
    const label = name.startsWith('美国') ? name.slice(2).trim() : region === '美国' ? name : '';
    if (!label || country !== '美国') continue;
    const event = makeEvent({
      label, date, time, url, previous: cells[columns.previous], forecast: cells[columns.forecast],
      actual: cells[columns.actual], detailUrl: detailLink(cells[columns.title] ?? '')
    });
    if (event) events.push(event);
  }
  return {events, days};
}

function parseHistory(html, event) {
  let columns;
  const date = shanghaiDay(event.scheduled_at);
  for (const [, row] of rowsOf(html)) {
    const cells = cellsOf(row).map(cell => cell[2]);
    const labels = cells.map(textOf);
    if (labels.includes('指标周期')) {
      columns = ['公布时间', '指标周期', '现值', '前值', '预测值'].map(label => labels.indexOf(label));
      if (columns.includes(-1)) columns = null;
      continue;
    }
    if (!columns) continue;
    const [release, period, actual, previous, forecast] = columns;
    const dateTime = labels[release]?.match(/^(\d{4}-\d{2}-\d{2})[,， ]+((?:[01]\d|2[0-3]):[0-5]\d)$/);
    if (dateTime?.[1] !== date || Date.parse(`${date}T${dateTime[2]}:00+08:00`) !== event.scheduled_at) continue;
    if (extractPeriod(labels[period] ?? '', date).period !== event.period) continue;
    const value = observation(cells[actual]);
    const prior = observation(cells[previous]);
    if (value.value === null) continue;
    return {
      ...event, actual: value.value, previous: prior.value ?? event.previous,
      forecast: event.forecast ?? observation(cells[forecast]).value, source_url: event.detail_url,
      ...(value.unrevised !== undefined && {actual_unrevised: value.unrevised}),
      ...(prior.unrevised !== undefined && {previous_unrevised: prior.unrevised})
    };
  }
  return null;
}

async function fetchPage(url, fetchImpl) {
  try {
    const response = await fetchImpl(url, {signal: AbortSignal.timeout(REQUEST_MS), redirect: 'manual'});
    if (!response.ok) return {code: `http_${response.status}`};
    const html = await response.text();
    if (/登录后查看完整财经数据/.test(html)) return {code: 'login_required'};
    return {html};
  } catch (error) {
    return {code: ['TimeoutError', 'AbortError'].includes(error?.name) ? 'timeout' : 'network_error'};
  }
}

async function limitedFetch(urls, fetchImpl, state) {
  const results = new Map();
  let next = 0;
  await Promise.all(Array.from({length: Math.min(3, urls.length)}, async () => {
    while (next < urls.length && !state.blocked) {
      const url = urls[next++];
      const result = await fetchPage(url, fetchImpl);
      results.set(url, result);
      if (result.code === 'http_429' || result.code === 'http_403') state.blocked = result.code;
    }
  }));
  return results;
}

function mergeEvent(old, next) {
  if (!old) return next;
  const [primary, secondary] = next.actual !== null && old.actual === null ? [next, old] : [old, next];
  return {
    ...primary, previous: primary.previous ?? secondary.previous, forecast: primary.forecast ?? secondary.forecast,
    detail_url: primary.detail_url ?? secondary.detail_url
  };
}

/**
 * The public date-specific weekly route exposes seven Beijing dates; FX678 controls how far ahead it
 * publishes. Verify the returned date headers because the route may return a different week or a gate.
 * Daily /date/ pages can require login. Use public weekly tables and same-series public history only.
 */
export async function fetchFxCalendar({from, to, now = Date.now(), fetchImpl = fetch} = {}) {
  const start = validDate(from);
  const end = validDate(to);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start || end - start > 37 * DAY) {
    throw new RangeError('FX678 calendar requires an inclusive YYYY-MM-DD range of at most 38 days');
  }
  const requested = new Map();
  const current = validDate(shanghaiDay(now));
  const currentMonday = current - ((new Date(current).getUTCDay() + 6) % 7) * DAY;
  for (let day = start; day <= end; day += DAY) {
    const monday = day - ((new Date(day).getUTCDay() + 6) % 7) * DAY;
    const url = monday === currentMonday ? CURRENT_WEEK : datedWeek(monday);
    if (!requested.has(url)) requested.set(url, []);
    requested.get(url).push(isoDay(day));
  }
  const state = {blocked: null};
  const addError = (code, url, dates) => ({source: SOURCE, code, url, ...(dates?.length && {from: dates[0], to: dates.at(-1)})});
  const results = await limitedFetch([...requested.keys()], fetchImpl, state);
  const currentWeekResult = results.get(CURRENT_WEEK);
  const currentWeek = currentWeekResult?.html && parseWeek(currentWeekResult.html, CURRENT_WEEK);
  const currentDates = requested.get(CURRENT_WEEK);
  if (currentDates && !state.blocked && !currentDates.every(date => currentWeek?.days.has(date))) {
    const url = datedWeek(currentMonday);
    const result = await fetchPage(url, fetchImpl);
    if (result.html) {
      requested.delete(CURRENT_WEEK);
      requested.set(url, currentDates);
      results.set(url, result);
    }
    if (result.code === 'http_429' || result.code === 'http_403') state.blocked = result.code;
  }
  const weeks = new Map();
  const errors = [];
  const byId = new Map();
  for (const [url, days] of requested) {
    const result = results.get(url);
    if (result?.html) {
      weeks.set(url, url === CURRENT_WEEK ? currentWeek : parseWeek(result.html, url));
      continue;
    }
    errors.push(addError(result?.code ?? 'rate_limit_stop', url, days));
  }
  const covered = new Set();
  for (const week of weeks.values()) {
    for (const date of week.days) covered.add(date);
    for (const event of week.events) {
      const date = shanghaiDay(event.scheduled_at);
      if (date >= from && date <= to) byId.set(event.id, mergeEvent(byId.get(event.id), event));
    }
  }
  for (const [url, days] of requested) {
    if (!weeks.has(url)) continue;
    const missing = days.filter(date => !covered.has(date));
    if (missing.length) errors.push(addError(weeks.get(url).days.size ? 'date_not_covered' : 'unrecognized_calendar', url, missing));
  }
  const knownTimes = new Set([...byId.values()].filter(event => event.code === 'fed' && event.series !== 'target-range').map(event => event.scheduled_at));
  for (const [id, event] of byId) {
    if (event.code === 'fed' && event.series === 'target-range' && event.period === null && knownTimes.has(event.scheduled_at)) {
      byId.delete(id);
    }
  }
  // Public detail links point to series history. Only use a row matching both release time and period.
  // Bound detail calls and prioritize the nearest already-published release and headline series.
  const candidates = [...byId.values()]
    .filter(event => event.actual === null && event.scheduled_at <= now && event.period && event.detail_url)
    .sort((a, b) => b.scheduled_at - a.scheduled_at || Number(b.forecast !== null) - Number(a.forecast !== null));
  const detailUrls = [...new Set(candidates.map(event => event.detail_url))].slice(0, DETAIL_LIMIT);
  const details = await limitedFetch(detailUrls, fetchImpl, state);
  for (const event of candidates) {
    const detail = details.get(event.detail_url);
    const withActual = detail?.html && parseHistory(detail.html, event);
    if (withActual) byId.set(event.id, withActual);
  }
  for (const [url, detail] of details) {
    if (detail.code) errors.push(addError(detail.code, url));
  }
  const events = [...byId.values()].sort((a, b) => a.scheduled_at - b.scheduled_at || a.id.localeCompare(b.id));
  return {events, errors};
}

export const collectFxCalendar = fetchFxCalendar;
