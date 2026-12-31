// Shared by the publisher, frozen-edition validator and the archive reader.
export const DAILY_CARD_POLICY = 'daily-cards-v1';
export const DAILY_EVENT_POLICY = 'daily-events-v1';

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
export function eventSourceLink(url) {
  if (typeof url !== 'string' || !validUrl(url)) return false;
  const parsed = new URL(url);
  return parsed.hostname !== 'news.google.com'
    && ![...parsed.searchParams.keys()].some(key => /^(?:.*[_-])?(?:credential|signature|authorization|auth|jwt|session(?:[_-]?id)?|key|access[_-]?code)$/i.test(key));
}
export function safeEvent(row) {
  return row && ['id','code','name_zh','name_en','source','source_url'].every(k => typeof row[k] === 'string' && row[k].trim())
    && validUrl(row.source_url) && (!row.schedule_source_url || validUrl(row.schedule_source_url))
    && Number.isFinite(row.scheduled_at) && row.scheduled_at > 0;
}
export function confirmed(row) {
  const bounds = row.code === 'fed' && row.series === 'target-range' && /^(\d+(?:\.\d+)?)–(\d+(?:\.\d+)?)$/.exec(row.actual);
  return row.status === 'published' && (numberPresent(row.actual) || (bounds && +bounds[1] <= +bounds[2])
    || (row.code === 'fomc-minutes' && row.actual == null)
    || (row.code === 'mba' && row.series === 'release' && row.actual == null && row.source === 'MBA'
      && /^https:\/\/www\.mba\.org\/news-and-research\/newsroom\/news\/2027\/01\/06\//.test(row.source_url)));
}

const family = code => ({
  'core-cpi': 'cpi', 'core-pce': 'pce', unemployment: 'payrolls',
  permits: 'starts', completions: 'starts'
})[code] || code;
const order = ['fed', 'cpi', 'ppi', 'pce', 'payrolls', 'starts', 'new-sales', 'existing-sales', 'pending-sales'];
const rank = (keys, key) => keys.includes(key) ? keys.indexOf(key) : keys.length;
const time = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });
const englishDay = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });
const periodLabel = (period, zh) => {
  const month = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period);
  if (month) return zh ? `${+month[2]} 月` : new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' }).format(new Date(period + '-01'));
  return period || '';
};
const number = val => Number(String(val).replaceAll(',', '').replace(/%$/, ''));
const enUnit = { 点: 'pts', 千户: 'thousand units', 千人: 'thousand people', 千个: 'thousand', 美元: 'USD', 万户: '10,000 units', 万人: '10,000 people' };
function value(row, zh, raw = row.actual) {
  if (raw == null) return zh ? '已公布' : 'released';
  const unit = row.unit || '';
  if (unit === '%') return String(raw).replace(/%$/, '') + '%';
  return [raw, zh ? unit : enUnit[unit] || unit].filter(Boolean).join(' ');
}

function comparison(row, zh) {
  if (!numberPresent(row.actual)) return '';
  const forecast = numberPresent(row.forecast), reference = forecast ? row.forecast : row.previous;
  if (!numberPresent(reference)) return '';
  const diff = number(row.actual) - number(reference);
  const label = zh ? (forecast ? '预期' : '前值') : (forecast ? 'the forecast' : 'the previous reading');
  const base = value(row, zh, reference);
  if (zh) return diff ? `${diff > 0 ? '高于' : '低于'}${label}的 ${base}` : `与${label} ${base} 持平`;
  return `${diff ? (diff > 0 ? 'above' : 'below') : 'in line with'} ${label} of ${base}`;
}

