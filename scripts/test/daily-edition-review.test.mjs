import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyDailyReportFacts, DAILY_FACT_POLICY, filterDailyReportCandidates } from '../lib/daily-report-facts.mjs';
import { buildDailyEditionReview } from '../lib/edition-review.mjs';
import { assembleDailyEdition } from '../lib/daily-edition.mjs';
import { groupDailyEvents } from '../lib/daily-events.mjs';
import { prepareWritingCard } from '../lib/editorial.mjs';
import { DAILY_EVENT_POLICY, makeDailyEventMarketPlan, withMarketCards } from '../../public/daily-cards.mjs';
import { modelDecision } from './helpers.mjs';
import { article, claims, financing, pmms, rate, sameTransaction, window } from './daily-event-cases.mjs';

const filler = Array.from({ length: 4 }, (_, index) => article('filler-' + index, 'publisher-' + index, 'National housing study ' + index,
  'The U.S. housing survey reported slower market activity. The survey covered housing construction and available resale inventory in major markets.'));
const spare = article('legitimate-reserve', 'reserve-publisher', 'Another housing study from US researchers',
  'The U.S. survey reported continued demand for new housing. Respondents cited affordability and construction costs in their answers.');
const context = { fixedEvidence: true, dailyEventPolicy: DAILY_EVENT_POLICY, requireEnglish: true, issueDate: window.date };
const citations = ref => ({ sentences: [{ item_ids: [ref], text: '美国住宅市场活动放缓。', text_en: 'U.S. housing market activity slowed.' }] });

function setup({ cited = financing.id, protect = [], rateSpare = false, mayReplace, extra = [] } = {}) {
  const reserve = rateSpare ? article('mortgage-reserve', 'freddie-pmms', 'Mortgage Rates',
    'Freddie Mac reported that the U.S. 30-year fixed mortgage rate averaged 7.15%. Its survey includes applications from lenders across the United States.',
    { rate_benchmark: true, rate_reserve_only: true }) : spare;
  const all = [rate, financing, sameTransaction, ...filler, ...extra, reserve];
  // No editor duplicate edge. This catches genuine duplicates that survive grouping.
  const decisions = all.map(item => modelDecision(item.id, {
    importance: item === rate || protect.includes(item.id) ? 5 : 3,
    ...(item === financing || item === sameTransaction ? {
      primary_event: 'property_transaction_financing', market_role: 'asset_location', geo_evidence: 'Phoenix'
    } : {})
  }));
  const grouped = groupDailyEvents(all, decisions);
  assert.equal(grouped.events.length, all.length, 'fixture reaches reviewer only when first grouping misses the duplicate');
  const canonical = grouped.candidates.map(item => prepareWritingCard({
    id: item.id, title_zh: '美国地产市场更新', summary_zh: '研究机构追踪了本期美国房地产市场的变化。', impact: 'neutral'
  }, { ...item, ...decisions.find(row => row.id === item.id), section: 'national' }, context));
  const items = canonical.slice(0, -1), reserves = canonical.slice(-1);
  const written = { items, executive_summary: citations(cited), themes: [], writing: { planned: items.length, shortfall: 0, deferred: [], replacements: [] } };
  const hardData = [{ ...claims, forecast: '196', previous: '191' }, pmms];
  const plan = makeDailyEventMarketPlan(hardData, written.items);
  const review = buildDailyEditionReview(written, { items: withMarketCards(written.items, plan, window), reserves, hardData, overflow: plan.overflow, context, window, mayReplace });
  return { written, review, input: JSON.parse(review.user), hardData };
}

const revise = modifications => ({ status: 'revise', issues: [], items: [], ...modifications });
const ref = (input, item) => [...input.items, ...input.reserves].find(row => row.title === item.title
  && (item === financing || item === sameTransaction ? row.source === item.source_name : true))?.id;

