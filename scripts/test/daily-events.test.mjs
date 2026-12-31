import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assertDailyEvents, groupDailyEvents } from '../lib/daily-events.mjs';
import { prepareWritingCard, prepareWritingMetadata } from '../lib/editorial.mjs';
import { DAILY_EVENT_POLICY, makeDailyEventMarketPlan, withMarketCards } from '../../public/daily-cards.mjs';
import { modelDecision } from './helpers.mjs';
import { article, claims, completions, conflictingPending, constructionRows, financing, fomcMinutesPress, fomcMinutesDocument, fomcMinutesRow, nahb, nahbOfficial, nahbRow, nar, narMedia, observation, pendingRows, permits, pmms, pceNews, pceRows, quarterlyPce, rate, sameTransaction, starts, window } from './daily-event-cases.mjs';

const decision = (item, fields = {}) => modelDecision(item.id, { section: 'national', ...fields });
const group = (items, decisions = items.map(item => decision(item))) => groupDailyEvents(items, decisions);
const story = (item, event) => ({ ...item, daily_event: event, section: 'national' });

function eventWith(events, item) {
  return events.find(event => event.sources.some(source => source.id === item.id));
}

test('Census housing creation metrics share one event and retain each original publisher link and excerpt', () => {
  const inputs = [starts, permits, completions];
  const result = group(inputs);
  assert.equal(result.events.length, 1);
  const event = result.events[0];
  assert.deepEqual([event.release.issuer, event.release.series, event.release.period], ['census', 'starts', '2026-11']);
  assert.equal(result.decisions.filter(row => row.keep).length, 1);
  assert.deepEqual(new Set(event.sources.map(row => row.id)), new Set(inputs.map(row => row.id)));
  for (const source of event.sources) {
    const original = inputs.find(row => row.id === source.id);
    assert.equal(source.link, original.link);
    assert.equal(source.source_id, original.source_id);
    assert(original.description.includes(source.evidence));
  }

  assert.deepEqual(group(inputs.toReversed()).events, result.events);
  const chosen = result.candidates.find(row => row.id === event.sources[0].id);
  const plan = makeDailyEventMarketPlan(constructionRows, [chosen]);
  assert.deepEqual(new Set(plan.attached.get(chosen.id).map(row => row.id)), new Set(constructionRows.map(row => row.id)));
  assert.equal(plan.cards.length, 0);
});

test('NAR and NAHB match their corresponding hard numbers; a conflicting third-party reading must stay outside the NAR event', () => {
  const narrowWindow = { ...nahbRow, scheduled_at: nahb.published_at - 1000 };
  const inputs = [nar, narMedia, { ...nahb, published_at: narrowWindow.scheduled_at }];
  const { events } = group(inputs);
  const named = inputs.filter(item => item.id !== narMedia.id).map(item => {
    const event = eventWith(events, item);
    const lead = inputs.find(row => row.id === event.sources[0].id);
    return story(lead, event);
  });
  const [narCard, nahbCard] = named;
  const plan = makeDailyEventMarketPlan([...pendingRows, conflictingPending, narrowWindow], named);
  assert.deepEqual(new Set(plan.attached.get(narCard.id).map(row => row.id)), new Set(pendingRows.map(row => row.id)));
  assert.deepEqual(plan.attached.get(nahbCard.id).map(row => row.id), [nahbRow.id]);
  const independent = [...plan.cards.flatMap(card => card.market_ids), ...plan.overflow.map(row => row.id)];
  assert(independent.includes(conflictingPending.id));
});


test('the NAHB publisher headline lacking a series name attaches its actual confidence index via body evidence', () => {
  const media = { ...nahb, published_at: nahbOfficial.published_at + 7200000 };
  const unrelatedBuiltHomes = article('unrelated-builder-production', 'realtor-news', 'Home builders complete homes in December 2026',
    'Developers report new construction activity in the United States. The NAHB/Wells Fargo Housing Market Index was also cited as a separate sentiment release in December 2026.',
    { published_at: media.published_at });
  const { events } = group([nahbOfficial, media, unrelatedBuiltHomes]);
  const hmi = eventWith(events, nahbOfficial);
  assert.deepEqual(hmi.sources.map(source => source.id), [nahbOfficial.id, media.id]);
  assert.notEqual(eventWith(events, unrelatedBuiltHomes).id, hmi.id);
  const row = { ...nahbRow, scheduled_at: nahbOfficial.published_at - 60000 };
  const plan = makeDailyEventMarketPlan([row], [story(nahbOfficial, hmi)]);
  assert.deepEqual(plan.attached.get(nahbOfficial.id).map(item => item.id), [row.id]);
});

