import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ARCHIVED_RATE_SUMMARY_LEAD, DAILY_FACT_POLICY, applyDailyReportFacts, assertDailyFactPolicy,
  assertFreshSummaryLead, dailyReportCandidatePrompt, dailyReportDecisionProblems, filterDailyReportCandidates, reportFacts
} from '../lib/daily-report-facts.mjs';
import { prepareWritingCard, validateWritingMetadata } from '../lib/editorial.mjs';

const date = Date.parse('2026-12-14T14:00:00Z');
const article = (id, title, description, fields = {}) => ({ id, title, description, published_at: date, section: 'national', ...fields });
const oldSales = 'NAR reported that existing-home sales in November declined 6.2% month over month and 14.7% year over year.';
const oldSalesZh = 'NAR 称，11 月成屋销售环比降 6.2%、同比降 14.7%。';
const oldNAR = article('nar', 'November existing-home sales decline', oldSales, { summary_zh: oldSalesZh });
const history = [{ report_facts: reportFacts(oldNAR) }];
const revision = 'It was the second straight month to record an annual decline in the median sale price after October’s data was revised downwards.';
const revisionZh = 'NAR 下修 10 月成屋成交中位价，11 月为连续两个月同比下跌。';
const revised = article('trd', 'Existing-home sales hit their lowest level in 16 years',
  oldSales + ' The median existing-home price was $409,400. ' + revision, { late_discovery: true });
const options = { fixedEvidence: true, requireEnglish: true, dailyFactPolicy: DAILY_FACT_POLICY };

function choose(item, evidence, claim, recent = history) {
  const { items } = filterDailyReportCandidates([item], recent);
  assert.equal(items.length, 1);
  const option = items[0].daily_report_facts.choices.find(row => row.text === evidence);
  assert(option, 'expected an available reference to the original fact');
  const { decisions: [decision] } = applyDailyReportFacts(items,
    [{ id: item.id, keep: true, importance: 4, new_fact_evidence_id: option.id, new_fact_zh: claim }], recent);
  assert.equal(decision.keep, true);
  return { ...item, daily_fact: decision.daily_fact };
}

test('cross-source existing-home sales deduplicate on metric, scope and release period', () => {
  assert.deepEqual(history[0].report_facts.map(fact => [fact.period, fact.basis, fact.value]),
    [['2026-11', 'mom', '6.2'], ['2026-11', 'yoy', '14.7']]);
  const duplicate = article('wire', 'Existing-home sales decline', oldSales);
  const annual = article('annual', 'Existing-home sales decline', 'NAR said November existing-home sales were 14.7 percent lower than a year ago.');
  const later = article('next', 'Existing-home sales decline in December', oldSales.replaceAll('November', 'December'));
  const state = article('texas', 'Texas Existing Home Sales Decline', 'NAR reports that existing-home sales fell 14.7% year over year in November.');
  const independent = article('air', 'Short-Term Rental Forecast: Demand To Grow', oldSales + ' AirDNA expects rental demand to increase.');
  const { items, excluded } = filterDailyReportCandidates([duplicate, annual, later, state, independent], history);
  assert.deepEqual(excluded, ['wire', 'annual'].map(id => ({ id, reason: 'covered_report_facts' })));
  assert.deepEqual(items.map(item => item.id), ['next', 'texas', 'air']);
  assert.equal(items.at(-1).daily_report_facts.required, false);
});

test('a chosen revision must survive in the written card; original value alone fails', () => {
  const item = choose(revised, revision, revisionZh);
  assert.equal(item.daily_fact.fact.revised_period, '2026-10');
  assert.equal(item.daily_fact.fact.period, '2026-11');
  const card = { id: item.id, impact: 'neutral', title_zh: '成屋成交中位价', summary_zh: '成屋成交中位价为 409,400 美元。' };
  assert.throws(() => prepareWritingCard(card, item, options), /evidenced new fact/);
  assert.doesNotThrow(() => prepareWritingCard({ ...card, summary_zh: 'NAR 对 10 月成屋成交中位价作下修，11 月中位价连续第 2 个月同比下跌。' }, item, options));
  for (const summary_zh of [revisionZh.replace('下修', '上修'), revisionZh.replace('同比下跌', '同比上涨'), revisionZh.replace('同比下跌', '环比下跌')]) {
    assert.throws(() => prepareWritingCard({ ...card, summary_zh }, item, options), /evidenced new fact/);
  }
});

