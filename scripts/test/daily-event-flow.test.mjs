import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { runPipeline } from '../lib/pipeline.mjs';
import { readJson } from '../lib/issue-store.mjs';
import { validateIssue } from '../lib/issue-contract.mjs';
import { bindAbbreviatedMndEvidence, isBenchmarkRateStory, isQualifiedLeadRateStory } from '../lib/editorial.mjs';
import { deliverCandidate, pushCandidate } from '../lib/publication.mjs';
import { marketOutlook } from '../lib/market-calendar.mjs';
import { modelDecision, sandbox } from './helpers.mjs';
import { article, claims, completions, constructionRows, financing, fomcMinutesPress, fomcMinutesRow, nar, narMedia, now, pendingRows, permits, pmms, pceNews, pceRows, quarterlyPce, rate, sameTransaction, starts, window } from './daily-event-cases.mjs';

const policy = 'daily-events-v1';
const firstClaim = '美国住房开工在 11 月下降 7.1%。';
const writerFallback = '住宅研究显示市场活动存在变化。';
const noRecollect = { async collect() { assert.fail('frozen edition attempted recollection'); } };
const noModel = { async call() { assert.fail('frozen edition attempted a model call'); } };
const independent = [
  article('capital-report', 'capital-news', 'US housing finance markets',
    'The survey reported continued interest in financing U.S. residential properties. Borrowers said banks were selective on new loans.'),
  article('inventory-report', 'inventory-news', 'National home inventory in the United States',
    'The survey reported that the U.S. housing market had fewer new listings. Researchers expect a gradual recovery in available homes.')
];
const marketRows = [...constructionRows, ...pendingRows, claims, pmms];

async function setup(t, articles = [rate, starts, completions, permits, nar, narMedia, ...independent], observations = marketRows) {
  const root = await sandbox(t);
  const env = { NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
  await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({
    sources: [...new Map(articles.map(item => [item.source_id, {
      id: item.source_id, name: item.source_name, family: item.source_family, tags: ['housing'],
      weight: item.source_weight, rate_benchmark: item.rate_benchmark === true
    }])).values()]
  }));
  const collector = {
    cache: {},
    enrich: async rows => rows,
    collect: async () => articles.map(item => ({ items: [item], health: {
      id: item.source_id, status: 'ok', articles: 1, undated: 0, coverage: window
    } }))
  };
  const marketProvider = { marketOutlook, collectMarketCalendar: async () => ({ events: observations, errors: [] }) };
  return {
    root, env,
    run: (stage, options = {}) => runPipeline('daily', {
      root, now, collector, marketProvider, ...options, env: { ...env, PIPELINE_UNTIL: stage, ...options.env }
    })
  };
}

function writeDraft(input) {
  const startsRow = input.items.find(row => row.sources?.some(source => source.title === starts.title));
  const overview = startsRow ?? input.items[0];
  return {
    items: input.items.map(row => ({
      id: row.id, title_zh: row === startsRow ? '美国新屋开工走低' : '美国住宅动态',
      summary_zh: row === startsRow ? firstClaim : row.title === fomcMinutesPress.title ? '多数与会者认为仍需进一步加息，高按揭利率压制住宅市场。' : row.title === rate.title ? '美国 30 年期固定房贷利率升至 7.33%。' : writerFallback,
      impact: 'neutral', ...(row.sources?.length > 1 ? { source_refs: row.sources.map(source => source.id) } : {})
    })),
    executive_summary: { sentences: [{
      item_ids: [overview.id],
      text: startsRow ? firstClaim : '本期关注美国住宅市场。',
      text_en: startsRow ? 'U.S. housing starts fell 7.1% in November.' : 'The issue covers the U.S. housing market.'
    }] },
    themes: []
  };
}

function modelFor(review, calls = [], decisionsFor = row => modelDecision(row.id, { importance: row.title === rate.title ? 5 : 3 })) {
  return { async call(system, user, options) {
    const input = JSON.parse(user);
    calls.push({ label: options.label, input, model: options.model, effort: options.effort });
    if (options.label === 'editor') return options.validate({ decisions: input.map(decisionsFor) });
    if (options.label === 'writer') return options.validate(writeDraft(input));
    assert.equal(options.label, 'reviewer');
    return review(input, options, system);
  } };
}

