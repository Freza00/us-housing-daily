import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { buildWindow } from '../lib/calendar.mjs';
import { DAILY_FACT_POLICY } from '../lib/daily-report-facts.mjs';
import { validateIssue } from '../lib/issue-contract.mjs';
import { readJson, writeJson } from '../lib/issue-store.mjs';
import { runPipeline } from '../lib/pipeline.mjs';
import { pushCandidate } from '../lib/publication.mjs';
import { modelDecision, sandbox, sample } from './helpers.mjs';

const now = new Date('2026-12-16T01:00:00Z');
const window = buildWindow('daily', now);
const day = 86400000;
const reportTitle = 'NAR: Existing-home sales decreased in November 2026';
const repeatedEnglish = 'NAR reported that U.S. existing-home sales fell 14.7% year over year in November 2026.';
const repeatedChinese = '美国全国房地产经纪人协会称，11 月成屋销售同比下降 14.7%。';
const revisedEnglish = 'The median existing-home price declined year over year for the second straight month after NAR revised October data downwards.';
const revisedChinese = 'NAR 下修 10 月成屋成交中位价，11 月为连续第二个月同比下跌。';
const priorReport = { ...sample('historical-report-id', window.upper - 7 * day - 3600000),
  source_id: 'nar-research', title: reportTitle, title_zh: 'NAR 报告显示 11 月成屋销售下降', summary_zh: repeatedChinese,
  description: repeatedEnglish, evidence_quote: repeatedEnglish };

const collectorFor = items => ({ cache: {}, enrich: async rows => rows, collect: async () =>
  items.map(item => ({ items: [item], health: { id: item.source_id, status: 'ok', articles: 1 } })) });