test('unrelated claims may coexist but never become Census evidence or an orphaned hard observation', () => {
  const { events } = group([rate, starts, permits, completions, nar, narMedia]);
  const input = [rate, starts, permits, completions, nar, narMedia];
  const stories = [eventWith(events, rate), eventWith(events, starts), eventWith(events, nar)].map(event => {
    const primary = input.find(item => item.id === event.sources[0].id);
    return story(primary, event);
  });
  const rows = [...constructionRows, ...pendingRows, pmms, claims];
  const plan = makeDailyEventMarketPlan(rows, stories);
  const published = withMarketCards(stories, plan, window);
  assert.deepEqual(published[0].rate_release.market_ids, [pmms.id]);
  assert(!published.some(item => item.event_market_ids?.includes(claims.id)));
  assert.equal(published.filter(item => item.market_ids?.includes(claims.id)).length + plan.overflow.filter(row => row.id === claims.id).length, 1);
  const issue = { items: published, window, hard_data: rows, daily_event_policy: DAILY_EVENT_POLICY,
    market_overflow_ids: plan.overflow.map(row => row.id) };
  assert.doesNotThrow(() => assertDailyEvents(issue, { events, hardData: rows }));
  const missing = structuredClone(issue);
  const census = missing.items.find(item => item.event_market_ids?.includes(constructionRows[0].id));
  census.event_market_ids = census.event_market_ids.slice(1);
  assert.throws(() => assertDailyEvents(missing, { events, hardData: rows }), /coverage|event/i);
});

test('report period and revision, city scope, and action type defeat false same-event links', async t => {
  const revised = article('census-oct-revision', 'industry-weekly', 'Revised November 2026 housing starts estimate',
    'The U.S. Census Bureau released a revised estimate for November 2026. The revised national housing starts estimate was 1,233,000 units.');
  const october = article('census-oct-first', 'same-template', 'October 2026 New Residential Construction: Housing Starts Fall',
    'In October 2026, the U.S. Census Bureau reported that U.S. housing starts fell 4.1% to an annual rate of 1,282,000 units.');
  const redfin = (id, day, city) => article(id, id, 'Redfin housing market: Four-week pending home sales fall in ' + city,
    'Redfin reported that pending home sales in ' + city + ' decreased in the four-week window ending December ' + day + ', 2026. The US metro reading followed a decline in listings.');
  const first = redfin('redfin-first', 6, 'Tampa');
  const next = redfin('redfin-next', 13, 'Tampa');
  const otherCity = redfin('redfin-other-city', 6, 'Phoenix');
  const buy = article('phoenix-warehouse-purchase', 'phoenix-news', 'Meridian Logistics Park announces warehouse sale in Phoenix',
    'Meridian Logistics Park sold its Phoenix warehouse to a US real estate company. The transaction is already complete.');
  const lease = article('phoenix-warehouse-lease', 'trade-news', 'Meridian Logistics Park announces warehouse lease in Phoenix',
    'Meridian Logistics Park leased its Phoenix warehouse to a US distribution company. The transaction followed a building purchase.');

  for (const [name, firstItem, secondItem, extraFirst, extraSecond] of [
    ['different calendar month', starts, october],
    ['preliminary and revised', starts, revised],
    ['different Redfin observation windows', first, next],
    ['same template, different metro', first, otherCity, { geo_evidence: 'Tampa' }, { geo_evidence: 'Phoenix' }],
    ['same property, different actions', buy, lease, { primary_event: 'property_transaction_financing' }, { primary_event: 'property_development_leasing' }]
  ]) await t.test(name, () => {
    const compared = group([firstItem, secondItem], [
      decision(firstItem, extraFirst),
      decision(secondItem, { ...extraSecond, daily_event_of: firstItem.id })
    ]);
    assert.equal(compared.events.length, 2);
    assert(compared.decisions.every(row => row.keep));
  });

  const lateStage = observation('starts', 'annualized-level', '2026-11', '1233', { stage: 'revised', id: 'starts:2026-11:revised' });
  const { events } = group([starts, revised]);
  const cards = events.map(event => story([starts, revised].find(item => item.id === event.sources[0].id), event));
  const plan = makeDailyEventMarketPlan([...constructionRows, lateStage], cards);
  assert(!plan.attached.get(starts.id)?.some(row => row.id === lateStage.id));
});