test('an explicit updated release can add a revised number for the same metric', () => {
  const item = article('update', 'Existing-home sales revision', 'NAR revised the November estimate lower. Existing-home sales fell 15.1% year over year in November.');
  const [candidate] = filterDailyReportCandidates([item], history).items;
  const option = candidate.daily_report_facts.choices.find(row => row.atoms.some(fact => fact.value === '15.1'));
  assert(option);
  assert(option.atoms.some(fact => fact.revised));
  const decision = { keep: true, importance: 4, id: item.id, new_fact_evidence_id: option.id, new_fact_zh: 'NAR 下修 11 月成屋销售数据，同比降 15.1%。' };
  const [applied] = applyDailyReportFacts([candidate], [decision], history).decisions;
  assert(applied.keep);
  assert.throws(() => prepareWritingCard({ id: item.id, impact: 'neutral', title_zh: '成屋销售', summary_zh: '11 月成屋销量同比降 15.1%。' },
    { ...item, daily_fact: applied.daily_fact }, options), /evidenced new fact/);
});

test('an independent inventory measure may follow or lead with the genuine new data in both languages', () => {
  const inventory = 'Realtor.com said November active listings rose 8.2% year over year and new listings fell 8.0% year over year.';
  const item = choose(article('cr', 'A snapshot of the existing-home market', oldSales + ' ' + inventory, { late_discovery: true }),
    inventory, 'Realtor.com 统计，11 月在售房源同比增长 8.2%。');
  const fresh = { item_ids: [item.id], text: 'Realtor.com 统计，11 月在售房源同比增长 8.2%。', text_en: 'Realtor.com said November active listings rose 8.2% year over year.' };
  const compare = { ...fresh, text: fresh.text + oldSalesZh, text_en: fresh.text_en + ' ' + oldSales };
  assert.doesNotThrow(() => validateWritingMetadata({ executive_summary: { sentences: [compare] } }, [item], 'daily', options));
  assert.throws(() => validateWritingMetadata({ executive_summary: { sentences: [{ ...fresh, text_en: oldSales + ' ' + fresh.text_en }] } }, [item], 'daily', options), /recently reported fact.*text_en/);
  assert.throws(() => validateWritingMetadata({ executive_summary: { sentences: [{ ...fresh, text_en: 'The NAR report showed a 14.7% annual drop in November existing-home sales.' }] } }, [item], 'daily', options), /recently reported fact.*text_en/);
  assert.throws(() => validateWritingMetadata({ executive_summary: { sentences: [{ ...fresh, text: oldSalesZh + fresh.text }] } }, [item], 'daily', options), /recently reported fact.*text/);
  assert.throws(() => prepareWritingCard({ id: item.id, impact: 'neutral', title_zh: '在售房源变化', summary_zh: 'Realtor.com 统计，11 月在售房源同比下降 8.0%。' }, item, options), /evidenced new fact/);
});

test('the same fact cannot be bound twice in one issue', () => {
  const evidence = 'RealPage said concessions were offered on 15.3% of stabilized apartments in November.';
  const claim = 'RealPage 称，11 月成熟运营公寓的租赁优惠覆盖率为 15.3%。';
  const first = choose(article('realpage', 'U.S. apartment concession use rebounds in November', evidence,
    { source_name: 'RealPage', late_discovery: true }), evidence, claim, []);
  const second = choose(article('wire', 'Apartment concessions rise in November', evidence,
    { source_name: 'Wire', late_discovery: true }), evidence, claim, []);
  const issue = { items: [first, second].map(item => ({ ...item, title_zh: '公寓优惠覆盖率', summary_zh: claim })), executive_summary: null };
  assert.throws(() => assertDailyFactPolicy(issue), /already covered/);
  assert.doesNotThrow(() => assertDailyFactPolicy({ ...issue, items: [issue.items[0]] }));
});

test('JOLTS construction vacancies and BLS nonfarm employment remain distinct releases', () => {
  const earlier = article('jolts', 'Construction Job Openings Higher Than a Year Ago',
    'According to the BLS JOLTS report, October construction job openings totaled 259,000.',
    { summary_zh: 'BLS JOLTS 显示，10 月建筑业职位空缺 259,000 个。' });
  const current = article('jobs', 'October employment report', 'The BLS reported nonfarm payrolls fell by 259,000 in October.');
  const atoms = reportFacts(earlier);
  assert(atoms.some(fact => fact.series === 'bls-jolts' && fact.metric === 'openings'));
  const { items: [candidate] } = filterDailyReportCandidates([current], [{ report_facts: atoms }]);
  assert(!candidate.daily_report_facts.required);
  assert.deepEqual(candidate.daily_report_facts.covered, []);
});