test('live daily freezes one Census card and one NAR card, routes the rendered edition to review, and cold-resumes without spending requests', async t => {
  const { run } = await setup(t);
  const calls = [];
  const client = modelFor((input, options) => {
    const prompt = JSON.stringify(input);
    const lead = input.items[0];
    assert.equal(lead.title, rate.title);
    assert.equal(lead.protected, true);
    assert.equal(lead.rate_quote.rate, '7.33');
    assert.equal(lead.rate_data.find(row => row.code === 'pmms').actual, '7.15');
    const hard = input.items.find(row => row.kind === 'hard_data' && row.hard_data.some(fact => fact.code === 'claims'));
    assert(hard);
    assert.equal(hard.protected, true);
    assert.match(hard.draft.title_zh, /181/);
    const illustrated = input.items.find(row => row.sources?.some(source => source.title === starts.title));
    assert(illustrated.hard_data.some(row => row.code === 'completions' && row.actual === '1109'));
    const contract = input.items.find(row => row.sources?.some(source => source.title === nar.title));
    assert(contract.hard_data.some(row => row.code === 'pending-sales' && row.series === 'index' && row.actual === '62.7'));
    for (const original of [rate, starts, completions, permits, nar, narMedia]) {
      assert(!prompt.includes(original.id), 'model prompt exposed persistent card ID: ' + original.id);
    }
    return options.validate({ status: 'pass', issues: [], items: [] });
  }, calls);

  const preparedRun = await run('prepared', { client: noModel });
  const { snapshot } = await readJson(path.join(preparedRun.issue_dir, 'prepared.json'));
  assert.equal(snapshot.daily_event_policy, policy);
  assert.equal(snapshot.market.hard_data.length, marketRows.length);

  await run('writer', { client, collector: noRecollect });
  await run('reviewer', { client, collector: noRecollect });
  await run('ready', { client: noModel, collector: noRecollect });
  const ready = await readJson(path.join(preparedRun.issue_dir, 'ready.json'));
  const issue = ready.payload;
  assert.deepEqual(calls.map(call => [call.label, call.model, call.effort]), [
    ['editor', 'gpt-6.2-sol', 'high'], ['writer', 'gpt-6.2-sol', 'high'], ['reviewer', 'gpt-6.2-sol', 'xhigh']
  ]);
  assert.equal(issue.daily_event_policy, policy);
  assert.equal(issue._diagnostics.review.status, 'pass');
  assert.deepEqual(calls[2].input.items.map(row => row.title), issue.items.map(row => row.title));
  assert.equal(issue.items[0].id, rate.id);
  assert.equal(issue.items[0].rate_quote.rate, '7.33');
  assert.deepEqual(issue.items[0].rate_release.market_ids, [pmms.id]);

  const census = issue.items.filter(item => item.daily_event?.sources.some(source => source.id === starts.id));
  assert.equal(census.length, 1);
  assert.deepEqual(new Set(census[0].daily_event.sources.map(source => source.id)), new Set([starts.id, completions.id, permits.id]));
  assert.deepEqual(new Set(census[0].event_market_ids), new Set(constructionRows.map(row => row.id)));
  const contract = issue.items.filter(item => item.daily_event?.sources.some(source => source.id === nar.id));
  assert.equal(contract.length, 1, 'grouped NAR card should retain the official release among its sources');
  assert.deepEqual(new Set(contract[0].daily_event.sources.map(source => source.id)), new Set([nar.id, narMedia.id]));
  assert.deepEqual(new Set(contract[0].event_market_ids), new Set(pendingRows.map(row => row.id)));
  assert(issue.items.some(item => item.market_ids?.includes(claims.id)) || issue.market_overflow_ids?.includes(claims.id));
  assert.doesNotThrow(() => validateIssue(issue, { frozenMarket: ready.snapshot.market, frozenDailyFacts: ready.snapshot }));

  const readyPath = path.join(preparedRun.issue_dir, 'ready.json');
  const sealed = await fs.readFile(readyPath, 'utf8');
  await run('ready', { client: noModel, collector: noRecollect });
  assert.equal(await fs.readFile(readyPath, 'utf8'), sealed);
});