const envFor = root => ({ NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state'), PUBLISH_NOW: now.toISOString() });
const forbidden = { call() { throw Error('Unexpected model call'); }, collect() { throw Error('Unexpected recollection'); } };
const rate = { ...sample('pinned-rate', window.upper - 1000), title: 'U.S. Mortgage Rates Average 7.23%', source_id: 'mnd-rates', source_name: 'Mortgage News Daily', rate_benchmark: true,
  description: 'U.S. mortgage rates averaged 7.23% for a 30-year fixed-rate mortgage. Mortgage News Daily measured the prevailing U.S. rate across participating lenders and reported the average.' };
const currentReport = { ...sample('today-report', window.upper - 1000), title: reportTitle, source_id: 'nar-research', source_name: 'NAR',
  description: repeatedEnglish + ' The latest monthly release deposited its new reading in the U.S. national series.' };
const lateRevision = { ...sample('late-revision', window.upper - 5 * day), title: 'U.S. national housing price data turn lower in November 2026', source_id: 'trd-national', source_name: 'The Real Deal',
  description: repeatedEnglish + ' ' + revisedEnglish, acquisition_window: { lower: window.upper - 7 * day, upper: window.upper }, late_discovery: true };

async function archive(root, date, items, name = date, executive_summary) {
  await writeJson(path.join(root, 'data', name + '.json'), { kind: 'daily', date, items,
    window: { upper: Date.parse(date + 'T05:00:00+08:00') }, publication_status: 'complete', executive_summary });
}

test('daily history covers the seventh date beyond the prompt cap and reuses only published fallback projections', async t => {
  const root = await sandbox(t), env = { ...envFor(root), PIPELINE_UNTIL: 'prepared' };
  for (const date of ['2026-12-15', '2026-12-14', '2026-12-12', '2026-12-10']) {
    await archive(root, date, Array.from({ length: 21 }, (_, i) => ({
      id: 'historic-' + date + '-' + i, title: 'Previously published housing background ' + date + ' ' + i, summary_zh: '市场研究。'
    })));
  }
  await fs.writeFile(path.join(root, 'data/2026-12-11.json'), '{bad archive');
  await archive(root, '2026-12-11', [{ id: 'fallback-publication', title: 'Published projection of the missing issue' }], 'latest');
  const citedOnly = { ...priorReport, id: 'summary-cited-report', title_zh: '协会更新市场报告', summary_zh: '本期仍跟踪住宅市场。' };
  const uncited = { ...citedOnly, id: 'summary-uncited-report' };
  await archive(root, '2026-12-13', [citedOnly, uncited], undefined, {
    sentences: [{ item_ids: [citedOnly.id], text: '协会更新住宅市场报告。', text_en: repeatedEnglish }]
  });
  await archive(root, '2026-12-09', [priorReport, null, { id: 'broken-tile', title: 4 }]);
  await archive(root, '2026-12-08', [{ title: 'Outside the seven-day range' }]);
  await archive(root, '2026-12-16', [{ title: 'Never compare a revision with its own issue' }]);
  const result = await runPipeline('daily', { root, env, now, client: forbidden, collector: collectorFor([rate, currentReport]) });
  const { snapshot } = await readJson(path.join(result.issue_dir, 'prepared.json'));
  assert.equal(snapshot.daily_fact_policy, DAILY_FACT_POLICY);
  assert(snapshot.recent_coverage.find(row => row.id === priorReport.id)?.report_facts?.length);
  assert(snapshot.recent_coverage.find(row => row.id === citedOnly.id)?.report_facts?.some(fact => fact.value === '14.7'));
  assert(!snapshot.recent_coverage.find(row => row.id === uncited.id)?.report_facts?.some(fact => fact.value === '14.7'));
  assert(snapshot.recent_coverage.findIndex(row => row.id === priorReport.id) >= 80);
  assert(snapshot.recent_coverage.some(row => row.id === 'fallback-publication'));
  assert(!snapshot.recent_coverage.some(row => ['2026-12-08', '2026-12-16'].includes(row.date)));
  assert(snapshot.recent_coverage.some(row => row.date === '2026-12-12'));
  const report = snapshot.items.find(row => row.id === currentReport.id);
  assert(report?.daily_report_facts.covered.length || snapshot.publication_exclusions.some(row => row.id === currentReport.id));

  await archive(root, '2026-12-09', [{ id: 'different-after-freeze', title: 'Changed after freeze' }]);
  const stages = [];
  const client = { async call(system, user, options) {
    stages.push(options.label);
    assert.doesNotMatch(system + user, /historical-report-id|historic-2026|different-after-freeze|today-report|pinned-rate/);
    return options.validate({ decisions: JSON.parse(user).map(row => row.title === reportTitle
      ? modelDecision(row.id, { keep: false, importance: 1, reason: '已刊同一份 NAR 报告。' }) : modelDecision(row.id)) });
  } };
  await runPipeline('daily', { root, env: { ...env, PIPELINE_UNTIL: 'editor' }, now, client, collector: forbidden });
  assert.deepEqual(stages, ['editor']);
});

test('editor repair only fills missing novelty evidence and freezes both editorial judgments', async t => {
  const root = await sandbox(t), env = { ...envFor(root), PIPELINE_UNTIL: 'editor', LLM_ENDPOINT: 'https://offline.invalid', LLM_API_KEY: 'fixture' };
  await archive(root, '2026-12-09', [priorReport]);
  await writeJson(path.join(root, 'state/collection-checkpoint.json'), { source_upper: { [lateRevision.source_id]: window.upper - 7 * day } });
  const rateReason = '保留经核实的全美按揭观察。';
  const revisionReason = '原文有前月价格修订。';
  const requests = [];
  let repaired;
  const fetchImpl = async (_url, request) => {
    const { messages } = JSON.parse(request.body);
    for (const { content } of messages) assert.doesNotMatch(content, /historical-report-id|pinned-rate|late-revision/);
    const input = JSON.parse(messages[1].content);
    requests.push(input);
    let decisions;
    if (Array.isArray(input)) {
      const rateRow = input.find(row => row.title === rate.title);
      const revisionRow = input.find(row => row.title === lateRevision.title);
      assert.equal(input.length, 2);
      assert(rateRow && revisionRow);
      assert.equal(revisionRow.new_fact_required, true);
      const option = revisionRow.new_fact_options.find(row => row.text === revisedEnglish);
      assert(option);
      repaired = { id: revisionRow.id, new_fact_evidence_id: option.id, new_fact_zh: revisedChinese };
      decisions = [modelDecision(rateRow.id, { importance: 5, reason: rateReason }),
        modelDecision(revisionRow.id, { importance: 4, reason: revisionReason })];
    } else {
      assert.deepEqual(input.items.map(row => row.id), [repaired.id]);
      assert.equal(input.items[0].new_fact_options.find(row => row.id === repaired.new_fact_evidence_id)?.text, revisedEnglish);
      assert.equal(input.corrections.length, 1);
      const [correction] = input.corrections;
      assert.equal(correction.id, repaired.id);
      assert.match(correction.error, /evidenced new fact/);
      assert.deepEqual(correction.allowed_fields, ['new_fact_evidence_id', 'new_fact_zh']);
      decisions = [requests.length === 2 ? { ...repaired, keep: false, importance: 1 } : repaired];
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ decisions }) }, finish_reason: 'stop' }] }),
      { headers: { 'content-type': 'application/json' } });
  };
  const result = await runPipeline('daily', { root, env, now, collector: collectorFor([rate, lateRevision]),
    llmOptions: { fetchImpl, retryDelays: [0, 0], sleep: async () => {} } });
  assert.equal(requests.length, 3);
  const editorFile = path.join(result.issue_dir, 'editor.json');
  const bytes = await fs.readFile(editorFile, 'utf8');
  const decisions = JSON.parse(bytes);
  const pinned = decisions.find(row => row.id === rate.id), revised = decisions.find(row => row.id === lateRevision.id);
  assert.deepEqual([pinned.keep, pinned.importance, pinned.reason, pinned.new_fact_evidence_id], [true, 5, rateReason, undefined]);
  assert.deepEqual([revised.keep, revised.importance, revised.reason, revised.new_fact_evidence_id, revised.new_fact_zh],
    [true, 4, revisionReason, repaired.new_fact_evidence_id, revisedChinese]);
  const manifest = await readJson(path.join(result.issue_dir, 'manifest.json'));
  assert.match(manifest.attempts.editor[1].error, /Invalid editorial repair reference or field/);
  await runPipeline('daily', { root, env, now, collector: forbidden, client: forbidden });
  assert.equal(await fs.readFile(editorFile, 'utf8'), bytes);
});