function priceText(rows, zh) {
  const index = family(rows[0].code).toUpperCase();
  const reading = (series, core) => rows.find(row => (row.series === series && row.code.startsWith('core-') === core)
    || (core && row.series === 'core-' + series));
  const monthly = reading('mom', false), core = reading('mom', true);
  if (!monthly || !core || monthly.unit !== '%' || core.unit !== '%') return null;
  const trend = row => {
    const n = number(row.actual);
    if (!n) return zh ? '持平' : 'flat';
    return zh ? `${n < 0 ? '下降' : '上涨'} ${Math.abs(n)}%` : `${n < 0 ? 'down' : 'up'} ${Math.abs(n)}%`;
  };
  const period = periodLabel(monthly.period, zh);
  const title = zh ? `${period}美国 ${index} 环比${trend(monthly)}，核心 ${index} ${trend(core)}`
    : `${period} U.S. ${index} ${trend(monthly)} MoM, core ${index} ${trend(core)}`;
  const annual = reading('yoy', false), annualCore = reading('yoy', true);
  const first = annual || monthly, vs = comparison(first, zh);
  const details = [];
  if (annual) details.push(zh ? `${index} 同比${trend(annual)}` : `${index} was ${trend(annual)} year over year`);
  if (vs) details.push(!annual ? (zh ? `总指数环比读数${vs}` : `The monthly headline reading was ${vs}`) : vs);
  if (annualCore && !numberPresent(core.forecast)) details.push(zh ? `核心 ${index} 同比${trend(annualCore)}` : `core ${index} was ${trend(annualCore)} year over year`);
  const gap = Number((number(core.actual) - number(monthly.actual)).toFixed(6));
  let insight;
  const surprise = numberPresent(core.forecast) ? Number((number(core.actual) - number(core.forecast)).toFixed(6)) : 0;
  if (surprise) {
    const direction = surprise > 0 ? '高' : '低';
    const points = Math.abs(surprise);
    insight = zh ? `剔除食品和能源后，核心价格的环比变动比预期${direction} ${points} 个百分点。`
      : `Excluding food and energy, the monthly change was ${points} percentage point${points === 1 ? '' : 's'} ${surprise > 0 ? 'above' : 'below'} forecast.`;
  } else if (number(monthly.actual) <= 0 && number(core.actual) > 0) {
    insight = zh ? '剔除食品和能源后，价格仍在上涨。' : 'Prices still rose on the month excluding food and energy.';
  } else if (gap) {
    insight = zh ? `剔除食品和能源后，月度涨幅比总指数${gap > 0 ? '高' : '低'} ${Math.abs(gap)} 个百分点。`
      : `The core monthly change was ${Math.abs(gap)} percentage points ${gap > 0 ? 'above' : 'below'} the headline change.`;
  } else {
    insight = zh ? '剔除食品和能源后，月度变动幅度与总指数相同。' : 'Headline and core prices moved at the same monthly pace.';
  }
  return { title: title.trim(), summary: (details.length ? details.join(zh ? '，' : ', ') + (zh ? '。' : '. ') : '') + insight };
}

function releaseText(rows, zh) {
  const lead = rows[0];
  if (['cpi', 'ppi', 'pce'].includes(family(lead.code))) {
    const prices = priceText(rows, zh);
    if (prices) return prices;
  }
  const fact = row => `${zh ? row.name_zh : row.name_en} ${value(row, zh)}`;
  const title = [periodLabel(lead.period, zh), fact(lead)].filter(Boolean).join(' ');
  const vs = comparison(lead, zh), summary = [];
  if (vs) summary.push(zh ? `本次公布值${vs}` : `The reading was ${vs}`);
  for (const row of rows.slice(1, 3)) summary.push(fact(row));
  if (!summary.length && lead.code === 'fomc-minutes') {
    summary.push(zh ? '会议纪要记录上次议息时的讨论，本次没有新的利率决定' : 'The minutes cover the prior policy meeting and do not announce a new rate decision');
  }
  return { title, summary: summary.length ? summary.join(zh ? '，' : ', ') + (zh ? '。' : '.') : '' };
}

function makeCard(groups) {
  const rows = groups.flat(), first = rows[0];
  const text = zh => {
    if (groups.length === 1) return releaseText(rows, zh);
    const facts = groups.map(group => releaseText(group, zh).title);
    return { title: facts.shift(), summary: facts.join(zh ? '。' : '. ') + (zh ? '。' : '.') };
  };
  const zh = text(true), en = text(false);
  return {
    id: 'market-' + first.id, market_ids: rows.map(row => row.id),
    source_id: 'economic-calendar', source_family: 'economic-calendar',
    source_name: [...new Set(rows.map(row => row.source))].join(' / '), link: first.source_url,
    published_at: Math.max(...rows.map(row => row.scheduled_at)),
    section: 'national', capital_focus: false, tags: ['housing', 'national', 'macro', 'data'],
    importance: 4, impact: 'neutral', title: en.title, title_zh: zh.title,
    summary_zh: zh.summary, summary_en: en.summary
  };
}