test('a pending-sales index and apartment starts retain their different metrics and scopes', () => {
  const pending = article('pending', 'NAR Pending Home Sales Index improves', 'NAR said the Pending Home Sales Index rose 4.7% month over month in October.',
    { summary_zh: 'NAR 成屋签约销售指数 10 月环比上涨 4.7%。' });
  const apartments = article('apartments', 'Apartment starts decline in October', 'Census reported apartment starts were 433,000 units in October.',
    { summary_zh: '10 月多户公寓开工量为 433,000 套。' });
  assert(reportFacts(pending).some(fact => fact.series === 'nar-pending-sales' && fact.metric === 'pending-sales'));
  assert(!reportFacts(pending).some(fact => fact.series === 'nar-existing-sales'));
  assert(reportFacts(apartments).some(fact => fact.metric === 'starts' && fact.scope === 'multifamily'));
});

test('a slower annual growth rate is still the current month’s positive annual rate', () => {
  const prior = article('wages', 'U.S. Labor Market Softens in November',
    'BLS reported that average hourly earnings rose 3.0% year-over-year in November, down from an upwardly revised 3.2% in October.',
    { summary_zh: '美国平均时薪同比涨幅由 10 月的 3.2% 放缓至 3.0%。' });
  const facts = reportFacts(prior);
  assert(facts.some(fact => fact.metric === 'earnings' && fact.value === '3' && fact.period === '2026-11' && fact.direction === 'up'));
  assert(!facts.some(fact => fact.value === '3.2' && fact.period === '2026-11'));
});

test('a below-threshold report cannot consume facts from an eligible same-issue article', () => {
  const strong = article('eligible', 'Existing-home sales decline', oldSales);
  const weak = article('weak', 'Existing-home sales decline', oldSales, { is_research: true });
  const { items } = filterDailyReportCandidates([weak, strong], []);
  const decisions = items.map(item => ({ id: item.id, keep: true, importance: item.id === weak.id ? 2 : 4 }));
  const selected = applyDailyReportFacts(items, decisions, []);
  assert.deepEqual(selected.exclusions, []);
  assert(selected.decisions.find(decision => decision.id === strong.id).keep);
});

test('an archived benchmark can stay on the page without leading a current headline', () => {
  const archive = article('pmms', '30-year mortgage rate was 7.23%', 'Freddie Mac reported the 30-year fixed mortgage rate averaged 7.23%.', { rate_fallback_origin: 'archive' });
  const rate = { item_ids: [archive.id], text: '房地美 30 年期房贷利率为 7.23%。', text_en: 'Freddie Mac reported a 30-year fixed mortgage rate of 7.23%.' };
  assert.throws(() => assertFreshSummaryLead({ sentences: [rate] }, [archive, revised]), /archived mortgage rate/);
  assert.doesNotThrow(() => assertFreshSummaryLead({ sentences: [{ ...ARCHIVED_RATE_SUMMARY_LEAD, item_ids: [archive.id] }] }, [archive]));
  const fresh = { item_ids: [archive.id, revised.id], text: revisionZh + rate.text, text_en: revision + ' ' + rate.text_en };
  assert.doesNotThrow(() => assertFreshSummaryLead({ sentences: [fresh] }, [archive, revised]));
});

test('new-loan and maturing-debt rates retain their own values within one comparison', () => {
  const evidence = 'New loans average about 5.7%, well above the roughly 4% on debt now coming due, and the gap has stalled deal flow as buyers and sellers wait.';
  const articleWithRates = article('loans', 'Apartment investors face a thin yield cushion in 2027', evidence,
    { source_name: 'RealPage', late_discovery: true });
  const { items: [candidate] } = filterDailyReportCandidates([articleWithRates], []);
  const reference = candidate.daily_report_facts.choices.find(row => row.text === evidence);
  const decision = new_fact_zh => applyDailyReportFacts([candidate], [{ id: candidate.id, keep: true, importance: 4,
    new_fact_evidence_id: reference.id, new_fact_zh }], []).decisions[0];
  for (const claim of ['新贷款利率平均约 5.7%。', '即将到期的多户住宅债务利率平均约 4%。', '新发放的贷款利率为 5.7%，到期债务约为 4%。']) {
    const selected = decision(claim);
    assert(selected.keep);
    assert.doesNotThrow(() => assertDailyFactPolicy({ items: [{ ...candidate, daily_fact: selected.daily_fact, summary_zh: claim }] }));
  }
  for (const claim of ['新贷款利率平均约 4%。', '即将到期的多户住宅债务利率平均约 5.7%。', '新发贷款利率为 4%，到期债务约为 5.7%。', '新贷款利率平均约 5.7 个百分点。']) {
    assert(!decision(claim).keep);
  }
});

