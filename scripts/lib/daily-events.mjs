import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { hasPublicationEvidence } from './sources.mjs';
import { policyEventKeys } from './event-groups.mjs';
import { DAILY_EVENT_POLICY, eventSourceLink, makeDailyEventMarketPlan, releaseIdentity, withMarketCards } from '../../public/daily-cards.mjs';

const dayFormatter = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York' });
const monthNames = 'January February March April May June July August September October November December'.split(' ');
const monthPattern = monthNames.map(name => name.length > 3 ? name.slice(0, 3) + '(?:' + name.slice(3) + ')?' : name).join('|');
const dayMs = 86400000;
const reportDefs = [
  ['census', 'starts', /\b(?:new residential construction|(?:new )?housing starts|building permits|housing completions)\b/i,
    /census(?: bureau)?|department of commerce/i, /(^|\.)census\.gov$/],
  ['census', 'new-sales', /\b(?:new (?:single-family )?home sales|sales of new (?:single-family )?homes|new residential sales)\b/i,
    /census(?: bureau)?|department of commerce/i, /(^|\.)census\.gov$/],
  ['nar', 'pending-sales', /\bpending (?:u\.?s\.? )?(?:home sales|sales index)\b/i,
    /national association of realtors|\bNAR\b/i, /(^|\.)nar\.realtor$/],
  ['nar', 'existing-sales', /\bexisting(?:-| )home sales\b/i, /national association of realtors|\bNAR\b/i, /(^|\.)nar\.realtor$/],
  ['fhfa', 'fhfa', /\bFHFA\s+(?:house price index|HPI)\b/i, /federal housing finance agency|\bFHFA\b/i, /(^|\.)fhfa\.gov$/],
  ['spglobal', 'case-shiller', /\bCase[- ]Shiller(?:\s+Home Price Index)?\b/i, /Case[- ]Shiller|S&P Cotality/i, /(^|\.)(?:spglobal\.com|cotality\.com)$/],
  ['nahb', 'hmi', /\b(?:housing market index|builder confidence|homebuilder sentiment|homebuilder confidence)\b/i,
    /national association of home builders|\bNAHB\b/i, /(^|\.)(?:nahb\.org|eyeonhousing\.org)$/],
  ['bls', 'cpi', /\b(?:consumer price index|CPI)\b/i, /bureau of labor statistics|\bBLS\b/i, /(^|\.)bls\.gov$/],
  ['bls', 'ppi', /\b(?:producer price index|PPI)\b/i, /bureau of labor statistics|\bBLS\b/i, /(^|\.)bls\.gov$/],
  ['bls', 'payrolls', /\b(?:employment situation|jobs report|nonfarm payrolls)\b/i,
    /bureau of labor statistics|\bBLS\b/i, /(^|\.)bls\.gov$/],
  ['bea', 'pce', /\b(?:personal income and outlays|personal consumption expenditures|PCE (?:price index|inflation))\b/i,
    /bureau of economic analysis|\bBEA\b/i, /(^|\.)bea\.gov$/]
];

// Used by the coverage contract; additions to the calendar require an explicit
// story/market ownership decision, never speculative automatic merging.
export const DAILY_EVENT_STORY_RELEASES = Object.freeze(Object.fromEntries([
  ...reportDefs.map(([issuer, series]) => [series, issuer]), ['fomc-minutes', 'fed']
]));

const rateStory = item => item.rate_benchmark || item.rate_reserve_only || item.rate_fallback_origin
  || /^(?:u\.?s\.? )?(?:mortgage rates?|\d{2}-year (?:fixed|mortgage) rates?)\b/i.test(item.title);