// Keep every verified observation traceable, including on days with more than three releases.
export function makeMarketPlan(rows = []) {
  const releases = new Map(), pmms = [];
  for (const row of rows) {
    if (!safeEvent(row) || !confirmed(row)) continue;
    if (row.code === 'pmms') { pmms.push(row); continue; }
    const key = [family(row.code), row.period, row.stage, time.format(row.scheduled_at)].join('|');
    if (!releases.has(key)) releases.set(key, []);
    releases.get(key).push(row);
  }
  const groups = [...releases.values()];
  for (const group of groups) group.sort((a, b) => Number(a.code !== family(a.code)) - Number(b.code !== family(b.code))
    || rank(['mom','yoy','core-mom','core-yoy','annualized-level'], a.series) - rank(['mom','yoy','core-mom','core-yoy','annualized-level'], b.series));
  groups.sort(([a], [b]) => rank(order, family(a.code)) - rank(order, family(b.code)) || b.scheduled_at - a.scheduled_at);
  const slots = pmms.length ? 2 : 3;
  const cards = groups.slice(0, slots - 1).map(group => makeCard([group]));
  if (groups.length >= slots) cards.push(makeCard(groups.slice(slots - 1)));
  return { cards, pmms };
}

export const dailyEventReleaseFamily = code => ({ nahb: 'hmi', 'nahb-hmi': 'hmi', 'builder-confidence': 'hmi' })[code] || family(code);
const agencyDomains = {
  census: 'census.gov', nar: 'nar.realtor', nahb: 'nahb.org', bls: 'bls.gov', bea: 'bea.gov',
  fed: 'federalreserve.gov', labor: 'dol.gov', freddie: 'freddiemac.com', fhfa: 'fhfa.gov', spglobal: 'spglobal.com'
};
export const dailyEventReleaseAgencies = Object.freeze({
  starts: 'census', 'new-sales': 'census', 'existing-sales': 'nar', 'pending-sales': 'nar', hmi: 'nahb',
  cpi: 'bls', ppi: 'bls', payrolls: 'bls', pce: 'bea', gdp: 'bea', fed: 'fed', 'fomc-minutes': 'fed',
  claims: 'labor', pmms: 'freddie', fhfa: 'fhfa', 'case-shiller': 'spglobal'
});
function fromAgency(url, agency) {
  const hostname = new URL(url).hostname.toLowerCase(), domain = agencyDomains[agency];
  return Boolean(domain && (hostname === domain || hostname.endsWith('.' + domain)
    || (agency === 'nahb' && (hostname === 'eyeonhousing.org' || hostname.endsWith('.eyeonhousing.org')))));
}

function releaseGroup(row) {
  const series = dailyEventReleaseFamily(row.code), agency = dailyEventReleaseAgencies[series];
  const officialSchedule = agency && (fromAgency(row.source_url, agency)
    || (row.schedule_source_url && fromAgency(row.schedule_source_url, agency)));
  const publisher = officialSchedule || series === 'claims' && row.source === 'FRED'
    ? agency : new URL(row.schedule_source_url || row.source_url).hostname;
  // Continued claims describe the preceding week of the same weekly release.
  let period = row.period;
  if (series === 'claims' && row.series === 'continuing' && /^\d{4}-\d\d-\d\d$/.test(period)) {
    const nextWeek = Date.parse(period) + 7 * 86400000;
    if (Number.isFinite(nextWeek)) period = new Date(nextWeek).toISOString().slice(0, 10);
  }
  return [publisher, series, period || row.id, row.stage || '', Math.floor(row.scheduled_at / 60000)].join('|');
}

// Identity of a report family/revision, independent of its URLs and source bag.
// Publication day, observed values, geography and adjustment still need proof;
// a matching key is necessary, not sufficient, to merge an observation.
export function releaseIdentity(release) {
  const fields = [release?.issuer, release?.series, release?.period, release?.version];
  return fields.every(value => typeof value === 'string' && value.length > 0) ? JSON.stringify(fields) : null;
}

function rowMatchesRelease(row, release) {
  const series = dailyEventReleaseFamily(row.code);
  const rowIdentity = releaseIdentity({issuer:dailyEventReleaseAgencies[series], series, period:row.period,
    version:row.stage === 'revised' ? 'revised' : 'current'});
  return rowIdentity !== null && rowIdentity === releaseIdentity(release)
    && (row.release_day || time.format(row.scheduled_at)) === release.released_on
    && (!row.schedule_source_url || fromAgency(row.schedule_source_url, release.issuer)
      || fromAgency(row.source_url, release.issuer) || row.schedule_source === 'FRED');
}