function writerCard(row, summary_zh, title_zh) {
  return { id: row.id, title_zh, summary_zh, impact: 'neutral' };
}

const rateCard = row => writerCard(row, '美国 30 年期固定房贷利率平均为 7.23%。', '美国 30 年期固定房贷利率');
const summary = (row, chinese, english) => ({ sentences: [{ item_ids: [row.id], text: chinese, text_en: english }] });

test('a frozen late revision repairs only the bad writer card and survives a failed reviewer change', async t => {
  const root = await sandbox(t), env = envFor(root);
  await archive(root, '2026-12-09', [priorReport]);
  await writeJson(path.join(root, 'state/collection-checkpoint.json'), { source_upper: { [lateRevision.source_id]: window.upper - 7 * day } });
  const prepared = await runPipeline('daily', { root, env: { ...env, PIPELINE_UNTIL: 'prepared' }, now, client: forbidden,
    collector: collectorFor([rate, lateRevision]) });
  const input = (await readJson(path.join(prepared.issue_dir, 'prepared.json'))).snapshot;
  assert(input.items.some(item => item.id === lateRevision.id));
  await archive(root, '2026-12-09', [{ id: 'changed-historical-id', title: 'Mutated archive' }]);
  const requests = [];
  const client = { async call(system, user, options) {
    requests.push(options.label);
    const content = JSON.parse(user);
    assert.doesNotMatch(system + user, /historical-report-id|changed-historical-id|pinned-rate|late-revision/);
    if (options.label === 'editor') return options.validate({ decisions: content.map(row => {
      if (row.title === rate.title) return modelDecision(row.id);
      const ref = row.new_fact_options.find(item => item.text.includes(revisedEnglish));
      assert(ref, 'the exact revision must be present in the editor input');
      return modelDecision(row.id, { reason: '新信息是下修 10 月成交中位价，以及连续两个月同比下跌。', new_fact_evidence_id: ref.id, new_fact_zh: revisedChinese });
    }) });
    const late = content.items.find(row => row.title === lateRevision.title);
    assert(late);
    if (options.label === 'writer') {
      const pinned = content.items.find(row => row.title === rate.title);
      const fresh = summary(late, revisedChinese, revisedEnglish);
      const answer = { items: [rateCard(pinned), writerCard(late, repeatedChinese, '11 月成屋销售下降')], executive_summary: fresh, themes: [] };
      try { await options.validate(answer); assert.fail('a late recap must not pass'); }
      catch (error) {
        assert.match(error.message, /fact|novel|increment/i);
        const repair = options.repair(answer, error);
        assert(repair);
        assert.deepEqual(JSON.parse(repair.user).items.map(row => row.id), [late.id]);
        return repair.validate({ items: [writerCard(late, revisedChinese, 'NAR 下修 10 月成屋成交中位价')] });
      }
    }
    return options.validate({ status: 'revise', issues: [{ id: late.id, field: 'summary_zh', reason: '重复数字充当主线。' }],
      items: [{ id: late.id, summary_zh: repeatedChinese }] });
  } };

  await runPipeline('daily', { root, env: { ...env, PIPELINE_UNTIL: 'writer' }, now, client, collector: forbidden });
  await runPipeline('daily', { root, env: { ...env, PIPELINE_UNTIL: 'ready' }, now, client, collector: forbidden });
  assert.deepEqual(requests, ['editor', 'writer', 'reviewer']);
  const ready = await readJson(path.join(prepared.issue_dir, 'ready.json'));
  assert.equal(ready.payload.items[0].id, rate.id);
  assert.equal(ready.payload.items.find(row => row.id === lateRevision.id).summary_zh, revisedChinese);
  assert.equal(ready.payload.items.find(row => row.id === lateRevision.id).evidence_quote, revisedEnglish);
  assert(ready.payload.items.find(row => row.id === lateRevision.id).daily_fact);
  assert(ready.payload.items.every(row => !Object.hasOwn(row, 'daily_report_facts')));
  assert.equal(ready.payload._diagnostics.review.status, 'fallback');
  const invalid = structuredClone(ready);
  delete invalid.payload.daily_fact_policy;
  assert.throws(() => validateIssue(invalid.payload, { frozenDailyFacts: invalid.snapshot }), /Frozen daily report fact policy mismatch/);
  invalid.payload.daily_fact_policy = DAILY_FACT_POLICY;
  invalid.payload.items.find(row => row.id === lateRevision.id).summary_zh = repeatedChinese;
  assert.throws(() => validateIssue(invalid.payload, { frozenDailyFacts: invalid.snapshot }), /fact|novel|increment/i);
  for (const [field, value] of [['text', repeatedChinese], ['text_en', repeatedEnglish]]) {
    const stale = structuredClone(ready.payload);
    stale.executive_summary.sentences[0][field] = value;
    assert.throws(() => validateIssue(stale, { frozenDailyFacts: ready.snapshot }), /summary.*lead/i);
  }

  const replayRoot = await sandbox(t), replayInput = path.join(replayRoot, 'state/replay.json');
  await writeJson(replayInput, input);
  const replayResult = await runPipeline('daily', { root: replayRoot, env: { ...envFor(replayRoot), REPLAY_SNAPSHOT: replayInput, PIPELINE_UNTIL: 'prepared' }, now,
    client: forbidden, collector: forbidden });
  const replayPrepared = (await readJson(path.join(replayResult.issue_dir, 'prepared.json'))).snapshot;
  assert.deepEqual(replayPrepared.recent_coverage, input.recent_coverage);
  assert.deepEqual(replayPrepared.window, input.window);
});

