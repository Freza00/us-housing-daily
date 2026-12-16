import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyDailyReportFacts, assertFreshSummaryLead, assertRenderedDailyFact, filterDailyReportCandidates, reportFacts
} from '../lib/daily-report-facts.mjs';

const article = (id, source_name, published, title, description, fields = {}) => ({
  id, source_name, published_at: Date.parse(published), title, description, ...fields
});

const payrolls = 'The BLS said nonfarm payrolls fell by 6,000 jobs in November.';
const payrollsZh = '美国 11 月非农就业减少 6,000 个岗位。';
const unemployment = 'The unemployment rate fell to 4%.';
const unemploymentZh = '11 月失业率降至 4%。';
const earnings = 'Average hourly earnings rose 0.2% month over month.';
const earningsZh = '11 月平均时薪环比上涨 0.2%。';
const housing = 'The Census Bureau said October housing starts climbed to 480,000 units.';

const nahb = article('nahb-employment', 'NAHB', '2026-12-04T19:00:00Z', 'Labor market weakens in November',
  `The BLS put the November decline in nonfarm payrolls at 6,000. ${unemployment} Average hourly earnings rose 3.0% year over year.`, {
    summary_zh: '美国 11 月非农就业减少 6,000 人，平均时薪同比上涨 3.0%。'
  });
const redfin = article('redfin-employment', 'Redfin', '2026-12-07T19:00:00Z', 'Mortgage borrowers watch the November jobs data',
  'The jobs report showed nonfarm payrolls falling by 6,000 in November.', { summary_zh: payrollsZh });
const realPage = article('realpage-employment', 'RealPage', '2026-12-07T20:00:00Z', 'RealPage Economy Express: November labor update',
  `${payrolls} ${unemployment} ${earnings} ${housing}`, { late_discovery: true, is_research: true });

function selectFact(item, history, evidence, claim) {
  const option = item.daily_report_facts.choices.find(choice => choice.text === evidence);
  assert(option, 'the original evidence sentence must be available');
  const decision = { id: item.id, keep: true, importance: 4, new_fact_evidence_id: option.id, new_fact_zh: claim };
  return applyDailyReportFacts([item], [decision], history).decisions[0];
}

test('December 9 cross-source recap may use a previously unpublished November labor metric', () => {
  const history = [nahb, redfin].map(item => ({ report_facts: reportFacts(item) }));
  for (const issue of history) {
    assert(issue.report_facts.some(fact => fact.metric === 'employment' && Number(fact.value) === 6000));
  }
  const { items: [candidate] } = filterDailyReportCandidates([realPage], history);
  assert(candidate.daily_report_facts.covered.some(fact => fact.metric === 'employment'));
  assert(!candidate.daily_report_facts.choices.some(choice => choice.text === payrolls));
  for (const [evidence, claim, metric] of [[unemployment, unemploymentZh, 'unemployment'], [earnings, earningsZh, 'earnings']]) {
    const choice = selectFact(candidate, history, evidence, claim);
    assert(choice.keep);
    assert.equal(choice.daily_fact.fact.metric, metric);
    const item = { ...candidate, daily_fact: choice.daily_fact };
    assert.doesNotThrow(() => assertRenderedDailyFact(item, { title_zh: '美国 11 月劳动力数据', summary_zh: `${claim}${payrollsZh}` }));
    assert.throws(() => assertRenderedDailyFact(item, { title_zh: payrollsZh, summary_zh: claim }), /fact|covered|repeat/i);
    assert.doesNotThrow(() => assertRenderedDailyFact(item, { title_zh: '美国 11 月劳动力数据', summary_zh: `${payrollsZh}${claim}` }));
  }
});

test('December 9 cannot lead with November payrolls or an unemployment rate already reported', () => {
  const sentences = [{ text: unemploymentZh, text_en: unemployment, item_ids: [nahb.id] }];
  const history = [{ report_facts: reportFacts(nahb, { sentences }) }, { report_facts: reportFacts(redfin) }];
  const { items: [candidate] } = filterDailyReportCandidates([realPage], history);
  assert(candidate.daily_report_facts.covered.some(fact => fact.metric === 'unemployment'));
  assert(!candidate.daily_report_facts.choices.some(choice => choice.text === unemployment));
  const choice = selectFact(candidate, history, earnings, earningsZh);
  assert(choice.keep);
  assert.equal(choice.daily_fact.fact.basis, 'mom');
  const item = { ...candidate, daily_fact: choice.daily_fact };
  const lead = { item_ids: [item.id], text: earningsZh, text_en: earnings };
  const assertLead = sentence => assertFreshSummaryLead({ sentences: [sentence] }, [item]);
  assert.doesNotThrow(() => assertLead(lead));
  assert.doesNotThrow(() => assertLead({ ...lead, text: `${earningsZh}${payrollsZh}`, text_en: `${earnings} ${payrolls}` }));
  assert.throws(() => assertLead({ ...lead, text: `${payrollsZh}${earningsZh}` }), /lead|covered|repeat/i);
  assert.throws(() => assertLead({ ...lead, text_en: `${payrolls} ${earnings}` }), /lead|covered|repeat/i);
  assert.throws(() => assertRenderedDailyFact(item, { summary_zh: '11 月平均时薪同比上涨 0.2%。' }), /fact|covered|repeat/i);
});

test('an already covered November payroll recap cannot survive backlog selection', () => {
  const history = [{ report_facts: reportFacts(nahb) }];
  const recap = { ...realPage, title: 'November nonfarm payroll recap', description: payrolls };
  const prepared = filterDailyReportCandidates([recap], history);
  assert.deepEqual(prepared.items, []);
  assert.deepEqual(prepared.excluded, [{ id: recap.id, reason: 'covered_report_facts' }]);
});

for (const [id, published, title, evidence, claim, wrongUnit] of [
  ['build-to-rent', '2026-12-02T17:00:00Z', 'Build-to-rent construction pipelines normalize',
    'The national build-to-rent pipeline fell from 59,700 units in August to about 58,500 units in November, including several projects in active lease-up.',
    '美国建租住房 11 月约有 58,500 套在建。', '美国建租住房 11 月约有 58,500 美元在建。'],
  ['student-preleasing', '2026-12-09T17:00:00Z', 'Student housing pre-leasing for fall 2027 slows',
    'By November, 12.6% of U.S. student housing beds were already occupied for fall 2027.',
    '截至 11 月，美国学生公寓 2027 年秋季床位预租率为 12.6%。',
    '截至 11 月，美国学生公寓 2027 年秋季床位预租率为 12.6 个百分点。']
]) {
  test(`independent late RealPage study retains the evidence and unit for ${id}`, () => {
    const research = article(id, 'RealPage', published, title, evidence, { late_discovery: true, is_research: true });
    const history = [{ report_facts: reportFacts(nahb) }];
    const { items: [candidate] } = filterDailyReportCandidates([research], history);
    const choice = selectFact(candidate, history, evidence, claim);
    assert(choice.keep);
    assert.equal(choice.daily_fact.evidence, evidence);
    assert.equal(choice.daily_fact.claim_zh, claim);
    assert.doesNotThrow(() => assertRenderedDailyFact({ ...candidate, daily_fact: choice.daily_fact }, { summary_zh: claim }));
    assert(!selectFact(candidate, history, evidence, wrongUnit).keep);
  });
}