test('terminal reviewer applies a real missed merge with both frozen sources, then restores identical output from checkpoint', () => {
  const { written, review, input } = setup();
  const lose = ref(input, sameTransaction), keep = ref(input, financing);
  const patch = { id: keep, title_zh: 'Orion Capital 收购菲尼克斯仓储园区',
    summary_zh: 'Orion Capital 以 2,400 万美元购入仓储园区，园区目前有 18 家租户。', source_refs: ['1', '2'] };
  const answer = revise({ operations: [{ type: 'merge', id: lose, into: keep }], items: [patch] });
  const approved = review.prepare(answer);
  assert(!approved.items.some(item => item.id === sameTransaction.id));
  const survivor = approved.items.find(item => item.id === financing.id);
  assert.deepEqual(survivor.daily_event.sources.map(({ id, link }) => [id, link]), [
    [financing.id, financing.link], [sameTransaction.id, sameTransaction.link]
  ]);
  assert.equal(approved.writing.shortfall, 1);
  assert(approved.writing.deferred.some(row => row.id === sameTransaction.id));
  assert.equal(written.items.length, approved.items.length + 1);
  const restored = review.restore(JSON.parse(JSON.stringify(approved)));
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), JSON.parse(JSON.stringify(approved)));
});

test('terminal reviewer replaces a low-value story with a validated reserve and reorders surviving stories', () => {
  const { review, input } = setup({ cited: filler[2].id });
  const outgoing = ref(input, financing), incoming = ref(input, spare);
  assert(input.replacement_candidates.some(row => row.id === outgoing && row.with === incoming));
  const order = input.items.filter(item => item.kind !== 'hard_data' && item.id !== outgoing).map(item => item.id);
  order.splice(1, 0, incoming);
  const approved = review.prepare(revise({ operations: [{ type: 'replace', id: outgoing, with: incoming }], order }));
  assert.equal(approved.items[0].id, rate.id);
  assert.equal(approved.items[1].id, spare.id);
  assert(!approved.items.some(item => item.id === financing.id));
  assert.deepEqual(approved.writing.replacements, [{ deferred_id: financing.id, published_id: spare.id }]);
  assert.equal(approved.writing.shortfall, 0);
});


test('terminal reviewer can drop a low-value story with a reason and removes it from the revised overview', () => {
  const { written, review, input } = setup({ cited: filler[1].id });
  const dropped = ref(input, filler[1]), retained = ref(input, filler[2]);
  const approved = review.prepare(revise({
    operations: [{ type: 'drop', id: dropped }],
    issues: [{ id: dropped, field: 'drop', reason: '信息增量较低。' }],
    executive_summary: citations(retained)
  }));
  assert.equal(approved.items.length, written.items.length - 1);
  assert.deepEqual(approved.writing.review_drops, [{ id: filler[1].id, section: 'national', eligible_same_section_reserves: 1 }]);
  assert(!approved.items.some(item => item.id === filler[1].id));
  assert.deepEqual(approved.executive_summary.sentences[0].item_ids, [filler[2].id]);
});

test('drop diagnostics exclude promoted reserves and recheck eligibility against the surviving line-up', () => {
  const noLongerFits = setup({
    cited: filler[0].id,
    extra: [0, 1, 2].map(index => article('extra-' + index, 'extra-publisher-' + index, 'Housing research update ' + index, filler[0].description)),
    mayReplace: (_candidate, retained) => retained.some(item => item.id === filler[3].id)
  });
  const dropped = ref(noLongerFits.input, filler[1]);
  assert(noLongerFits.input.replacement_candidates.some(row => row.id === dropped));
  const drop = id => ({ type: 'drop', id });
  const reason = id => ({ id, field: 'drop', reason: '信息增量较低。' });
  const other = ref(noLongerFits.input, filler[3]);
  const final = noLongerFits.review.prepare(revise({ operations: [drop(dropped), drop(other)], issues: [reason(dropped), reason(other)] }));
  assert(final.writing.review_drops.every(row => row.eligible_same_section_reserves === 0));

  const { review, input } = setup({ cited: filler[0].id });
  const outgoing = ref(input, filler[1]), replaced = ref(input, filler[3]), promised = ref(input, spare);
  const withReserveUsed = review.prepare(revise({
    operations: [drop(outgoing), { type: 'replace', id: replaced, with: promised }],
    issues: [reason(outgoing)]
  }));
  assert(withReserveUsed.items.some(item => item.id === spare.id));
  assert.equal(withReserveUsed.writing.review_drops[0].eligible_same_section_reserves, 0);
});