test('reviewer timeout keeps the staged writer edition, and delivery rejects forged secondary source links before touching Git or HTTP', async t => {
  const { root, run } = await setup(t);
  const calls = [];
  const client = modelFor(() => { throw new Error('reviewer timeout'); }, calls);
  const first = await run('reviewer', { client });
  const checkpoint = await readJson(path.join(first.issue_dir, 'reviewer.json'));
  assert.equal(checkpoint.status, 'fallback');
  await run('ready', { client: noModel, collector: noRecollect });
  const ready = await readJson(path.join(first.issue_dir, 'ready.json'));
  assert.equal(ready.payload._diagnostics.review.status, 'fallback');
  assert.deepEqual(calls.map(row => row.label), ['editor', 'writer', 'reviewer']);
  const forged = structuredClone(ready);
  forged.payload.items.find(item => item.daily_event?.sources.length > 1).daily_event.sources[1].link = 'https://forged.example.test/changed-provenance';
  await assert.rejects(pushCandidate(forged, {
    root, now, git() { assert.fail('forged bundle reached Git'); }
  }), /event|source|frozen|provenance/i);
  await assert.rejects(deliverCandidate(forged, {
    root, now, host: 'https://forbidden.example.test', fetchImpl() { assert.fail('forged bundle reached HTTP'); }
  }), /event|source|frozen|provenance/i);
  const cannotDeliver = {
    root, now, host: 'https://forbidden.example.test', fetchImpl() { assert.fail('unapproved bundle reached HTTP'); }
  };
  const missingPlan = structuredClone(ready);
  delete missingPlan.dailyEventPlan;
  await assert.rejects(deliverCandidate(missingPlan, cannotDeliver), /approved daily event composition/i);
  const changedStory = structuredClone(ready);
  changedStory.payload.items.find(item => item.id === independent[0].id).title_zh = '核验后仍被改动的标题';
  await assert.rejects(deliverCandidate(changedStory, cannotDeliver), /modified approved daily event composition/i);
  const routes = [];
  const delivered = await deliverCandidate(ready, {
    root, now, host: 'https://isolated.example.test', timeoutMs: 0,
    fetchImpl(url) {
      const route = new URL(url).pathname;
      routes.push(route);
      if (route.endsWith('/dates.json')) return new Response(JSON.stringify([ready.payload.date]));
      if (route === '/') return new Response('<script id="initial-data" type="application/json">' + JSON.stringify(ready.payload) + '</script>');
      return new Response(JSON.stringify(ready.payload));
    }
  });
  assert(delivered.ok);
  assert(delivered.pushed.verified_only);
  assert.deepEqual(new Set(routes), new Set(['/', '/data/latest.json', '/data/2026-12-18.json', '/data/dates.json']));
});

test('the normal pipeline seals a reviewer merge of two surviving reports and cold recovery retains both frozen original links', async t => {
  const fillers = [
    ...independent,
    article('multifamily-report', 'multifamily-news', 'US multifamily construction finance update',
      'Researchers found strong U.S. investor interest in financing new multifamily developments. Banks continued to price construction risk carefully.')
  ];
  const { run } = await setup(t, [rate, financing, sameTransaction, ...fillers], [claims, pmms]);
  const calls = [];
  const client = modelFor((input, options) => {
    const getRef = item => input.items.find(row => row.title === item.title)?.id;
    const keep = getRef(financing), lose = getRef(sameTransaction);
    assert(keep && lose, 'both genuine reports survived first-pass grouping and were sent to review');
    assert.equal(input.items.at(-1).section, 'cre');
    assert(input.items.findIndex(item => item.kind === 'hard_data') < input.items.findIndex(item => item.section === 'cre'));
    return options.validate({
      status: 'revise',
      operations: [{ type: 'merge', id: lose, into: keep }],
      items: [{ id: keep, summary_zh: 'Orion Capital 以 2,400 万美元购入仓储园区，园区目前有 18 家租户。', source_refs: ['1', '2'] }]
    });
  }, calls, row => {
    const importance = row.title === rate.title ? 5 : 3;
    if (![financing.title, sameTransaction.title].includes(row.title)) return modelDecision(row.id, { importance });
    return modelDecision(row.id, {
      importance, asset: 'industrial', geo: 'phoenix', primary_event: 'property_transaction_financing', market_role: 'asset_location', geo_evidence: 'Phoenix'
    });
  });
  const reviewed = await run('reviewer', { client });
  await run('ready', { client: noModel, collector: noRecollect });
  const ready = await readJson(path.join(reviewed.issue_dir, 'ready.json'));
  assert.equal(ready.payload._diagnostics.review.status, 'revise');
  const survivor = ready.payload.items.find(item => item.id === financing.id);
  assert(survivor);
  assert(!ready.payload.items.some(item => item.id === sameTransaction.id));
  assert.deepEqual(survivor.daily_event.sources.map(({ link }) => link), [financing.link, sameTransaction.link]);
  assert.match(survivor.summary_zh, /18 家租户/);
  assert.equal(ready.payload.items.at(-1).id, survivor.id);
  assert.equal(ready.payload.items[0].id, rate.id);
  assert(ready.payload.items.some(item => item.market_ids?.includes(claims.id)));
  assert.deepEqual(calls.map(row => row.label), ['editor', 'writer', 'reviewer']);
  assert.doesNotThrow(() => validateIssue(ready.payload, { frozenMarket: ready.snapshot.market, frozenDailyFacts: ready.snapshot }));
});