test('multifamily permitting measured across metros can anchor a supplementary story', () => {
  const evidence = 'Multifamily permitting across the RealPage 150 tracked metros reached 418,906 units for the year-ending October 2026, up 5.8% year over year.';
  const claim = 'RealPage 的 150 个都市圈多户住宅许可达 418,906 套，同比增 5.8%。';
  const item = choose(article('permits', 'The metros leading permitting growth', evidence, { source_name: 'RealPage', late_discovery: true }),
    evidence, claim, []);
  assert.doesNotThrow(() => assertDailyFactPolicy({ items: [{ ...item, summary_zh: claim }] }));
});

test('retail sales and store visits bind separately to their period, comparison basis and direction', () => {
  const evidence = 'U.S. retail sales rose 6.4% year over year in November despite a 1.5% decline in foot traffic.';
  const item = article('retail', 'U.S. Retail Monthly Foot Traffic & Sales Analysis | November 2026',
    'The report highlighted recent market changes. ' + evidence + ' Survey participants made 64% of purchases during a promotion.',
    { source_name: 'Colliers Research', link: 'https://colliers.com/research/november', late_discovery: true, is_research: true });
  const claim = '高力国际报告显示，2026 年 11 月美国零售销售额同比增长 6.4%，但零售客流量下降 1.5%。';
  const selected = choose(item, evidence, claim, []);
  assert.doesNotThrow(() => assertDailyFactPolicy({ items: [{ ...selected, summary_zh: claim }] }));
  const [candidate] = filterDailyReportCandidates([item], []).items;
  const example = dailyReportCandidatePrompt(candidate).new_fact_options.find(option => option.text === evidence);
  assert.deepEqual(dailyReportDecisionProblems(candidate, { id: item.id, keep: true, importance: 4,
    new_fact_evidence_id: example.id, new_fact_zh: example.claim_zh_example }), []);
  const bilingual = { item_ids: [item.id], text: claim, text_en: selected.daily_fact.claim_en };
  assert.doesNotThrow(() => validateWritingMetadata({ executive_summary: { sentences: [bilingual] } }, [selected], 'daily', options));
  assert.throws(() => assertFreshSummaryLead({ sentences: [{ ...bilingual, text_en: bilingual.text_en.replace('foot traffic', 'store foot traffic') }] },
    [selected]), /evidenced new fact in both languages/);
  assert.throws(() => assertDailyFactPolicy({ items: [{ ...selected, summary_zh: claim.replace('6.4%', '64%') }] }), /evidenced new fact/);
  assert.throws(() => validateWritingMetadata({ executive_summary: { sentences: [{ ...bilingual,
    text_en: bilingual.text_en.replace('6.4%', '64%') }] } }, [selected], 'daily', options), /evidenced new fact in both languages/);
  assert.throws(() => assertFreshSummaryLead({ sentences: [{ ...bilingual, text: claim.replace('，但零售客流量下降 1.5%', '') }] },
    [selected]), /evidenced new fact in both languages/);
  const changes = [
    claim.replace('6.4%', '1.5%').replace('下降 1.5%', '下降 6.4%'),
    claim.replace('增长 6.4%', '下降 6.4%'),
    claim.replace('同比增长', '环比增长'),
    claim.replace('客流量下降', '客流量同比下降'),
    claim.replace('11 月', '12 月'),
    claim.replace('1.5%', '1.5 个百分点'),
    claim.replace('但零售客流量', '但零售租金'),
    claim.replace('客流量下降', '客流量可能下降'),
    claim.replace('美国', '英国'),
    claim.replace('高力国际', '世邦魏理仕'),
    claim.replace('零售客流量', '服装店客流量'),
    claim.replace('2026 年 11 月', ''),
    claim.replace('1.5%。', '1.5%，实体零售因而萎缩。')
  ];
  for (const new_fact_zh of changes) {
    const decision = { id: item.id, keep: true, importance: 4, new_fact_evidence_id: selected.daily_fact.evidence_id, new_fact_zh };
    assert.equal(applyDailyReportFacts([candidate], [decision], []).decisions[0].keep, false, new_fact_zh);
  }
});