test('terminal reviewer rejects attempts to alter protected items, cross-event merges, fake evidence, and dangling overview IDs', async t => {
  const { review, input } = setup({ protect: [filler[0].id], cited: sameTransaction.id, rateSpare: true });
  const lead = ref(input, rate), retained = ref(input, financing), removed = ref(input, sameTransaction);
  const important = ref(input, filler[0]), unrelated = ref(input, filler[1]);
  const calendar = input.items.find(item => item.kind === 'hard_data').id;
  const allStories = input.items.filter(item => item.kind !== 'hard_data').map(item => item.id);
  const safeEdit = { id: retained, title_zh: '美国仓储园区交易' };
  for (const [name, answer, error] of [
    ['invalid persistent reference', revise({ items: [{ ...safeEdit, id: financing.id }] }), /reference/],
    ['generated URL field', revise({ items: [{ ...safeEdit, link: 'https://forged.example.test' }] }), /field/],
    ['generated URL in text', revise({ items: [{ ...safeEdit, summary_zh: '详见 https://forged.example.test。' }] }), /link/],
    ['unsupported numeric amount', revise({ items: [{ ...safeEdit, summary_zh: '成交价为 9,900 万美元。' }] }), /number|evidence/],
    ['pretend calendar attachment is editable', revise({ items: [{ ...safeEdit, id: calendar }] }), /reference/],
    ['remove first quote', revise({ operations: [{ type: 'drop', id: lead }] }), /protected/],
    ['remove four/five-star article', revise({ operations: [{ type: 'drop', id: important }] }), /protected/],
    ['promote separate rate quote', revise({ operations: [{ type: 'replace', id: unrelated, with: input.reserves[0].id }] }), /replacement/i],
    ['reorder before the lead', revise({ order: [allStories[1], lead, ...allStories.slice(2)] }), /rate lead/],
    ['merge separate named event', revise({ operations: [{ type: 'merge', id: unrelated, into: retained }], items: [safeEdit] }), /same.event/i],
    ['summary with unknown ID', revise({ executive_summary: citations('9999') }), /summary.*surviving/i],
    ['summary still cites removed duplicate', revise({ operations: [{ type: 'drop', id: removed }], issues: [{ id: removed, field: 'drop', reason: '篇幅应留给重点议题。' }] }), /summary.*(?:invalid|unknown|reference|selected|surviving|missing)/i]
  ]) await t.test(name, () => assert.throws(() => review.prepare(answer), error));
});

test('terminal reviewer repairs only the failed card and keeps accepted edits immutable', async () => {
  const { review, input } = setup();
  const first = ref(input, financing), second = ref(input, filler[2]);
  const accepted = { id: first, title_zh: '菲尼克斯仓储园区易主' };
  const rejected = { id: second, summary_zh: 'US 住房市场规模为 321,987 套。' };
  const original = revise({ items: [accepted, rejected] });
  let repair;
  assert.throws(() => review.prepare(original), error => {
    repair = review.repair(original, error, data => review.prepare(data));
    return /number|evidence/i.test(error.message);
  });
  assert(repair);
  const correction = JSON.parse(repair.user);
  assert.equal(correction.correction.ref, second);
  assert(!JSON.stringify(correction).includes(accepted.title_zh));
  assert.throws(() => repair.validate({ items: [{ ...accepted, title_zh: '不能覆写此卡' }] }), /repair/);
  const fixed = repair.validate({ items: [{ id: second, summary_zh: '调查覆盖美国住房市场。' }] });
  assert.equal(fixed.items.find(item => item.id === financing.id).title_zh, accepted.title_zh);
  assert.equal(fixed.items.find(item => item.id === filler[2].id).summary_zh, '调查覆盖美国住房市场。');
});