function actualMatchesRelease(row, releases) {
  const [release] = releases;
  // Minutes have no numeric observation. Require the authoritative document
  // named for this meeting before attaching it to the dated press notice.
  if (release.series === 'fomc-minutes') {
    return row.series === 'release' && row.actual == null && fromAgency(row.source_url, release.issuer)
      && new URL(row.source_url).pathname.toLowerCase() === '/monetarypolicy/fomcminutes' + release.period.replaceAll('-', '') + '.htm';
  }
  const measure = row.series, code = dailyEventReleaseFamily(row.code) === 'hmi' ? 'hmi' : row.code;
  const claims = releases.flatMap(entry => (entry.claims || []).filter(claim => claim.code === code && claim.measure === measure));
  const actual = number(row.actual) * (row.unit === '千户' && measure === 'annualized-level' ? 1000 : 1);
  if (claims.length && !claims.some(claim => claim.value === actual)) return false;
  if (fromAgency(row.source_url, release.issuer)) return true;
  const caseShillerAnnual = release.series === 'case-shiller' && row.adjustment === 'nsa' && /^(10|20)-city-yoy$/.test(measure);
  return claims.some(claim => claim.value === actual) && (row.adjustment === 'sa' || row.adjustment == null || caseShillerAnnual);
}

function observationPriority(row) {
  if (fromAgency(row.source_url, dailyEventReleaseAgencies[dailyEventReleaseFamily(row.code)])) return 2;
  if (row.source === 'FRED') return 1;
  return 0;
}

function distinctObservations(rows, overflow) {
  const bySeries = new Map(), repeated = [];
  for (const row of rows) {
    const key = row.code + '|' + row.series;
    const existing = bySeries.get(key);
    if (!existing) bySeries.set(key, row);
    else if (row.actual === existing.actual && row.adjustment === existing.adjustment && row.source_url === existing.source_url) {
      repeated.push(row);
    } else if (observationPriority(row) > observationPriority(existing)) {
      bySeries.set(key, row);
      overflow.push(existing);
    } else {
      overflow.push(row);
    }
  }
  return [...bySeries.values(), ...repeated.filter(row => {
    const selected = bySeries.get(row.code + '|' + row.series);
    if (row.source_url === selected.source_url && row.actual === selected.actual && row.adjustment === selected.adjustment) return true;
    overflow.push(row);
    return false;
  })];
}

// A card holds observations from one release. Frozen standalone slots can only
// disappear if the release is covered elsewhere or no eligible row remains.
export function makeDailyEventMarketPlan(rows = [], stories = [], { cardIds, maxCards = 3 } = {}) {
  const releases = new Map(), pmms = [], attached = new Map(), overflow = [];
  const available = stories.filter(item => item.daily_event?.release);
  for (const row of rows) {
    if (!safeEvent(row) || !confirmed(row) || !eventSourceLink(row.source_url)
      || (row.schedule_source_url && !eventSourceLink(row.schedule_source_url))) continue;
    if (row.code === 'pmms') { pmms.push(row); continue; }
    const cover = available.filter(item => rowMatchesRelease(row, item.daily_event.release));
    if (cover.length === 1) {
      const [story] = cover;
      if (actualMatchesRelease(row, [story.daily_event.release])) {
        if (!attached.has(story.id)) attached.set(story.id, []);
        attached.get(story.id).push(row);
      } else {
        overflow.push(row);
      }
      continue;
    }
    if (cover.length > 1) {
      overflow.push(row);
      continue;
    }
    const key = releaseGroup(row);
    if (!releases.has(key)) releases.set(key, []);
    releases.get(key).push(row);
  }
  for (const [id, storyRows] of attached) attached.set(id, distinctObservations(storyRows, overflow));
  const groups = [...releases.values()].map(group => distinctObservations(group, overflow));
  for (const group of groups) group.sort((a, b) => Number(a.code !== dailyEventReleaseFamily(a.code)) - Number(b.code !== dailyEventReleaseFamily(b.code))
    || rank(['mom', 'yoy', 'core-mom', 'core-yoy', 'annualized-level', 'initial', 'continuing', 'four-week-average'], a.series)
      - rank(['mom', 'yoy', 'core-mom', 'core-yoy', 'annualized-level', 'initial', 'continuing', 'four-week-average'], b.series)
    || a.id.localeCompare(b.id));
  groups.sort(([a], [b]) => rank(order, dailyEventReleaseFamily(a.code)) - rank(order, dailyEventReleaseFamily(b.code))
    || b.scheduled_at - a.scheduled_at || a.id.localeCompare(b.id));
  const limit = Math.max(0, Math.min(maxCards, pmms.length ? 2 : 3)), cards = [];
  for (const group of groups) {
    const card = makeCard([group]);
    if (cards.length < limit && (!cardIds || cardIds.includes(card.id))) cards.push(card);
    else overflow.push(...group);
  }
  return { cards, pmms, attached, overflow };
}