test('a research population outlook must retain the publisher, age, forecast horizon and future direction', () => {
  const evidence = 'After 2032, the number of people reaching 25 starts a long decline.';
  const item = article('cohort', 'Why 2032 matters for apartments', 'The largest cohort was born in 2007. ' + evidence,
    { source_name: 'Example Analytics', link: 'https://example.com/analytics/cohorts', late_discovery: true, is_research: true });
  const claim = 'Example Analytics 的人口分析显示，2032 年后每年年满 25 岁的人数将进入长期下降阶段。';
  const selected = choose(item, evidence, claim, []);
  assert.doesNotThrow(() => assertDailyFactPolicy({ items: [{ ...selected, summary_zh: claim }] }));
  const [candidate] = filterDailyReportCandidates([item], []).items;
  const example = dailyReportCandidatePrompt(candidate).new_fact_options.find(option => option.text === evidence);
  assert.deepEqual(dailyReportDecisionProblems(candidate, { id: item.id, keep: true, importance: 4,
    new_fact_evidence_id: example.id, new_fact_zh: example.claim_zh_example }), []);
  const bilingual = { item_ids: [item.id], text: claim, text_en: selected.daily_fact.claim_en };
  assert.doesNotThrow(() => validateWritingMetadata({ executive_summary: { sentences: [bilingual] } }, [selected], 'daily', options));
  const changes = [
    claim.replace('Example Analytics', 'Other Analytics'),
    claim.replace('Example Analytics 的人口分析显示', 'Example Analytics 报道，Other Analytics 预计'),
    claim.replace('将进入', '已进入'),
    claim.replace('年后', '年起'),
    claim.replace('2032', '2033'),
    claim.replace('25', '26'),
    claim.replace('下降', '上升'),
    claim.replace('人数将', '人口和公寓需求将'),
    claim.replace('长期下降阶段', '长期下降 7% 的阶段'),
    claim.replace('长期下降阶段', '长期下降 25% 的阶段')
  ];
  for (const new_fact_zh of changes) {
    const decision = { id: item.id, keep: true, importance: 4, new_fact_evidence_id: selected.daily_fact.evidence_id, new_fact_zh };
    assert.equal(applyDailyReportFacts([candidate], [decision], []).decisions[0].keep, false, new_fact_zh);
  }
  assert.throws(() => assertDailyFactPolicy({ items: [{ ...selected, summary_zh: changes[1] }] }), /evidenced new fact/);
  const appended = claim.replace('。', '，公寓需求也必然下降。');
  assert.throws(() => assertDailyFactPolicy({ items: [{ ...selected, summary_zh: appended }] }), /evidenced new fact/);
  assert.throws(() => prepareWritingCard({ id: item.id, impact: 'neutral', title_zh: '2032 年后全美公寓需求将长期下滑',
    summary_zh: claim }, selected, options), /evidenced new fact/);
  assert.throws(() => validateWritingMetadata({ executive_summary: { sentences: [{ ...bilingual,
    text_en: 'U.S. apartment demand has already started shrinking.' }] } }, [selected], 'daily', options), /evidenced new fact in both languages/);
  const independent = { item_ids: ['other'], text: '公寓需求下降。', text_en: 'Apartment demand fell.' };
  assert.doesNotThrow(() => assertFreshSummaryLead({ sentences: [independent] }, [selected, { id: 'other' }]));
  const unrelatedYear = { item_ids: [item.id, 'other'], text: '一项预算提案延续到 2032 年。', text_en: 'A budget proposal runs through 2032.' };
  assert.doesNotThrow(() => assertFreshSummaryLead({ sentences: [unrelatedYear] }, [selected, { id: 'other' }]));
  const restored = JSON.parse(JSON.stringify({ items: [{ ...selected, summary_zh: claim }], executive_summary: { sentences: [bilingual] } }));
  assert.doesNotThrow(() => assertDailyFactPolicy(restored));
});

