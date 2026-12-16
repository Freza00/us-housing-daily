import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { stageCapture } from '../lib/collection-checkpoint.mjs';
import { editorEvidenceReferences, EDITORIAL_PROTOCOL } from '../lib/editor-evidence.mjs';
import { sourceHealth } from '../lib/editorial-coverage.mjs';
import { candidateSector, isQualifiedLeadRateStory, prepareCandidates, selectItems } from '../lib/editorial.mjs';
import { runPipeline } from '../lib/pipeline.mjs';
import { createCollector, discoverLinks, extractArticle, hasPublicationEvidence } from '../lib/sources.mjs';
import { modelDecision, sample, sandbox } from './helpers.mjs';

const upper = Date.parse('2026-12-08T21:00:00Z');
const lower = upper - 86400000;
const narrative = 'The trading session was uneventful. Market participants followed the bond market and waited for more economic data. ';
const mndNumbers = "The average top-tier 30yr fixed mortgage rate only dropped 0.07% from Thursday's latest levels, leaving MND's rate index at 7.37%.";
const mndChange = 'The average mortgage lender was able to drop top-tier 30yr fixed rates by 0.01%.';
const rawRate = (id, description, fields = {}) => ({
  ...sample(id, lower + 3600000),
  title: 'Mortgage Rates Modestly Lower',
  source_id: 'mnd-rates',
  rate_benchmark: true,
  description,
  ...fields
});

test('new MND qualification uses the writer window; historical v1/v2 references and verdicts remain stable', () => {
  const context = narrative.repeat(12);
  assert(context.length > 1200 && context.length + mndNumbers.length < 1800);
  for (const item of [
    rawRate('late-number', context + mndNumbers),
    rawRate('observed-lender-change', narrative + mndChange)
  ]) {
    assert(isQualifiedLeadRateStory(item, { upper }), item.id);
    for (const editorial_protocol of ['evidence-refs-v1', 'evidence-refs-v2']) {
      assert.equal(isQualifiedLeadRateStory({ ...item, editorial_protocol }, { upper }), false, editorial_protocol);
    }
    assert(editorEvidenceReferences(item).some(row => row.text === (item.id === 'late-number' ? mndNumbers : mndChange)));
  }
  assert(!isQualifiedLeadRateStory(rawRate('late-outside', narrative.repeat(17) + mndNumbers), { upper }));
  for (const text of [
    'If mortgage lenders were able to drop top-tier 30yr fixed rates by 0.01%, more buyers could qualify.',
    'The average mortgage lender was not able to drop top-tier 30yr fixed rates by 0.01%.',
    'The average mortgage lender was able to drop top-tier 30yr fixed rates in Canada by 0.01%.',
    'The average mortgage lender was able to drop top-tier 30yr fixed mortgage applications by 0.01%.',
    'The average mortgage lender was able to drop the 10-year Treasury yield by 0.01%.'
  ]) assert.equal(isQualifiedLeadRateStory(rawRate('invalid', narrative + text), { upper }), false, text);
  assert(!isQualifiedLeadRateStory(rawRate('non-us-unverified', narrative + mndChange, { source_id: 'general-media', rate_benchmark: false }), { upper }));
});

test('current MND leads a newer same-window survey and an older MND yields to the current survey', () => {
  const mnd = rawRate('mnd', narrative + mndChange, { editorial_protocol: EDITORIAL_PROTOCOL });
  const pmms = rawRate('pmms', narrative + 'U.S. mortgage rates averaged 7.21% on Thursday.', {
    source_id: 'freddie-pmms', published_at: lower + 7200000, editorial_protocol: EDITORIAL_PROTOCOL
  });
  const decisions = [mnd, pmms].map(item => ({ id: item.id, keep: true, importance: 4, section: 'national', tags: ['housing', 'national', 'rates'] }));
  const select = rate => selectItems([rate, pmms], decisions, { pinMortgageRate: true, windowLower: lower, windowUpper: upper }).items[0].id;
  assert.equal(select(mnd), 'mnd');
  assert.equal(select({ ...mnd, published_at: lower - 1 }), 'pmms');
});