// MND pages can include a newer dated rate table alongside an older commentary.
export function mndQuote(item, upper) {
  if (item?.source_id !== 'mnd-rates' || !Number.isFinite(upper) || !Number.isFinite(item.published_at)) return null;
  const quotes = new Map();
  const text = String(item.description || '').slice(0, 1800);
  for (const match of text.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(20\d\d)\s+30\s+Yr\.\s+Fixed Rate\s+(\d{1,2}\.\d{1,3})%/gi)) {
    if (/\b(?:forecast|projected|expected|hypothetical|example)\b[^.!?]{0,75}$/i.test(text.slice(0,match.index))) continue;
    const [, month, day, year, rate] = match;
    const date = [year, month.padStart(2,'0'), day.padStart(2,'0')].join('-');
    if (!Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0, 10) !== date
      || date < time.format(item.published_at) || date > time.format(upper - 1) || +rate <= 0) continue;
    if (!quotes.has(date)) quotes.set(date, new Set());
    quotes.get(date).add(rate);
  }
  const date = [...quotes.keys()].sort().at(-1);
  if (!date || quotes.get(date).size !== 1) return null;
  const rate = [...quotes.get(date)][0], [, month, day] = date.split('-');
  return { date, rate, title_zh: `${+month} 月 ${+day} 日美国 30 年期固定房贷利率报 ${rate}%`,
    title: `U.S. 30-year fixed mortgage rate at ${rate}% on ${englishDay.format(new Date(date))}` };
}

export function withMarketCards(stories, { cards, pmms, attached }, window) {
  const items = stories.map(({ rate_quote, rate_release, ...item }) => {
    if (!attached) return item;
    const { event_market_ids, ...story } = item;
    const rows = attached.get(item.id);
    if (rows?.length) story.event_market_ids = rows.map(row => row.id);
    return story;
  });
  if (!items.length) return items;
  const quote = mndQuote(items[0], window.upper);
  if (quote) items[0].rate_quote = quote;
  if (pmms.length) {
    const row = pmms.find(r => r.series === '30-year-rate') || pmms[0];
    const day = time.format(row.scheduled_at), [, m, d] = day.split('-');
    items[0].rate_release = { market_ids: pmms.map(r => r.id), link: row.source_url,
      zh: `房地美 ${+m} 月 ${+d} 日公布的${row.series === '30-year-rate' ? ' 30 年期固定房贷周均利率' : row.name_zh}为 ${value(row,true)}。`,
      en: `Freddie Mac reported ${value(row,false)} for ${row.name_en} on ${englishDay.format(new Date(day))}.` };
  }
  const national = items.map((it, i) => it.section === 'national' ? i : -1).filter(i => i >= 0);
  items.splice((national[2] ?? national.at(-1) ?? 0) + 1, 0, ...cards);
  return items;
}

// Old issues retain their original JSON. Only use a displaced backup slot or an empty slot.
export function dailyView(data) {
  if (data.kind !== 'daily' || data.daily_card_policy || !Array.isArray(data.hard_data) || !data.hard_data.length
    || !data.items?.length || !Number.isFinite(data.window?.upper)) return data;
  const plan = makeMarketPlan(data.hard_data);
  const cited = new Set(data.executive_summary?.sentences?.flatMap(row => row.item_ids || []) || []);
  const stories = data.items.filter((item, index) => !index || !data.items[0].rate_benchmark
    || !item.rate_fallback_origin || cited.has(item.id));
  if (stories.length + plan.cards.length > 20) return data;
  return { ...data, items: withMarketCards(stories, plan, data.window) };
}