test('generic changes, numeric background and unsupported predictions expose no unverifiable options', () => {
  const description = 'Recently the metric declined 5%. Rental housing is an important option. If demand were to soften, rent could fall 6%.';
  const late = article('no-eligible-fact', 'Understanding the rental market', description, { late_discovery: true });
  const current = { ...late, id: 'current', late_discovery: false };
  const { items, excluded } = filterDailyReportCandidates([late, current], []);
  assert.deepEqual(items.map(row => row.id), [late.id, current.id]);
  assert.deepEqual(excluded, []);
  assert.deepEqual(items[0].daily_report_facts.choices, []);
  const decision = { id: late.id, keep: true, importance: 4 };
  assert.deepEqual(dailyReportDecisionProblems(items[0], decision), []);
  const result = applyDailyReportFacts(items, [decision], []);
  assert.equal(result.decisions[0].keep, false);
  assert.deepEqual(result.exclusions, [{ id: late.id, reason: 'backfill_without_evidenced_new_fact' }]);
});

test('a leading research report heading supplies the period only without conflicting sentence evidence', () => {
  const evidence = 'Individual-property sales rose 28%, showing that activity is growing beyond large portfolio deals.';
  const item = article('industrial', 'The Investment Landscape',
    'Dec 15, 2026 U.S. Industrial Capital Markets Report | Q3 2026 National and Regional Perspectives on U.S. Industrial Investment. ' + evidence,
    { late_discovery: true, is_research: true });
  const claim = '2026 年第三季度美国工业地产报告显示，单项物业销售增长 28%。';
  assert(choose(item, evidence, claim, []).daily_fact);
  const conflicting = { ...item, description: item.description.replace('rose 28%', 'rose 28% in Q2 2026') };
  const [candidate] = filterDailyReportCandidates([conflicting], []).items;
  const choice = candidate.daily_report_facts.choices.find(row => row.text.includes('Individual-property'));
  const decision = { id: item.id, keep: true, importance: 4, new_fact_evidence_id: choice.id, new_fact_zh: claim };
  assert.equal(applyDailyReportFacts([candidate], [decision], []).decisions[0].keep, false);
});

test('same-publisher republished retail readings and cohort outlooks deduplicate independent of URLs', () => {
  const source_name = 'Example Analytics';
  for (const [title, description, claim] of [
    ['U.S. Retail Monthly Analysis | November 2026',
      'U.S. retail sales rose 6.4% year over year in November despite a 1.5% decline in foot traffic.',
      'Example Analytics 报告显示，2026 年 11 月美国零售额同比增长 6.4%，同期门店客流量下降 1.5%。'],
    ['Why 2032 matters for apartments',
      'After 2032, the number of people reaching 25 starts a long decline.',
      'Example Analytics 的人口分析显示，2032 年后每年年满 25 岁的人数将进入长期下降阶段。']
  ]) {
    const original = article('original', title, description, { source_name, source_family: 'example', link: 'https://example.com/research/original', late_discovery: true, is_research: true });
    const updated = { ...original, id: 'different-id', link: 'https://example.com/republication' };
    const first = { ...choose(original, description, claim, []), summary_zh: claim };
    const second = { ...choose(updated, description, claim, []), summary_zh: claim };
    const reported = reportFacts(first);
    assert(reported.length > 0);
    assert.throws(() => assertDailyFactPolicy({ items: [first, second] }), /already covered/);
    assert.throws(() => assertDailyFactPolicy({ items: [second] }, [{ report_facts: reported }]), /already covered/);
    const { items, excluded } = filterDailyReportCandidates([updated], [{ report_facts: reported }]);
    assert.deepEqual(items, []);
    assert.deepEqual(excluded, [{ id: 'different-id', reason: 'covered_report_facts' }]);
    const prepared = filterDailyReportCandidates([original, updated], []).items;
    const decisions = prepared.map(row => ({ id: row.id, keep: true, importance: 4, new_fact_evidence_id: prepared[0].daily_report_facts.choices[0].id, new_fact_zh: claim }));
    const result = applyDailyReportFacts(prepared, decisions, []);
    assert.deepEqual(result.decisions.map(row => row.keep), [true, false]);
    assert.deepEqual(result.exclusions, [{ id: 'different-id', reason: 'covered_report_facts' }]);
  }
});