test('daily pipeline recovers the current MND above a kept PMMS and publishes the observed evidence excerpt', async t => {
  const root = await sandbox(t);
  const mnd = rawRate('mnd', narrative.repeat(12) + mndNumbers);
  const pmms = rawRate('pmms', narrative + 'U.S. mortgage rates averaged 7.21% on Thursday.', {
    title: 'Freddie Mac PMMS Weekly Mortgage Rates', source_id: 'freddie-pmms', published_at: lower + 7200000
  });
  const items = [mnd, pmms];
  await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: items.map(it => ({
    id: it.source_id, name: it.source_id, url: it.link, family: it.source_family, is_research: true, rate_benchmark: true
  })) }));
  const collector = {
    cache: {},
    collect: async () => items.map(item => ({
      items: [item],
      health: { id: item.source_id, status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } }
    })),
    enrich: async batch => batch
  };
  const client = {
    async call(_system, user, { label, validate }) {
      const input = JSON.parse(user);
      if (label === 'editor') return validate({ decisions: input.map(row => row.title === mnd.title
        ? { id: row.id, keep: false, duplicate_of: null, reason: 'Weekly survey was retained.' }
        : modelDecision(row.id, { topics: ['rates'] })) });
      if (label === 'reviewer') return validate({ status: 'pass', issues: [], items: [] });
      assert.equal(input.items[0].title, mnd.title);
      assert(input.items[0].evidence.includes(mndNumbers));
      return validate({
        items: input.items.map(row => ({
          id: row.id, title_zh: '美国房贷利率动态', impact: 'neutral',
          summary_zh: row.title === mnd.title ? 'Mortgage News Daily 的利率指数为 7.37%。' : 'Freddie Mac 的调查显示，美国住房贷款利率为 7.21%。'
        })),
        executive_summary: { sentences: [{ item_ids: [input.items[0].id], text: '美国房贷利率小幅下行。', text_en: 'U.S. mortgage rates edged down.' }] },
        themes: []
      });
    }
  };
  const env = {
    PUBLISH_NOW: '2026-12-09T01:00:00Z', PIPELINE_UNTIL: 'ready',
    NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state')
  };
  const result = await runPipeline('daily', { root, env, collector, client });
  const { payload } = JSON.parse(await fs.readFile(path.join(result.issue_dir, 'ready.json'), 'utf8'));
  assert.equal(payload.items[0].id, 'mnd');
  assert.equal(payload.items.length, 1, 'a kept PMMS survey must not become a second rate card');
  assert.equal(payload.items[0].event_evidence, mndNumbers);
  assert.equal(payload.items[0].evidence_quote, mndNumbers);
  assert.equal(payload._diagnostics.rate_pin.method, 'evidence_rebound');
});

test('candidate opportunities recognize explicit rental housing, regional housing and capital events from headlines', () => {
  const titles = [
    ['New built-for-rent starts rebounded in August', 'btr'],
    ['Florida housing market prices rose in September', 'sunbelt'],
    ['Apartments in Atlanta recorded higher rents', 'sunbelt'],
    ['Atlanta office leasing increased during the quarter', 'cre:office'],
    ['Berkshire Residential Investments announces final close of largest value-add fund', 'institutional'],
    ['Focus Healthcare Partners closes $850m senior housing fund', 'institutional'],
    ['Investment Intentions Survey shows higher real estate allocations', 'institutional'],
    ['Institutional manager acquires an office portfolio', 'cre:office'],
    ['Atlanta-based manager acquires apartments in Seattle', 'other'],
    ['Independent housing sales research', 'other']
  ];
  const items = titles.map(([title], index) => ({ ...sample(`source-${index}`, lower + index), title }));
  for (let i = 0; i < items.length; i++) assert.equal(candidateSector(items[i]), titles[i][1]);
  const prepared = prepareCandidates(items, { lower, upper }, [], 4, { sectorOpportunities: true });
  assert.deepEqual(new Set(prepared.candidates.map(item => candidateSector(item).split(':')[0])), new Set(['btr', 'sunbelt', 'institutional', 'cre']));
  assert.equal(prepared.sector_counts.sunbelt, 2);
});