for (const outcome of ['repaired', 'repair-rejected', 'review-headroom']) test(`current MND preserves the validated backup and reviewer budget (${outcome})`, async t => {
  const repaired = outcome === 'repaired';
  const backup = article('backup-pmms-story', 'freddie-pmms', 'Mortgage Rates Hold Steady',
    'Freddie Mac reported that U.S. 30-year fixed mortgage rates averaged 7.15% on Thursday. Its national survey captures lender quotes for conventional mortgage applications.',
    { rate_benchmark: true });
  const { run } = await setup(t, [rate, backup, ...independent], []);
  const calls = [];
  const base = modelFor((input, options) => options.validate({ status: 'pass' }), calls);
  const client = { async call(system, user, options) {
    if (options.label !== 'writer') return base.call(system, user, options);
    const input = JSON.parse(user);
    calls.push({ label: options.label });
    const answer = writeDraft(input);
    const first = input.items.find(row => row.title === rate.title);
    const card = answer.items.find(row => row.id === first.id);
    const expected = { ...card };
    card.summary_zh = '美国 30 年期固定房贷利率为 99.99%。';
    answer.executive_summary.sentences[0].item_ids = [input.items.find(row => row.title === independent[0].title).id];
    if (outcome === 'review-headroom') return options.validate(answer);
    let rejection;
    await assert.rejects(options.validate(answer), error => {
      rejection = error;
      return /Preferred current mortgage rate/.test(error.message);
    });
    const repair = options.repair(answer, rejection);
    assert.deepEqual(JSON.parse(repair.user).items.map(row => row.id), [first.id]);
    if (repaired) return repair.validate({ items: [expected] });
    return repair.validate({ items: [card] });
  } };
  const env = outcome === 'review-headroom' ? { LLM_JOB_STOP_MS: String(Date.now() + 180000) } : {};
  const staged = await run('writer', { client, env });
  const { items: saved } = await readJson(path.join(staged.issue_dir, 'cards.json'));
  assert(saved.some(item => item.id === backup.id));
  await run('ready', { client: { call(...args) {
    assert.equal(args[2].label, 'reviewer');
    return client.call(...args);
  } }, collector: noRecollect, env });
  const { payload } = await readJson(path.join(staged.issue_dir, 'ready.json'));
  assert.equal(payload.items[0].id, repaired ? rate.id : backup.id);
  assert.equal(payload.items.filter(item => [rate.id, backup.id].includes(item.id)).length, 1);
  assert.deepEqual(payload._diagnostics.writing_plan.lead_rate, {
    preferred_id: rate.id, published_id: repaired ? rate.id : backup.id,
    result: repaired ? 'repaired' : 'reserve', failure: 'numeric_evidence'
  });
  assert.deepEqual(calls.map(call => call.label), ['editor', 'writer', 'reviewer']);
});