test('multiple directly evidenced reports can join a stable primary without merging a third report about another place or action', async t => {
  const third = article('third-press', 'commercial-review', sameTransaction.title,
    'Orion Capital bought Meridian Commerce Park in Phoenix for $24 million. The company will retain the current property management team.');
  const differentCity = article('different-city', 'commercial-review', third.title.replace('Phoenix', 'Reno'),
    third.description.replace('Phoenix', 'Reno'));
  const differentAction = article('different-action', 'commercial-review', third.title.replace('purchase', 'lease').replace('closes', 'signs'),
    'Orion Capital leased Meridian Commerce Park in Phoenix for $24 million. The company will retain the current property management team.');
  const fields = { primary_event: 'property_transaction_financing', market_role: 'asset_location', geo_evidence: 'Phoenix' };
  const first = decision(financing, { ...fields, importance: 5 });
  const support = decision(sameTransaction, { ...fields, daily_event_of: financing.id });
  await t.test('two siblings may both support the same primary', () => {
    const decisions = [first, support, decision(third, { ...fields, daily_event_of: financing.id })];
    const inputs = [financing, sameTransaction, third];
    const expected = group(inputs, decisions);
    assert.equal(expected.events.length, 1);
    assert.equal(expected.events[0].sources[0].id, financing.id);
    assert.deepEqual(new Set(expected.events[0].sources.map(source => source.id)), new Set(inputs.map(item => item.id)));
    assert.deepEqual(group(inputs.toReversed(), decisions.toReversed()).events, expected.events);
  });

  for (const [name, other, distinct] of [
    ['different subject city', differentCity, { geo_evidence: 'Reno' }],
    ['different material action', differentAction, { primary_event: 'property_development_leasing' }]
  ]) await t.test(name, () => {
    const decisions = [first, support, decision(other, { ...fields, ...distinct, daily_event_of: financing.id })];
    const result = group([other, sameTransaction, financing], decisions);
    assert.equal(result.events.length, 2);
    assert.deepEqual(eventWith(result.events, financing).sources.map(source => source.id), [financing.id, sameTransaction.id]);
    assert.deepEqual(eventWith(result.events, other).sources.map(source => source.id), [other.id]);
  });
});

test('writer can use an incremental number only when that card actually cites its original source', () => {
  const { candidates, events } = group([starts, completions], [decision(starts, { importance: 5 }), decision(completions)]);
  const event = events[0];
  const lead = candidates.find(item => item.id === event.sources[0].id);
  const card = {
    id: lead.id, title_zh: '美国新屋数据更新',
    summary_zh: '全美新屋开工下降 7.1%，独栋住宅竣工下降 17.7%。',
    impact: 'neutral', source_refs: ['1', '2']
  };
  const context = { fixedEvidence: true, dailyEventPolicy: DAILY_EVENT_POLICY };
  assert.doesNotThrow(() => prepareWritingCard(card, lead, context));
  assert.throws(() => prepareWritingCard({ ...card, source_refs: ['1'] }, lead, context), /number|evidence|percent/i);
  assert.throws(() => prepareWritingCard({ ...card, source_refs: ['1', '3'] }, lead, context), /source_refs/i);
  assert.throws(() => prepareWritingCard({ ...card, summary_zh: '美国独栋住宅竣工下降 99.9%。' }, lead, context), /number|evidence|percent/i);
  assert.throws(() => prepareWritingCard({ ...card, summary_zh: '详见 https://forged.example.test 数据。' }, lead, context), /link/i);
});

