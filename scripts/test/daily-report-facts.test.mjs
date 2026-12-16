import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ARCHIVED_RATE_SUMMARY_LEAD, DAILY_FACT_POLICY, applyDailyReportFacts, assertDailyFactPolicy,
  assertFreshSummaryLead, filterDailyReportCandidates, reportFacts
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