test('live pipeline attaches official FOMC minutes calendar evidence to a national story despite mixed-asset model routing', async t => {
  const substantive = { ...fomcMinutesPress, link: fomcMinutesRow.source_url, extraction: 'fomc_minutes_body', description: 'Most participants judged that further increases in the target range would be appropriate. Several participants noted that high mortgage rates continued to weaken residential housing demand.' };
  const { run } = await setup(t, [rate, substantive, ...independent], [fomcMinutesRow]);
  const client = modelFor((input, options) => {
    const matches = input.items.filter(row => row.title.includes('Federal Open Market Committee') || row.title.includes('FOMC Minutes'));
    assert.equal(matches.length, 1);
    assert.equal(matches[0].section, 'national');
    return options.validate({ status: 'pass', operations: [], items: [] });
  }, [], row => modelDecision(row.id, {
    importance: row.title === rate.title ? 5 : 4,
    ...(row.title === fomcMinutesPress.title ? { asset: 'mixed-asset', topics: ['macro', 'rates'], actor: 'regulator' } : {})
  }));
  const reviewed = await run('reviewer', { client });
  await run('ready', { client: noModel, collector: noRecollect });
  const ready = await readJson(path.join(reviewed.issue_dir, 'ready.json'));
  const survivor = ready.payload.items.find(item => item.id === fomcMinutesPress.id);
  assert(survivor);
  assert.equal(survivor.section, 'national');
  assert.deepEqual(survivor.event_market_ids, [fomcMinutesRow.id]);
  assert(!ready.payload.items.some(item => item.market_ids?.includes(fomcMinutesRow.id)));
  assert.doesNotThrow(() => validateIssue(ready.payload, { frozenMarket: ready.snapshot.market, frozenDailyFacts: ready.snapshot }));
});

test('release-only FOMC notice remains in calendar detail, not a news or hard-data card', async t => {
  const { run } = await setup(t, [rate, fomcMinutesPress, ...independent], [fomcMinutesRow]);
  const calls = [];
  const client = modelFor((input, options) => {
    assert(!input.items.some(row => /Federal Open Market Committee|FOMC Minutes/.test(row.title)));
    return options.validate({ status: 'pass', operations: [], items: [] });
  }, calls);
  const reviewed = await run('reviewer', { client });
  await run('ready', { client: noModel, collector: noRecollect });
  const ready = await readJson(path.join(reviewed.issue_dir, 'ready.json'));
  assert(!ready.payload.items.some(item => item.id === fomcMinutesPress.id || item.market_ids?.includes(fomcMinutesRow.id)));
  assert(ready.payload.hard_data.some(row => row.id === fomcMinutesRow.id));
  assert(ready.payload.market_overflow_ids.includes(fomcMinutesRow.id));
  assert.doesNotThrow(() => validateIssue(ready.payload, { frozenMarket: ready.snapshot.market, frozenDailyFacts: ready.snapshot }));
});

// Regression: a source-specific dated report can abbreviate mortgage rates in
// the headline. The evidence is generated only from a current publisher article.
const abbreviatedRate = article('mnd-abbreviated', 'mnd-rates', 'Another Flat Day For Rates',
  "Specifically, today's top-tier 30yr fixed rate was perfectly unchanged versus yesterday afternoon. The underlying bond market was a bit choppier today, but that choppiness remained centered on yesterday's closing levels. Today's Mortgage Rates | Mortgage Calculators 12/17/2026 30 Yr. Fixed Rate 7.44%",
  { link: 'https://www.mortgagenewsdaily.com/markets/mortgage-rates-12172026',
    published_at: window.upper - 30 * 60_000, rate_benchmark: true, source_family: 'mortgage-news-daily' });