test('PGIM discovery and article dates use public release content rather than navigation', () => {
  const root = 'https://www.pgim.com/us/en/institutional/about/newsroom';
  const path = '/us/en/institutional/about/newsroom/press-releases/';
  const date = 'December 10, 2026';
  const title = 'PGIM launches a U.S. real estate ETF';
  const document = `<html><head><title>${title}</title></head><body><main>
    <div><span>December 15, 2026</span><a href="${path}related">Related announcement</a></div>
    <div><p><b>NEWARK, N.J., ${date} –</b> ${narrative.repeat(2)}</p></div>
    <div>Upcoming news and related links appear here.</div>
    </main></body></html>`;
  const item = extractArticle(document, `${root}/press-releases/new`);
  assert.equal(item.published_date, '2026-12-10');
  assert(item.description.startsWith(`NEWARK, N.J., ${date}`));
  assert(!item.description.includes('December 15'));
  assert(hasPublicationEvidence(item));
  const withoutDateline = extractArticle(document.replace(`<p><b>NEWARK, N.J., ${date} –</b> ${narrative.repeat(2)}</p>`, ''), `${root}/press-releases/new`);
  assert.equal(withoutDateline.published_at, 0);
  assert(!hasPublicationEvidence(withoutDateline));
  const listing = `<a href="${path}old">Old navigation item</a><h3>FEATURED NEWS</h3><a href="${path}new">Current release</a>`;
  const source = { listing_content_start: '<h3>FEATURED NEWS</h3>', include: '/press-releases/' };
  assert.deepEqual(discoverLinks(listing, root, source).map(link => link.link), [`https://www.pgim.com${path}new`]);
});

test('pagination expands across the requested horizon and an exhausted cap withholds watermarks', async () => {
  const source = { id: 'publisher', name: 'Publisher', url: 'https://publisher.example/feed/', rss_max_pages: 12 };
  const sourceLower = upper - 6 * 3600000;
  const collect = async (rss_max_pages) => {
    const requests = [];
    const fetchImpl = async url => {
      const page = Number(new URL(url).searchParams.get('paged') || 1);
      requests.push(page);
      const date = new Date(upper - (page - 0.5) * 3600000).toUTCString();
      return new Response(`<rss version="2.0"><channel><item><title>Publisher housing report ${page}</title><link>https://publisher.example/news/${page}</link><pubDate>${date}</pubDate><description>${narrative.repeat(2)}</description></item></channel></rss>`);
    };
    const configured = { ...source, rss_max_pages };
    const collector = createCollector({ fetchImpl, now: upper, lower: sourceLower, upper, sources: [configured] });
    const [result] = await collector.collect([configured]);
    const window = { lower: sourceLower, upper };
    return { ...result, requests, checkpoint: stageCapture({}, [configured], [result], window).checkpoint };
  };
  const complete = await collect(12);
  assert.deepEqual(complete.requests, [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(complete.health.coverage, { lower: sourceLower, upper });
  assert.equal(complete.checkpoint.source_upper[source.id], upper);
  const incomplete = await collect(6);
  assert.equal(incomplete.health.status, 'ok');
  assert.equal(incomplete.health.page_limit, 6);
  assert.equal(incomplete.health.requested_coverage_lower, sourceLower);
  assert.equal(incomplete.health.stop_reason, 'page_cap_exhausted');
  assert.equal(incomplete.health.coverage, null);
  assert.equal(incomplete.checkpoint.source_upper[source.id], undefined);
  assert(sourceHealth(incomplete.health, source).health_reasons.includes('pagination_coverage_unverified'));
  const partialArticles = sourceHealth({ status: 'ok', selected_url: source.url, article_errors: [{ code: 'timeout' }] }, source);
  assert.equal(partialArticles.effective_status, 'warning');
  assert(partialArticles.health_reasons.includes('article_fetch_error'));
});