test('a nine-day archived PMMS benchmark stays a rate fallback in a replay', async t => {
  const root = await sandbox(t), replayInput = path.join(root, 'state/replay.json');
  const archived = { ...rate, source_name: 'Freddie Mac PMMS', source_id: 'freddie-pmms', rate_fallback_origin: 'archive',
    published_at: window.upper - 9 * day, acquisition_window: { lower: window.upper - 9 * day, upper: window.upper } };
  await writeJson(replayInput, { items: [archived] });
  const result = await runPipeline('daily', { root, now, env: { ...envFor(root), REPLAY_SNAPSHOT: replayInput, PIPELINE_UNTIL: 'prepared' },
    collector: forbidden, client: forbidden });
  const { snapshot } = await readJson(path.join(result.issue_dir, 'prepared.json'));
  assert.equal(snapshot.items.length, 1);
  assert.equal(snapshot.items[0].rate_fallback_origin, 'archive');
  assert.equal(snapshot.items[0].late_discovery, false);
  assert(!snapshot.items[0].daily_report_facts?.required);

  const client = { async call(_system, user, options) {
    const content = JSON.parse(user);
    if (options.label === 'editor') return options.validate({ decisions: content.map(row => modelDecision(row.id)) });
    if (options.label === 'reviewer') return options.validate({ status: 'pass', issues: [], items: [] });
    const [item] = content.items;
    return options.validate({ items: [rateCard(item)], executive_summary: summary(item,
      '美国 30 年期固定房贷利率平均为 7.23%。', 'The U.S. 30-year fixed mortgage rate averaged 7.23%.'), themes: [] });
  } };
  await runPipeline('daily', { root, now, env: { ...envFor(root), REPLAY_SNAPSHOT: replayInput, PIPELINE_UNTIL: 'ready' }, collector: forbidden, client });
  const ready = await readJson(path.join(result.issue_dir, 'ready.json'));
  assert.equal(ready.payload.summary_status, 'available');
  assert.match(ready.payload.executive_summary.text, /此前发布的基准/);
  assert.match(ready.payload.executive_summary.text_en, /previously published mortgage-rate benchmark/);
  assert.doesNotMatch(ready.payload.executive_summary.text + ready.payload.executive_summary.text_en, /7\.23/);
  assert.match(ready.payload.items[0].summary_zh, /7\.23%/);
});