const observed = /\b(?:fell|r(?:ose|isen)|decreas(?:e|ed)|declin(?:e|ed)|increas(?:e|ed)|hits?|falls?|drop(?:s|ped)|stood|was|were|came in|report(?:s|ed)|show(?:s|ed)|releas(?:e|ed)|reach(?:es|ed)|slip(?:s|ped)|jump(?:s|ed)|gain(?:s|ed)|unchanged)\b/i;
const forward = /\b(?:forecast|expected|projected|estimated to|preview|scheduled to|could|would|will|may)\b/i;
const local = /\b(?:metro(?:politan)?|count(?:y|ies)|neighbou?rhood|province|redfin|canada|toronto|britain|u\.k\.|australia|four-week|weekly)\b/i;
const revision = /\b(?:revised|revision|revisions|final estimate|second estimate|third estimate)\b/i;
const bodySentences = text => String(text || '').split(/(?<=[.!?])\s+(?=[A-Z“"‘'])/u);
const hostOf = link => new URL(link).hostname.toLowerCase();
const digest = parts => 'event-' + createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);

function periods(text, published, series) {
  const date = dayFormatter.format(published), latest = date.slice(0, 7);
  const months = new Set();
  for (const match of text.matchAll(new RegExp('\\b(' + monthPattern + ')\\b\\.?(?:[, ]+(20\\d\\d)\\b)?', 'gi'))) {
    // "May" and "Mar." are otherwise ordinary words or names.
    if (match[1] === 'may' || (/^(?:mar|apr|jun|jul)$/i.test(match[1]) && match[1] === match[1].toLowerCase() && !match[2])) continue;
    if (/^\s+\d{1,2}(?:st|nd|rd|th)?(?:[, ]|$)/i.test(text.slice(match.index + match[0].length))) continue;
    const month = String(monthNames.findIndex(name => name.toLowerCase().startsWith(match[1].toLowerCase())) + 1).padStart(2, '0');
    let year = Number(match[2] || date.slice(0, 4));
    if (!match[2] && (year + '-' + month > latest || (year + '-' + month === latest && series !== 'hmi'))) year--;
    months.add(year + '-' + month);
  }
  return [...months];
}

function sentencesForReport(body, pattern, period, published, series) {
  return bodySentences(body).filter(s => pattern.test(s) && periods(s, published, series).includes(period));
}

function claimsForReport(series, text, period, published) {
  const claims = [];
  const add = (code, measure, value, rounding) => {
    if (!Number.isFinite(value)) return;
    const claim = { code, measure, value, ...(rounding && { rounding }) };
    if (!claims.some(x => isDeepStrictEqual(x, claim))) claims.push(claim);
  };
  // HPI releases have distinct national/metro measures. Only emit an exact
  // claim tied to the identified official release and measure, not a generic
  // home-price percentage or a rounded calendar observation.
  const normalized = String(text).replace(/\s+/g, ' ');
  if (series === 'fhfa') {
    const m = /FHFA\s+House Price Index(?:®|\s+\(HPI\))?\s+(Down|Up)\s+(\d+(?:\.\d+)?)\s*(?:percent|%)\s+in\s+([A-Za-z]+)(?:[;,]\s*(Down|Up)\s+(\d+(?:\.\d+)?)\s*(?:percent|%)\s+from\s+Last Year)?/i.exec(normalized);
    if (m && periods(m[3], published, series).includes(period)) {
      add(series, 'mom', Number(m[2]) * (/down/i.test(m[1]) ? -1 : 1));
      if (m[4]) add(series, 'yoy', Number(m[5]) * (/down/i.test(m[4]) ? -1 : 1));
    }
  }
  if (series === 'case-shiller') {
    for (const sentence of bodySentences(normalized)) {
      if (!/annual (?:gain|change|decline|increase)|year.over.year|year ago/i.test(sentence) || forward.test(sentence)) continue;
      for (const city of [10, 20]) {
        const m = new RegExp(city + '-City Composite[^;,.]{0,70}?(?:rose|increased|up|gain of|posted a)\\s+(\\d+(?:\\.\\d+)?)\\s*%', 'i').exec(sentence);
        if (m) add(series, city + '-city-yoy', Number(m[1]));
        const down = new RegExp(city + '-City Composite[^;,.]{0,70}?(?:fell|declined|down|drop of)\\s+(\\d+(?:\\.\\d+)?)\\s*%', 'i').exec(sentence);
        if (down) add(series, city + '-city-yoy', -Number(down[1]));
      }
    }
  }
  if (series === 'pce') {
    // Headline and core PCE are different measures of one monthly BEA release.
    // A previous-month comparison or a quarterly annualized rate is not the
    // current monthly observation. Keep the numeric evidence bound to the index
    // and explicit change basis, rather than any percentage near "PCE".
    for (const sentence of bodySentences(normalized)) {
      if (forward.test(sentence) || /\b(?:quarter(?:ly)?|annualized|annualised)\b/i.test(sentence)) continue;
      // Do not span arbitrary text after the subject: a separate clause can
      // describe spending, income or another metric rather than the index.
      const match = /\b((?:["“]?core["”]?\s+)?(?:personal consumption expenditures\s*\(PCE\)|PCE)\s+price index)\b(?:\s*,\s*which excludes food and energy\s*,)?\s+(?:(rose|increased|advanced|fell|decreased|declined)\s+(\d+(?:\.\d+)?)\s*(?:%|percent\b)|(was|remained)\s+unchanged\b)/i.exec(sentence);
      if (!match) continue;
      const tail = sentence.slice(match.index + match[0].length).split(/[,;]/)[0];
      const parts = periods(tail, published, series);
      if (parts.length && parts[0] !== period) continue;
      const annual = /\b(?:from a year ago|year.over.year|over the past (?:12|twelve) months|over the year|from the same month (?:last|a) year)\b/i.test(tail);
      const monthly = /\b(?:month.over.month|from (?:the )?(?:prior|previous|preceding) month|over the month|from a month ago)\b/i.test(tail);
      if (annual === monthly) continue;
      add(/\bcore\b/i.test(match[1]) ? 'core-pce' : 'pce', annual ? 'yoy' : 'mom',
        match[4] ? 0 : Number(match[3]) * (/fell|decreased|declined/i.test(match[2]) ? -1 : 1));
    }
  }
  for (const sentence of bodySentences(text)) {
    if (forward.test(sentence) && !observed.test(sentence)) continue;
    const [main] = sentence.split(/\b(?:compared (?:with|to)|from|versus|after)\b/i);
    const months = periods(main, published, series);
    if (months.length && months[0] !== period) continue;
    const nationalPart = main.split(/\b(?:and single.family|and multifamily|according to)\b/i)[0];
    if (series === 'starts' || series === 'new-sales' || series === 'existing-sales') {
      for (const [code, metric] of [
        ['starts', '(?:housing|home) starts'], ['permits', '(?:building permits|permits for new homes|permits|(?:units|homes) authorized by (?:building )?permits)'],
        ['completions', '(?:housing completions|home completions|completions)'],
        ['new-sales', '(?:new home sales|sales of new (?:single.family )?homes)'],
        ['existing-sales', 'existing[- ]home sales']
      ]) {
        if (series === 'starts' ? !['starts', 'permits', 'completions'].includes(code) : code !== series) continue;
        const occurrence = new RegExp(metric, 'i').exec(nationalPart);
        if (!occurrence || /(?:single.family|multi.family|multifamily)\s+(?:housing |home )?$/i.test(nationalPart.slice(0, occurrence.index))
          || /(?:single.family|multi.family|multifamily)\s+(?:housing |home )?/i.test(nationalPart.slice(occurrence.index + occurrence[0].length, occurrence.index + occurrence[0].length + 28))) continue;
        const match = new RegExp(metric + '[^;:]{0,116}?(?:annual(?:ized)? (?:rate|pace) of |annualized to |at |to )((?:\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?))\\s*(million|thousand)?(?![\\d,.](?:\\d|[,])|\\s*(?:%|percent))', 'i').exec(nationalPart);
        if (match && (match[2] || Number(match[1].replaceAll(',', '')) >= 10000)) {
          const magnitude = { million: 1e6, thousand: 1e3 }[match[2]?.toLowerCase()] || 1;
          add(code, 'annualized-level', Number(match[1].replaceAll(',', '')) * magnitude,
            magnitude > 1 ? magnitude / 10 ** (match[1].split('.')[1]?.length || 0) / 2 : undefined);
        }
        const change = /\b(fell|declined|decreased|slipped|dropped|rose|rises|increased|gained|advanced|up|down)\s+(?:by\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)/i
          .exec(nationalPart.slice(occurrence.index + occurrence[0].length));
        if (change && (series === 'starts' || /month.over.month/i.test(sentence)) && !/yoy|year.over.year/i.test(main)) {
          add(code, 'mom', Number(change[2]) * (/fell|declined|decreased|slipped|dropped|down/i.test(change[1]) ? -1 : 1));
        }
      }
    }
    if (series === 'pending-sales') {
      if (!/\b(?:pending (?:home )?sales|contract signings|PHSI)\b/i.test(sentence)) continue;
      const index = /\b(?:pending home sales index|PHSI)\b[^;:]{0,85}?\b(?:to (?:a reading of )?|stood at |at |was )(\d+(?:\.\d+)?)(?![\d.]|\s*(?:%|percent))/i.exec(main);
      if (index) add(series, 'index', Number(index[1]));
      const match = /\b(fell|declined|decreased|slipped|dropped|rose|rises|increased|gained|advanced|up|down)\s+(?:by\s+)?(\d+(?:\.\d+)?)\s*(?:%|percent)(?:\s+((?:month|year).over.(?:month|year)))?/i.exec(main);
      if (match && (match[3] || /\b(?:month.over.month|from a month ago|from (?:the prior month|October))\b/i.test(sentence))) {
        const sign = /fell|declined|decreased|slipped|dropped|down/i.test(match[1]) ? -1 : 1;
        add(series, /^year/i.test(match[3]) ? 'yoy' : 'mom', Number(match[2]) * sign);
        const annual = /\band\s+(\d+(?:\.\d+)?)\s*(?:%|percent)\s*(?:year.over.year|below year.ago|year\b)/i.exec(sentence);
        if (annual && !/^year/i.test(match[3])) add(series, 'yoy', Number(annual[1]) * sign);
      }
    }
    if (series === 'hmi') {
      const index = /\b(?:housing market index|HMI|builder confidence|homebuilder sentiment|homebuilder confidence)\b[^;:]{0,85}?\b(?:to|stood at|at|was|of)\s+(\d{1,3})(?![\d.]|\s*(?:%|percent))/i.exec(main);
      if (index && Number(index[1]) <= 100) add(series, 'index', Number(index[1]));
    }
  }
  return claims;
}

export function dailyEventSourceClaims(release, source) {
  if (!release || !source || !Number.isFinite(source.published_at)) return [];
  return claimsForReport(release.series, source.title + '. ' + source.evidence, release.period, source.published_at);
}

// The Fed publishes one event through two different URLs: a dated newsroom
// announcement and the minutes document named for the meeting's final day.
// The calendar uses the final meeting day as period, not the publication day.
function officialMinutesRelease(item) {
  const url = new URL(item.link);
  if (!/(^|\.)federalreserve\.gov$/.test(url.hostname)) return null;
  const notice = /^\/newsevents\/pressreleases\/monetary(\d{4})(\d{2})(\d{2})[a-z]\.htm$/i.exec(url.pathname);
  const document = /^\/monetarypolicy\/fomcminutes(\d{4})(\d{2})(\d{2})\.htm$/i.exec(url.pathname);
  if (!notice && !document) return null;
  const title = new RegExp('^Minutes of (?:the )?Federal Open Market Committee,?\\s+(' + monthPattern
    + ')\\s+(?:\\d{1,2}\\s*[-–—]\\s*)?(\\d{1,2}),?\\s+(20\\d{2})\\s*$', 'i').exec(item.title);
  if (!title) return null;
  const month = String(monthNames.findIndex(name => name.toLowerCase().startsWith(title[1].toLowerCase())) + 1).padStart(2, '0');
  const period = [title[3], month, title[2].padStart(2, '0')].join('-');
  const stamp = Date.parse(period + 'T00:00:00Z');
  const released_on = dayFormatter.format(item.published_at);
  if (!Number.isFinite(stamp) || new Date(stamp).toISOString().slice(0, 10) !== period
    || released_on <= period || (notice && notice.slice(1).join('-') !== released_on)
    || (document && document.slice(1).join('-') !== period)) return null;
  return { issuer: 'fed', series: 'fomc-minutes', period, version: 'current', released_on,
    claims: [], official: true, attributed: true };
}

function releaseFor(item) {
  const minutes = officialMinutesRelease(item);
  if (minutes) return minutes;
  if (rateStory(item) || forward.test(item.title) || local.test(item.title)) return null;
  const body = item.description.slice(0, 4000), text = item.title + '\n' + body;
  const host = hostOf(item.link);
  const title = item.title.replace(/\bsingle-family starts\b/gi, 'housing starts');
  const matches = reportDefs.filter(([, series, pattern, , domain]) => pattern.test(title)
    || (series === 'fhfa' && domain.test(host) && /\bhouse price index\b/i.test(title))
    || (series === 'case-shiller' && /\bcase-shiller\b/i.test(new URL(item.link).pathname)
      && pattern.test(body.slice(0, 1000)))
    || (series === 'hmi' && domain.test(host) && /\bhousing market\b/i.test(title)
      && /\b(?:NAHB|Wells Fargo)\b[^.!?]{0,80}\bhousing market index\b/i.test(body.slice(0, 1100))));
  if (matches.length !== 1) return null;
  const [issuer, series, pattern, agency, domain] = matches[0], official = domain.test(host);
  const attributed = official || agency.test(text.slice(0, 1800)) || (series === 'starts' && /\b(?:new residential construction|new residential construction report)\b/i.test(body.slice(0, 500)));
  const titlePeriods = periods(item.title, item.published_at, series);
  if (titlePeriods.length > 1) return null;
  const heading = /\b(?:monthly new residential construction|new residential (?:construction|sales))[, ]+([A-Za-z]+\s+20\d{2})\b/i.exec(body)?.[1];
  const hpiHeading = series === 'fhfa' ? /\bData\s+through\s+([A-Za-z]+\s+20\d{2})\b/i.exec(body)?.[1] : null;
  const slug = new RegExp('\\b(' + monthPattern + ')-(20\\d{2})\\b', 'i').exec(new URL(item.link).pathname);
  const mention = bodySentences(body).slice(0, 5).find(sentence => pattern.test(sentence)
    && observed.test(sentence) && periods(sentence, item.published_at, series).length);
  const period = titlePeriods[0] || (hpiHeading && periods(hpiHeading, item.published_at, series)[0]) || (heading && periods(heading, item.published_at, series)[0])
    || (slug && periods(slug[1] + ' ' + slug[2], item.published_at, series)[0])
    || (mention && periods(mention, item.published_at, series)[0]);
  if (!period || (!official && !observed.test(text.slice(0, 1500)))) return null;
  if (series === 'starts' && !official && /\b(?:canadian|canada|canadian mortgage and housing|UK|london)\b/i.test(text.slice(0, 400))) return null;
  const version = revision.test(item.title) || (mention && /\b(?:revised data for|revised estimate for)\b/i.test(mention)) ? 'revised' : 'current';
  const evidence = sentencesForReport(body, pattern, period, item.published_at, series)[0] || mention;
  const claims = claimsForReport(series, item.title + '. ' + body.slice(0, official ? 3500 : 1400), period, item.published_at);
  if (!attributed && !claims.length) return null;
  return { issuer, series, period, version, released_on: dayFormatter.format(item.published_at), claims, official, attributed, evidence };
}

const sameClaimMeasure = (x, y) => x.code === y.code && x.measure === y.measure;
const orderClaims = claims => claims.sort((a, b) => a.code.localeCompare(b.code)
  || a.measure.localeCompare(b.measure) || a.value - b.value);
const agrees = (x, y) => sameClaimMeasure(x, y)
  && Math.abs(x.value - y.value) <= Math.max(x.rounding || 0, y.rounding || 0);
function conflicting(a, b) {
  return a.claims.some(x => b.claims.some(y => sameClaimMeasure(x, y))
    && !b.claims.some(y => agrees(x, y)));
}

function sameRelease(a, b) {
  const identity = releaseIdentity(a);
  if (identity === null || identity !== releaseIdentity(b) || conflicting(a, b) || conflicting(b, a)) return false;
  const shared = a.claims.some(x => b.claims.some(y => agrees(x, y)));
  if (a.released_on === b.released_on) return (a.attributed && b.attributed) || shared;
  return shared && !(a.official && b.official)
    && Math.abs(Date.parse(a.released_on) - Date.parse(b.released_on)) <= dayMs;
}

const commonWords = new Set('after amid announce announces american before building estate from group homes housing into latest market million national new news press real release report reports says sales states united with would years'.split(' '));
const distinctive = text => new Set((String(text || '').toLowerCase().match(/[a-z][a-z'-]{3,}|\d[\d,.]*%?/g) || [])
  .filter(word => !commonWords.has(word) && !monthNames.some(month => month.toLowerCase() === word)));
const intersect = (a, b) => [...a].filter(word => b.has(word));

function compatibleEvent(a, b) {
  if (a.release || b.release || rateStory(a.item) || rateStory(b.item)) return false;
  if (a.decision.primary_event && b.decision.primary_event && a.decision.primary_event !== b.decision.primary_event) return false;
  if (a.decision.section && b.decision.section && a.decision.section !== b.decision.section) return false;
  if (Math.abs(a.item.published_at - b.item.published_at) > 2 * dayMs) return false;
  const geo = row => typeof row.geo_evidence === 'string' ? row.geo_evidence : row.geo_evidence?.anchor;
  const ga = geo(a.decision), gb = geo(b.decision);
  if (local.test(a.item.title) || local.test(b.item.title)) return false;
  const reports = /\b(?:survey|index|report|quarterly|monthly|annual|quarter|reporting period)\b/i;
  if (reports.test(a.item.title) || reports.test(b.item.title)) return false;
  const statedPlace = title => /\b(?:in|near|outside)\s+([A-Z][a-z]+(?:[ -][A-Z][a-z]+){0,3})(?=$|[,.:]|\s)/.exec(title)?.[1];
  const placeA = statedPlace(a.item.title), placeB = statedPlace(b.item.title);
  if (placeA && placeB && placeA !== placeB) return false;
  if (ga && gb && ga.toLowerCase() !== gb.toLowerCase() && !intersect(distinctive(ga), distinctive(gb)).length) return false;
  const numbersA = new Set([...distinctive(a.item.title)].filter(word => /^\d/.test(word)));
  const numbersB = new Set([...distinctive(b.item.title)].filter(word => /^\d/.test(word)));
  if (numbersA.size && numbersB.size && !intersect(numbersA, numbersB).length) return false;
  const transactionActions = [
    /\b(?:sell|sells|sold|sale|buys?|bought|purchase|acquir\w+)\b/i,
    /\b(?:lease|leases|leased|leasing|tenant)\b/i,
    /\b(?:refinanc\w+|loan|mortgage)\b/i,
    /\b(?:develop\w+|construct\w+|groundbreak\w+)\b/i,
    /\b(?:launch\w*|close[ds]?|fundrais\w+)\b/i
  ];
  const actionsA = transactionActions.map(pattern => pattern.test(a.item.title));
  const actionsB = transactionActions.map(pattern => pattern.test(b.item.title));
  if (actionsA.some(Boolean) && actionsB.some(Boolean) && !actionsA.some((active, i) => active && actionsB[i])) return false;
  const titleMonthsA = periods(a.item.title, a.item.published_at, 'hmi');
  const titleMonthsB = periods(b.item.title, b.item.published_at, 'hmi');
  if (titleMonthsA.length && titleMonthsB.length && !titleMonthsA.some(month => titleMonthsB.includes(month))) return false;
  return true;
}

function agreeOnEvent(a, b) {
  if (!compatibleEvent(a, b)) return false;
  const ta = distinctive(a.item.title), tb = distinctive(b.item.title), overlap = intersect(ta, tb);
  return overlap.length >= 3 && overlap.length / Math.min(ta.size, tb.size) >= 0.65;
}

const canRepresent = entry => entry.decision.keep && entry.decision.importance >= 3 && !entry.decision.duplicate_of;
const compareEntries = (a, b) => Number(Boolean(b.release?.official)) - Number(Boolean(a.release?.official))
  || Number(Boolean(b.item.extraction === 'publisher_body')) - Number(Boolean(a.item.extraction === 'publisher_body'))
  || (b.decision.importance || 0) - (a.decision.importance || 0) || (b.item.score || 0) - (a.item.score || 0)
  || a.item.id.localeCompare(b.item.id);
function evidenceFor(entry) {
  return entry.item.description.trim().slice(0, 1800);
}
function sourceOf(entry, role) {
  const { id, source_id, source_name, source_family, link, title, published_at } = entry.item;
  return { id, source_id, source_name: source_name || source_id, source_family: source_family || source_id,
    link, title, published_at, evidence: evidenceFor(entry), role };
}

// Evidence-bundle integrity ID, intentionally distinct from releaseIdentity.
// Preserve the old persisted ID so historical archives and frozen runs stay valid.
export function dailyEventId(sources) {
  return digest([sources[0].id, ...sources.slice(1).map(source => source.id).sort()]);
}

export function canMergeDailyEventItems(a, b) {
  if (!a || !b || a.id === b.id || !a.daily_event || !b.daily_event) return false;
  const left = a.daily_event.release, right = b.daily_event.release;
  if (left || right) return sameRelease(left && { ...left, attributed: Boolean(left.official_link), official: Boolean(left.official_link) },
    right && { ...right, attributed: Boolean(right.official_link), official: Boolean(right.official_link) });
  const policy = policyEventKeys([a, b]);
  if (policy.has(a.id) && policy.get(a.id) === policy.get(b.id)) return true;
  return Boolean(a.primary_event && a.primary_event === b.primary_event && a.market_scope && a.market_scope === b.market_scope
    && a.section && a.section === b.section
    && agreeOnEvent({ item: a, decision: a }, { item: b, decision: b }));
}

export function mergeDailyEventItems(a, b) {
  if (!canMergeDailyEventItems(a, b)) throw new Error('Cannot merge different daily events');
  const sources = a.daily_event.sources.map(source => ({ ...source }));
  const ids = new Set(sources.map(source => source.id)), links = new Set(sources.map(source => source.link));
  for (const source of b.daily_event.sources) {
    if (ids.has(source.id) || links.has(source.link)) continue;
    ids.add(source.id);
    links.add(source.link);
    sources.push({ ...source, role: 'supporting' });
  }
  const left = a.daily_event.release, right = b.daily_event.release;
  let release;
  if (left && right) {
    const authoritative = !left.official_link && right.official_link ? right : left;
    const additional = authoritative === left ? right : left;
    const claims = authoritative.claims.slice();
    for (const claim of additional.claims) {
      if (!claims.some(other => sameClaimMeasure(claim, other))) claims.push(claim);
    }
    release = { ...authoritative, claims: orderClaims(claims) };
  }
  return { id: dailyEventId(sources), ...(release && { release }), sources };
}

function releaseEvidence(items) {
  const entries = items.map(item => ({ item, release: releaseFor(item) })).filter(entry => entry.release);
  const authoritative = entries.find(entry => entry.release.official);
  const anchor = (authoritative || entries[0])?.release;
  if (!anchor) return undefined;
  const claims = anchor.claims.slice();
  for (const { release } of entries) {
    for (const claim of release.claims) {
      if (!claims.some(other => sameClaimMeasure(claim, other))) claims.push(claim);
    }
  }
  return {
    issuer: anchor.issuer, series: anchor.series, period: anchor.period,
    version: anchor.version, released_on: anchor.released_on, claims: orderClaims(claims),
    official_link: authoritative?.item.link || null
  };
}

export function assertDailyEventReleaseEvidence(event, candidates) {
  const items = event.sources.map(source => candidates.get(source.id));
  if (items.some(item => !item || !eventSourceLink(item.link))) throw new Error('Unfrozen daily event release evidence');
  const releases = items.map(releaseFor).filter(Boolean);
  const anchor = releases.find(release => release.official) || releases[0];
  const anchorMatches = releases.every(release => release === anchor || sameRelease(anchor, release));
  if (!anchorMatches || !isDeepStrictEqual(event.release, releaseEvidence(items))) {
    throw new Error('Daily event release differs from prepared evidence');
  }
}

export function groupDailyEvents(candidates, decisions, { excludedIds = [] } = {}) {
  const byId = new Map(decisions.map(row => [row.id, row])), excluded = new Set(excludedIds);
  const entries = candidates.filter(item => {
    const row = byId.get(item.id);
    return row && (row.keep || row.duplicate_of || row.daily_event_of) && !excluded.has(item.id)
      && (!row.market_scope || row.market_scope === 'us') && hasPublicationEvidence(item)
      && typeof item.source_id === 'string' && typeof item.title === 'string' && Number.isFinite(item.published_at)
      && eventSourceLink(item.link);
  }).map(item => ({ item, decision: byId.get(item.id), release: releaseFor(item) }));
  const fed = policyEventKeys(entries.map(entry => entry.item));
  const eligibleAnchors = new Map(entries.filter(entry => canRepresent(entry) && !entry.decision.daily_event_of)
    .map(entry => [entry.item.id, entry]));
  const verifiedAnchors = new Map();
  for (const entry of entries) {
    const { daily_event_of, duplicate_of } = entry.decision;
    if (daily_event_of && duplicate_of && daily_event_of !== duplicate_of) continue;
    const anchor = eligibleAnchors.get(daily_event_of || duplicate_of);
    if (anchor && anchor !== entry && agreeOnEvent(entry, anchor)) verifiedAnchors.set(entry, anchor);
  }
  const related = (a, b) => {
    if (sameRelease(a.release, b.release)) return true;
    if (fed.has(a.item.id) && fed.get(a.item.id) === fed.get(b.item.id)) return true;
    const anchorA = verifiedAnchors.get(a), anchorB = verifiedAnchors.get(b);
    return anchorA === b || anchorB === a || Boolean(anchorA && anchorA === anchorB && compatibleEvent(a, b));
  };
  const groups = [];
  for (const entry of entries.sort(compareEntries)) {
    const group = groups.find(members => {
      const [anchor] = members;
      if (anchor.release?.official && sameRelease(anchor.release, entry.release)) {
        return members.every(member => !member.release || !conflicting(member.release, entry.release)
          && !conflicting(entry.release, member.release));
      }
      return members.every(member => related(entry, member));
    });
    if (group) group.push(entry);
    else groups.push([entry]);
  }

  const events = [], changed = new Map();
  for (const members of groups) {
    const eligible = members.filter(canRepresent);
    if (!eligible.length) continue;
    const primary = eligible.find(entry => members.some(member => verifiedAnchors.get(member) === entry)) || eligible[0];
    const others = members.filter(member => member !== primary);
    const primarySource = sourceOf(primary, 'primary');
    const seen = new Set([primarySource.link]);
    const sources = [primarySource];
    for (const member of others) {
      if (seen.has(member.item.link)) continue;
      seen.add(member.item.link);
      sources.push(sourceOf(member, 'supporting'));
    }
    const release = releaseEvidence(sources.map(source => members.find(member => member.item.id === source.id).item));
    const daily_event = { id: dailyEventId(sources),
      ...(release && { release }), sources };
    events.push(daily_event);
    const importance = Math.max(...eligible.map(member => member.decision.importance));
    // An exact official national policy release is not a commercial-property
    // story simply because the model chose the mixed-asset fallback.
    const nationalMinutes = release?.series === 'fomc-minutes' && release.official_link
      && primary.decision.market_role === 'market_policy' && primary.decision.tags?.includes('national')
      && primary.decision.tags.includes('mixed-asset');
    const routing = nationalMinutes ? { section: 'national',
      tags: primary.decision.tags.map(tag => tag === 'mixed-asset' ? 'housing' : tag) } : {};
    changed.set(primary.item.id, { item: { ...primary.item, daily_event }, decision: { ...primary.decision, importance, ...routing } });
    for (const member of others) {
      changed.set(member.item.id, { item: member.item,
        decision: { ...member.decision, keep: false, duplicate_of: primary.item.id } });
    }
  }
  return {
    candidates: candidates.map(item => changed.get(item.id)?.item || item),
    decisions: decisions.map(row => changed.get(row.id)?.decision || row),
    events
  };
}

export function assertDailyEvents(issue, { events, hardData, cardIds } = {}) {
  if (issue.daily_event_policy !== DAILY_EVENT_POLICY) throw new Error('Unsupported daily event policy');
  if (hardData && !isDeepStrictEqual(issue.hard_data || [], hardData)) throw new Error('Frozen event hard data mismatch');
  const stories = issue.items.filter(item => !item.market_ids);
  const byPrimary = events && new Map(events.map(event => [event.sources[0].id, event]));
  const eventIds = new Set(), sourceIds = new Set();
  for (const item of stories) {
    const event = item.daily_event, sources = event?.sources;
    if (!Array.isArray(sources) || !sources.length || event.id !== dailyEventId(sources) || eventIds.has(event.id)
      || (byPrimary && !isDeepStrictEqual(event, byPrimary.get(item.id)))) throw new Error('Invalid daily event evidence for ' + item.id);
    const main = sources[0];
    if (main.id !== item.id || main.link !== item.link || main.title !== item.title || main.source_id !== item.source_id
      || main.published_at !== item.published_at || typeof item.description !== 'string' || !item.description.includes(main.evidence)) {
      throw new Error('Invalid daily event primary source for ' + item.id);
    }
    const links = new Set();
    for (const [index, source] of sources.entries()) {
      if (!source || !['id', 'source_id', 'source_family', 'source_name', 'title', 'evidence'].every(key => typeof source[key] === 'string' && source[key].trim())
        || !Number.isFinite(source.published_at) || !eventSourceLink(source.link) || links.has(source.link)
        || sourceIds.has(source.id) || source.role !== (index ? 'supporting' : 'primary')) {
        throw new Error('Invalid daily event source for ' + item.id);
      }
      links.add(source.link);
      sourceIds.add(source.id);
    }
    eventIds.add(event.id);
  }
  const rows = issue.hard_data || [];
  const allowed = cardIds ?? issue._diagnostics?.daily_event_market_cards;
  const plan = makeDailyEventMarketPlan(rows, stories, { cardIds: allowed });
  const mapped = [...plan.cards.flatMap(card => card.market_ids), ...plan.pmms.map(row => row.id),
    ...[...plan.attached.values()].flat().map(row => row.id), ...plan.overflow.map(row => row.id)];
  if (!isDeepStrictEqual(mapped.sort(), rows.map(row => row.id).sort()) || new Set(mapped).size !== rows.length
    || !isDeepStrictEqual(issue.market_overflow_ids, plan.overflow.map(row => row.id))
    || !isDeepStrictEqual(issue.items, withMarketCards(stories, plan, issue.window))) throw new Error('Daily event hard data coverage mismatch for frozen releases');
  return true;
}