test('event synthesis rejects swapped measures and a reversed pending-sales change in copy and overview', () => {
  const merged = group([starts, permits], [decision(starts, { importance: 5 }), decision(permits)]);
  const item = merged.candidates.find(row => row.id === starts.id);
  const context = { fixedEvidence: true, dailyEventPolicy: DAILY_EVENT_POLICY };
  const base = { id: starts.id, title_zh: '美国新屋建设动态', impact: 'neutral', source_refs: ['1', '2'] };
  const accurate = '美国住宅开工环比下降 7.1%，营建许可环比下降 8.2%。';
  const swapped = '美国住宅开工环比下降 8.2%，营建许可环比下降 7.1%。';
  const canonical = prepareWritingCard({ ...base, summary_zh: accurate }, item, context);
  assert.throws(() => prepareWritingCard({ ...base, summary_zh: swapped }, item, context), /metric|measure|evidence/i);

  const summary = (text, text_en) => ({ themes: [], executive_summary: { sentences: [{ text, text_en, item_ids: [canonical.id] }] } });
  const correctEnglish = 'U.S. housing starts fell 7.1% month over month, while building permits fell 8.2% month over month.';
  assert.doesNotThrow(() => prepareWritingMetadata(summary(accurate, correctEnglish), [canonical], 'daily', { ...context, requireEnglish: true }));
  assert.throws(() => prepareWritingMetadata(summary(accurate, 'U.S. housing starts fell 8.2% month over month, while building permits fell 7.1% month over month.'),
    [canonical], 'daily', { ...context, requireEnglish: true }), /metric|measure|evidence/i);

  const pending = group([nar]).candidates[0];
  const reported = { id: nar.id, title_zh: '美国成屋签约量回落', summary_zh: '美国成屋签约量同比下降 18.8%。', impact: 'neutral' };
  assert.doesNotThrow(() => prepareWritingCard(reported, pending, context));
  assert.throws(() => prepareWritingCard({ ...reported, summary_zh: '美国成屋签约量同比上升 18.8%。' }, pending, context), /direction|evidence|verified release metric/i);
});

test('FHFA and Case-Shiller articles bind same-release calendar rows instead of creating duplicate cards', () => {
  const day = Date.parse('2026-12-29T14:00:00Z');
  const fhfa = article('hpi-fhfa', 'fhfa-research', 'House Price Index (HPI) Monthly Report',
    'FHFA House Price Index (HPI) Monthly Report. Data through October 2026. Released December 29, 2026. FHFA House Price Index Down 0.6 Percent in October; Up 1.5 Percent from Last Year. U.S. house prices declined nationwide in October.',
    {link:'https://www.fhfa.gov/document/d/hpi/fhfa-hpi-monthly-december-2026', published_at: day});
  const cs = article('hpi-cs', 'realtor-research', 'Home price growth slows to 1.9% as regional divide widens',
    'The S&P Cotality Case-Shiller Home Price Index showed the U.S. National Index rising 1.9% year over year in October 2026. The 10-City Composite posted a 3.4% annual gain and the 20-City Composite rose 2.4%, down from 2.6%.',
    {link:'https://www.realtor.com/research/case-shiller-home-prices-october-2026/', published_at: day});
  const {events} = group([fhfa, cs]);
  assert.equal(events.length, 2);
  assert.equal(eventWith(events, fhfa).release?.series, 'fhfa');
  assert.equal(eventWith(events, cs).release?.series, 'case-shiller');
  assert.equal(eventWith(events, fhfa).release.period, '2026-10');
  assert.equal(eventWith(events, cs).release.period, '2026-10');
  const r1 = observation('fhfa','mom','2026-10','-0.6',{scheduled_at:day,source:'FRED',source_url:'https://fred.stlouisfed.org/series/HPIPONM226S',schedule_source:'FRED',schedule_source_url:'https://fred.stlouisfed.org/releases/calendar?rid=171',adjustment:'sa'});
  const r2 = observation('case-shiller','20-city-yoy','2026-10','2.4',{scheduled_at:day,source:'FRED',source_url:'https://fred.stlouisfed.org/series/SPCS20RNSA',schedule_source:'FRED',schedule_source_url:'https://fred.stlouisfed.org/releases/calendar?rid=199',adjustment:'nsa'});
  const r3 = {...r2,id:'case-shiller:2026-10:10-city-yoy:nsa',series:'10-city-yoy',actual:'3.45'};
  const next = {...r1,id:'fhfa:2026-11:mom:sa',period:'2026-11'};
  const plan = makeDailyEventMarketPlan([r1,r2,r3,next],[story(fhfa,eventWith(events,fhfa)),story(cs,eventWith(events,cs))]);
  assert.deepEqual(plan.attached.get(fhfa.id)?.map(x=>x.id),[r1.id]);
  assert.deepEqual(plan.attached.get(cs.id)?.map(x=>x.id),[r2.id]);
  assert(plan.overflow.some(x=>x.id===r3.id));
  assert.deepEqual(plan.cards.flatMap(x=>x.market_ids),[next.id]);
});