test('a different publisher cannot claim another institution’s explicitly attributed retail findings', () => {
  const evidence = 'Colliers Research said U.S. retail sales rose 6.4% year over year in November despite a 1.5% decline in foot traffic.';
  const item = article('original', 'U.S. Retail Monthly Foot Traffic & Sales Analysis | November 2026', evidence,
    { source_name: 'Colliers Research', source_family: 'colliers', link: 'https://colliers.com/research/report', is_research: true, late_discovery: true });
  const claim = 'Colliers Research 报告显示，2026 年 11 月美国零售销售额同比增长 6.4%，但零售客流量下降 1.5%。';
  const original = { ...choose(item, evidence, claim, []), summary_zh: claim };
  const history = [{ report_facts: reportFacts(original) }];
  const republication = { ...item, id: 'wire', source_name: 'Example News', source_family: 'example', link: 'https://example.com/retail/news' };
  assert.deepEqual(filterDailyReportCandidates([republication], history).excluded, [{ id: 'wire', reason: 'covered_report_facts' }]);
  for (const new_fact_zh of [claim, claim.replace('Colliers Research', 'Example News')]) {
    const decision = { id: republication.id, keep: true, importance: 4, new_fact_evidence_id: 'body-1', new_fact_zh };
    assert.equal(applyDailyReportFacts([republication], [decision], history).decisions[0].keep, false);
  }
  const currentWire = { ...republication, late_discovery: false };
  assert.deepEqual(filterDailyReportCandidates([currentWire], history).excluded,
    [{ id: 'wire', reason: 'covered_report_facts' }]);
  const currentDecision = { id: currentWire.id, keep: true, importance: 4 };
  assert.equal(applyDailyReportFacts([currentWire], [currentDecision], history).decisions[0].keep, false);
  assert.throws(() => assertDailyFactPolicy({ items: [currentWire] }, history), /lacks evidenced new fact/);
  const independent = { ...currentWire, id: 'independent', source_name: 'Example News',
    description: evidence.replace('Colliers Research', 'Example News') };
  assert.deepEqual(filterDailyReportCandidates([independent], history).excluded, []);
  assert.doesNotThrow(() => assertDailyFactPolicy({ items: [independent] }, history));
});

test('RealPage recovered editor responses recognize calendar quarter and absorbed-unit equivalents without weakening fact checks', () => {
  // Reduced source/response excerpts from failed editor run 51443869098.
  const choices = [
    { id: 'body-6', text: 'Demand Rebounds in 1st Quarter as Supply Volumes Slow The nation absorbed nearly 93,300 units in the first three months of 2026, marking one of the strongest 1st quarters in the past decade.' },
    { id: 'fact-15', text: 'Apartment Market Gains Momentum as Occupancy and Demand Improve In the peak leasing months, the nation absorbed more than 187,000 units in 2026’s 2nd quarter, notably above average, even in a high-performance time of year.' }
  ].map(row => ({ ...row, atoms: [], claim: { type: 'reported_fact' } }));
  const item = article('19', "2026's Top Apartment Market Stories", '', { published_at: Date.parse('2026-12-22T14:00:00Z'),
    daily_report_facts: { required: true, covered: [], choices } });
  const statements = [
    ['body-6', '据 RealPage Analytics，2026 年第一季度美国公寓净吸纳量接近 93,300 套，为近十年来表现最强的第一季度之一。'],
    ['fact-15', 'RealPage Analytics 数据显示，2026 年第二季度全美公寓净吸纳量超过 187,000 套，明显高于第二季度的通常水平。'],
    ['body-6', 'RealPage Analytics数据显示，2026年第一季度全美公寓吸纳量接近93,300套，为过去十年第一季度吸纳量最高的几个季度之一。'],
    ['body-6', '2026 年前三个月全美公寓净吸纳量接近 93,300 套。']
  ];
  const check = ([new_fact_evidence_id, new_fact_zh]) => dailyReportDecisionProblems(item, { id: item.id, keep: true, importance: 4, new_fact_evidence_id, new_fact_zh });
  for (const claim of statements) assert.deepEqual(check(claim), [], claim[1]);
  for (const claim of [
    ['body-6', '2026 年第二季度全美公寓吸纳量接近 93,300 套。'],
    ['fact-15', '2025 年第二季度全美公寓净吸纳量超过 187,000 套。'],
    ['fact-15', '2026 年第二季度全美公寓净吸纳量超过 187,100 套。'],
    ['body-6', '2026 年前三个月全美公寓吸纳量接近 93,400 套。'],
    ['fact-15', '2026 年前三个月全美公寓净吸纳量超过 187,000 套。']
  ]) assert.equal(check(claim).length, 1, claim[1]);
});