test('terminal reviewer withdraws a read-only hard-data edit before correcting an overlong overview', () => {
  const { review, input } = setup();
  const hardCard = input.items.find(item => item.kind === 'hard_data');
  const story = ref(input, financing);
  assert.equal(hardCard.read_only, true);
  assert.equal(hardCard.hard_data[0].forecast, '196');
  assert.equal(hardCard.hard_data[0].previous, '191');
  assert.equal(input.hard_data.find(row => row.code === 'claims').forecast, '196');
  assert.match(review.system, /kind:hard_data.*items、operations、order.*item_ids/);
  assert.throws(() => review.prepare(revise({ operations: [{ type: 'drop', id: hardCard.id }] })), /protected/);
  const storyOrder = input.items.filter(item => item.kind !== 'hard_data').map(item => item.id);
  assert.throws(() => review.prepare(revise({ order: [...storyOrder.slice(0, -1), hardCard.id] })), /Final order/);
  assert.throws(() => review.prepare(revise({ executive_summary: citations(hardCard.id) })), /surviving story IDs/);

  const accepted = { id: story, title_zh: '菲尼克斯仓储园区易主' };
  const sentence = citations(story).sentences[0];
  let fullReview = revise({
    items: [accepted, { id: hardCard.id, summary_en: 'Edited official data.' }],
    executive_summary: { sentences: Array.from({ length: 6 }, () => sentence) }
  });
  const validate = data => {
    fullReview = data;
    return review.prepare(data);
  };
  let removeHardData;
  assert.throws(() => validate(fullReview), error => {
    assert.match(error.message, /kind:hard_data is read-only/);
    removeHardData = review.repair(fullReview, error, validate);
    return true;
  });
  assert.deepEqual(JSON.parse(removeHardData.user).correction, { field: 'items', ref: hardCard.id, action: 'remove_only' });
  assert.throws(() => removeHardData.validate({ items: [{ ...accepted, title_zh: '未经审查的新标题' }] }), /must remove/);
  assert.throws(() => removeHardData.validate({ items: [{ id: hardCard.id, title_zh: '修改硬数据' }] }), /must remove/);

  let fixOverview;
  assert.throws(() => removeHardData.validate({ items: [] }), error => {
    assert.match(error.message, /Expected 1 to 4 bilingual sentence pairs, received 6/);
    fixOverview = review.repair(fullReview, error, validate);
    return true;
  });
  assert.deepEqual(fullReview.items, [accepted]);
  assert.equal(JSON.parse(fixOverview.user).correction.field, 'executive_summary');
  assert.match(fixOverview.system, /合并相关内容或精简表述，保留关键事实的出处和限定条件/);
  assert.throws(() => fixOverview.validate({ executive_summary: { sentences: [] } }), /received 0/);
  const result = fixOverview.validate({ executive_summary: citations(story) });
  assert.deepEqual(result.review_response.items, [accepted]);
  assert.equal(result.items.find(item => item.id === financing.id).title_zh, accepted.title_zh);
  assert.deepEqual(result.executive_summary.sentences[0].item_ids, [financing.id]);
});

test('writer rejects an already represented event and counts each replacement against the source cap', () => {
  const { written } = setup({ cited: financing.id });
  const story = id => ({ ...written.items.find(item => item.id === id), tags: ['housing'] });
  const duplicateReserve = story(sameTransaction.id);
  const firstUnavailable = { ...story(filler[2].id), id: 'unwritten-first' };
  const secondUnavailable = { ...story(filler[3].id), id: 'unwritten-second' };
  const family = 'capped-reserves';
  const firstEligible = { ...story(filler[2].id), source_family: family };
  const secondFromSameFamily = { ...story(filler[3].id), source_family: family };
  const backup = { ...story(filler[1].id), id: 'different-family-backup' };
  const primary = [story(rate.id), story(financing.id), firstUnavailable, secondUnavailable];
  const reserves = [duplicateReserve, firstEligible, secondFromSameFamily, backup];
  const approved = assembleDailyEdition(primary, [...primary, ...reserves], [...primary.slice(0, 2), ...reserves], null,
    { sourceCap: 1, dailyEventPolicy: DAILY_EVENT_POLICY, windowUpper: window.upper });
  assert.deepEqual(approved.items.map(item => item.id), [rate.id, financing.id, firstEligible.id, backup.id]);
});