test('official FOMC press notice and minutes document share the meeting identity, not the publication day', () => {
  const inputs = [fomcMinutesPress, fomcMinutesDocument];
  const result = groupDailyEvents(inputs, inputs.map(item => decision(item, {
    section: 'cre', market_role: 'market_policy', tags: ['mixed-asset', 'national', 'macro', 'rates', 'regulator']
  })));
  assert.equal(result.events.length, 1);
  const event = result.events[0];
  assert.equal(event.release.series, 'fomc-minutes');
  assert.equal(event.release.period, '2026-11-25');
  assert.equal(event.release.released_on, '2026-12-17');
  const primary = result.candidates.find(row => row.daily_event);
  assert.equal(result.decisions.find(row => row.id === primary.id).section, 'national');
  const plan = makeDailyEventMarketPlan([fomcMinutesRow], [primary]);
  assert.equal(plan.cards.length, 0);
  assert.deepEqual(plan.attached.get(primary.id), [fomcMinutesRow]);
  const wrongLink = { ...fomcMinutesRow, source_url: 'https://www.federalreserve.gov/monetarypolicy/fomcminutes20261028.htm' };
  const rejected = makeDailyEventMarketPlan([wrongLink], [primary]);
  assert.equal(rejected.attached.size, 0);
  assert.deepEqual(rejected.overflow, [wrongLink]);
  assert.deepEqual(event.sources.map(source => source.link).sort(), inputs.map(item => item.link).sort());
});

test('different FOMC meeting, decision, unverified article and misleading release-date URL are not merged into minutes', () => {
  const distinct = [
    { ...fomcMinutesPress, id: 'mismatched-release-date', link: 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261216a.htm' },
    { ...fomcMinutesPress, id: 'unverified-media', link: 'https://example.test/fed-minutes' },
    { ...fomcMinutesPress, id: 'different-meeting', title: 'Minutes of the Federal Open Market Committee, November 18-19, 2026',
      link: 'https://www.federalreserve.gov/monetarypolicy/fomcminutes20261119.htm' },
    { ...fomcMinutesPress, id: 'policy-decision', title: 'Federal Reserve issues FOMC statement' }
  ];
  for (const item of distinct) {
    const chosen = groupDailyEvents([item], [decision(item)]).candidates[0];
    const plan = makeDailyEventMarketPlan([fomcMinutesRow], [chosen]);
    assert.equal(plan.cards.length, 1, item.id);
    assert.equal(plan.attached.size, 0, item.id);
  }
});

test('abbreviated PCE inflation headline attaches the monthly BEA release but not the same-day quarterly PCE', () => {
  const result = group([pceNews]);
  const primary = result.candidates[0];
  assert.equal(primary.daily_event.release.period, '2026-11');
  assert.deepEqual(primary.daily_event.release.claims, [
    { code: 'core-pce', measure: 'yoy', value: 3.4 },
    { code: 'pce', measure: 'yoy', value: 3.8 }
  ]);
  const projection = makeDailyEventMarketPlan([...pceRows, quarterlyPce], [primary]);
  assert.deepEqual(projection.attached.get(primary.id).map(row => row.id), pceRows.map(row=>row.id));
  assert.deepEqual(projection.cards.flatMap(row=>row.market_ids), [quarterlyPce.id]);
  const wrongCore = { ...pceRows[3], actual: '13.4' };
  const conflict = makeDailyEventMarketPlan([...pceRows.slice(0,3), wrongCore], [primary]);
  assert.deepEqual(conflict.overflow, [wrongCore]);
  assert.equal(conflict.cards.length,0);
});

test('PCE claim extraction does not borrow the number from a different subject or metric', () => {
  const article = { ...pceNews, description: 'The BEA reported the PCE price index was unchanged in November, but consumer spending increased 0.4% month over month.' };
  const primary = group([article]).candidates[0];
  assert.equal(primary.daily_event.release.period, '2026-11');
  assert.deepEqual(primary.daily_event.release.claims, []);
  const scoped = { ...article, description: 'The BEA reported the PCE price index was unchanged in November from the previous month, but consumer spending increased 0.4% month over month.' };
  assert.deepEqual(group([scoped]).candidates[0].daily_event.release.claims, [{code:'pce', measure:'mom', value:0}]);
});