test('dated MND abbreviated headline requires report-day quote and observed lead, while unmarked historical cards retain their old identity', () => {
  assert.equal(isBenchmarkRateStory(abbreviatedRate), false);
  const bound = bindAbbreviatedMndEvidence(abbreviatedRate);
  assert.deepEqual(bound.mnd_daily_rate_evidence, { date: '2026-12-17', rate: '7.44', observation_id: 'body-1' });
  assert.equal(isBenchmarkRateStory(bound), true);
  assert.equal(isQualifiedLeadRateStory(bound, { upper: window.upper }), true);
  for (const changed of [
    { link: 'https://example.test/markets/mortgage-rates-12172026' },
    { link: 'https://www.mortgagenewsdaily.com/markets/mortgage-rates-12162026' },
    { description: abbreviatedRate.description.replace('12/17/2026', '12/18/2026') },
    { description: abbreviatedRate.description.replace('was perfectly unchanged', 'might fall next year') },
    { title: 'Rates Could Fall Next Year' },
    { title: 'Treasury Yields Hold Flat', description: abbreviatedRate.description }
  ]) {
    const item = { ...bound, ...changed };
    assert.equal(isBenchmarkRateStory(item), false);
    assert.equal(bindAbbreviatedMndEvidence(item).mnd_daily_rate_evidence, undefined);
  }
  assert.equal(isBenchmarkRateStory({ ...bound, mnd_daily_rate_evidence: { ...bound.mnd_daily_rate_evidence, rate: '99.99' } }), false);
  const continuation = bindAbbreviatedMndEvidence({ ...abbreviatedRate, title: 'Super Flat Rates',
    description: "Mortgage rates were perfectly unchanged on Thursday and that should continue to be the case for the next 90 minutes. After that, the bond market is closing early for the holiday weekend. Today's Mortgage Rates | Mortgage Calculators 12/17/2026 30 Yr. Fixed Rate 7.42%" });
  assert.equal(isQualifiedLeadRateStory(continuation, { upper: window.upper }), true);
  assert.equal(continuation.mnd_daily_rate_evidence.rate, '7.42');

});

test('fresh MND abbreviated daily quote is the lead, Freddie weekly backup cannot become another news card', async t => {
  const backup = article('backup-pmms-story', 'freddie-pmms', 'Mortgage Rates Hold Steady',
    'Freddie Mac reported that U.S. 30-year fixed mortgage rates averaged 7.15% on Thursday. Its national survey captures lender quotes for conventional mortgage applications.',
    { rate_benchmark: true });
  const { run } = await setup(t, [abbreviatedRate, backup, ...independent], []);
  const calls = [];
  const base = modelFor((input, options) => {
    assert.equal(input.items[0].title, abbreviatedRate.title);
    assert.equal(input.items[0].rate_quote.rate, '7.44');
    assert(!input.items.some(row => row.title === backup.title));
    return options.validate({ status: 'pass' });
  }, calls);
  const client = { async call(system, user, options) {
    if (options.label !== 'writer') return base.call(system, user, options);
    const input = JSON.parse(user);
    calls.push({label: options.label});
    const answer = writeDraft(input);
    answer.items.find(row => row.id === input.items.find(row => row.title === abbreviatedRate.title).id).summary_zh = '美国 30 年期固定房贷利率持平，报 7.44%。';
    return options.validate(answer);
  }};
  const reviewed = await run('reviewer', { client });
  await run('ready', { client: noModel, collector: noRecollect });
  const ready = await readJson(path.join(reviewed.issue_dir, 'ready.json'));
  assert.equal(ready.payload.items[0].id, abbreviatedRate.id);
  assert.equal(ready.payload.items[0].rate_quote.rate, '7.44');
  assert(!ready.payload.items.some(item => item.id === backup.id));
  assert.deepEqual(calls.map(call=>call.label), ['editor','writer','reviewer']);
  assert.doesNotThrow(()=>validateIssue(ready.payload,{frozenMarket:ready.snapshot.market,frozenDailyFacts:ready.snapshot}));
});

test('live pipeline combines monthly PCE news and calendar rows while retaining distinct quarterly release', async t => {
  const {run}=await setup(t,[rate,pceNews,...independent],[...pceRows,quarterlyPce]);
  const client=modelFor((input,options)=>{
    assert.equal(input.items.filter(row=>row.title===pceNews.title).length,1);
    assert.equal(input.items.filter(row=>row.kind==='hard_data').length,1);
    assert(input.items.find(row=>row.kind==='hard_data').title.includes('2026-Q3'));
    return options.validate({status:'pass'});
  });
  const reviewed=await run('reviewer',{client});
  await run('ready',{collector:noRecollect,client:noModel});
  const ready=await readJson(path.join(reviewed.issue_dir,'ready.json'));
  const story=ready.payload.items.find(row=>row.id===pceNews.id);
  assert.deepEqual(new Set(story.event_market_ids),new Set(pceRows.map(row=>row.id)));
  assert.deepEqual(ready.payload.items.flatMap(row=>row.market_ids||[]),[quarterlyPce.id]);
  assert.doesNotThrow(()=>validateIssue(ready.payload,{frozenMarket:ready.snapshot.market,frozenDailyFacts:ready.snapshot}));
});