test('terminal reviewer accepts both live Colliers restatements and restores the same validated overview', () => {
  const { written } = setup();
  const evidence = 'U.S. retail sales rose 6.4% year over year in November despite a 1.5% decline in foot traffic.';
  const storeContext = 'Electronics sales jumped 9.3% despite a 4.5% decline in store visits, supported by replacement demand and new gaming releases.';
  const retail = article('colliers-retail', 'Colliers Research', 'U.S. Retail Monthly Foot Traffic & Sales Analysis | November 2026',
    evidence + ' ' + storeContext, { late_discovery: true, is_research: true, link: 'https://colliers.com/en/research/us-retail-november-2026' });
  const prepared = filterDailyReportCandidates([retail], []).items;
  const option = prepared[0].daily_report_facts.choices.find(row => row.text === evidence);
  const claim_zh = 'Colliers Research 报告显示，2026 年 11 月美国零售额同比增长 6.4%，同期门店客流量下降 1.5%。';
  const [{ daily_fact }] = applyDailyReportFacts(prepared, [{ id: retail.id, keep: true, importance: 4,
    new_fact_evidence_id: option.id, new_fact_zh: claim_zh }], []).decisions;
  const newContext = { ...context, dailyFactPolicy: DAILY_FACT_POLICY };
  const story = { ...retail, daily_fact, importance: 4, section: 'cre' };
  const equivalent = '据 Colliers Research，2026 年 11 月美国零售额同比增长 6.4%，同期门店客流量下降 1.5%。';
  const text_en = 'Colliers Research reports that U.S. retail sales rose 6.4% year over year in November 2026, while store foot traffic fell 1.5%.';
  const card = prepareWritingCard({ id: retail.id, title_zh: '美国零售市场动态', summary_zh: claim_zh, impact: 'neutral' }, story, newContext);
  const review = buildDailyEditionReview({ ...written, items: [...written.items, card] }, { context: newContext });
  const item = JSON.parse(review.user).items.find(row => row.title === retail.title);
  assert.equal(item.new_fact.claim_zh, claim_zh);
  assert.equal(item.new_fact.claim_en, daily_fact.claim_en);
  assert.match(review.system, /照抄对应卡片的 new_fact\.claim_zh 和 new_fact\.claim_en/);
  const answer = (text, english) => revise({ executive_summary: { sentences: [{ text, text_en: english, item_ids: [item.id] }] } });
  for (const text of [equivalent, claim_zh]) {
    const result = review.prepare(answer(text, text_en));
    assert.equal(result.executive_summary.sentences[0].text_en, text_en);
    assert.deepEqual(review.restore(JSON.parse(JSON.stringify(result))).executive_summary, result.executive_summary);
  }
  const equivalentCard = review.prepare(revise({ items: [{ id: item.id, summary_zh: equivalent }] }));
  assert.equal(equivalentCard.items.find(row => row.id === retail.id).summary_zh, equivalent);

  for (const english of [
    text_en.replace('store foot traffic', 'clothing store foot traffic'),
    text_en.replace('Colliers Research', 'Other Research'),
    text_en.replace('fell 1.5%', 'rose 1.5%'),
    text_en.replace('year over year', 'month over month'),
    text_en.replace('rose 6.4%', 'will rise 6.4%'),
    text_en.replace('6.4%', '6.6%'),
    text_en.replace('1.5%.', '1.5%, proving demand was weak.')
  ]) assert.throws(() => review.prepare(answer(equivalent, english)), /Edition summary failed validation/);

  const bad = answer(equivalent, text_en.replace('foot traffic', 'clothing foot traffic'));
  let repair;
  assert.throws(() => review.prepare(bad), error => {
    repair = review.repair(bad, error, review.prepare);
    assert.equal(JSON.parse(repair.user).items.find(row => row.id === item.id).new_fact.claim_en, daily_fact.claim_en);
    assert.match(repair.system, /照抄对应卡片的 new_fact\.claim_zh 和 new_fact\.claim_en/);
    return true;
  });
  assert.equal(repair.validate({ executive_summary: answer(equivalent, text_en).executive_summary }).status, 'revise');
});