test('manual publication checks new history on the target branch before staging', async t => {
  const root = await sandbox(t), env = envFor(root);
  const client = { async call(_system, user, options) {
    const content = JSON.parse(user);
    if (options.label === 'editor') return options.validate({ decisions: content.map(row => modelDecision(row.id)) });
    if (options.label === 'reviewer') return options.validate({ status: 'pass', issues: [], items: [] });
    const report = content.items.find(row => row.title === reportTitle);
    return options.validate({ items: content.items.map(row => row === report ? writerCard(row, repeatedChinese, '11 月成屋销售下降') : rateCard(row)),
      executive_summary: summary(report, repeatedChinese, repeatedEnglish), themes: [] });
  } };
  const result = await runPipeline('daily', { root, env: { ...env, PIPELINE_UNTIL: 'ready' }, now, client, collector: collectorFor([rate, currentReport]) });
  const bundle = await readJson(path.join(result.issue_dir, 'ready.json'));
  const commands = [];
  const git = async (_cwd, args) => {
    commands.push(args[0]);
    if (args[0] === 'remote' && args[1] === 'get-url') return 'https://example.test/repository';
    if (args[0] === 'clone') await archive(args.at(-1), '2026-12-09', [priorReport]);
    return '';
  };
  await assert.rejects(pushCandidate(bundle, { root, now, git }), /fact|novel|increment|repeat|covered/i);
  assert(!commands.some(command => ['add', 'commit', 'push'].includes(command)));
});
