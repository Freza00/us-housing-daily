import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createCollector } from '../lib/sources.mjs';
import { stageCapture } from '../lib/collection-checkpoint.mjs';
import { sourceHealth } from '../lib/editorial-coverage.mjs';
import { selectItems, isMortgageRateStory, isBenchmarkRateStory, isObservedRateSentence, isQualifiedLeadRateStory } from '../lib/editorial.mjs';
import { dedupe, parseFeed, parseFeedDetailed } from '../lib/news-core.mjs';
import { freezeEditorEvidence, bindEditorialEvidence } from '../lib/editor-evidence.mjs';
import { assembleDailyEdition, DAILY_WRITING_POLICY, LEGACY_DAILY_WRITING_POLICY } from '../lib/daily-edition.mjs';
import { usHolidaysInWindow, usFederalHolidaysForYear } from '../lib/release-calendar.mjs';
import { etMidnight } from '../lib/calendar.mjs';
import { runPipeline } from '../lib/pipeline.mjs';
import { validateIssue, assertDailyLeadRate } from '../lib/issue-contract.mjs';
import { openIssueStore, ruleDigest } from '../lib/issue-store.mjs';
import { restoreCheckpoint } from '../lib/artifact-recovery.mjs';
import { pushCandidate, gitCommand } from '../lib/publication.mjs';
import { verifyArchives, parseVerifyArchivesArgs, runVerifyArchivesCli } from '../verify-archives.mjs';
import { sandbox, sample, modelDecision, modelEvidence, fakeClient } from './helpers.mjs';

const exec = promisify(execFile);

function rssXml(entries) {
  return `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed</title>${entries.map(e =>
    `<item><title>${e.title}</title><link>${e.link}</link>${e.published_at ? `<pubDate>${new Date(e.published_at).toUTCString()}</pubDate>` : ''}<description>${e.description}</description></item>`
  ).join('')}</channel></rss>`;
}

const longBody = 'U.S. housing inventory rose 12% year-over-year across major metropolitan areas while mortgage applications eased slightly according to updated national brokerage data and lender disclosures.';

test('watermark-driven WordPress RSS pagination proves continuous ordered coverage and never advances source_upper on pinned, out-of-order, or truncated pages', async () => {
  const upper = Date.parse('2026-11-30T05:00:00+08:00');
  const lower = Date.parse('2026-11-27T05:00:00+08:00');
  const source = { id: 'hw', name: 'HW', url: 'https://example.com/feed/', family: 'hw', region: 'national', tier: 'A', weight: 9, tags: ['housing'], rss_max_pages: 3 };
  const p1 = [
    { title: 'Sunday mortgage rate outlook for US buyers', link: 'https://example.com/a1', published_at: Date.parse('2026-11-28T18:00:00Z'), description: longBody },
    { title: 'Friday afternoon builder sentiment update', link: 'https://example.com/a2', published_at: Date.parse('2026-11-27T06:00:00Z'), description: longBody }
  ];
  const p2 = [
    { title: 'Thursday evening housing demand breakdown', link: 'https://example.com/a3', published_at: Date.parse('2026-11-27T01:00:00Z'), description: longBody },
    { title: 'Wednesday pre-holiday sales baseline report', link: 'https://example.com/a4', published_at: Date.parse('2026-11-26T15:00:00Z'), description: longBody }
  ];

  // Clean descending pagination crossing sourceLower certifies coverage and advances source_upper.
  const requested = [];
  const collector = createCollector({
    sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async url => {
      requested.push(url);
      if (url.includes('paged=2')) return new Response(rssXml(p2), { status: 200, headers: { 'content-type': 'application/rss+xml' } });
      return new Response(rssXml(p1), { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    }
  });
  const [clean] = await collector.collect([source]);
  assert.deepEqual(requested, ['https://example.com/feed/', 'https://example.com/feed/?paged=2']);
  assert.equal(clean.items.length, 4);
  assert.equal(clean.health.pages_fetched, 2);
  assert.equal(clean.health.stop_reason, 'date_horizon');
  assert.equal(clean.health.coverage_basis, 'ordered_date_horizon');
  assert.deepEqual(clean.health.coverage, { lower, upper });
  const stagedClean = stageCapture({}, [source], [clean], { lower, upper });
  assert.equal(stagedClean.checkpoint.source_upper.hw, upper);

  // Zero extra requests when page 1 is descending and already crosses sourceLower.
  const requestedFast = [];
  const collectorFast = createCollector({
    sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async url => { requestedFast.push(url); return new Response(rssXml([...p1, ...p2]), { status: 200 }); }
  });
  const [fast] = await collectorFast.collect([source]);
  assert.deepEqual(requestedFast, ['https://example.com/feed/']);
  assert.deepEqual(fast.health.coverage, { lower, upper });

  // P0 #1 counterexample A: pinned old post at top of page 1 must NOT block page 2 or advance source_upper.
  const pinnedP1 = [
    { title: 'Pinned evergreen guide from last month', link: 'https://example.com/pinned', published_at: Date.parse('2026-10-15T12:00:00Z'), description: longBody },
    ...p1
  ];
  const pinnedReqs = [];
  const pinnedCol = createCollector({
    sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async url => {
      pinnedReqs.push(url);
      if (url.includes('paged=2')) return new Response(rssXml(p2), { status: 200 });
      if (url.includes('paged=3')) return new Response(rssXml([]), { status: 200 });
      return new Response(rssXml(pinnedP1), { status: 200 });
    }
  });
  const [pinnedRes] = await pinnedCol.collect([source]);
  assert(pinnedReqs.includes('https://example.com/feed/?paged=2'));
  assert(pinnedRes.items.some(it => it.link === 'https://example.com/a3'));
  assert.equal(pinnedRes.health.coverage, null);
  assert.equal(pinnedRes.health.coverage_basis, 'unverified');
  const stagedPinned = stageCapture({ source_upper: { hw: lower } }, [source], [pinnedRes], { lower, upper });
  assert.equal(stagedPinned.checkpoint.source_upper.hw, lower);

  // P0 #1 counterexample B: page 2 mixes an old post + new post while page 3 still has an in-window story.
  const mixedP2 = [
    { title: 'Older featured post on page 2', link: 'https://example.com/old-p2', published_at: Date.parse('2026-11-20T12:00:00Z'), description: longBody },
    { title: 'In-window story after pinned item on page 2', link: 'https://example.com/in-p2', published_at: Date.parse('2026-11-27T04:00:00Z'), description: longBody }
  ];
  const p3 = [
    { title: 'In-window story rescued from page 3', link: 'https://example.com/in-p3', published_at: Date.parse('2026-11-27T02:00:00Z'), description: longBody },
    { title: 'Older baseline on page 3', link: 'https://example.com/old-p3', published_at: Date.parse('2026-11-25T12:00:00Z'), description: longBody }
  ];
  const mixedReqs = [];
  const mixedCol = createCollector({
    sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async url => {
      mixedReqs.push(url);
      if (url.includes('paged=2')) return new Response(rssXml(mixedP2), { status: 200 });
      if (url.includes('paged=3')) return new Response(rssXml(p3), { status: 200 });
      return new Response(rssXml(p1), { status: 200 });
    }
  });
  const [mixedRes] = await mixedCol.collect([source]);
  assert.deepEqual(mixedReqs, ['https://example.com/feed/', 'https://example.com/feed/?paged=2', 'https://example.com/feed/?paged=3']);
  assert(mixedRes.items.some(it => it.link === 'https://example.com/in-p3'));
  assert.equal(mixedRes.health.stop_reason, 'out_of_order');
  assert.equal(mixedRes.health.coverage, null);
  assert.equal(mixedRes.health.coverage_basis, 'unverified');
  const stagedMixed = stageCapture({ source_upper: { hw: lower } }, [source], [mixedRes], { lower, upper });
  assert.equal(stagedMixed.checkpoint.source_upper.hw, lower);

  // Page cap exhausted, duplicate page, and empty page keep items but record stop_reason and freeze source_upper.
  const pageCapP2 = [
    { title: 'Mid Friday update A', link: 'https://example.com/c1', published_at: Date.parse('2026-11-27T05:00:00Z'), description: longBody }
  ];
  const pageCapP3 = [
    { title: 'Early Friday update B still above sourceLower', link: 'https://example.com/c2', published_at: Date.parse('2026-11-27T03:00:00Z'), description: longBody }
  ];
  for (const [mode, expectedStop] of [['cap', 'page_cap_exhausted'], ['duplicate', 'duplicate_page'], ['empty', 'empty_page']]) {
    const col = createCollector({
      sources: [source], now: upper + 60000, upper, lower,
      fetchImpl: async url => {
        if (url.includes('paged=2')) {
          if (mode === 'duplicate') return new Response(rssXml(p1), { status: 200 });
          if (mode === 'empty') return new Response(rssXml([]), { status: 200 });
          return new Response(rssXml(pageCapP2), { status: 200 });
        }
        if (url.includes('paged=3')) return new Response(rssXml(pageCapP3), { status: 200 });
        return new Response(rssXml(p1), { status: 200 });
      }
    });
    const [res] = await col.collect([source]);
    assert.equal(res.health.status, 'ok');
    assert.equal(res.health.stop_reason, expectedStop);
    assert.equal(res.health.coverage, null);
    assert.equal(res.health.coverage_basis, 'unverified');
    const staged = stageCapture({ source_upper: { hw: lower } }, [source], [res], { lower, upper });
    assert.equal(staged.checkpoint.source_upper.hw, lower);
  }
});

test('RSS pagination surfaces page 2 WAF errors in diagnostics, avoids cross-page 304 boundary drift, and upgrades duplicate links by quality', async () => {
  const upper = Date.parse('2026-11-30T05:00:00+08:00');
  const lower = Date.parse('2026-11-27T05:00:00+08:00');
  const source = { id: 'hw', name: 'HW', url: 'https://example.com/feed/?cat=1', family: 'hw', region: 'national', tier: 'A', weight: 9, tags: ['housing'], rss_max_pages: 3 };
  const p1 = [
    { title: 'Sunday mortgage rate note for US buyers', link: 'https://example.com/a1', published_at: Date.parse('2026-11-28T18:00:00Z'), description: longBody },
    { title: 'Friday builder sentiment note for markets', link: 'https://example.com/a2', published_at: Date.parse('2026-11-27T06:00:00Z'), description: longBody }
  ];

  // Page 1 200 + Page 2 AWS WAF 202 keeps page 1 items while recording error in diagnostics and blocking coverage.
  const wafCol = createCollector({
    sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async url => {
      if (url.includes('paged=2')) return new Response('<html><script src="https://token.awswaf.com/challenge.js"></script></html>', { status: 202, headers: { 'x-amzn-waf-action': 'challenge' } });
      return new Response(rssXml(p1), { status: 200 });
    }
  });
  const [wafRes] = await wafCol.collect([source]);
  assert.equal(wafRes.items.length, 2);
  assert.equal(wafRes.health.stop_reason, 'pagination_error');
  assert.equal(wafRes.health.coverage, null);
  assert.equal(wafRes.health.coverage_basis, 'unverified');
  assert.equal(wafRes.health.attempt_errors.length, 1);
  assert.equal(wafRes.health.attempt_errors[0].code, 'waf_challenge');
  assert.equal(wafRes.health.pagination_errors[0].page, 2);
  assert.equal(wafRes.health.page_trace[1].status, 'error');
  const evaluated = sourceHealth(wafRes.health, source);
  assert.equal(evaluated.effective_status, 'warning');
  assert(evaluated.health_reasons.includes('pagination_error'));
  assert(evaluated.health_reasons.includes('waf_challenge'));

  // Cross-page 304 consistency: when page 1 changes vs prior cache, page 2 must NOT send If-None-Match.
  const p2Url = 'https://example.com/feed/?cat=1&paged=2';
  const cache = {
    docs: {
      [source.url]: {
        well_formed: true,
        items: [{ ...p1[1], extraction: 'rss' }],
        raw_entries: [{ title: p1[1].title, link: p1[1].link, published_at: p1[1].published_at }],
        final_url: source.url, etag: '"p1-old"', checked_at: upper - 3600000
      },
      [p2Url]: {
        well_formed: true,
        items: [{ title: 'Stale cached page 2', link: 'https://example.com/old-2', published_at: Date.parse('2026-11-26T10:00:00Z'), description: longBody, extraction: 'rss' }],
        raw_entries: [{ title: 'Stale cached page 2', link: 'https://example.com/old-2', published_at: Date.parse('2026-11-26T10:00:00Z') }],
        final_url: p2Url, etag: '"p2-old"', checked_at: upper - 3600000
      }
    }
  };
  const headersSeen = {};
  const p2Fresh = [
    { title: 'Shifted item that moved from page 1 to page 2', link: 'https://example.com/shifted', published_at: Date.parse('2026-11-27T01:00:00Z'), description: longBody },
    { title: 'Older item crossing sourceLower', link: 'https://example.com/old-2', published_at: Date.parse('2026-11-26T10:00:00Z'), description: longBody }
  ];
  const shiftCol = createCollector({
    cache, sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async (url, opts) => {
      headersSeen[url] = opts.headers;
      if (url.includes('paged=2')) return new Response(rssXml(p2Fresh), { status: 200, headers: { etag: '"p2-new"' } });
      return new Response(rssXml(p1), { status: 200, headers: { etag: '"p1-new"' } });
    }
  });
  const [shiftRes] = await shiftCol.collect([source]);
  assert.equal(headersSeen[source.url]['If-None-Match'], '"p1-old"');
  assert.equal(headersSeen[p2Url]['If-None-Match'], undefined);
  assert(shiftRes.items.some(it => it.link === 'https://example.com/shifted'));
  assert.deepEqual(shiftRes.health.coverage, { lower, upper });

  // Duplicate canonical link across pages upgrades weak/undated page 1 entry with better page 2 content.
  const weakP1 = [
    { title: 'Short teaser headline on page one', link: 'https://example.com/dup', published_at: 0, description: 'Short' },
    { title: 'Valid newer item on page one', link: 'https://example.com/a1', published_at: Date.parse('2026-11-28T18:00:00Z'), description: longBody }
  ];
  const richP2 = [
    { title: 'Complete headline for duplicate article', link: 'https://example.com/dup', published_at: Date.parse('2026-11-27T10:00:00Z'), description: longBody },
    { title: 'Second page unique item', link: 'https://example.com/a4', published_at: Date.parse('2026-11-26T15:00:00Z'), description: longBody }
  ];
  const dupCol = createCollector({
    sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async url => {
      if (url.includes('paged=2')) return new Response(rssXml(richP2), { status: 200 });
      if (url.includes('paged=3')) return new Response(rssXml([]), { status: 200 });
      return new Response(rssXml(weakP1), { status: 200 });
    }
  });
  const [dupRes] = await dupCol.collect([source]);
  const upgraded = dupRes.items.find(it => it.link === 'https://example.com/dup');
  assert.equal(upgraded.published_at, Date.parse('2026-11-27T10:00:00Z'));
  assert.equal(upgraded.description, longBody);
  assert.equal(dupRes.health.page_trace[1].upgraded_items, 1);
});

test('HTTP 202 strictly distinguishes AWS WAF challenges from generic non-content 202 responses', async () => {
  const source = { id: 'trd', name: 'TRD', url: 'https://trd.invalid/feed/', family: 'trd', region: 'national', tier: 'A', weight: 8, tags: ['mixed-asset'] };
  const wafCol = createCollector({
    sources: [source], now: Date.now(),
    fetchImpl: async () => new Response('<html><script src="https://token.awswaf.com/challenge.js"></script></html>', { status: 202, headers: { 'content-type': 'text/html', 'x-amzn-waf-action': 'challenge' } })
  });
  const [{ health: wafHealth }] = await wafCol.collect([source]);
  assert.equal(wafHealth.status, 'error');
  assert.equal(wafHealth.primary_error?.code, 'waf_challenge');
  assert.match(wafHealth.error, /HTTP 202 WAF challenge/);

  // Short generic 202 without WAF header/fingerprint must be http_202, NOT waf_challenge.
  const short202Col = createCollector({
    sources: [source], now: Date.now(),
    fetchImpl: async () => new Response('<html><body>Accepted queued job</body></html>', { status: 202, headers: { 'content-type': 'text/html' } })
  });
  const [{ health: shortHealth }] = await short202Col.collect([source]);
  assert.equal(shortHealth.status, 'error');
  assert.equal(shortHealth.primary_error?.code, 'http_202');

  // Long 202 (> 8 KB) without WAF fingerprint must ALSO be rejected as http_202 instead of parsed as article body.
  const long202Col = createCollector({
    sources: [source], now: Date.now(),
    fetchImpl: async () => new Response('<html><body>' + 'Queued placeholder response content. '.repeat(400) + '</body></html>', { status: 202, headers: { 'content-type': 'text/html' } })
  });
  const [{ health: longHealth }] = await long202Col.collect([source]);
  assert.equal(longHealth.status, 'error');
  assert.equal(longHealth.primary_error?.code, 'http_202');
});

test('HTML directory collector tracks live/304/cached fetches separately, exposes canary failures, and enforces exact consecutive circuit breaking', async () => {
  const upper = Date.parse('2026-11-30T05:00:00+08:00');
  const lower = Date.parse('2026-11-27T05:00:00+08:00');
  const oldDate = Date.parse('2026-11-15T12:00:00Z');
  const listHtml = `<html><body>${[1, 2, 3, 4, 5, 6].map(n => `<a href="/report-${n}">Monthly Housing Market Report Number ${n}</a>`).join('')}</body></html>`;
  const articleHtml = n => `<html><head><meta property="article:published_time" content="2026-11-15T12:00:00Z"></head><body><article><h1>Monthly Housing Market Report Number ${n}</h1><p>${longBody}</p></article></body></html>`;
  const makeCache = () => ({
    docs: Object.fromEntries([1, 2, 3, 4, 5, 6].map(n => [`https://pub.invalid/report-${n}`, {
      article: { title: `Monthly Housing Market Report Number ${n}`, description: longBody, published_at: oldDate, date_precision: 'timestamp', canonical: `https://pub.invalid/report-${n}`, content_hash: 'h' + n, access: 'public', extraction: 'semantic' },
      final_url: `https://pub.invalid/report-${n}`,
      checked_at: upper - 86400000
    }]))
  });
  const source = { id: 'pub', name: 'Pub', url: 'https://pub.invalid/reports', type: 'html', include: '/report-\\d+', family: 'pub', region: 'national', tier: 'B', weight: 8, tags: ['housing'], is_research: true, max_articles: 4 };

  // Healthy canary (index 0 live 200) reuses cache for reports 2..4 with accurate counters.
  const fetched = [];
  const collector = createCollector({
    cache: makeCache(), sources: [source], now: upper + 1000, upper, lower,
    fetchImpl: async url => {
      fetched.push(url);
      if (url.endsWith('/reports')) return new Response(listHtml, { status: 200 });
      return new Response(articleHtml(url.at(-1)), { status: 200 });
    }
  });
  const [{ items, health }] = await collector.collect([source]);
  assert.equal(health.status, 'ok');
  assert.equal(items.length, 4);
  assert.equal(health.live_articles, 1);
  assert.equal(health.cached_articles, 3);
  assert.equal(health.fetched_articles, 1);
  assert.equal(health.processed_articles, 4);
  assert.equal(health.canary_error, null);
  assert.deepEqual(fetched, ['https://pub.invalid/reports', 'https://pub.invalid/report-1']);

  // Canary 403 must disable stale cache masking and expose canary_failed / access_blocked cleanly.
  const canaryBlockedReqs = [];
  const canaryBlockedCol = createCollector({
    cache: makeCache(), sources: [{ ...source, max_articles: 6 }], now: upper + 1000, upper, lower,
    fetchImpl: async url => {
      canaryBlockedReqs.push(url);
      if (url.endsWith('/reports')) return new Response(listHtml, { status: 200 });
      return new Response('Forbidden', { status: 403 });
    }
  });
  const [{ items: cbItems, health: cbHealth }] = await canaryBlockedCol.collect([{ ...source, max_articles: 6 }]);
  assert.equal(cbItems.length, 0);
  assert.equal(cbHealth.status, 'unreadable');
  assert.equal(cbHealth.stop_reason, 'access_blocked');
  assert.equal(cbHealth.canary_error?.code, 'http_403');
  assert.equal(cbHealth.cached_articles, 0);
  assert.equal(cbHealth.fetched_articles, 3);
  assert.equal(canaryBlockedReqs.length, 4); // 1 listing + exact 3 consecutive 403s
  const cbEval = sourceHealth(cbHealth, source);
  assert(cbEval.health_reasons.includes('canary_failed'));
  assert(cbEval.health_reasons.includes('access_blocked'));

  // Canary 403 while articles 2..4 succeed live reports canary_failed warning and withholds coverage.
  const partialCanaryCol = createCollector({
    cache: makeCache(), sources: [source], now: upper + 1000, upper, lower,
    fetchImpl: async url => {
      if (url.endsWith('/reports')) return new Response(listHtml, { status: 200 });
      if (url.endsWith('/report-1')) return new Response('Forbidden', { status: 403 });
      return new Response(articleHtml(url.at(-1)), { status: 200 });
    }
  });
  const [{ items: pcItems, health: pcHealth }] = await partialCanaryCol.collect([source]);
  assert.equal(pcItems.length, 3);
  assert.equal(pcHealth.live_articles, 3);
  assert.equal(pcHealth.cached_articles, 0);
  assert.equal(pcHealth.canary_error?.code, 'http_403');
  assert.equal(pcHealth.coverage, null);
  const pcEval = sourceHealth(pcHealth, source);
  assert.equal(pcEval.effective_status, 'warning');
  assert(pcEval.health_reasons.includes('canary_failed'));

  // Non-consecutive error sequence 403 -> 500 -> 429 -> 403 -> 200 must NOT trip circuit breaker.
  const statuses = { '1': 403, '2': 500, '3': 429, '4': 403, '5': 200, '6': 200 };
  const nonConsecCol = createCollector({
    sources: [{ ...source, max_articles: 6 }], now: upper + 1000, upper, lower,
    fetchImpl: async url => {
      if (url.endsWith('/reports')) return new Response(listHtml, { status: 200 });
      const n = url.at(-1);
      if (statuses[n] === 200) return new Response(articleHtml(n), { status: 200 });
      return new Response('err', { status: statuses[n] });
    }
  });
  const [{ items: ncItems, health: ncHealth }] = await nonConsecCol.collect([{ ...source, max_articles: 6 }]);
  assert.equal(ncHealth.stop_reason, undefined);
  assert.equal(ncItems.length, 2);
  assert.equal(ncHealth.live_articles, 2);
});

test('selectItems enforces current-window multi-family guard, required-research-then-importance spillover sorting, and benchmark lead priority', () => {
  const upper = Date.parse('2026-11-30T05:00:00+08:00');
  const lower = Date.parse('2026-11-27T05:00:00+08:00');
  const make = (id, family, opts = {}) => ({
    ...sample(id, opts.published_at ?? (upper - 3600000)),
    source_id: opts.source_id || family,
    source_family: family,
    is_research: !!opts.is_research,
    required_source: !!opts.required_source,
    rate_benchmark: !!opts.rate_benchmark,
    ...(opts.rate_fallback_origin ? { rate_fallback_origin: opts.rate_fallback_origin } : {}),
    ...(opts.late_discovery ? { late_discovery: true } : {}),
    ...(opts.title ? { title: opts.title } : {}),
    ...(opts.description ? { description: opts.description } : {}),
    score: opts.score ?? 10
  });
  const dec = (id, section, imp = 4) => ({ id, keep: true, importance: imp, section, tags: [section === 'cre' ? 'multifamily' : 'housing', 'national'], duplicate_of: null, reason: 'ok' });

  // 1) Replay 2026-11-30 sparse scenario with genuine multi-source current-window coverage.
  const sparseItems = [
    ...Array.from({ length: 9 }, (_, i) => make(`other-${i}`, `pub-${i}`)),
    make('rn-1', 'realtor-com', { source_id: 'realtor-news' }),
    make('rn-2', 'realtor-com', { source_id: 'realtor-news' }),
    make('rn-3', 'realtor-com', { source_id: 'realtor-news' }),
    make('rr-1', 'realtor-com', { source_id: 'realtor-research', is_research: true, required_source: true }),
    make('rn-4', 'realtor-com', { source_id: 'realtor-news' })
  ];
  const sparseDecisions = [
    ...Array.from({ length: 9 }, (_, i) => dec(`other-${i}`, 'national', 4)),
    dec('rn-1', 'cre', 4), dec('rn-2', 'cre', 4), dec('rn-3', 'national', 4),
    dec('rr-1', 'sunbelt', 3), dec('rn-4', 'national', 3)
  ];
  const strict = selectItems(sparseItems, sparseDecisions, { limit: 20, sourceCap: 3 });
  assert.equal(strict.items.length, 12);
  const rescued = selectItems(sparseItems, sparseDecisions, { limit: 26, sourceCap: 3, spareSourceCap: 5, spareTarget: 20, windowLower: lower });
  assert.equal(rescued.items.length, 14);
  assert.equal(rescued.source_counts['realtor-com'], 5);
  assert.equal(rescued.items[12].id, 'rr-1');
  assert.equal(rescued.items[13].id, 'rn-4');

  // 2) P1 #4 counterexample A: 1 live publisher + 1 archived rate + 1 old backlog must NOT unlock 3->5 spillover!
  const mixedOutageItems = [
    make('arch-rate', 'mortgage-news-daily', { rate_benchmark: true, rate_fallback_origin: 'archive', published_at: lower - 86400000, title: 'Mortgage Rates Hold at 7.30%' }),
    make('backlog-1', 'old-pub', { late_discovery: true, published_at: lower - 172800000 }),
    ...Array.from({ length: 5 }, (_, i) => make(`live-${i}`, 'only-live-pub'))
  ];
  const mixedOutageDecs = mixedOutageItems.map(it => dec(it.id, 'national', 4));
  const noSpill = selectItems(mixedOutageItems, mixedOutageDecs, { limit: 26, sourceCap: 3, spareSourceCap: 5, spareTarget: 20, windowLower: lower, pinMortgageRate: true });
  assert.equal(noSpill.source_counts['only-live-pub'], 3);
  assert.equal(noSpill.items.length, 5); // 1 archived rate + 1 backlog + 3 capped live items (NOT 5 live items)

  // Frozen liveWindowFamilies < 3 also blocks spillover.
  const frozenBlocked = selectItems(sparseItems, sparseDecisions, { limit: 26, sourceCap: 3, spareSourceCap: 5, spareTarget: 20, liveWindowFamilies: ['pub-0', 'realtor-com'] });
  assert.equal(frozenBlocked.source_counts['realtor-com'], 3);

  // 3) P1 #4 counterexample B: in slot 19->20 spillover, 5-star news beats non-required 3-star research from same family;
  // required 3-star research still beats 5-star news.
  const base16 = Array.from({ length: 16 }, (_, i) => make(`b-${i}`, `f-${i}`));
  const cappedNews5 = make('cap-news-5', 'cap-fam');
  const cappedRes3 = make('cap-res-3', 'cap-fam', { is_research: true, required_source: false });
  const cappedReqRes3 = make('cap-req-res-3', 'cap-fam', { is_research: true, required_source: true });
  const famTop3 = [make('cap-1', 'cap-fam'), make('cap-2', 'cap-fam'), make('cap-3', 'cap-fam')];
  const slot19NewsVsRes = selectItems(
    [...base16, ...famTop3, cappedNews5, cappedRes3],
    [...base16.map(it => dec(it.id, 'national', 4)), ...famTop3.map(it => dec(it.id, 'national', 5)), dec('cap-news-5', 'national', 5), dec('cap-res-3', 'national', 3)],
    { limit: 26, sourceCap: 3, spareSourceCap: 5, spareTarget: 20, windowLower: lower }
  );
  assert.equal(slot19NewsVsRes.items.length, 20);
  assert.equal(slot19NewsVsRes.items[19].id, 'cap-news-5');

  const slot19ReqWins = selectItems(
    [...base16, ...famTop3, cappedNews5, cappedReqRes3],
    [...base16.map(it => dec(it.id, 'national', 4)), ...famTop3.map(it => dec(it.id, 'national', 5)), dec('cap-news-5', 'national', 5), dec('cap-req-res-3', 'national', 3)],
    { limit: 26, sourceCap: 3, spareSourceCap: 5, spareTarget: 20, windowLower: lower }
  );
  assert.equal(slot19ReqWins.items[19].id, 'cap-req-res-3');

  // 4) 5-star required research exemption (4th item) + spillover (5th item) + duplicate policy event exclusion.
  const fomcTs = Date.parse('2026-11-28T19:00:00Z');
  const fomc1 = {
    ...make('fomc-1', 'pub-0', { published_at: fomcTs, title: 'Federal Reserve issues FOMC statement' }),
    link: 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261128a.htm',
    description: 'The Committee decided to maintain the target range for the federal funds rate at 3.75 to 4.00 percent on November 28, 2026.'
  };
  const fomcDup = {
    ...make('fomc-dup', 'cap-fam', { published_at: fomcTs + 3600000, title: 'Federal Reserve holds benchmark rate steady after November meeting' }),
    description: 'The Federal Reserve kept the target range for the federal funds rate at 3.75 to 4.00 percent on November 28, 2026.'
  };
  const req5 = make('req-5', 'cap-fam', { is_research: true, required_source: true });
  const extra5th = make('extra-5', 'cap-fam');
  const combo = selectItems(
    [fomc1, make('p1', 'pub-1'), make('p2', 'pub-2'), ...famTop3, req5, fomcDup, extra5th],
    [dec('fomc-1', 'national', 5), dec('p1', 'national', 4), dec('p2', 'national', 4), ...famTop3.map(it => dec(it.id, 'national', 4)), dec('req-5', 'national', 5), dec('fomc-dup', 'national', 4), dec('extra-5', 'national', 3)],
    { limit: 26, sourceCap: 3, spareSourceCap: 5, spareTarget: 20, windowLower: lower }
  );
  assert.equal(combo.source_counts['cap-fam'], 5);
  assert(combo.items.some(it => it.id === 'req-5'));
  assert(combo.items.some(it => it.id === 'extra-5'));
  assert(!combo.items.some(it => it.id === 'fomc-dup'));
  assert(combo.exclusions.some(x => x.id === 'fomc-dup' && x.reason === 'duplicate_event'));
  assert.equal(combo.exceptions.length, 2);

  // 5) P0 #2 benchmark lead sort: newer 4-star benchmark MUST beat older 5-star benchmark.
  const older5 = make('pmms-old', 'freddie', { source_id: 'freddie-pmms', rate_benchmark: true, published_at: upper - 3 * 86400000, title: 'Freddie Mac PMMS 30-Year Fixed Mortgage Rate', description: 'Freddie Mac PMMS reports 30-year fixed mortgage rates averaged 6.45% across the United States housing market.' });
  const newer4 = make('mnd-new', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: upper - 3600000, title: 'Mortgage News Daily 30-Year Fixed Mortgage Rate', description: 'Mortgage News Daily reports 30-year fixed mortgage rates edged lower to 6.38% across the United States housing market.' });
  const leadSort = selectItems([older5, newer4], [dec('pmms-old', 'national', 5), dec('mnd-new', 'national', 4)], { limit: 20, pinMortgageRate: true });
  assert.equal(leadSort.items[0].id, 'mnd-new');
});

function makeRateArchiveItem(id, sourceId, publishedAt, rateText = '7.30%') {
  return {
    id,
    source_id: sourceId,
    source_name: sourceId === 'mnd-rates' ? 'Mortgage News Daily -- Rate Watch' : 'Freddie Mac PMMS',
    source_tier: 'A',
    source_weight: 10,
    source_tags: ['housing', 'rates'],
    region: 'national',
    rate_benchmark: true,
    source_family: sourceId === 'mnd-rates' ? 'mortgage-news-daily' : 'freddie-mac',
    is_research: true,
    required_source: false,
    mutable: false,
    title: `30-Year Fixed Mortgage Rates Hold at ${rateText}`,
    link: `https://rates.invalid/${id}`,
    canonical: `https://rates.invalid/${id}`,
    final_url: `https://rates.invalid/${id}`,
    description: `Benchmark survey reports the average top-tier 30-year fixed mortgage rate held at ${rateText} across the United States housing market with steady lender lock volumes ahead of the holiday.`,
    published_at: publishedAt,
    date_precision: 'timestamp',
    extraction: 'semantic',
    access: 'public',
    evidence_status: 'article',
    title_zh: '旧标题', summary_zh: '旧摘要', impact: 'neutral', section: 'national', editorial_protocol: 'evidence-refs-v2'
  };
}

function rateAwareClient({ rejectGeneric = false, failPrimaryRateCard = false } = {}) {
  let writerCalls = 0;
  return {
    usage: [],
    async call(_system, user, options) {
      const input = JSON.parse(user);
      if (Array.isArray(input)) {
        return options.validate({
          decisions: input.map(it => {
            if (rejectGeneric && /forecast/i.test(it.title)) return { id: it.id, keep: false, duplicate_of: null, reason: 'generic forecast rejected' };
            return modelDecision(it.id, { importance: 4, topics: /mortgage rate/i.test(it.title) ? ['rates'] : [] });
          })
        });
      }
      if (input.review_target) return options.validate({ status: 'pass', issues: [], items: [] });
      writerCalls++;
      return options.validate({
        items: input.items.map(it => {
          const badLead = failPrimaryRateCard && it.id === '1';
          return {
            id: it.id,
            title_zh: /mortgage rate/i.test(it.title) ? '30 年期固定按揭利率维持在 7.30%' : '美国住宅市场最新动态',
            summary_zh: badLead ? '利率飙升至 99%。' : (/mortgage rate/i.test(it.title) ? '最新基准显示美国 30 年期固定按揭平均利率维持在 7.30%。' : '美国住宅销售增长 5%。'),
            impact: 'neutral',
            ...modelEvidence(it)
          };
        }),
        executive_summary: {
          sentences: [{ text: failPrimaryRateCard ? '美国住宅销售增长 5%。' : '美国 30 年期按揭利率维持在 7.30%。', text_en: failPrimaryRateCard ? 'US housing sales rose 5%.' : 'US 30-year mortgage rates held at 7.30%.', item_ids: [failPrimaryRateCard ? '2' : input.items[0].id] }]
        },
        themes: []
      });
    },
    get writerCalls() { return writerCalls; }
  };
}

test('pinned mortgage rate pipeline handles weak pending shadow, generic forecast rejection, corrupt archives, disabled source config, separate funnel counts, and rate_reserve_only backup', async t => {
  const upper = Date.parse('2026-11-27T05:00:00+08:00');
  const lower = Date.parse('2026-11-26T05:00:00+08:00');
  const ratePublished = Date.parse('2026-11-25T20:00:00Z');
  const baseSources = [
    { id: 'a', required: true, family: 'a', region: 'national', tier: 'A', weight: 8, tags: ['housing'] },
    { id: 'mnd-rates', rate_benchmark: true, is_research: true, family: 'mortgage-news-daily', region: 'national', tier: 'A', weight: 10, tags: ['housing', 'rates'] },
    { id: 'freddie-pmms', rate_benchmark: true, is_research: true, family: 'freddie-mac', region: 'national', tier: 'A', weight: 10, tags: ['housing', 'rates'] }
  ];

  // Scenario A: weak pending same-ID item + corrupt newer archive (items: {}) + generic rate forecast rejected by editor
  // MUST upgrade from valid older archive, separate archive funnel counts, and publish benchmark at items[0]!
  {
    const root = await sandbox(t);
    const env = { PUBLISH_NOW: '2026-11-27T01:00:00Z', NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
    await fs.mkdir(path.join(root, 'data'), { recursive: true });
    await fs.mkdir(path.join(root, 'state'), { recursive: true });
    const rateId = 'mnd-rate-1125';
    const goodArchiveRate = makeRateArchiveItem(rateId, 'mnd-rates', ratePublished, '7.30%');
    // Corrupt newer archives that must be skipped without crashing:
    await fs.writeFile(path.join(root, 'data/2026-11-26.json'), JSON.stringify({ date: '2026-11-26', items: {} }));
    await fs.writeFile(path.join(root, 'data/2026-11-25.json'), '{not valid json');
    await fs.writeFile(path.join(root, 'data/2026-11-24.json'), JSON.stringify({ date: '2026-11-24', items: [goodArchiveRate] }));
    await fs.writeFile(path.join(root, 'state/seen.json'), JSON.stringify([{ id: rateId, shown_date: '2026-11-24' }]));
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: baseSources }));
    const weakPendingCopy = { ...goodArchiveRate, description: 'Too short body.', evidence_status: 'insufficient', acquisition_window: { lower, upper } };
    const genericForecast = { ...sample('generic-forecast', upper - 3600000), source_id: 'a', source_family: 'a', title: 'Mortgage rate forecast for next spring from brokers', description: 'Analysts released a speculative mortgage rate forecast for next year across the U.S. housing market without citing any current benchmark survey figures or lender rates.' };
    const regularNews = { ...sample('regular-story', upper - 7200000), source_id: 'a', source_family: 'a' };
    await fs.writeFile(path.join(root, 'state/collection-checkpoint.json'), JSON.stringify({
      schema_version: 1, daily_upper: lower, source_upper: { a: lower, 'mnd-rates': lower, 'freddie-pmms': lower },
      observed_ids: [rateId], initialized_sources: ['a', 'mnd-rates', 'freddie-pmms'],
      pending: { schema_version: 3, window: { lower: ratePublished, upper }, cutoff_upper: upper, items: [weakPendingCopy], source_health: [] }
    }));
    const collector = {
      cache: {},
      collect: async () => [
        { items: [genericForecast, regularNews], health: { id: 'a', required: true, status: 'ok', articles: 2, undated: 0, coverage: { lower, upper } } },
        { items: [], health: { id: 'mnd-rates', status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } },
        { items: [], health: { id: 'freddie-pmms', status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } }
      ],
      enrich: async items => items
    };
    const payload = await runPipeline('daily', { root, env, collector, client: rateAwareClient({ rejectGeneric: true }) });
    validateIssue(payload);
    assert.equal(payload.writing_policy, DAILY_WRITING_POLICY);
    assert.equal(payload.items[0].id, rateId);
    assert.equal(payload.items[0].section, 'national');
    assert.equal(payload._diagnostics.source_funnel['mnd-rates'].evidence_ok, 0);
    assert.equal(payload._diagnostics.source_funnel['mnd-rates'].archive_fallback_admitted, 1);
    assert.equal(payload._diagnostics.source_funnel['mnd-rates'].archive_fallback_published, 1);
    assert.equal(payload._diagnostics.rate_fallback_audit.skipped_archives.length, 2);
    assert.equal(payload._diagnostics.us_holiday?.holidays?.[0]?.name, 'Thanksgiving Day');
  }

  // Scenario B: disabled benchmark source in config/sources.json MUST NOT publish from prior archive,
  // and mandatory daily-pool-v2 contract rejects publishing without a lead rate.
  {
    const root = await sandbox(t);
    const env = { PUBLISH_NOW: '2026-11-27T01:00:00Z', NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
    await fs.mkdir(path.join(root, 'data'), { recursive: true });
    await fs.mkdir(path.join(root, 'state'), { recursive: true });
    const rateId = 'mnd-disabled-1125';
    await fs.writeFile(path.join(root, 'data/2026-11-26.json'), JSON.stringify({ date: '2026-11-26', items: [makeRateArchiveItem(rateId, 'mnd-rates', ratePublished)] }));
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({
      sources: [
        baseSources[0],
        { ...baseSources[1], mode: 'disabled' }
      ]
    }));
    const regularNews = { ...sample('regular-only', upper - 3600000), source_id: 'a', source_family: 'a' };
    const collector = {
      cache: {},
      collect: async () => [{ items: [regularNews], health: { id: 'a', required: true, status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } }],
      enrich: async items => items
    };
    await assert.rejects(
      runPipeline('daily', { root, env, collector, client: rateAwareClient() }),
      /Daily issue must place the latest mortgage rate story first/
    );
  }

  // Scenario C: two archived benchmarks -> backup benchmark becomes rate_reserve_only (does NOT take slot 1..19 when
  // primary succeeds, and rescues items[0] if primary rate card fails writing!).
  {
    const root = await sandbox(t);
    const env = { PUBLISH_NOW: '2026-11-27T01:00:00Z', NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
    await fs.mkdir(path.join(root, 'data'), { recursive: true });
    await fs.mkdir(path.join(root, 'state'), { recursive: true });
    const mndRate = makeRateArchiveItem('mnd-lead', 'mnd-rates', ratePublished, '7.30%');
    const pmmsBackup = makeRateArchiveItem('pmms-backup', 'freddie-pmms', ratePublished - 86400000, '7.30%');
    await fs.writeFile(path.join(root, 'data/2026-11-26.json'), JSON.stringify({ date: '2026-11-26', items: [mndRate, pmmsBackup] }));
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: baseSources }));
    const regularNews = { ...sample('regular-only', upper - 3600000), source_id: 'a', source_family: 'a' };
    const collector = {
      cache: {},
      collect: async () => [
        { items: [regularNews], health: { id: 'a', required: true, status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } },
        { items: [], health: { id: 'mnd-rates', status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } },
        { items: [], health: { id: 'freddie-pmms', status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } }
      ],
      enrich: async items => items
    };
    const payload = await runPipeline('daily', { root, env, collector, client: rateAwareClient() });
    validateIssue(payload);
    assert.equal(payload.items.length, 2); // primary rate + regular news ONLY (pmms-backup stayed in reserve!)
    assert.equal(payload.items[0].id, 'mnd-lead');
    assert(!payload.items.some(it => it.id === 'pmms-backup'));
  }

  // Scenario C2: when primary rate card fails writing, frozen rate_reserve_only benchmark rescues items[0]!
  {
    const root = await sandbox(t);
    const env = { PUBLISH_NOW: '2026-11-27T01:00:00Z', NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
    await fs.mkdir(path.join(root, 'data'), { recursive: true });
    await fs.mkdir(path.join(root, 'state'), { recursive: true });
    const mndRate = makeRateArchiveItem('mnd-lead', 'mnd-rates', ratePublished, '7.30%');
    const pmmsBackup = makeRateArchiveItem('pmms-backup', 'freddie-pmms', ratePublished - 86400000, '7.30%');
    await fs.writeFile(path.join(root, 'data/2026-11-26.json'), JSON.stringify({ date: '2026-11-26', items: [mndRate, pmmsBackup] }));
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: baseSources }));
    const regularNews = { ...sample('regular-only', upper - 3600000), source_id: 'a', source_family: 'a' };
    const collector = {
      cache: {},
      collect: async () => [
        { items: [regularNews], health: { id: 'a', required: true, status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } },
        { items: [], health: { id: 'mnd-rates', status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } },
        { items: [], health: { id: 'freddie-pmms', status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } }
      ],
      enrich: async items => items
    };
    const payload = await runPipeline('daily', { root, env, collector, client: rateAwareClient({ failPrimaryRateCard: true }) });
    validateIssue(payload);
    assert.equal(payload.items.length, 2);
    assert.equal(payload.items[0].id, 'pmms-backup');
    assert.deepEqual(payload._diagnostics.writing_plan.replacements, [{ deferred_id: 'mnd-lead', published_id: 'pmms-backup' }]);
  }

  // Scenario D: assertDailyLeadRate rejects daily-pool-v2 & post-2026-11-30 missing rate, while preserving legacy 2026-11-27 daily-pool-v1.
  const noRateItems = [{ id: 'news-1', section: 'national', title: 'Homebuilder starts rise in November' }];
  assert.throws(() => assertDailyLeadRate({ kind: 'daily', date: '2026-11-27', writing_policy: DAILY_WRITING_POLICY, items: noRateItems }), /no verified national mortgage rate story/);
  assert.throws(() => assertDailyLeadRate({ kind: 'daily', date: '2026-12-01', writing_policy: LEGACY_DAILY_WRITING_POLICY, items: noRateItems }), /no verified national mortgage rate story/);
  assert.doesNotThrow(() => assertDailyLeadRate({ kind: 'daily', date: '2026-11-27', writing_policy: LEGACY_DAILY_WRITING_POLICY, items: noRateItems }));
});

test('mid-flight rule change preserves incompatible-revision and publication rule-change protections (migration rehearsal)', async t => {
  const root = await sandbox(t);
  const stateDir = path.join(root, 'state');
  const upper = Date.parse('2026-11-30T05:00:00+08:00');
  const currentRules = await ruleDigest();
  const oldRules = '0'.repeat(64);

  // 1) Old-rules prepared checkpoint cannot silently resume under new rules.
  const oldStore = await openIssueStore(stateDir, { kind: 'daily', period: '2026-11-30', upper, revision: 1, rules: oldRules, model: 'gpt-6.2-sol' });
  await oldStore.put('prepared', { snapshot: { items: [] } });
  await assert.rejects(
    openIssueStore(stateDir, { kind: 'daily', period: '2026-11-30', upper, revision: 1, rules: currentRules, model: 'gpt-6.2-sol' }),
    /Frozen issue is incompatible/
  );
  await assert.rejects(
    restoreCheckpoint({
      root, stateDir, kind: 'daily', period: '2026-11-30', upper, rules: currentRules, model: 'gpt-6.2-sol',
      repo: 'Freza00/us-housing-daily', revision: 1,
      gh: async () => Buffer.from('[]')
    }),
    /Checkpoint identity or rule version mismatch/
  );

  // 2) Old-rules ready bundle cannot push onto origin/main once scripts/lib/ changed after base.producer_commit.
  const seed = path.join(root, 'seed'), remote = path.join(root, 'remote.git'), producer = path.join(root, 'producer');
  await fs.mkdir(seed, { recursive: true });
  await gitCommand(seed, ['init', '-b', 'main']);
  for (const dir of ['data', 'state', 'config', 'public', 'scripts/lib']) await fs.mkdir(path.join(seed, dir), { recursive: true });
  await fs.writeFile(path.join(seed, '.gitignore'), '.tmp/\nstate/issues/\nstate/collection-cache.json\nstate/source-cache.json\nstate/llm-cache/\nstate/llm-diagnostics/\n');
  await fs.writeFile(path.join(seed, 'config/sources.json'), JSON.stringify({ sources: [{ id: 'a', required: true }] }));
  await fs.writeFile(path.join(seed, 'scripts/lib/sources.mjs'), '// v1\n');
  await fs.writeFile(path.join(seed, 'public/index.html'), '<script id="initial-data" type="application/json">{}</script>');
  await gitCommand(seed, ['add', '.']);
  await gitCommand(seed, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'seed v1']);
  const baseCommit = await gitCommand(seed, ['rev-parse', 'HEAD']);
  await gitCommand(root, ['init', '--bare', remote]);
  await gitCommand(seed, ['remote', 'add', 'origin', remote]);
  await gitCommand(seed, ['push', 'origin', 'main']);
  await gitCommand(root, ['--git-dir', remote, 'symbolic-ref', 'HEAD', 'refs/heads/main']);
  await gitCommand(root, ['clone', remote, producer]);
  const at = new Date('2026-10-28T00:30:00Z');
  const env = { PUBLISH_NOW: at.toISOString(), PIPELINE_UNTIL: 'ready', GITHUB_SHA: baseCommit, NEWS_DATA_DIR: path.join(producer, 'data'), NEWS_STATE_DIR: path.join(producer, 'state') };
  const sourceItem = { ...sample('saved-story', Date.parse('2026-10-27T20:00:00Z')), source_id: 'a', source_family: 'a' };
  const collector = { cache: {}, enrich: async x => x, collect: async () => [{ items: [sourceItem], health: { id: 'a', required: true, status: 'ok', articles: 1, undated: 0, coverage: { lower: Date.parse('2026-10-26T21:00:00Z'), upper: Date.parse('2026-10-27T21:00:00Z') } } }] };
  await runPipeline('daily', { root: producer, env, collector, client: fakeClient() });
  const bundle = JSON.parse(await fs.readFile(path.join(producer, 'state/issues/daily/2026-10-28/r1/ready.json')));
  // New code lands on main while old bundle was prepared.
  await fs.writeFile(path.join(seed, 'scripts/lib/sources.mjs'), '// v2 hardened rules\n');
  await gitCommand(seed, ['add', '.']);
  await gitCommand(seed, ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'deploy v2 rules']);
  await gitCommand(seed, ['push', 'origin', 'main']);
  const headBefore = await gitCommand(seed, ['rev-parse', 'origin/main']);
  await assert.rejects(pushCandidate(bundle, { root: producer, now: at }), /Generation rules changed since candidate was prepared/);
  assert.equal(await gitCommand(seed, ['rev-parse', 'origin/main']), headBefore);
});

test('US holiday window detection covers cross-year observed holidays, exact half-open boundaries, softened Chinese banner copy, and new diagnostic reason labels', async () => {
  const holidays2026 = usFederalHolidaysForYear(2026);
  assert.equal(holidays2026.find(h => h.name === 'Thanksgiving Day')?.date, '2026-11-26');
  assert.equal(holidays2026.find(h => h.name === 'Day After Thanksgiving (Black Friday)')?.date, '2026-11-27');
  assert.equal(holidays2026.find(h => h.name === 'Independence Day')?.date, '2026-07-03');

  // 2026-11-26 Thu issue (ET Tue 16:00 -> Wed 16:00): NOT Thanksgiving yet.
  assert.equal(usHolidaysInWindow({ lower: Date.parse('2026-11-25T05:00:00+08:00'), upper: Date.parse('2026-11-26T05:00:00+08:00') }), null);
  const fri = usHolidaysInWindow({ lower: Date.parse('2026-11-26T05:00:00+08:00'), upper: Date.parse('2026-11-27T05:00:00+08:00') });
  assert.deepEqual(fri?.holidays.map(h => h.date), ['2026-11-26']);
  const mon = usHolidaysInWindow({ lower: Date.parse('2026-11-27T05:00:00+08:00'), upper: Date.parse('2026-11-30T05:00:00+08:00') });
  assert.deepEqual(mon?.holidays.map(h => h.date), ['2026-11-27']);
  assert.deepEqual(usHolidaysInWindow({ lower: Date.parse('2026-09-07T05:00:00+08:00'), upper: Date.parse('2026-09-08T05:00:00+08:00') })?.holidays.map(h => h.name), ['Labor Day']);
  assert.equal(usHolidaysInWindow({ lower: Date.parse('2026-09-08T05:00:00+08:00'), upper: Date.parse('2026-09-09T05:00:00+08:00') }), null);

  // Cross-year observed New Year's Day (2028-01-01 Sat -> observed 2027-12-31 Fri): returns exactly 1 entry.
  const nye2027 = usHolidaysInWindow({ lower: Date.parse('2027-12-31T05:00:00+08:00'), upper: Date.parse('2028-01-01T05:00:00+08:00') });
  assert.equal(nye2027?.holidays.length, 1);
  assert.equal(nye2027?.holidays[0].date, '2027-12-31');

  // Exact half-open boundary checks: noonET === window.upper is excluded; noonET === window.lower is included.
  const thanksgivingNoon = etMidnight('2026-11-26') + 12 * 3600000;
  assert.equal(usHolidaysInWindow({ lower: thanksgivingNoon - 86400000, upper: thanksgivingNoon }), null);
  assert.deepEqual(usHolidaysInWindow({ lower: thanksgivingNoon, upper: thanksgivingNoon + 86400000 })?.holidays.map(h => h.date), ['2026-11-26']);

  // Frontend rendering check (ZH + EN) and diagnostic reason labels.
  const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
  const between = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));
  const ctx = vm.createContext({ currentLang: 'zh', currentMode: 'daily', activeLoad: {period: '2026-09-08'}, windowBanner: {}, periodWindowText: () => '' });
  vm.runInContext(between('const I18N', 'const LANG_STORAGE_KEY'), ctx);
  vm.runInContext(between('function formatBjRecoveryDate(', 'function escapeHtml('), ctx);
  vm.runInContext(between('function renderWindowBanner(', 'function isCurrentLoad('), ctx);
  ctx.t = () => vm.runInContext('I18N[currentLang]', ctx);
  const data = { items: [], _diagnostics: { window_hours: 72, us_holiday: mon } };
  ctx.renderWindowBanner(data);
  assert.equal(ctx.windowBanner.hidden, false);
  assert.match(ctx.windowBanner.textContent, /72 小时，窗口包含感恩节次日（黑色星期五），假日期间通常发稿较少/);
  assert.doesNotMatch(ctx.windowBanner.textContent, /属正常现象|更早时间窗/);
  ctx.currentLang = 'en';
  ctx.renderWindowBanner(data);
  assert.match(ctx.windowBanner.textContent, /72-hour window includes Day After Thanksgiving/);
  assert.doesNotMatch(ctx.windowBanner.textContent, /\p{Script=Han}/u);
  for (const key of ['waf_challenge', 'http_202', 'pagination_error', 'canary_failed', 'access_blocked']) {
    assert.match(app, new RegExp(key + ':'));
  }
});

test('verifyArchives catches filename-vs-period mismatch, corrupt JSON, missing CLI args, empty scans, --allow-new-passing, and symlinked CLI invocation', async t => {
  const root = await sandbox(t);
  await fs.mkdir(path.join(root, 'data'), { recursive: true });
  // Empty scan fails explicitly in CLI.
  await assert.rejects(runVerifyArchivesCli(['--root', root]), /No archive files scanned/);

  // Strict CLI arg parsing rejects missing flag values and unknown flags.
  assert.throws(() => parseVerifyArchivesArgs(['--baseline']), /Missing value for --baseline/);
  assert.throws(() => parseVerifyArchivesArgs(['--baseline', '--write', 'x.json']), /Missing value for --baseline/);
  assert.throws(() => parseVerifyArchivesArgs(['--write']), /Missing value for --write/);
  assert.throws(() => parseVerifyArchivesArgs(['--unknown']), /Unknown argument/);

  // Copy a real valid v2 archive under its own date AND under a mismatched date filename.
  const valid23 = JSON.parse(await fs.readFile(new URL('../../data/2026-11-23.json', import.meta.url), 'utf8'));
  await fs.writeFile(path.join(root, 'data/2026-11-23.json'), JSON.stringify(valid23));
  await fs.writeFile(path.join(root, 'data/2026-11-25.json'), JSON.stringify(valid23)); // mismatched period!
  await fs.writeFile(path.join(root, 'data/2026-11-20.json'), '{broken json');

  const scan = await verifyArchives({ root });
  assert.equal(scan.total, 3);
  assert.equal(scan.results['data/2026-11-23.json'], 'OK');
  assert.match(scan.results['data/2026-11-25.json'], /Issue period mismatch/);
  assert.match(scan.results['data/2026-11-20.json'], /^Invalid JSON:/);
  assert.equal(scan.json_errors, 1);
  assert.equal(scan.v2_failed, 1);

  // --allow-new-passing accepts a brand-new passing archive while rejecting regressions or failing new archives.
  const cleanRoot = await sandbox(t);
  await fs.mkdir(path.join(cleanRoot, 'data'), { recursive: true });
  await fs.writeFile(path.join(cleanRoot, 'data/2026-11-23.json'), JSON.stringify(valid23));
  const base = await verifyArchives({ root: cleanRoot });
  const valid24 = JSON.parse(await fs.readFile(new URL('../../data/2026-11-24.json', import.meta.url), 'utf8'));
  await fs.writeFile(path.join(cleanRoot, 'data/2026-11-24.json'), JSON.stringify(valid24));
  assert.equal((await verifyArchives({ root: cleanRoot, baseline: base.results })).diffs.length, 1);
  assert.equal((await verifyArchives({ root: cleanRoot, baseline: base.results, allowNewPassing: true })).diffs.length, 0);

  // Symlinked CLI invocation executes properly (macOS /tmp symlink safety).
  const linkDir = path.join(root, 'symlink-check');
  await fs.symlink(fileURLToPath(new URL('..', import.meta.url)), linkDir);
  const { stdout } = await exec(process.execPath, [path.join(linkDir, 'verify-archives.mjs'), '--root', cleanRoot]);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.total, 2);
  assert.equal(parsed.v2_passed, 2);
  assert.equal(parsed.v2_failed, 0);
});

test('Round 2 regressions: RSS partial overlap, timestamp tie boundary, and cross-run 304 cache cannot falsely advance source_upper', async () => {
  const upper = Date.parse('2026-11-30T05:00:00+08:00');
  const lower = Date.parse('2026-11-27T05:00:00+08:00');
  const source = { id: 'hw', name: 'HW', url: 'https://example.com/feed/', family: 'hw', region: 'national', tier: 'A', weight: 9, tags: ['housing'], rss_max_pages: 3 };

  // 1) Partial duplicate [a,b,c] + [b,d] skips c and loses x -> must NOT certify coverage or advance source_upper.
  const p1 = [
    { title: 'Item A newest mortgage update on page one', link: 'https://example.com/a', published_at: Date.parse('2026-11-28T18:00:00Z'), description: longBody },
    { title: 'Item B middle mortgage update on page one', link: 'https://example.com/b', published_at: Date.parse('2026-11-28T12:00:00Z'), description: longBody },
    { title: 'Item C tail mortgage update on page one', link: 'https://example.com/c', published_at: Date.parse('2026-11-28T06:00:00Z'), description: longBody }
  ];
  const badOverlapP2 = [
    p1[1], // duplicate b without tail c!
    { title: 'Item D older baseline below sourceLower', link: 'https://example.com/d', published_at: Date.parse('2026-11-26T15:00:00Z'), description: longBody }
  ];
  const overlapCol = createCollector({
    sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async url => url.includes('paged=2') ? new Response(rssXml(badOverlapP2)) : url.includes('paged=3') ? new Response(rssXml([])) : new Response(rssXml(p1))
  });
  const [overlapRes] = await overlapCol.collect([source]);
  assert.equal(overlapRes.health.coverage, null);
  assert.equal(overlapRes.health.coverage_basis, 'unverified');
  assert.equal(overlapRes.health.page_trace[1].overlap_valid, false);
  assert.equal(stageCapture({ source_upper: { hw: lower } }, [source], [overlapRes], { lower, upper }).checkpoint.source_upper.hw, lower);

  // 2) Same-second tie across page boundary (page 2 fresh item === page 1 tail) and exact tail === sourceLower must not certify.
  const tieP2 = [
    { title: 'Item X exact same second as page one tail', link: 'https://example.com/tie', published_at: Date.parse('2026-11-28T06:00:00Z'), description: longBody },
    { title: 'Item D older baseline below sourceLower', link: 'https://example.com/d', published_at: Date.parse('2026-11-26T15:00:00Z'), description: longBody }
  ];
  const tieCol = createCollector({
    sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async url => url.includes('paged=2') ? new Response(rssXml(tieP2)) : url.includes('paged=3') ? new Response(rssXml([])) : new Response(rssXml(p1))
  });
  const [tieRes] = await tieCol.collect([source]);
  assert.equal(tieRes.health.coverage, null);
  assert.equal(stageCapture({ source_upper: { hw: lower } }, [source], [tieRes], { lower, upper }).checkpoint.source_upper.hw, lower);

  const exactLowerP1 = [
    { title: 'Item A newest update above lower bound', link: 'https://example.com/a', published_at: Date.parse('2026-11-28T18:00:00Z'), description: longBody },
    { title: 'Item at exact sourceLower second boundary', link: 'https://example.com/exact', published_at: lower, description: longBody }
  ];
  const exactCol = createCollector({
    sources: [{ ...source, rss_max_pages: 1 }], now: upper + 60000, upper, lower,
    fetchImpl: async () => new Response(rssXml(exactLowerP1))
  });
  const [exactRes] = await exactCol.collect([{ ...source, rss_max_pages: 1 }]);
  assert.equal(exactRes.health.coverage, null);

  // 3) Cross-run 304 cache mismatch: page 1 refreshes with 200 (same links) while page 2 has an unrelated cache 30s old.
  // Page 2 MUST NOT send If-None-Match; only a genuine same-run 304 chain may send conditional headers.
  const p2Url = 'https://example.com/feed/?paged=2';
  const crossRunCache = {
    docs: {
      [source.url]: { items: p1.map(it => ({ ...it, extraction: 'rss' })), final_url: source.url, etag: '"p1"', checked_at: upper - 7 * 86400000, pagination_run_id: 'old-run-1' },
      [p2Url]: { items: [{ title: 'Stale page 2 from another run', link: 'https://example.com/stale', published_at: Date.parse('2026-11-26T15:00:00Z'), description: longBody, extraction: 'rss' }], final_url: p2Url, etag: '"p2"', checked_at: upper + 30000, pagination_run_id: 'other-run-2' }
    }
  };
  const seenHeaders = {};
  const p2Clean = [
    { title: 'Recovered item X previously hidden by stale 304', link: 'https://example.com/x', published_at: Date.parse('2026-11-27T12:00:00Z'), description: longBody },
    { title: 'Older item D crossing below sourceLower', link: 'https://example.com/d', published_at: Date.parse('2026-11-26T15:00:00Z'), description: longBody }
  ];
  const crossCol = createCollector({
    cache: crossRunCache, sources: [source], now: upper + 60000, upper, lower,
    fetchImpl: async (url, opts) => {
      seenHeaders[url] = opts.headers;
      if (url.includes('paged=2')) return new Response(rssXml(p2Clean), { status: 200, headers: { etag: '"p2-fresh"' } });
      return new Response(rssXml(p1), { status: 200, headers: { etag: '"p1-fresh"' } });
    }
  });
  const [crossRes] = await crossCol.collect([source]);
  assert.equal(seenHeaders[p2Url]['If-None-Match'], undefined);
  assert(crossRes.items.some(it => it.link === 'https://example.com/x'));
  assert.deepEqual(crossRes.health.coverage, { lower, upper });

  // Next run on the SAME collector cache where page 1 returns 304: page 2 now shares pagination_run_id and MAY send If-None-Match!
  const secondHeaders = {};
  const sameRunCol = createCollector({
    cache: crossCol.cache, sources: [source], now: upper + 120000, upper, lower,
    fetchImpl: async (url, opts) => {
      secondHeaders[url] = opts.headers;
      return new Response(null, { status: 304 });
    }
  });
  const [sameRunRes] = await sameRunCol.collect([source]);
  assert.equal(secondHeaders[p2Url]['If-None-Match'], '"p2-fresh"');
  assert.deepEqual(sameRunRes.health.coverage, { lower, upper });
});

test('Round 2 regressions: HTTP 200 canary soft-block disables cache masking and HTTP 202 handles comments and non-WAF challenge.js', async () => {
  const upper = Date.parse('2026-11-30T05:00:00+08:00');
  const lower = Date.parse('2026-11-27T05:00:00+08:00');
  const oldDate = Date.parse('2026-11-15T12:00:00Z');
  const listHtml = `<html><body>${[1, 2, 3].map(n => `<a href="/report-${n}">Monthly Housing Market Report Number ${n}</a>`).join('')}</body></html>`;
  const cache = {
    docs: Object.fromEntries([1, 2, 3].map(n => [`https://pub.invalid/report-${n}`, {
      article: { title: `Monthly Housing Market Report Number ${n}`, description: longBody, published_at: oldDate, date_precision: 'timestamp', canonical: `https://pub.invalid/report-${n}`, content_hash: 'h' + n, access: 'public', extraction: 'semantic' },
      final_url: `https://pub.invalid/report-${n}`, checked_at: upper - 86400000
    }]))
  };
  const source = { id: 'pub', name: 'Pub', url: 'https://pub.invalid/reports', type: 'html', include: '/report-\\d+', family: 'pub', region: 'national', tier: 'B', weight: 8, tags: ['housing'], is_research: true, max_articles: 3 };
  const fetched = [];
  const col = createCollector({
    cache, sources: [source], now: upper + 1000, upper, lower,
    fetchImpl: async url => {
      fetched.push(url);
      if (url.endsWith('/reports')) return new Response(listHtml, { status: 200 });
      return new Response('<html><body>Access denied</body></html>', { status: 200 });
    }
  });
  const [{ health }] = await col.collect([source]);
  assert.equal(health.canary_error?.code, 'insufficient_evidence');
  assert.equal(health.cached_articles, 0);
  assert.equal(health.live_articles, 0);
  assert.equal(health.status, 'unreadable');
  assert.equal(fetched.length, 4); // listing + all 3 probed live (no stale cache masking)

  // Non-WAF 202 with generic /assets/challenge.js must be http_202, NOT waf_challenge.
  const rssSource = { id: 's', name: 'S', url: 'https://s.invalid/feed/', family: 's', region: 'national', tier: 'A', weight: 8, tags: ['housing'] };
  const [{ health: h1 }] = await createCollector({
    sources: [rssSource], now: upper,
    fetchImpl: async () => new Response('<html><script src="/assets/challenge.js"></script></html>', { status: 202 })
  }).collect([rssSource]);
  assert.equal(h1.primary_error?.code, 'http_202');

  // Explicit AWS WAF header + HTML comment containing <!-- <rss> --> must be waf_challenge, NOT empty_feed.
  const [{ health: h2 }] = await createCollector({
    sources: [rssSource], now: upper,
    fetchImpl: async () => new Response('<!-- <rss> --><html><body>Verify</body></html>', { status: 202, headers: { 'x-amzn-waf-action': 'challenge' } })
  }).collect([rssSource]);
  assert.equal(h2.primary_error?.code, 'waf_challenge');
});

test('Round 2 regressions: forecast cannot displace benchmark, post-11/30 omission fails validateIssue, dedupe keeps newer same-source benchmarks, promoted reserve works across 5 cold stages, items:[null] survives, and reserve respects family caps', async t => {
  // 1) Generic forecast headline is rejected by isMortgageRateStory.
  assert.equal(isMortgageRateStory({ title: 'Mortgage rate forecast for spring' }), false);
  assert.equal(isMortgageRateStory({ title: 'Where will mortgage rates go in 2027?' }), false);
  assert.equal(isMortgageRateStory({ title: 'Mortgage rates hold near 5% this week' }), true);
  assert.equal(isMortgageRateStory({ source_id: 'mnd-rates', rate_benchmark: true, title: 'Mortgage Rates Move Slightly Lower' }), true);
  assert.equal(isMortgageRateStory({ source_id: 'mnd-rates', rate_benchmark: true, title: 'Mortgage rates could stay above 6% next year' }), false);

  // 2) Same-source different-URL identical-title benchmarks survive dedupe; regular ties keep newer published_at.
  const dupTitle = 'Thirty Year Fixed Mortgage Rates Hold Steady Across National Lenders';
  const bOld = { ...makeRateArchiveItem('b-old', 'mnd-rates', 1000), title: dupTitle, link: 'https://mnd.invalid/1' };
  const bNew = { ...makeRateArchiveItem('b-new', 'mnd-rates', 2000), title: dupTitle, link: 'https://mnd.invalid/2' };
  assert.equal(dedupe([bOld, bNew]).length, 2);
  const regOld = { ...sample('r-old', 1000), title: dupTitle, link: 'https://news.invalid/1', source_weight: 8 };
  const regNew = { ...sample('r-new', 2000), title: dupTitle, link: 'https://news.invalid/2', source_weight: 8 };
  assert.deepEqual(dedupe([regOld, regNew]).map(x => x.id), ['r-new']);

  // 3) Post-2026-11-30 validateIssue cannot be bypassed by omitting writing_policy / editorial_protocol.
  const forgedDec1 = {
    schema_version: 2, kind: 'daily', date: '2026-12-01', publication_status: 'complete',
    window: { lower: Date.parse('2026-11-30T05:00:00+08:00'), upper: Date.parse('2026-12-01T05:00:00+08:00'), date: '2026-12-01' },
    items: [{ id: 'x', published_at: Date.parse('2026-11-30T12:00:00Z'), section: 'national', title: 'US housing financing outlook', title_zh: '住房融资展望', summary_zh: '报告显示销售增长 5%。', impact: 'neutral', evidence_quote: 'The report shows housing sales rose 5%.' }],
    executive_summary: { text: '报告显示销售增长 5%。', sentences: [{ text: '报告显示销售增长 5%。', item_ids: ['x'] }] }
  };
  assert.throws(() => validateIssue(forgedDec1), /requires daily-pool-v2/);

  // 4) Forecast kept by editor + archived benchmark rejected by editor + 40-day-old backlog + items:[null] in prior archive:
  // benchmark STILL wins items[0], and items:[null] does NOT crash prepared or ready!
  const upper = Date.parse('2026-11-27T05:00:00+08:00');
  const lower = Date.parse('2026-11-26T05:00:00+08:00');
  const ratePublished = Date.parse('2026-11-25T20:00:00Z');
  const sourcesCfg = [
    { id: 'a', required: true, family: 'a', region: 'national', tier: 'A', weight: 8, tags: ['housing'] },
    { id: 'mnd-rates', rate_benchmark: true, is_research: true, family: 'mortgage-news-daily', region: 'national', tier: 'A', weight: 10, tags: ['housing', 'rates'] },
    { id: 'freddie-pmms', rate_benchmark: true, is_research: true, family: 'freddie-mac', region: 'national', tier: 'A', weight: 10, tags: ['housing', 'rates'] }
  ];
  {
    const root = await sandbox(t);
    const env = { PUBLISH_NOW: '2026-11-27T01:00:00Z', NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
    await fs.mkdir(path.join(root, 'data'), { recursive: true });
    await fs.mkdir(path.join(root, 'state'), { recursive: true });
    const archBench = makeRateArchiveItem('mnd-arch-1125', 'mnd-rates', ratePublished, '7.30%');
    // Corrupt prior archive containing null element alongside valid benchmark:
    await fs.writeFile(path.join(root, 'data/2026-11-26.json'), JSON.stringify({ date: '2026-11-26', items: [null, archBench] }));
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: sourcesCfg }));
    const oldBacklog40d = { ...makeRateArchiveItem('mnd-40d-old', 'mnd-rates', upper - 40 * 86400000, '6.90%'), acquisition_window: { lower: upper - 41 * 86400000, upper: upper - 39 * 86400000 } };
    const forecast = { ...sample('forecast-kept', upper - 3600000), source_id: 'a', source_family: 'a', title: 'Mortgage rate forecast for spring', description: 'Analysts released a speculative mortgage rate forecast for next spring across the U.S. housing market showing 5% growth in forecasts.' };
    const collector = {
      cache: {},
      collect: async () => [
        { items: [forecast], health: { id: 'a', required: true, status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } },
        { items: [oldBacklog40d], health: { id: 'mnd-rates', status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } },
        { items: [], health: { id: 'freddie-pmms', status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } }
      ],
      enrich: async items => items
    };
    const client = {
      usage: [],
      async call(_s, user, options) {
        const input = JSON.parse(user);
        if (Array.isArray(input)) {
          return options.validate({
            decisions: input.map(it => it.title.includes('7.30%')
              ? { id: it.id, keep: false, duplicate_of: null, reason: 'prior archived data' }
              : modelDecision(it.id, { importance: 4, topics: ['rates'] }))
          });
        }
        if (input.review_target) return options.validate({ status: 'pass', issues: [], items: [] });
        return options.validate({
          items: input.items.map(it => ({
            id: it.id,
            title_zh: it.title.includes('7.30%') ? '30 年期固定按揭利率维持在 7.30%' : '春季按揭利率展望',
            summary_zh: it.title.includes('7.30%') ? '最新基准显示美国 30 年期固定按揭平均利率维持在 7.30%。' : '分析师预测春季增长 5%。',
            impact: 'neutral', ...modelEvidence(it)
          })),
          executive_summary: { sentences: [{ text: '美国 30 年期按揭利率维持在 7.30%。', text_en: 'US 30-year mortgage rates held at 7.30%.', item_ids: ['1'] }] },
          themes: []
        });
      }
    };
    const payload = await runPipeline('daily', { root, env, collector, client });
    validateIssue(payload);
    assert.equal(payload.items[0].id, 'mnd-arch-1125');
    assert.equal(payload._diagnostics.rate_pin.method, 'evidence_rebound');
  }

  // 5) 5-stage cold resume when backup archive reserve (rate_reserve_only) becomes the SOLE primary item:
  // rate_reserve_only MUST be stripped so writer sees no reserve:true and executive_summary succeeds (summary_status: 'available')!
  {
    const root = await sandbox(t);
    const baseEnv = { PUBLISH_NOW: '2026-11-27T01:00:00Z', NEWS_DATA_DIR: path.join(root, 'data'), NEWS_STATE_DIR: path.join(root, 'state') };
    await fs.mkdir(path.join(root, 'data'), { recursive: true });
    await fs.mkdir(path.join(root, 'state'), { recursive: true });
    const pmmsBackup = makeRateArchiveItem('pmms-sole-promoted', 'freddie-pmms', ratePublished - 86400000, '7.30%');
    await fs.writeFile(path.join(root, 'data/2026-11-26.json'), JSON.stringify({ date: '2026-11-26', items: [pmmsBackup] }));
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: sourcesCfg }));
    // Fresh benchmark has UK scope so editor rejects it as non-us, leaving pmms-sole-promoted as sole primary!
    const liveBenchForeign = { ...makeRateArchiveItem('mnd-foreign', 'mnd-rates', upper - 3600000, '7.10%'), description: 'Benchmark survey reports United Kingdom 30-year mortgage rates held at 7.10% across London lenders with steady borrower demand in England.' };
    const collector = {
      cache: {},
      collect: async () => [
        { items: [], health: { id: 'a', required: true, status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } },
        { items: [liveBenchForeign], health: { id: 'mnd-rates', status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } },
        { items: [], health: { id: 'freddie-pmms', status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } }
      ],
      enrich: async items => items
    };
    const seenWriterInputs = [];
    const client = {
      usage: [],
      async call(_s, user, options) {
        const input = JSON.parse(user);
        if (Array.isArray(input)) {
          return options.validate({
            decisions: input.map(it => it.title.includes('7.10%')
              ? modelDecision(it.id, { market_scope: 'non-us', importance: 4, topics: ['rates'] })
              : modelDecision(it.id, { importance: 4, topics: ['rates'] }))
          });
        }
        if (input.review_target) return options.validate({ status: 'pass', issues: [], items: [] });
        seenWriterInputs.push(input.items);
        return options.validate({
          items: input.items.map(it => ({
            id: it.id, title_zh: '30 年期固定按揭利率维持在 7.30%', summary_zh: '最新基准显示美国 30 年期固定按揭平均利率维持在 7.30%。',
            impact: 'neutral', ...modelEvidence(it)
          })),
          executive_summary: { sentences: [{ text: '美国 30 年期按揭利率维持在 7.30%。', text_en: 'US 30-year mortgage rates held at 7.30%.', item_ids: ['1'] }] },
          themes: []
        });
      }
    };
    for (const stage of ['prepared', 'editor', 'writer', 'reviewer', 'ready']) {
      await runPipeline('daily', { root, env: { ...baseEnv, PIPELINE_UNTIL: stage }, collector, client });
    }
    const readyBundle = JSON.parse(await fs.readFile(path.join(root, 'state/issues/daily/2026-11-27/r1/ready.json'), 'utf8'));
    validateIssue(readyBundle.payload);
    assert.equal(seenWriterInputs[0][0].reserve, undefined);
    assert.equal(readyBundle.payload.items[0].id, 'pmms-sole-promoted');
    assert.equal(readyBundle.payload.items[0].rate_reserve_only, undefined);
    assert.equal(readyBundle.payload.summary_status, 'available');
  }

  // 6) Dual live benchmarks in primary + reserve family-cap audit:
  const makeCard = (id, fam, extra = {}) => ({ id, source_family: fam, section: 'national', tags: ['housing', 'national'], importance: 4, published_at: 2000, title: 'US housing market update ' + id, ...extra });
  const lead1 = makeCard('mnd-1', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: 3000, title: 'MND 30-Year Fixed Mortgage Rates' });
  const live2 = makeCard('pmms-2', 'freddie-mac', { source_id: 'freddie-pmms', rate_benchmark: true, published_at: 2500, title: 'Freddie Mac PMMS Mortgage Rates' });
  const primaryDual = [lead1, live2, makeCard('n3', 'pub-c')];
  const regReserve = makeCard('r4', 'pub-d', { importance: 3 });
  // lead1 fails writing -> surviving live benchmark live2 is promoted to slots[0] and regReserve fills its gap!
  const dualRes = assembleDailyEdition(primaryDual, [...primaryDual, regReserve], [live2, primaryDual[2], regReserve], null, { requireLeadRate: true });
  assert.equal(dualRes.items.length, 3);
  assert.equal(dualRes.items[0].id, 'pmms-2');
  assert.deepEqual(dualRes.writing.replacements, [{ deferred_id: 'mnd-1', published_id: 'r4' }]);

  // Reserve family cap: regular reserve cannot push a family over cap 3; mandatory lead-rate reserve records family_exceptions!
  const f1 = makeCard('f1', 'freddie-mac', { importance: 3 }), f2 = makeCard('f2', 'freddie-mac', { importance: 3 }), f3 = makeCard('f3', 'freddie-mac', { importance: 3 });
  const regF4 = makeCard('f4-reg', 'freddie-mac', { importance: 3 });
  const primaryCap = [lead1, f1, f2, f3, makeCard('other-5', 'other', { importance: 3 })];
  const regOverCap = assembleDailyEdition(primaryCap, [...primaryCap, regF4], [lead1, f1, f2, f3, regF4], null, { allowPartial: true, sourceCap: 3 });
  assert(!regOverCap.items.some(it => it.id === 'f4-reg')); // regular reserve refused to exceed family cap 3

  const pmmsReserve = makeCard('pmms-res', 'freddie-mac', { source_id: 'freddie-pmms', rate_benchmark: true, rate_reserve_only: true, title: 'Freddie Mac PMMS Mortgage Rates' });
  const leadOverCap = assembleDailyEdition([lead1, f1, f2, f3], [lead1, f1, f2, f3, pmmsReserve], [f1, f2, f3, pmmsReserve], null, { requireLeadRate: true, sourceCap: 3 });
  assert.equal(leadOverCap.items[0].id, 'pmms-res');
  assert.deepEqual(leadOverCap.writing.family_exceptions, [{ id: 'pmms-res', family: 'freddie-mac', reason: 'Mandatory mortgage rate lead reserve replacement' }]);

  // 7) Legacy holiday banner templates no longer use overly strong assertions.
  const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /大面积停发|完全归位|largely paused/);
});

test('Round 3 regressions: RSS overlap timestamp drift, XML-commented items, and duplicate page links cannot spoof coverage', async () => {
  const upper = Date.parse('2026-11-30T21:00:00Z');
  const lower = Date.parse('2026-11-27T21:00:00Z');
  const source = { id: 'wp-r3', name: 'WP Round 3', family: 'wp', url: 'https://wp.example.com/feed/', rss_max_pages: 3, tags: ['housing'] };

  // 1) Overlap item c drifts from lower+2h on page 1 to lower-1h on page 2 -> must NOT certify coverage or advance source_upper.
  const driftCollector = createCollector({
    sources: [source], now: upper, upper, lower,
    fetchImpl: async url => {
      const page = new URL(url).searchParams.get('paged') || '1';
      if (page === '1') return new Response(rssXml([
        { title: 'Housing supply update alpha report', link: 'https://wp.example.com/a', published_at: lower + 4 * 3600000, description: longBody },
        { title: 'Housing supply update beta report', link: 'https://wp.example.com/b', published_at: lower + 3 * 3600000, description: longBody },
        { title: 'Housing supply update gamma report', link: 'https://wp.example.com/c', published_at: lower + 2 * 3600000, description: longBody }
      ]), { status: 200, headers: { 'content-type': 'application/rss+xml' } });
      if (page === '2') return new Response(rssXml([
        { title: 'Housing supply update gamma report', link: 'https://wp.example.com/c', published_at: lower - 3600000, description: longBody },
        { title: 'Housing supply update delta report', link: 'https://wp.example.com/d', published_at: lower - 2 * 3600000, description: longBody }
      ]), { status: 200, headers: { 'content-type': 'application/rss+xml' } });
      return new Response(rssXml([
        { title: 'Housing supply update epsilon report', link: 'https://wp.example.com/e', published_at: lower - 3 * 3600000, description: longBody }
      ]), { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    }
  });
  const driftRes = await driftCollector.collect([source]);
  assert.equal(driftRes[0].health.stop_reason, 'overlap_timestamp_mismatch');
  assert.equal(driftRes[0].health.page_trace[1].overlap_reason, 'overlap_timestamp_mismatch');
  assert.equal(driftRes[0].health.coverage, null);
  const driftStage = stageCapture({ source_upper: { 'wp-r3': lower } }, [source], driftRes, { lower, upper }, null, upper);
  assert.equal(driftStage.checkpoint.source_upper['wp-r3'], lower);

  // 2) XML-commented old <item> on page 1 must be stripped so collector paginates to page 2 and fetches real in-window item x.
  const commentCollector = createCollector({
    sources: [source], now: upper, upper, lower,
    fetchImpl: async url => {
      const page = new URL(url).searchParams.get('paged') || '1';
      if (page === '1') {
        const xml = `<?xml version="1.0" encoding="UTF-8"?><!-- <feed> --><rss version="2.0"><channel><title>Feed</title>
          <item><title>Fresh housing update alpha report</title><link>https://wp.example.com/a</link><pubDate>${new Date(lower + 3 * 3600000).toUTCString()}</pubDate><description><![CDATA[${longBody} <!-- keep cdata comment -->]]></description></item>
          <!-- <item><title>Commented archived item spoofing tail</title><link>https://wp.example.com/fake-old</link><pubDate>${new Date(lower - 4 * 3600000).toUTCString()}</pubDate><description>${longBody}</description></item> -->
        </channel></rss>`;
        return new Response(xml, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
      }
      return new Response(rssXml([
        { title: 'Fresh housing update second page report', link: 'https://wp.example.com/x', published_at: lower + 3600000, description: longBody },
        { title: 'Prior week housing update tail report', link: 'https://wp.example.com/old', published_at: lower - 2 * 3600000, description: longBody }
      ]), { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    }
  });
  const commentRes = await commentCollector.collect([source]);
  assert.equal(commentRes[0].health.pages_fetched, 2);
  assert.equal(commentRes[0].health.coverage_basis, 'ordered_date_horizon');
  assert.equal(commentRes[0].health.coverage?.upper, upper);
  assert(commentRes[0].items.some(it => it.link === 'https://wp.example.com/x'));
  assert(!commentRes[0].items.some(it => it.link === 'https://wp.example.com/fake-old'));

  // Direct parseFeed check: preserves CDATA text and ignores commented-out Atom entries.
  const atomXml = `<?xml version="1.0"?><feed><entry><title>Real Atom housing market report</title><link rel="alternate" href="https://example.com/real"/><summary><![CDATA[US housing report 5%]]></summary><published>2026-11-28T10:00:00Z</published></entry><!-- <entry><title>Commented Atom report item</title><link rel="alternate" href="https://example.com/fake"/><summary>Old</summary><published>2026-11-20T10:00:00Z</published></entry> --></feed>`;
  const parsedAtom = parseFeed(atomXml, source);
  assert.equal(parsedAtom.length, 1);
  assert.equal(parsedAtom[0].link, 'https://example.com/real');

  // 3) Duplicate canonical link inside a single RSS page cannot certify coverage.
  const dupCollector = createCollector({
    sources: [source], now: upper, upper, lower,
    fetchImpl: async () => new Response(rssXml([
      { title: 'Housing supply update first copy', link: 'https://wp.example.com/dup', published_at: lower + 2 * 3600000, description: longBody },
      { title: 'Housing supply update duplicate copy', link: 'https://wp.example.com/dup', published_at: lower - 2 * 3600000, description: longBody }
    ]), { status: 200, headers: { 'content-type': 'application/rss+xml' } })
  });
  const dupRes = await dupCollector.collect([source]);
  assert.equal(dupRes[0].health.stop_reason, 'duplicate_links_in_page');
  assert.equal(dupRes[0].health.coverage, null);
});

test('Round 3 regressions: speculative rate headlines, UK/foreign leads, 40-day backlog, single-publisher duplicate benchmarks, and surviving-benchmark cap avoidance', async t => {
  const upper = Date.parse('2026-11-30T21:00:00Z');
  const lower = Date.parse('2026-11-27T21:00:00Z');

  // 1) Speculative / forecast / future-year rate headlines rejected; real observed headlines (including "since May") accepted.
  for (const title of [
    'Mortgage rates could stay above 6% next year',
    'Mortgage rates will remain elevated in 2027',
    'Mortgage rates may stay near 6.5% through spring',
    'Mortgage rates in 2027: what buyers face',
    'Will mortgage rates drop below 6%?',
    'Economists see mortgage rates averaging 6% ahead'
  ]) {
    assert.equal(isMortgageRateStory({ source_id: 'housingwire', title, published_at: upper - 3600000 }), false, 'should reject speculative: ' + title);
  }
  for (const title of [
    'Mortgage rates jump to 7.58% as inflation lifts bond yields',
    'Mortgage rates fall to lowest level since May',
    'Mortgage rates whiplash is in full effect, with jumbo loans shedding 25 bps this week'
  ]) {
    assert.equal(isMortgageRateStory({ source_id: 'housingwire', title, published_at: upper - 3600000 }), true, 'should accept observed: ' + title);
  }

  // 2) Full pipeline on 2026-12-01 refuses speculative-only lead, UK/London lead, and 40-day-old backlog lead.
  const runCase = async (items, editorHandler) => {
    const root = await sandbox(t);
    const dataDir = path.join(root, 'data'), stateDir = path.join(root, 'state');
    const sources = [
      { id: 'mnd-rates', name: 'Mortgage News Daily — Rate Watch', family: 'mnd', tier: 1, weight: 8, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://mnd.invalid/rss' },
      { id: 'freddie-pmms', name: 'Freddie Mac PMMS', family: 'freddie-mac', tier: 1, weight: 10, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://pmms.invalid/' },
      { id: 'a', name: 'Publisher A', family: 'a', tier: 1, weight: 8, is_research: true, tags: ['housing'], url: 'https://a.invalid/rss' }
    ];
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources }, null, 2));
    const collector = {
      cache: {},
      collect: async () => sources.map(src => ({
        items: items.filter(it => it.source_id === src.id),
        health: { id: src.id, status: 'ok', articles: items.filter(it => it.source_id === src.id).length, undated: 0, coverage: { lower, upper } }
      })),
      enrich: async batch => batch
    };
    const client = {
      usage: [],
      call: async (_sys, user, { label, validate }) => {
        const input = JSON.parse(user);
        if (label === 'editor') return validate(editorHandler(input));
        return validate({ items: input.items.map(it => ({ id: it.id, title_zh: '美国住宅动态', summary_zh: '美国住宅市场维持稳健态势。', impact: 'neutral' })),
          executive_summary: { sentences: [{ text: '美国住宅市场维持稳健态势。', text_en: 'US housing market remained steady.', item_ids: ['1'] }] }, themes: [] });
      }
    };
    const env = { PUBLISH_NOW: '2026-12-01T01:00:00Z', NEWS_DATA_DIR: dataDir, NEWS_STATE_DIR: stateDir, PIPELINE_UNTIL: 'ready', LLM_ENDPOINT: 'https://offline.invalid', LLM_API_KEY: 'fixture' };
    return runPipeline('daily', { root, env, collector, client });
  };

  const normalStory = { ...sample('norm-1', upper - 3600000), source_id: 'a', source_family: 'a', title: 'US homebuilder starts rise 5% in November', description: 'National U.S. housing starts climbed 5% across metropolitan areas according to updated Census builder survey disclosures.' };

  // 2a) Speculative "Mortgage rates could stay above 6% next year" fails assertDailyLeadRate.
  const specStory = { ...sample('spec-1', upper - 3600000), source_id: 'a', source_family: 'a', title: 'Mortgage rates could stay above 6% next year', description: 'Analysts noted that U.S. mortgage rates could stay above 6% next year across the United States housing market.' };
  await assert.rejects(
    runCase([specStory, normalStory], input => ({ decisions: input.map(it => modelDecision(it.id, { importance: 4, topics: ['rates'] })) })),
    /Daily issue must place the latest mortgage rate story first/
  );

  // 2b) UK/London rate story rejected by editor is never rebound to market_scope: us (nor allowed via validateIssue).
  const ukRate = { ...sample('uk-rate', upper - 3600000), source_id: 'a', source_family: 'a', title: '30-Year Fixed Mortgage Rates Fall to 5.2% in London', description: 'British borrowers saw 30-year fixed mortgage rates fall to 5.2% this week after Bank of England policy guidance eased lending costs.' };
  await assert.rejects(
    runCase([ukRate, normalStory], input => ({
      decisions: input.map(it => it.title.includes('London')
        ? { id: it.id, keep: false, duplicate_of: null, reason: 'London UK mortgage market, non-US' }
        : modelDecision(it.id, { importance: 4 }))
    })),
    /Daily issue must place the latest mortgage rate story first/
  );
  // Direct editor-evidence & assertDailyLeadRate check on British borrowers / London title.
  const frozenUk = freezeEditorEvidence(ukRate);
  assert.throws(() => bindEditorialEvidence(frozenUk, {
    id: frozenUk.id, keep: true, importance: 4, primary_event: 'market_research_policy', event_evidence_id: 'body-1',
    market_scope: 'us', market_evidence_id: 'body-1', market_role: 'market_policy', geo_evidence: null, tags: ['housing', 'national', 'rates'], duplicate_of: null
  }), /US scope contradicts the selected country/);
  assert.throws(() => assertDailyLeadRate({
    kind: 'daily', date: '2026-12-01', writing_policy: DAILY_WRITING_POLICY, window: { lower, upper },
    items: [{ ...ukRate, section: 'national', market_scope: 'us', market_evidence: ukRate.description, geo_evidence: null }]
  }), /contradicts US market scope/);

  // 2c) Non-benchmark foreign rate from a country outside the denylist (Dublin/Ireland) also cannot be rebound without positive US evidence.
  const irishRate = { ...sample('ie-rate', upper - 3 * 86400000), source_id: 'a', source_family: 'a', title: '30-Year Fixed Mortgage Rates Fall to 3.8% This Week', description: 'Dublin borrowers saw fixed mortgage rates fall to 3.8% this week across major Irish retail mortgage lenders.' };
  await assert.rejects(
    runCase([irishRate, normalStory], input => ({
      decisions: input.map(it => it.title.includes('3.8%')
        ? { id: it.id, keep: false, duplicate_of: null, reason: 'Irish housing market' }
        : modelDecision(it.id, { importance: 4 }))
    })),
    /Daily issue must place the latest mortgage rate story first/
  );

  // 3) 40-day-old benchmark backlog with valid acquisition_window cannot become items[0] when no <=10d rate exists.
  const stale40d = {
    ...sample('mnd-40d', upper - 40 * 86400000),
    source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true,
    title: 'Mortgage Rates Hold at 6.80%',
    description: 'Mortgage News Daily reports U.S. 30-year fixed mortgage rates held at 6.80% across the United States housing market.',
    acquisition_window: { lower: upper - 41 * 86400000, upper: upper - 39 * 86400000 }
  };
  await assert.rejects(
    runCase([stale40d, normalStory], input => ({ decisions: input.map(it => modelDecision(it.id, { importance: 4, topics: ['rates'] })) })),
    /Daily issue must place the latest mortgage rate story first/
  );
  assert.throws(() => assertDailyLeadRate({
    kind: 'daily', date: '2026-12-01', writing_policy: DAILY_WRITING_POLICY, window: { lower, upper },
    items: [{ ...stale40d, section: 'national', market_scope: 'us', market_evidence: stale40d.description, geo_evidence: null }]
  }), /10-day freshness limit/);

  // 4) Two current-window observations from ONE benchmark publisher (mnd-rates) still admit an independent archived freddie-pmms backup into prepared.
  {
    const root = await sandbox(t);
    const dataDir = path.join(root, 'data'), stateDir = path.join(root, 'state');
    const sources = [
      { id: 'mnd-rates', name: 'Mortgage News Daily — Rate Watch', family: 'mnd', tier: 1, weight: 8, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://mnd.invalid/rss' },
      { id: 'freddie-pmms', name: 'Freddie Mac PMMS', family: 'freddie-mac', tier: 1, weight: 10, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://pmms.invalid/' }
    ];
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources }, null, 2));
    const pmmsArch = {
      ...sample('pmms-arch', upper - 4 * 86400000),
      source_id: 'freddie-pmms', source_family: 'freddie-mac', rate_benchmark: true,
      title: 'Freddie Mac PMMS Weekly Mortgage Rates',
      description: 'Freddie Mac PMMS reports U.S. 30-year fixed mortgage rates averaged 6.45% across the United States housing market.'
    };
    await fs.writeFile(path.join(dataDir, '2026-11-26.json'), JSON.stringify({ kind: 'daily', date: '2026-11-26', items: [pmmsArch] }));
    const mnd1 = { ...sample('mnd-live-1', upper - 2 * 3600000), source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true, link: 'https://mnd.invalid/1', title: 'Mortgage Rates Move Slightly Lower', description: 'Mortgage News Daily reports U.S. 30-year fixed mortgage rates moved lower to 6.42% across the United States housing market.' };
    const mnd2 = { ...sample('mnd-live-2', upper - 24 * 3600000), source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true, link: 'https://mnd.invalid/2', title: 'Mortgage Rates Move Slightly Lower', description: 'Mortgage News Daily reports U.S. 30-year fixed mortgage rates stood at 6.48% across the United States housing market.' };
    const collector = {
      cache: {},
      collect: async () => [
        { items: [mnd1, mnd2], health: { id: 'mnd-rates', status: 'ok', articles: 2, undated: 0, coverage: { lower, upper } } },
        { items: [], health: { id: 'freddie-pmms', status: 'ok', articles: 0, undated: 0, coverage: { lower, upper } } }
      ],
      enrich: async batch => batch
    };
    const prepStep = await runPipeline('daily', { root, env: { PUBLISH_NOW: '2026-12-01T01:00:00Z', NEWS_DATA_DIR: dataDir, NEWS_STATE_DIR: stateDir, PIPELINE_UNTIL: 'prepared' }, collector });
    const prepared = JSON.parse(await fs.readFile(path.join(prepStep.issue_dir, 'prepared.json'), 'utf8'));
    const preparedIds = prepared.snapshot.items.map(it => it.id);
    assert(preparedIds.includes('mnd-live-1') && preparedIds.includes('mnd-live-2'), 'both current MND observations retained');
    assert(preparedIds.includes('pmms-arch'), 'independent archived PMMS backup must enter prepared');
    assert.equal(prepared.snapshot.items.find(it => it.id === 'pmms-arch').rate_reserve_only, true);
  }

  // 5) assembleDailyEdition prefers promoting a surviving live benchmark + regular under-cap reserve over overflowing a capped family with an archived rate reserve.
  const makeCard = (id, fam, extra = {}) => ({ id, source_family: fam, section: 'national', tags: ['housing', 'national'], importance: 4, published_at: upper - 3600000, title: 'US housing market update ' + id, ...extra });
  const lead1 = makeCard('mnd-1', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: upper - 1800000, title: 'MND 30-Year Fixed Mortgage Rates' });
  const live2 = makeCard('mnd-2', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: upper - 7200000, title: 'MND Friday 30-Year Fixed Mortgage Rates' });
  const fm1 = makeCard('fm-1', 'freddie-mac', { importance: 3 }), fm2 = makeCard('fm-2', 'freddie-mac', { importance: 3 }), fm3 = makeCard('fm-3', 'freddie-mac', { importance: 3 });
  const regReserve = makeCard('reg-res', 'pub-d', { importance: 3 });
  const overCapPmms = makeCard('pmms-arch-cap', 'freddie-mac', { source_id: 'freddie-pmms', rate_benchmark: true, rate_reserve_only: true, published_at: upper - 3 * 86400000, title: 'Freddie Mac PMMS Weekly Mortgage Rates' });
  const primary = [lead1, live2, fm1, fm2, fm3];
  const pool = [...primary, regReserve, overCapPmms];
  const cards = [live2, fm1, fm2, fm3, regReserve, overCapPmms]; // lead1 failed writing
  const assembled = assembleDailyEdition(primary, pool, cards, null, { requireLeadRate: true, sourceCap: 3, windowUpper: upper });
  assert.equal(assembled.items[0].id, 'mnd-2');
  assert.equal(assembled.items.filter(it => it.source_family === 'freddie-mac').length, 3, 'freddie-mac must NOT overflow to 4 when surviving benchmark + regular reserve exist');
  assert.equal(assembled.writing.family_exceptions, undefined);
  assert.deepEqual(assembled.writing.replacements, [{ deferred_id: 'mnd-1', published_id: 'reg-res' }]);
  // When no regular under-cap reserve exists and allowPartial is false, over-cap rate reserve still seals with explicit exception.
  const sealedOverCap = assembleDailyEdition(primary, [...primary, overCapPmms], [live2, fm1, fm2, fm3, overCapPmms], null, { requireLeadRate: true, sourceCap: 3, windowUpper: upper });
  assert.equal(sealedOverCap.items[0].id, 'pmms-arch-cap');
  assert.deepEqual(sealedOverCap.writing.family_exceptions, [{ id: 'pmms-arch-cap', family: 'freddie-mac', reason: 'Mandatory mortgage rate lead reserve replacement' }]);
});

test('Round 3 regressions: validate.yml fails closed when push baseline SHA is unreachable instead of falling back to HEAD~1', async t => {
  const workflowText = await fs.readFile(new URL('../../.github/workflows/validate.yml', import.meta.url), 'utf8');
  const scriptMatch = workflowText.match(/run:\s*\|\n([\s\S]+)$/);
  assert(scriptMatch, 'validate.yml bash block present');
  const bashScript = scriptMatch[1].replace(/^ {10}/gm, '');

  const root = await sandbox(t);
  await fs.mkdir(path.join(root, 'data'), { recursive: true });
  await fs.mkdir(path.join(root, 'scripts/lib'), { recursive: true });
  await fs.copyFile(new URL('../verify-archives.mjs', import.meta.url), path.join(root, 'scripts/verify-archives.mjs'));
  await fs.copyFile(new URL('../../public/daily-cards.mjs', import.meta.url), path.join(root, 'public/daily-cards.mjs'));
  const libDir = fileURLToPath(new URL('../lib/', import.meta.url));
  for (const name of await fs.readdir(libDir)) {
    if (name.endsWith('.mjs')) await fs.copyFile(path.join(libDir, name), path.join(root, 'scripts/lib', name));
  }
  await fs.copyFile(new URL('../../data/2026-11-19.json', import.meta.url), path.join(root, 'data/2026-11-19.json'));
  await fs.copyFile(new URL('../../data/2026-11-20.json', import.meta.url), path.join(root, 'data/2026-11-20.json'));

  const git = (...args) => exec('git', args, { cwd: root });
  await git('init', '-b', 'main');
  await git('config', 'user.email', 'test@example.com');
  await git('config', 'user.name', 'Test');
  await git('add', '.');
  await git('commit', '-m', 'base');
  const baseSha = (await git('rev-parse', 'HEAD')).stdout.trim();
  // Commit 1 deletes archive; commit 2 edits unrelated file.
  await fs.unlink(path.join(root, 'data/2026-11-19.json'));
  await git('add', '-A');
  await git('commit', '-m', 'delete archive');
  await fs.writeFile(path.join(root, 'note.txt'), 'touch\n');
  await git('add', 'note.txt');
  await git('commit', '-m', 'touch note');

  // Reachable PUSH_BEFORE catches commit 1 deletion -> non-zero exit specifically naming the missing archive.
  await assert.rejects(
    exec('bash', ['-c', bashScript], { cwd: root, env: { ...process.env, EVENT_NAME: 'push', PUSH_BEFORE: baseSha, PR_BASE_REF: '', INPUT_BASE_REF: '' } }),
    err => /2026-11-19\.json/.test(String(err.stdout || '') + String(err.stderr || '') + String(err.message || ''))
  );
  // Generate a real unreachable commit SHA in a separate temp repo so we do not rely on a dummy literal.
  const otherRepo = await sandbox(t);
  await fs.writeFile(path.join(otherRepo, 'seed.txt'), 'orphan\n');
  await exec('git', ['init', '-b', 'main'], { cwd: otherRepo });
  await exec('git', ['config', 'user.email', 'test@example.com'], { cwd: otherRepo });
  await exec('git', ['config', 'user.name', 'Test'], { cwd: otherRepo });
  await exec('git', ['add', 'seed.txt'], { cwd: otherRepo });
  await exec('git', ['commit', '-m', 'orphan'], { cwd: otherRepo });
  const unreachableRealSha = (await exec('git', ['rev-parse', 'HEAD'], { cwd: otherRepo })).stdout.trim();
  await assert.rejects(
    exec('bash', ['-c', bashScript], { cwd: root, env: { ...process.env, EVENT_NAME: 'push', PUSH_BEFORE: unreachableRealSha, PR_BASE_REF: '', INPUT_BASE_REF: '' } }),
    err => /refusing to fall back to HEAD~1/.test(String(err.stderr || err.message))
  );
});

test('Round 4 regressions: CDATA-wrapped fake items/entries and filtered short-title bad entries cannot spoof RSS pagination coverage', async () => {
  const upper = Date.parse('2026-11-30T21:00:00Z');
  const lower = Date.parse('2026-11-27T21:00:00Z');
  const rssSource = { id: 'wp-cdata-rss', name: 'WP CDATA RSS', family: 'wp', url: 'https://wp-cdata.example.com/feed/', rss_max_pages: 3, tags: ['housing'] };
  const atomSource = { id: 'wp-cdata-atom', name: 'WP CDATA Atom', family: 'wp', url: 'https://wp-atom.example.com/feed/', rss_max_pages: 3, tags: ['housing'] };

  // 1) RSS CDATA containing a fake old <item> must NOT terminate pagination or enter parsed results.
  const rssCdataCollector = createCollector({
    sources: [rssSource], now: upper, upper, lower,
    fetchImpl: async url => {
      const page = new URL(url).searchParams.get('paged') || '1';
      if (page === '1') {
        const fakeOld = `<item><title>Spoofed old item hidden in CDATA</title><link>https://wp-cdata.example.com/spoof</link><pubDate>${new Date(lower - 4 * 3600000).toUTCString()}</pubDate><description>${longBody}</description></item>`;
        const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed</title>
          <item><title>Real in-window housing report alpha</title><link>https://wp-cdata.example.com/a</link><pubDate>${new Date(lower + 3 * 3600000).toUTCString()}</pubDate><description><![CDATA[${longBody} ${fakeOld}]]></description></item>
        </channel></rss>`;
        return new Response(xml, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
      }
      return new Response(rssXml([
        { title: 'Real in-window housing report page two', link: 'https://wp-cdata.example.com/x', published_at: lower + 3600000, description: longBody },
        { title: 'Prior week housing report tail page two', link: 'https://wp-cdata.example.com/old', published_at: lower - 2 * 3600000, description: longBody }
      ]), { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    }
  });
  const rssCdataRes = await rssCdataCollector.collect([rssSource]);
  assert.equal(rssCdataRes[0].health.pages_fetched, 2);
  assert.equal(rssCdataRes[0].health.coverage_basis, 'ordered_date_horizon');
  assert(rssCdataRes[0].items.some(it => it.link === 'https://wp-cdata.example.com/x'));
  assert(!rssCdataRes[0].items.some(it => it.link === 'https://wp-cdata.example.com/spoof'));

  // 2) Atom CDATA containing a fake old <entry> must NOT terminate pagination or enter parsed results.
  const atomCdataCollector = createCollector({
    sources: [atomSource], now: upper, upper, lower,
    fetchImpl: async url => {
      const page = new URL(url).searchParams.get('paged') || '1';
      if (page === '1') {
        const fakeEntry = `<entry><title>Spoofed Atom entry in CDATA</title><link rel="alternate" href="https://wp-atom.example.com/spoof"/><summary>${longBody}</summary><published>${new Date(lower - 4 * 3600000).toISOString()}</published></entry>`;
        const xml = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
          <entry><title>Real Atom housing report alpha</title><link rel="alternate" href="https://wp-atom.example.com/a"/><summary type="html"><![CDATA[${longBody} ${fakeEntry}]]></summary><published>${new Date(lower + 3 * 3600000).toISOString()}</published></entry>
        </feed>`;
        return new Response(xml, { status: 200, headers: { 'content-type': 'application/atom+xml' } });
      }
      const xml2 = `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
        <entry><title>Real Atom housing report page two</title><link rel="alternate" href="https://wp-atom.example.com/x"/><summary>${longBody}</summary><published>${new Date(lower + 3600000).toISOString()}</published></entry>
        <entry><title>Prior week Atom housing report tail</title><link rel="alternate" href="https://wp-atom.example.com/old"/><summary>${longBody}</summary><published>${new Date(lower - 2 * 3600000).toISOString()}</published></entry>
      </feed>`;
      return new Response(xml2, { status: 200, headers: { 'content-type': 'application/atom+xml' } });
    }
  });
  const atomCdataRes = await atomCdataCollector.collect([atomSource]);
  assert.equal(atomCdataRes[0].health.pages_fetched, 2);
  assert.equal(atomCdataRes[0].health.coverage_basis, 'ordered_date_horizon');
  assert(atomCdataRes[0].items.some(it => it.link === 'https://wp-atom.example.com/x'));
  assert(!atomCdataRes[0].items.some(it => it.link === 'https://wp-atom.example.com/spoof'));

  // 3) Short-title (<15 chars) undated duplicate-link raw <item> filtered by isMetaTitle MUST still invalidate page coverage!
  const shortBadCollector = createCollector({
    sources: [rssSource], now: upper, upper, lower,
    fetchImpl: async () => {
      const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed</title>
        <item><title>Valid housing supply report alpha</title><link>https://wp-cdata.example.com/a</link><pubDate>${new Date(lower + 2 * 3600000).toUTCString()}</pubDate><description>${longBody}</description></item>
        <item><title>Short</title><link>https://wp-cdata.example.com/a</link><description>${longBody}</description></item>
        <item><title>Prior week housing supply report tail</title><link>https://wp-cdata.example.com/old</link><pubDate>${new Date(lower - 2 * 3600000).toUTCString()}</pubDate><description>${longBody}</description></item>
      </channel></rss>`;
      return new Response(xml, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    }
  });
  const shortBadRes = await shortBadCollector.collect([rssSource]);
  assert.equal(shortBadRes[0].items.length, 2, 'editorial items remain retained');
  assert.equal(shortBadRes[0].health.coverage, null, 'raw undated duplicate-link entry must block coverage certification');
  assert.equal(shortBadRes[0].health.stop_reason, 'duplicate_links_in_page');
  const shortStage = stageCapture({ source_upper: { 'wp-cdata-rss': lower } }, [rssSource], shortBadRes, { lower, upper }, null, upper);
  assert.equal(shortStage.checkpoint.source_upper['wp-cdata-rss'], lower);
});

test('Round 4 regressions: benchmark forecast, hypothetical %, mislabeled foreign/comparison rates, 40d post-enrich fallback, full-issue spillover cap, and 2-failure assembly', async t => {
  const upper = Date.parse('2026-11-30T21:00:00Z');
  const lower = Date.parse('2026-11-27T21:00:00Z');

  // 1) Benchmark source with speculative headline & non-benchmark hypothetical "%" headline are both rejected.
  assert.equal(isBenchmarkRateStory({ source_id: 'mnd-rates', rate_benchmark: true, title: 'Mortgage rates could stay above 6% next year' }), false);
  assert.equal(isMortgageRateStory({ source_id: 'mnd-rates', rate_benchmark: true, title: 'Mortgage rates could stay above 6% next year' }), false);
  assert.equal(isMortgageRateStory({ source_id: 'a', title: 'Mortgage rates at 6%: A hypothetical scenario for U.S. buyers' }), false);

  const runDailyCase = async (items, editorHandler, { enrichImpl, pendingItems = [] } = {}) => {
    const root = await sandbox(t);
    const dataDir = path.join(root, 'data'), stateDir = path.join(root, 'state');
    const sources = [
      { id: 'mnd-rates', name: 'Mortgage News Daily — Rate Watch', family: 'mnd', tier: 1, weight: 8, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://mnd.invalid/rss' },
      { id: 'freddie-pmms', name: 'Freddie Mac PMMS', family: 'freddie-mac', tier: 1, weight: 10, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://pmms.invalid/' },
      { id: 'a', name: 'Publisher A', family: 'a', tier: 1, weight: 8, is_research: true, tags: ['housing'], url: 'https://a.invalid/rss' }
    ];
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources }, null, 2));
    await fs.writeFile(path.join(stateDir, 'collection-checkpoint.json'), JSON.stringify({
      schema_version: 1,
      initialized_sources: ['mnd-rates', 'freddie-pmms', 'a'],
      ...(pendingItems.length ? { pending: { window: { lower: upper - 45 * 86400000, upper }, items: pendingItems } } : {})
    }));
    const collector = {
      cache: {},
      collect: async () => sources.map(src => ({
        items: items.filter(it => it.source_id === src.id),
        health: { id: src.id, status: 'ok', articles: items.filter(it => it.source_id === src.id).length, undated: 0, coverage: { lower, upper } }
      })),
      enrich: enrichImpl || (async batch => batch)
    };
    const client = {
      usage: [],
      call: async (_sys, user, { label, validate }) => {
        const input = JSON.parse(user);
        if (label === 'editor') return validate(editorHandler(input));
        if (label === 'reviewer') return validate({ status: 'pass', issues: [], items: [] });
        return validate({ items: input.items.map(it => ({ id: it.id, title_zh: '美国住宅动态', summary_zh: '美国住宅按揭市场动态保持稳定。', impact: 'neutral' })),
          executive_summary: { sentences: [{ text: '美国住宅按揭市场动态保持稳定。', text_en: 'US housing mortgage market dynamics remained steady.', item_ids: ['1'] }] }, themes: [] });
      }
    };
    const env = { PUBLISH_NOW: '2026-12-01T01:00:00Z', NEWS_DATA_DIR: dataDir, NEWS_STATE_DIR: stateDir, PIPELINE_UNTIL: 'ready', LLM_ENDPOINT: 'https://offline.invalid', LLM_API_KEY: 'fixture' };
    return { root, result: await runPipeline('daily', { root, env, collector, client }) };
  };

  const normalStory = { ...sample('norm-1', upper - 3600000), source_id: 'a', source_family: 'a', title: 'US homebuilder starts rise 5% in November', description: 'National U.S. housing starts climbed 5% across metropolitan areas according to updated Census builder survey disclosures.' };

  // 2a) Speculative headline on mnd-rates cannot pass 2026-12-01 daily-pool-v2 pipeline.
  const mndForecast = { ...sample('mnd-spec', upper - 3600000), source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true, title: 'Mortgage rates could stay above 6% next year', description: 'Analysts discuss why U.S. mortgage rates could stay above 6% next year across the United States housing market.' };
  await assert.rejects(
    runDailyCase([mndForecast, normalStory], input => ({ decisions: input.map(it => modelDecision(it.id, { importance: 4, topics: ['rates'] })) })),
    /Daily issue must place the latest mortgage rate story first/
  );

  // 2b) Hypothetical "%" non-benchmark headline cannot pass 2026-12-01 daily-pool-v2 pipeline.
  const hypoRate = { ...sample('hypo-1', upper - 3600000), source_id: 'a', source_family: 'a', title: 'Mortgage rates at 6%: A hypothetical scenario for U.S. buyers', description: 'A hypothetical scenario models what 6% U.S. mortgage rates would mean for homebuyers across the United States housing market.' };
  await assert.rejects(
    runDailyCase([hypoRate, normalStory], input => ({ decisions: input.map(it => modelDecision(it.id, { importance: 4, topics: ['rates'] })) })),
    /Daily issue must place the latest mortgage rate story first/
  );

  // 2c) Dublin observed rate MISLABELED as market_scope: 'us' by editor fails pipeline, assertDailyLeadRate, and validateIssue.
  const dublinRate = { ...sample('dublin-1', upper - 3600000), source_id: 'a', source_family: 'a', title: '30-Year Fixed Mortgage Rates Fall to 3.8% This Week', description: 'Dublin borrowers saw 30-year fixed mortgage rates fall to 3.8% this week across Irish retail lenders.' };
  await assert.rejects(
    runDailyCase([dublinRate, normalStory], input => ({ decisions: input.map(it => modelDecision(it.id, { importance: 4, topics: ['rates'] })) })),
    /US scope contradicts the selected country|Daily issue must place the latest mortgage rate story first/
  );
  assert.throws(() => assertDailyLeadRate({
    kind: 'daily', date: '2026-12-01', writing_policy: DAILY_WRITING_POLICY, window: { lower, upper },
    items: [{ ...dublinRate, section: 'national', market_scope: 'us', market_evidence: dublinRate.description, geo_evidence: null }]
  }), /contradicts US market scope|lacks explicit US market subject evidence/);

  // 2d) Dublin old rate mentioning Federal Reserve in comparison, rejected by editor with "Ireland", must NOT be rescued by evidence_rebound.
  const dublinFedComp = { ...sample('dublin-fed', upper - 3 * 86400000), source_id: 'a', source_family: 'a', title: '30-Year Fixed Mortgage Rates Fall to 3.8% This Week', description: 'Dublin borrowers saw 30-year fixed mortgage rates fall to 3.8% this week, compared with recent Federal Reserve policy shifts.' };
  await assert.rejects(
    runDailyCase([dublinFedComp, normalStory], input => ({
      decisions: input.map(it => it.title.includes('3.8%')
        ? { id: it.id, keep: false, duplicate_of: null, reason: 'Ireland mortgage market' }
        : modelDecision(it.id, { importance: 4 }))
    })),
    /Daily issue must place the latest mortgage rate story first/
  );

  // 2e) Foreign market (both Lisbon and unlisted Reykjavik) mentioning United States only in a comparison clause fails assertDailyLeadRate even if mislabeled US!
  const lisbonRate = { ...sample('lisbon-1', upper - 3600000), source_id: 'a', source_family: 'a', title: '30-Year Fixed Mortgage Rates Fall to 3.9% This Week', description: 'Lisbon borrowers saw 30-year fixed mortgage rates fall to 3.9% this week, compared with 6.5% in the United States.' };
  assert.throws(() => assertDailyLeadRate({
    kind: 'daily', date: '2026-12-01', writing_policy: DAILY_WRITING_POLICY, window: { lower, upper },
    items: [{ ...lisbonRate, section: 'national', market_scope: 'us', market_evidence: lisbonRate.description, geo_evidence: null }]
  }), /contradicts US market scope|lacks explicit US market subject evidence/);
  const reykjavikRate = { ...sample('reykjavik-1', upper - 3600000), source_id: 'a', source_family: 'a', title: '30-Year Fixed Mortgage Rates Fall to 3.9% This Week', description: 'Reykjavik borrowers saw 30-year fixed mortgage rates fall to 3.9% this week, compared with 6.5% in the United States.' };
  assert.throws(() => assertDailyLeadRate({
    kind: 'daily', date: '2026-12-01', writing_policy: DAILY_WRITING_POLICY, window: { lower, upper },
    items: [{ ...reykjavikRate, section: 'national', market_scope: 'us', market_evidence: reykjavikRate.description, geo_evidence: null }]
  }), /lacks explicit US market subject evidence/);

  // 3) 40-day-old backlog benchmark in candidates does NOT block post-enrich fallback when live non-benchmark rate fails enrich.
  {
    const failedLiveRate = { ...sample('live-rate-weak', upper - 3600000), source_id: 'a', source_family: 'a', title: 'U.S. 30-Year Fixed Mortgage Rates Hold at 6.30% This Week', description: 'Short US housing mortgage rates teaser text that requires enrichment to qualify across the United States housing market and still needs full body verification.' };
    const stale40dBench = {
      ...sample('mnd-40d-blocker', upper - 40 * 86400000),
      source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true,
      title: 'Mortgage Rates Hold at 6.80%',
      description: 'Mortgage News Daily reports U.S. 30-year fixed mortgage rates held at 6.80% across the United States housing market with steady lender pricing.',
      acquisition_window: { lower: upper - 41 * 86400000, upper: upper - 39 * 86400000 }
    };
    const valid3dFallback = {
      ...sample('us-rate-3d', upper - 3 * 86400000),
      source_id: 'a', source_family: 'a',
      title: 'U.S. 30-Year Fixed Mortgage Rates Edge Lower to 6.25% This Week',
      description: 'The weekly lender survey shows U.S. 30-year fixed mortgage rates edged lower to 6.25% across the United States housing market this week as Treasury yields stabilized and refinance demand picked up modestly.'
    };
    const { root } = await runDailyCase(
      [failedLiveRate, valid3dFallback, normalStory],
      input => ({ decisions: input.map(it => modelDecision(it.id, { importance: 4, topics: ['rates'] })) }),
      {
        pendingItems: [stale40dBench],
        enrichImpl: async batch => batch.map(it => it.id === 'live-rate-weak' ? { ...it, evidence_status: 'insufficient', description: 'short' } : it)
      }
    );
    const preparedBundle = JSON.parse(await fs.readFile(path.join(root, 'state/issues/daily/2026-12-01/r1/prepared.json'), 'utf8'));
    assert(!preparedBundle.snapshot.items.some(it => it.id === 'mnd-40d-blocker'), '40-day backlog is excluded by 7-day backlog cap before prepared');
    assert(preparedBundle.snapshot.publication_exclusions.some(x => x.id === 'mnd-40d-blocker' && x.reason === 'backlog_expired'), '40-day backlog records backlog_expired exclusion');
    const readyBundle = JSON.parse(await fs.readFile(path.join(root, 'state/issues/daily/2026-12-01/r1/ready.json'), 'utf8'));
    validateIssue(readyBundle.payload);
    assert.equal(readyBundle.payload.items[0].id, 'us-rate-3d', '40-day backlog must not block 3-day valid US post-enrich fallback');
  }

  // 4) Full 20-item selection sets spillover_allowed: false so writing keeps cap 3 (does NOT overflow Freddie Mac to 4).
  {
    const mkSelItem = (id, fam, extra = {}) => ({ id, source_family: fam, source_id: fam, section: 'national', tags: ['housing', 'national'], score: 10, published_at: upper - 3600000, title: 'US housing market update ' + id, description: 'U.S. housing market update across the United States.', ...extra });
    const rateDesc = '30-year fixed mortgage rates averaged 6.35% across the United States housing market according to updated national survey data.';
    const fullItems = [
      mkSelItem('mnd-1', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: upper - 1800000, title: 'MND 30-Year Fixed Mortgage Rates', description: rateDesc }),
      mkSelItem('mnd-2', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: upper - 7200000, title: 'MND Friday 30-Year Fixed Mortgage Rates', description: rateDesc }),
      mkSelItem('fm-1', 'freddie-mac'), mkSelItem('fm-2', 'freddie-mac'), mkSelItem('fm-3', 'freddie-mac'),
      ...Array.from({ length: 16 }, (_, i) => mkSelItem('p-' + i, 'fam-' + Math.floor(i / 2))),
      mkSelItem('pmms-res', 'freddie-mac', { source_id: 'freddie-pmms', rate_benchmark: true, rate_reserve_only: true, published_at: upper - 2 * 86400000, title: 'Freddie Mac PMMS Weekly Mortgage Rates', description: rateDesc })
    ];
    const fullDecs = fullItems.map(it => ({ id: it.id, keep: true, importance: 4, section: 'national', tags: ['housing', 'national'], duplicate_of: null }));
    const sel = selectItems(fullItems, fullDecs, { limit: 26, sourceCap: 3, spareSourceCap: 5, spareTarget: 20, liveWindowFamilies: ['mnd', 'freddie-mac', 'fam-0', 'fam-1'], windowLower: lower, windowUpper: upper, pinMortgageRate: true });
    assert.equal(sel.primary_count, 20);
    assert.equal(sel.spillover_allowed, false, 'full 20-item issue with 0 spillover must NOT enable spareSourceCap 5 in writer assembly');
    const primary20 = sel.items.slice(0, sel.primary_count);
    const cardsWithoutLead = sel.items.filter(it => it.id !== 'mnd-1');
    const assembled20 = assembleDailyEdition(primary20, sel.items, cardsWithoutLead, null, { requireLeadRate: true, sourceCap: 3, spareSourceCap: 5, spilloverAllowed: sel.spillover_allowed, windowUpper: upper });
    assert.equal(assembled20.items.length, 20);
    assert.equal(assembled20.items[0].id, 'mnd-2');
    assert.equal(assembled20.items.filter(it => it.source_family === 'freddie-mac').length, 3, 'Freddie Mac must remain capped at 3 on a full 20-item issue');
    assert.equal(assembled20.writing.family_exceptions, undefined);
  }

  // 5) Simultaneous failure of primary[0] + normal primary[2] with 1 regular reserve + 1 over-cap PMMS reserve seals 6/6 under strict allowPartial: false!
  {
    const mkCard = (id, fam, extra = {}) => ({ id, source_family: fam, section: 'national', tags: ['housing', 'national'], importance: 4, published_at: upper - 3600000, title: 'US housing market update ' + id, ...extra });
    const lead1 = mkCard('mnd-1', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: upper - 1800000, title: 'MND 30-Year Fixed Mortgage Rates' });
    const live2 = mkCard('mnd-2', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: upper - 7200000, title: 'MND Friday 30-Year Fixed Mortgage Rates' });
    const failedNorm = mkCard('norm-fail', 'pub-x', { importance: 3 });
    const fm1 = mkCard('fm-1', 'freddie-mac', { importance: 3 }), fm2 = mkCard('fm-2', 'freddie-mac', { importance: 3 }), fm3 = mkCard('fm-3', 'freddie-mac', { importance: 3 });
    const regReserve = mkCard('reg-1', 'pub-d', { importance: 3 });
    const overCapPmms = mkCard('pmms-cap', 'freddie-mac', { source_id: 'freddie-pmms', rate_benchmark: true, rate_reserve_only: true, published_at: upper - 3 * 86400000, title: 'Freddie Mac PMMS Weekly Mortgage Rates' });
    const primary6 = [lead1, live2, failedNorm, fm1, fm2, fm3];
    const pool6 = [...primary6, regReserve, overCapPmms];
    const cards6 = [live2, fm1, fm2, fm3, regReserve, overCapPmms]; // BOTH lead1 AND failedNorm failed writing
    const strict6 = assembleDailyEdition(primary6, pool6, cards6, null, { allowPartial: false, requireLeadRate: true, sourceCap: 3, windowUpper: upper });
    assert(strict6, 'strict 6/6 assembly must succeed by using PMMS for slots[0] and reg-1 for slots[2]');
    assert.equal(strict6.items.length, 6);
    assert.equal(strict6.items[0].id, 'pmms-cap');
    assert(strict6.items.some(it => it.id === 'reg-1'));
    assert.deepEqual(strict6.writing.family_exceptions, [{ id: 'pmms-cap', family: 'freddie-mac', reason: 'Mandatory mortgage rate lead reserve replacement' }]);
  }
});

test('Round 5 regressions: truncated XML start tags, Atom extension <entry>, legacy cache 304, syntactic US subject & rate facts, dual-use reserve 6/6, and disqualified 2nd benchmark', async t => {
  const upper = Date.parse('2026-11-30T21:00:00Z');
  const lower = Date.parse('2026-11-27T21:00:00Z');
  const rssSource = { id: 'wp-r5-rss', name: 'WP R5 RSS', family: 'wp', url: 'https://wp-r5.example.com/feed/', rss_max_pages: 3, tags: ['housing'] };
  const atomSource = { id: 'wp-r5-atom', name: 'WP R5 Atom', family: 'wp', url: 'https://wp-r5-atom.example.com/feed/', rss_max_pages: 3, tags: ['housing'] };

  // 1a) Truncated RSS page cut off mid-start-tag (`<item`) after an old tail item MUST NOT certify coverage.
  const truncCollector = createCollector({
    sources: [rssSource], now: upper, upper, lower,
    fetchImpl: async () => new Response(
      `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed</title>`
      + `<item><title>Valid housing supply report alpha</title><link>https://wp-r5.example.com/a</link><pubDate>${new Date(lower + 2 * 3600000).toUTCString()}</pubDate><description>${longBody}</description></item>`
      + `<item><title>Prior week housing supply report tail</title><link>https://wp-r5.example.com/old</link><pubDate>${new Date(lower - 2 * 3600000).toUTCString()}</pubDate><description>${longBody}</description></item><item`,
      { status: 200, headers: { 'content-type': 'application/rss+xml' } }
    )
  });
  const truncRes = await truncCollector.collect([rssSource]);
  assert.equal(truncRes[0].health.stop_reason, 'truncated_feed');
  assert.equal(truncRes[0].health.coverage, null);
  assert.equal(stageCapture({ source_upper: { 'wp-r5-rss': lower } }, [rssSource], truncRes, { lower, upper }, null, upper).checkpoint.source_upper['wp-r5-rss'], lower);

  // 1b) Atom extension element containing nested <entry> is NOT treated as an Atom feed entry; collector paginates to page 2 for real item x.
  const atomExtCollector = createCollector({
    sources: [atomSource], now: upper, upper, lower,
    fetchImpl: async url => {
      const page = new URL(url).searchParams.get('paged') || '1';
      if (page === '1') {
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom" xmlns:ext="https://ext.example.com/ns"><title>Atom</title>`
          + `<entry><title>Real Atom housing report alpha</title><link rel="alternate" href="https://wp-r5-atom.example.com/a"/><summary>${longBody}</summary><published>${new Date(lower + 3 * 3600000).toISOString()}</published></entry>`
          + `<ext:related><entry><title>Nested extension entry spoofing tail</title><link rel="alternate" href="https://wp-r5-atom.example.com/ext-old"/><summary>${longBody}</summary><published>${new Date(lower - 5 * 3600000).toISOString()}</published></entry></ext:related>`
          + `</feed>`,
          { status: 200, headers: { 'content-type': 'application/atom+xml' } }
        );
      }
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>`
        + `<entry><title>Real Atom housing report page two</title><link rel="alternate" href="https://wp-r5-atom.example.com/x"/><summary>${longBody}</summary><published>${new Date(lower + 3600000).toISOString()}</published></entry>`
        + `<entry><title>Prior week Atom housing report tail</title><link rel="alternate" href="https://wp-r5-atom.example.com/old"/><summary>${longBody}</summary><published>${new Date(lower - 2 * 3600000).toISOString()}</published></entry>`
        + `</feed>`,
        { status: 200, headers: { 'content-type': 'application/atom+xml' } }
      );
    }
  });
  const atomExtRes = await atomExtCollector.collect([atomSource]);
  assert.equal(atomExtRes[0].health.pages_fetched, 2);
  assert.equal(atomExtRes[0].health.coverage_basis, 'ordered_date_horizon');
  assert(atomExtRes[0].items.some(it => it.link === 'https://wp-r5-atom.example.com/x'));
  assert(!atomExtRes[0].items.some(it => it.link === 'https://wp-r5-atom.example.com/ext-old'));

  // 1c) Legacy cached RSS doc missing raw_entries MUST NOT send If-None-Match or reuse 304 to certify coverage.
  const legacyHeaders = [];
  const legacyCache = {
    docs: {
      [rssSource.url]: {
        items: [
          { title: 'Valid housing supply report alpha', link: 'https://wp-r5.example.com/a', published_at: lower + 2 * 3600000, description: longBody, extraction: 'rss' },
          { title: 'Prior week housing supply report tail', link: 'https://wp-r5.example.com/old', published_at: lower - 2 * 3600000, description: longBody, extraction: 'rss' }
        ],
        final_url: rssSource.url, etag: '"legacy-etag"', checked_at: upper - 3600000
      }
    }
  };
  const legacyCol = createCollector({
    cache: legacyCache, sources: [rssSource], now: upper, upper, lower,
    fetchImpl: async (_url, opts) => {
      legacyHeaders.push(opts.headers);
      // Fresh fetch exposes the short-title undated duplicate-link bad entry that the legacy cache hid!
      return new Response(
        `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>Feed</title>`
        + `<item><title>Valid housing supply report alpha</title><link>https://wp-r5.example.com/a</link><pubDate>${new Date(lower + 2 * 3600000).toUTCString()}</pubDate><description>${longBody}</description></item>`
        + `<item><title>Short</title><link>https://wp-r5.example.com/a</link><description>${longBody}</description></item>`
        + `<item><title>Prior week housing supply report tail</title><link>https://wp-r5.example.com/old</link><pubDate>${new Date(lower - 2 * 3600000).toUTCString()}</pubDate><description>${longBody}</description></item>`
        + `</channel></rss>`,
        { status: 200, headers: { 'content-type': 'application/rss+xml', etag: '"legacy-etag"' } }
      );
    }
  });
  const legacyRes = await legacyCol.collect([rssSource]);
  assert.equal(legacyHeaders[0]['If-None-Match'], undefined, 'legacy cache without raw_entries must not send conditional 304');
  assert.equal(legacyRes[0].health.coverage, null);
  assert.equal(legacyRes[0].health.stop_reason, 'duplicate_links_in_page');

  // 2) Direct validateIssue + pipeline checks on Lisbon "in contrast to", Dublin mislabeled US, "This Week" glossary guide, and mnd-rates off-topic hiring!
  const buildDec1Issue = leadRaw => {
    const frozen = freezeEditorEvidence(leadRaw);
    const body1 = frozen.editor_evidence.find(r => r.id === 'body-1')?.text || frozen.title;
    const item = {
      ...frozen,
      section: 'national',
      tags: ['housing', 'national', 'rates'],
      capital_focus: false,
      primary_event: 'market_research_policy',
      event_evidence_id: 'body-1',
      event_evidence: body1,
      market_scope: 'us',
      market_evidence_id: 'body-1',
      market_evidence: body1,
      market_role: 'market_policy',
      geo_evidence: null,
      title_zh: '按揭利率与市场观察',
      summary_zh: '报道梳理最新按揭利率与市场背景信息。',
      impact: 'neutral',
      evidence_quote: body1
    };
    return {
      schema_version: 2, editorial_schema: 2, kind: 'daily', date: '2026-12-01',
      publish_date: '2026-12-01', generated_at: upper,
      window: { lower, upper, date: '2026-12-01' },
      editorial_protocol: frozen.editorial_protocol,
      selection_target: 20, selection_count: 1, selection_shortfall: 19,
      writing_policy: DAILY_WRITING_POLICY, content_target: 1,
      summary_status: 'unavailable', publication_status: 'complete',
      coverage_status: 'complete', coverage_reasons: [], content_status: 'passed',
      items: [item], executive_summary: null, themes: []
    };
  };

  const dublinDirect = { ...sample('dublin-direct', upper - 3600000), source_id: 'a', source_family: 'a', title: '30-Year Fixed Mortgage Rates Fall to 3.8% This Week', description: 'Dublin borrowers saw 30-year fixed mortgage rates fall to 3.8% this week across Irish retail lenders.' };
  assert.throws(() => validateIssue(buildDec1Issue(dublinDirect)), /US scope contradicts the selected country|contradicts US market scope|lacks explicit US market subject evidence/);

  const lisbonContrast = { ...sample('lisbon-contrast', upper - 3600000), source_id: 'a', source_family: 'a', title: '30-Year Fixed Mortgage Rates Fall to 3.9% This Week', description: 'Lisbon borrowers saw 30-year fixed mortgage rates fall to 3.9% this week, in contrast to 6.5% in the United States.' };
  assert.throws(() => validateIssue(buildDec1Issue(lisbonContrast)), /US scope contradicts the selected country|contradicts US market scope|lacks explicit US market subject evidence/);
  const reykjavikContrast = { ...sample('reykjavik-contrast', upper - 3600000), source_id: 'a', source_family: 'a', title: '30-Year Fixed Mortgage Rates Fall to 3.9% This Week', description: 'Reykjavik borrowers saw 30-year fixed mortgage rates fall to 3.9% this week, in contrast to 6.5% in the United States.' };
  assert.throws(() => validateIssue(buildDec1Issue(reykjavikContrast)), /lacks explicit US market subject evidence/);

  const glossaryGuide = { ...sample('guide-this-week', upper - 3600000), source_id: 'a', source_family: 'a', title: 'U.S. Mortgage Rates This Week: Glossary of Fixed-Rate Terms', description: 'A 30-year fixed mortgage is a home loan whose interest rate remains fixed for the life of the loan across the United States housing market, and rates can rise or fall over time.' };
  assert.throws(() => validateIssue(buildDec1Issue(glossaryGuide)), /Daily issue must place the latest mortgage rate story first|lacks explicit US market subject evidence/);

  const glossaryNeutralTitle = { ...sample('guide-survey', upper - 3600000), source_id: 'a', source_family: 'a', title: 'U.S. Mortgage Rates Survey Overview', description: 'A 30-year fixed mortgage is a home loan whose interest rate remains fixed for the life of the loan across the United States housing market, and rates can rise or fall over time.' };
  assert.throws(() => validateIssue(buildDec1Issue(glossaryNeutralTitle)), /Daily issue must place the latest mortgage rate story first|lacks explicit US market subject evidence/);

  const mndHiring = { ...sample('mnd-hiring', upper - 3600000), source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true, title: 'Residential Construction Hiring Slows Across Builders', description: 'Homebuilders reported slower residential construction hiring across the United States in November as project starts moderated.' };
  assert.equal(isBenchmarkRateStory(mndHiring), false);
  assert.equal(isMortgageRateStory(mndHiring), false);
  assert.throws(() => validateIssue(buildDec1Issue(mndHiring)), /Daily issue must place the latest mortgage rate story first/);

  // 3) Dual-use regular reserve (also qualifies as mortgage rate) in 2-failure 6/6 assembly: both strict and allowPartial seal 6/6 using PMMS for slots[0] and dual-use reserve for slots[2]!
  {
    const mkCard = (id, fam, extra = {}) => ({ id, source_family: fam, section: 'national', tags: ['housing', 'national'], importance: 4, published_at: upper - 3600000, title: 'US housing market update ' + id, description: 'U.S. housing market update across the United States.', ...extra });
    const rateDesc = 'U.S. 30-year fixed mortgage rates edged lower to 6.32% across the United States housing market according to updated national survey data.';
    const lead1 = mkCard('mnd-1', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: upper - 1800000, title: 'MND 30-Year Fixed Mortgage Rates', description: rateDesc });
    const live2 = mkCard('mnd-2', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, published_at: upper - 7200000, title: 'MND Friday 30-Year Fixed Mortgage Rates', description: rateDesc });
    const failedNorm = mkCard('norm-fail', 'pub-x', { importance: 3 });
    const fm1 = mkCard('fm-1', 'freddie-mac', { importance: 3 }), fm2 = mkCard('fm-2', 'freddie-mac', { importance: 3 }), fm3 = mkCard('fm-3', 'freddie-mac', { importance: 3 });
    const dualUseRegReserve = mkCard('reg-rate-dual', 'pub-d', { importance: 3, title: 'U.S. 30-Year Fixed Mortgage Rates Edge Lower to 6.30%', description: rateDesc });
    const overCapPmms = mkCard('pmms-cap', 'freddie-mac', { source_id: 'freddie-pmms', rate_benchmark: true, rate_reserve_only: true, published_at: upper - 3 * 86400000, title: 'Freddie Mac PMMS Weekly Mortgage Rates', description: rateDesc });
    const primary6 = [lead1, live2, failedNorm, fm1, fm2, fm3];
    const pool6 = [...primary6, dualUseRegReserve, overCapPmms];
    const cards6 = [live2, fm1, fm2, fm3, dualUseRegReserve, overCapPmms];
    for (const allowPartial of [false, true]) {
      const res6 = assembleDailyEdition(primary6, pool6, cards6, null, { allowPartial, requireLeadRate: true, sourceCap: 3, windowUpper: upper });
      assert(res6, `6/6 assembly must succeed when allowPartial=${allowPartial}`);
      assert.equal(res6.items.length, 6);
      assert.equal(res6.items[0].id, 'pmms-cap');
      assert(res6.items.some(it => it.id === 'reg-rate-dual'));
      assert.deepEqual(res6.writing.family_exceptions, [{ id: 'pmms-cap', family: 'freddie-mac', reason: 'Mandatory mortgage rate lead reserve replacement' }]);
    }
  }

  // 4) Disqualified second current-window benchmark (e.g. Ireland body on freddie-pmms) must NOT suppress admitting valid 4-day-old US archived PMMS backup!
  {
    const root = await sandbox(t);
    const dataDir = path.join(root, 'data'), stateDir = path.join(root, 'state');
    const sources = [
      { id: 'mnd-rates', name: 'Mortgage News Daily — Rate Watch', family: 'mnd', tier: 1, weight: 8, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://mnd.invalid/rss' },
      { id: 'freddie-pmms', name: 'Freddie Mac PMMS', family: 'freddie-mac', tier: 1, weight: 10, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://pmms.invalid/' }
    ];
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources }, null, 2));
    const validArchPmms = {
      ...sample('pmms-us-arch', upper - 4 * 86400000),
      source_id: 'freddie-pmms', source_family: 'freddie-mac', rate_benchmark: true,
      title: 'Freddie Mac PMMS Weekly Mortgage Rates',
      description: 'Freddie Mac PMMS reports U.S. 30-year fixed mortgage rates averaged 6.45% across the United States housing market according to weekly national lender survey results and borrower lock reports.'
    };
    await fs.writeFile(path.join(dataDir, '2026-11-26.json'), JSON.stringify({ kind: 'daily', date: '2026-11-26', items: [validArchPmms] }));
    const validMnd = {
      ...sample('mnd-us-live', upper - 2 * 3600000),
      source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true,
      title: 'Mortgage Rates Move Slightly Lower',
      description: 'Mortgage News Daily reports U.S. 30-year fixed mortgage rates moved slightly lower to 6.40% across the United States housing market today with steady national lender pricing and modest bond gains.'
    };
    const foreignPmms = {
      ...sample('pmms-ireland-live', upper - 3 * 3600000),
      source_id: 'freddie-pmms', source_family: 'freddie-mac', rate_benchmark: true,
      title: '30-Year Fixed Mortgage Rates Fall to 3.8%',
      description: 'Dublin borrowers saw 30-year fixed mortgage rates fall to 3.8% this week across major Irish retail mortgage lenders following regional European bond declines and local central bank guidance.'
    };
    assert(validArchPmms.description.length >= 180 && validMnd.description.length >= 180 && foreignPmms.description.length >= 180, 'all three benchmark bodies must exceed 160-char freshBenchmarks threshold');
    const collector = {
      cache: {},
      collect: async () => [
        { items: [validMnd], health: { id: 'mnd-rates', status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } },
        { items: [foreignPmms], health: { id: 'freddie-pmms', status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } }
      ],
      enrich: async batch => batch
    };
    const prepStep = await runPipeline('daily', { root, env: { PUBLISH_NOW: '2026-12-01T01:00:00Z', NEWS_DATA_DIR: dataDir, NEWS_STATE_DIR: stateDir, PIPELINE_UNTIL: 'prepared' }, collector });
    const prepared = JSON.parse(await fs.readFile(path.join(prepStep.issue_dir, 'prepared.json'), 'utf8'));
    assert(prepared.snapshot.items.some(it => it.id === 'pmms-us-arch' && it.rate_reserve_only === true), 'disqualified foreign 2nd benchmark must not block verified US archived PMMS backup');
    assert(prepared.snapshot.rate_fallback_audit.admitted.some(entry => entry.id === 'pmms-us-arch' && entry.reason === 'benchmark_rate_reserve'), 'must admit independent archived PMMS in pre-enrich phase, not wait for post-enrich recovery');
  }
});

test('Round 6 regressions: unclosed RSS inner tags, same-sentence US observed rate binding, post-enrich 2nd benchmark reserve, legacy v1 contract, multi-candidate assembly, and canary-short circuit breaker', async t => {
  const upper = Date.parse('2026-12-01T05:00:00+08:00');
  const lower = Date.parse('2026-11-30T05:00:00+08:00');
  const src = { id: 'feed-r6', name: 'R6 Feed', url: 'https://example.com/feed/', family: 'r6', region: 'national', tier: 'A', weight: 8, tags: ['housing'], rss_max_pages: 2 };

  // 1) P0-1: Unclosed field tag (</description> missing), unclosed extension tag (<ext:broken>), and unclosed inner field tag (<p>) must mark well_formed: false and keep source_upper frozen.
  {
    const prevUpper = Date.parse('2026-11-29T21:00:00Z');
    const newUpper = Date.parse('2026-11-30T21:00:00Z');
    const missingDescClose = `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><item><title>US housing market update one today</title><link>https://example.com/1</link><pubDate>${new Date(newUpper - 3600000).toUTCString()}</pubDate><description>${longBody}</description></item><item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${new Date(prevUpper - 3600000).toUTCString()}</pubDate><description>${longBody}</item></channel></rss>`;
    const unclosedExt = `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><item><title>US housing market update one today</title><link>https://example.com/1</link><pubDate>${new Date(newUpper - 3600000).toUTCString()}</pubDate><description>${longBody}</description></item><item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${new Date(prevUpper - 3600000).toUTCString()}</pubDate><description>${longBody}</description><ext:broken></item></channel></rss>`;
    const unclosedInnerHtml = `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><item><title>US housing market update one today</title><link>https://example.com/1</link><pubDate>${new Date(newUpper - 3600000).toUTCString()}</pubDate><description><p>${longBody}</description></item></channel></rss>`;
    const validNestedExt = `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><item><title>US housing market update one today</title><link>https://example.com/1</link><pubDate>${new Date(newUpper - 3600000).toUTCString()}</pubDate><description>${longBody}</description><ext:related><item><title>Nested extension item ignored</title></item></ext:related></item><item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${new Date(prevUpper - 3600000).toUTCString()}</pubDate><description>${longBody}</description></item></channel></rss>`;
    const validAtomXhtml = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>F</title><entry><title>US housing market atom update</title><link href="https://example.com/atom1"/><updated>${new Date(newUpper - 3600000).toISOString()}</updated><content type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml"><p>${longBody}</p></div></content></entry></feed>`;

    assert.equal(parseFeedDetailed(missingDescClose, src).well_formed, false);
    assert.equal(parseFeedDetailed(unclosedExt, src).well_formed, false);
    assert.equal(parseFeedDetailed(unclosedInnerHtml, src).well_formed, false);
    assert.equal(parseFeedDetailed(validNestedExt, src).well_formed, true);
    assert.equal(parseFeedDetailed(validNestedExt, src).items.length, 2);
    assert.equal(parseFeedDetailed(validAtomXhtml, src).well_formed, true);

    for (const badXml of [missingDescClose, unclosedExt, unclosedInnerHtml]) {
      const collector = createCollector({
        now: newUpper + 60000, lower: prevUpper, upper: newUpper,
        priorState: { [src.id]: { coverage: { lower: prevUpper - 86400000, upper: prevUpper } } },
        fetchImpl: async () => new Response(badXml, { status: 200, headers: { 'content-type': 'application/rss+xml' } })
      });
      const res = await collector.collect([src]);
      const [{ health }] = res;
      assert.equal(health.stop_reason, 'truncated_feed');
      assert.equal(health.coverage, null);
      const staged = stageCapture(
        { source_upper: { [src.id]: prevUpper } },
        [src], res, { lower: prevUpper, upper: newUpper }, null, newUpper
      );
      assert.equal(staged.checkpoint.source_upper[src.id], prevUpper, 'broken inner XML must keep source_upper frozen');
    }
  }

  // 2) P0-2: Same-sentence US observed rate binding rejects modal/conditional, unrelated buyer %, and spliced two-sentence/title-body attacks across pipeline, assertDailyLeadRate, and validateIssue.
  {
    const buildDec1Issue = rawItem => {
      const frozen = freezeEditorEvidence(rawItem);
      const body1 = frozen.editor_evidence.find(r => r.id === 'body-1')?.text || rawItem.title;
      const item = {
        ...frozen,
        section: 'national',
        capital_focus: false,
        importance: 4,
        tags: ['housing', 'national', 'rates'],
        primary_event: 'market_research_policy',
        event_evidence_id: 'body-1',
        event_evidence: body1,
        market_scope: 'us',
        market_evidence_id: 'body-1',
        market_evidence: body1,
        market_role: 'market_policy',
        geo_evidence: null,
        title_zh: '美国按揭利率动态观察',
        summary_zh: '报道梳理最新按揭利率与市场背景信息。',
        impact: 'neutral',
        evidence_quote: body1
      };
      return {
        schema_version: 2, editorial_schema: 2, kind: 'daily', date: '2026-12-01',
        publish_date: '2026-12-01', generated_at: upper,
        window: { lower, upper, date: '2026-12-01' },
        editorial_protocol: frozen.editorial_protocol,
        selection_target: 20, selection_count: 1, selection_shortfall: 19,
        writing_policy: DAILY_WRITING_POLICY, content_target: 1,
        summary_status: 'unavailable', publication_status: 'complete',
        coverage_status: 'complete', coverage_reasons: [], content_status: 'passed',
        items: [item], executive_summary: null, themes: []
      };
    };

    const modalSurvey = {
      ...sample('modal-survey', upper - 3600000), source_id: 'a', source_family: 'a',
      title: 'U.S. Mortgage Rates Survey Overview',
      description: 'U.S. mortgage rates could fall to 5% if inflation eases across the United States housing market later this quarter according to market commentary and brokerage analyst scenarios published this week.'
    };
    const modalObsTitle = {
      ...sample('modal-obs-title', upper - 3600000), source_id: 'a', source_family: 'a',
      title: 'U.S. 30-Year Fixed Mortgage Rates Fall',
      description: 'U.S. mortgage rates could fall to 5% if inflation eases across the United States housing market later this quarter according to market commentary and brokerage analyst scenarios published this week.'
    };
    const buyerPct = {
      ...sample('buyer-pct', upper - 3600000), source_id: 'a', source_family: 'a',
      title: 'U.S. 30-Year Fixed Mortgage Rates Lower Homebuyer Confidence',
      description: 'Roughly 25% of surveyed U.S. homebuyers plan to purchase a home despite elevated mortgage rates this autumn according to a consumer poll.'
    };
    const appsPct = {
      ...sample('apps-pct', upper - 3600000), source_id: 'a', source_family: 'a',
      title: 'U.S. 30-Year Fixed Mortgage Rates Steady as Applications Jump',
      description: 'U.S. 30-year fixed mortgage applications rose 25% this week as purchase activity picked up following seasonal holiday slowdowns.'
    };
    const splicedLisbonHoliday = {
      ...sample('spliced-lisbon', upper - 3600000), source_id: 'a', source_family: 'a',
      title: '30-Year Fixed Mortgage Rates Fall to 3.9% This Week',
      description: 'Lisbon borrowers saw 30-year fixed mortgage rates fall to 3.9% this week across local lenders. Separately, U.S. mortgage lenders closed for a federal holiday.'
    };
    const splicedReykjavikHoliday = {
      ...sample('spliced-reykjavik', upper - 3600000), source_id: 'a', source_family: 'a',
      title: '30-Year Fixed Mortgage Rates Fall to 3.9% This Week',
      description: 'Reykjavik borrowers saw 30-year fixed mortgage rates fall to 3.9% this week across local lenders. Separately, U.S. mortgage lenders closed for a federal holiday.'
    };
    const splicedTitleBody = {
      ...sample('spliced-title-body', upper - 3600000), source_id: 'a', source_family: 'a',
      title: 'U.S. 30-Year Fixed Mortgage Rates Fall',
      description: 'Reykjavik borrowers saw 30-year fixed mortgage rates fall to 3.9% this week across regional lenders following local bond movements.'
    };

    for (const bad of [modalSurvey, modalObsTitle, buyerPct, appsPct, splicedLisbonHoliday, splicedReykjavikHoliday, splicedTitleBody]) {
      assert.equal(isQualifiedLeadRateStory(bad, { upper }), false, `${bad.id} must fail isQualifiedLeadRateStory`);
      const issue = buildDec1Issue(bad);
      assert.throws(() => assertDailyLeadRate(issue), /Daily issue must place the latest mortgage rate story first|contradicts US market scope|lacks explicit US market subject evidence/, `${bad.id} must fail assertDailyLeadRate`);
      assert.throws(() => validateIssue(issue), /Daily issue must place the latest mortgage rate story first|US scope contradicts the selected country|contradicts US market scope|lacks explicit US market subject evidence/, `${bad.id} must fail validateIssue`);
    }

    // Pipeline simulation must also block modalSurvey / modalObsTitle from becoming ready lead.
    const root = await sandbox(t);
    const dataDir = path.join(root, 'data'), stateDir = path.join(root, 'state');
    const sources = [{ id: 'a', name: 'Source A', family: 'a', tier: 1, weight: 8, tags: ['housing'], url: 'https://a.invalid/rss' }];
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources }, null, 2));
    await fs.writeFile(path.join(stateDir, 'collection-checkpoint.json'), JSON.stringify({
      schema_version: 2, initialized_sources: ['a'], source_upper: { a: lower }, pending: null
    }));
    const normalStory = { ...sample('normal-r6', upper - 7200000), source_id: 'a', source_family: 'a', title: 'U.S. housing inventory expands across major metros', description: 'U.S. active housing inventory expanded 11% year-over-year across major metropolitan areas in November according to national brokerage disclosures and regional MLS housing market reports.' };
    const collector = {
      cache: {},
      collect: async () => [{ items: [modalSurvey, modalObsTitle, normalStory], health: { id: 'a', status: 'ok', articles: 3, undated: 0, coverage: { lower, upper } } }],
      enrich: async batch => batch
    };
    const fetchImpl = async (_url, req) => {
      const input = JSON.parse(JSON.parse(req.body).messages[1].content);
      const okJson = body => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(body) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (Array.isArray(input)) return okJson({ decisions: input.map(it => modelDecision(it.id, { importance: 4 })) });
      if (input.review_target) return okJson({ status: 'pass', issues: [], items: [] });
      return okJson({
        items: input.items.map(it => ({ id: it.id, title_zh: '美国住宅动态 ' + it.id, summary_zh: '美国住宅市场最新动态梳理与趋势观察。', impact: 'neutral', evidence_quote: it.editor_evidence?.[1]?.text || it.title })),
        executive_summary: { sentences: [{ text: '美国住宅库存扩大。', text_en: 'U.S. housing inventory expanded.', item_ids: [input.items[0].id] }] }, themes: []
      });
    };
    await assert.rejects(
      runPipeline('daily', { root, env: { PUBLISH_NOW: '2026-12-01T01:00:00Z', NEWS_DATA_DIR: dataDir, NEWS_STATE_DIR: stateDir, PIPELINE_UNTIL: 'ready', LLM_ENDPOINT: 'https://offline.invalid', LLM_API_KEY: 'k' }, collector, llmOptions: { fetchImpl, retryDelays: [0, 0], sleep: async () => {} } }),
      /Daily issue must place the latest mortgage rate story first|lacks explicit US market subject evidence/
    );

    // Positive controls for real MND rate phrasing.
    assert.equal(isObservedRateSentence('After multiple lenders made mid-day adjustments, our rate index fell to 7.33% (down 0.12% from yesterday).'), true);
    assert.equal(isObservedRateSentence("Today's rate movement was fairly muted with the average top-tier 30yr fixed rate only dropping 0.02%."), true);
    assert.equal(isObservedRateSentence("It wasn't until stocks began to swoon around 10am ET that bond yields dropped, thus allowing mortgage lenders to set today's rates a bit lower than they otherwise could have."), true);
  }

  // 3) P1-1: Post-enrich 2nd benchmark disqualification (valid US teaser before enrich, Ireland body after enrich) must admit independent archived US PMMS as rate_reserve_only.
  {
    const root = await sandbox(t);
    const dataDir = path.join(root, 'data'), stateDir = path.join(root, 'state');
    const sources = [
      { id: 'mnd-rates', name: 'Mortgage News Daily — Rate Watch', family: 'mnd', tier: 1, weight: 8, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://mnd.invalid/rss' },
      { id: 'freddie-pmms', name: 'Freddie Mac PMMS', family: 'freddie-mac', tier: 1, weight: 10, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://pmms.invalid/' }
    ];
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources }, null, 2));
    const validArchPmms = {
      ...sample('pmms-us-arch-r6', upper - 4 * 86400000),
      source_id: 'freddie-pmms', source_family: 'freddie-mac', rate_benchmark: true,
      title: 'Freddie Mac PMMS Weekly Mortgage Rates',
      description: 'Freddie Mac PMMS reports U.S. 30-year fixed mortgage rates averaged 6.45% across the United States housing market according to weekly national lender survey disclosures and rate tables.'
    };
    await fs.writeFile(path.join(dataDir, '2026-11-26.json'), JSON.stringify({ kind: 'daily', date: '2026-11-26', items: [validArchPmms] }));
    const validMnd = {
      ...sample('mnd-us-live-r6', upper - 2 * 3600000),
      source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true,
      title: 'Mortgage Rates Move Slightly Lower',
      description: 'Mortgage News Daily reports U.S. 30-year fixed mortgage rates moved slightly lower to 6.40% across the United States housing market today with steady national lender pricing and modest bond gains.'
    };
    const teaserPmms = {
      ...sample('pmms-live-swap-r6', upper - 3 * 3600000),
      source_id: 'freddie-pmms', source_family: 'freddie-mac', rate_benchmark: true,
      title: '30-Year Fixed Mortgage Rates Fall to 3.8%',
      description: 'Freddie Mac PMMS teaser summary reports 30-year fixed mortgage rates fell to 3.8% this week across major lenders while borrowers reassessed monthly refinancing options and housing affordability.'
    };
    const irelandEnrichedBody = 'Dublin borrowers saw 30-year fixed mortgage rates fall to 3.8% this week across major Irish retail mortgage lenders following regional European bond declines and central bank commentary in Ireland.';
    assert(validArchPmms.description.length >= 180 && validMnd.description.length >= 180 && teaserPmms.description.length >= 180 && irelandEnrichedBody.length >= 180);
    const collector = {
      cache: {},
      collect: async () => [
        { items: [validMnd], health: { id: 'mnd-rates', status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } },
        { items: [teaserPmms], health: { id: 'freddie-pmms', status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } }
      ],
      enrich: async batch => batch.map(it => it.id === 'pmms-live-swap-r6'
        ? { ...it, description: irelandEnrichedBody, evidence_status: 'article' }
        : it)
    };
    const prepStep = await runPipeline('daily', { root, env: { PUBLISH_NOW: '2026-12-01T01:00:00Z', NEWS_DATA_DIR: dataDir, NEWS_STATE_DIR: stateDir, PIPELINE_UNTIL: 'prepared' }, collector });
    const prepared = JSON.parse(await fs.readFile(path.join(prepStep.issue_dir, 'prepared.json'), 'utf8'));
    assert(prepared.snapshot.items.some(it => it.id === 'pmms-us-arch-r6' && it.rate_reserve_only === true), 'post-enrich 2nd benchmark disqualification must admit archived US PMMS backup');
    assert(prepared.snapshot.rate_fallback_audit.admitted.some(entry => entry.id === 'pmms-us-arch-r6' && entry.reason === 'post_enrich_benchmark_reserve'));
  }

  // 4) P1-2: Legacy daily-pool-v1 contract keeps exact pre-change title matching (forecast mortgage story at items[1] still rejected).
  {
    const v1Lower = Date.parse('2026-11-18T01:00:00Z');
    const v1Upper = Date.parse('2026-11-19T01:00:00Z');
    const mkV1 = (id, title, desc) => {
      const frozen = freezeEditorEvidence({ ...sample(id, v1Upper - 3600000), title, description: desc }, { protocol: 'evidence-refs-v2' });
      const body1 = frozen.editor_evidence[1].text;
      return {
        ...frozen, section: 'national', capital_focus: false, importance: 4, tags: ['housing', 'national'],
        primary_event: 'market_research_policy', event_evidence_id: 'body-1', event_evidence: body1,
        market_scope: 'us', market_evidence_id: 'body-1', market_evidence: body1, market_role: 'market_policy',
        geo_evidence: null, title_zh: '美国住宅动态 ' + id, summary_zh: '美国住宅市场最新动态梳理与趋势观察。',
        impact: 'neutral', evidence_quote: body1
      };
    };
    const v1Issue = {
      schema_version: 2, editorial_schema: 2, kind: 'daily', date: '2026-11-19', publish_date: '2026-11-19', generated_at: v1Upper,
      window: { lower: v1Lower, upper: v1Upper, date: '2026-11-19' },
      editorial_protocol: 'evidence-refs-v2', selection_target: 20, selection_count: 2, selection_shortfall: 18,
      writing_policy: LEGACY_DAILY_WRITING_POLICY, content_target: 2, summary_status: 'unavailable',
      publication_status: 'complete', coverage_status: 'complete', coverage_reasons: [], content_status: 'passed',
      items: [
        mkV1('v1-lead', 'U.S. existing home sales rose 3% in October', 'U.S. existing home sales rose 3% in October across major metropolitan markets according to national brokerages.'),
        mkV1('v1-forecast', 'Mortgage Rates Forecast 2027: Economists See 6% Floor', 'Economists forecast U.S. mortgage rates could hover near 6% in 2027 depending on inflation trends.')
      ],
      executive_summary: null, themes: []
    };
    assert.throws(() => validateIssue(v1Issue), /Daily issue must place the latest mortgage rate story first/);
  }

  // 5) P2-2: assembleDailyEdition evaluates all candidates in each strategy tier (2nd regular rate reserve saves BTR family slot).
  {
    const rateDesc = 'U.S. 30-year fixed mortgage rates edged lower to 6.30% across the United States housing market according to updated national survey data.';
    const mk = (id, fam, extra = {}) => ({ id, source_family: fam, section: 'national', tags: ['housing', 'national'], importance: 4, published_at: upper - 3600000, title: 'US housing market update ' + id, description: 'U.S. housing market update across the United States.', ...extra });
    const leadFail = mk('mnd-fail', 'mnd', { source_id: 'mnd-rates', rate_benchmark: true, title: 'MND 30-Year Fixed Mortgage Rates', description: rateDesc });
    const btrFail = mk('btr-fail', 'pub-x', { section: 'btr', tags: ['btr-sfr', 'national'], importance: 3 });
    const f1 = mk('btr-fam-1', 'fam-btr', { importance: 3 });
    const f2 = mk('btr-fam-2', 'fam-btr', { importance: 3 });
    const n3 = mk('n3', 'fam-c', { importance: 3 });
    const n4 = mk('n4', 'fam-d', { importance: 3 });
    // Newer regular rate reserve shares fam-btr (3rd slot -> would block btr-res!); 2nd regular rate reserve is on fam-e.
    const rateReserve1 = mk('reg-rate-1', 'fam-btr', { published_at: upper - 1800000, title: 'U.S. 30-Year Fixed Mortgage Rates Edge Lower to 6.28%', description: rateDesc });
    const rateReserve2 = mk('reg-rate-2', 'fam-e', { published_at: upper - 5400000, title: 'U.S. 30-Year Fixed Mortgage Rates Hold at 6.30%', description: rateDesc });
    const btrReserve = mk('btr-res', 'fam-btr', { section: 'btr', tags: ['btr-sfr', 'national'], importance: 3 });
    const primary6 = [leadFail, btrFail, f1, f2, n3, n4];
    const pool6 = [...primary6, rateReserve1, rateReserve2, btrReserve];
    const cards6 = [f1, f2, n3, n4, rateReserve1, rateReserve2, btrReserve];
    for (const allowPartial of [false, true]) {
      const res = assembleDailyEdition(primary6, pool6, cards6, null, { allowPartial, requireLeadRate: true, sourceCap: 3, windowUpper: upper });
      assert(res, `multi-candidate assembly must succeed when allowPartial=${allowPartial}`);
      assert.equal(res.items.length, 6);
      assert.equal(res.items[0].id, 'reg-rate-2');
      assert(res.items.some(it => it.id === 'btr-res' && it.section === 'btr'));
      assert.deepEqual(res.writing.family_exceptions || [], []);
    }
  }

  // 6) P2-3: HTML directory short unreadable HTTP 200 canary followed by 3 consecutive 403s must still trip access_blocked circuit breaker without fetching remaining links.
  {
    const dirSrc = {
      id: 'html-canary-cb', name: 'HTML Canary CB', url: 'https://dir.example.com/news/',
      type: 'html', family: 'dir-cb', region: 'national', tier: 'A', weight: 8, tags: ['housing'],
      include: '/news/post-\\d+', max_articles: 6
    };
    const listingHtml = `<html><body>${[1, 2, 3, 4, 5, 6].map(n => `<a href="/news/post-${n}/">Housing Market Post Number ${n} Coverage</a>`).join('')}</body></html>`;
    const shortHtml = '<html><head><title>Short Canary Post</title></head><body><article><p>Too short teaser.</p></article></body></html>';
    const fetchedArticles = [];
    const collector = createCollector({
      sources: [dirSrc], now: upper + 60000, lower, upper,
      fetchImpl: async url => {
        if (url === dirSrc.url) return new Response(listingHtml, { status: 200, headers: { 'content-type': 'text/html' } });
        fetchedArticles.push(url);
        if (url.endsWith('/post-1/')) return new Response(shortHtml, { status: 200, headers: { 'content-type': 'text/html' } });
        return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      }
    });
    const [{ health }] = await collector.collect([dirSrc]);
    assert.equal(health.discovered, 6);
    assert.equal(health.stop_reason, 'access_blocked');
    assert.equal(health.status, 'unreadable');
    assert.equal(health.coverage, null);
    assert.equal(fetchedArticles.length, 4, 'must stop after 1 unreadable canary + 3 consecutive 403s rather than fetching all 6 links');
  }
});

test('Round 7 regressions: XML case/attr syntax, same-clause US rate binding & negation/Treasury bps, legacy v1 Toronto-based scope, and prefer_link_title canary trimming', async t => {
  const upper = Date.parse('2026-12-01T05:00:00+08:00');
  const lower = Date.parse('2026-11-30T05:00:00+08:00');

  // 1) P0-1: Case-mismatched tags, unquoted/duplicate attrs, invalid comment --, and stray ]]> must set well_formed: false and freeze source_upper.
  {
    const src = { id: 'feed-r7', name: 'R7 Feed', url: 'https://example.com/feed/', family: 'r7', region: 'national', tier: 'A', weight: 8, tags: ['housing'], rss_max_pages: 2 };
    const prevUpper = Date.parse('2026-11-29T21:00:00Z');
    const newUpper = Date.parse('2026-11-30T21:00:00Z');
    const tNew = new Date(newUpper - 3600000).toUTCString();
    const tOld = new Date(prevUpper - 3600000).toUTCString();
    const item1 = `<item><title>US housing market update one today</title><link>https://example.com/1</link><pubDate>${tNew}</pubDate><description>${longBody}</description></item>`;
    const badFeeds = [
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title>${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description><p>${longBody}</P></description></item></channel></rss>`,
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title>${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description>${longBody}</description><ext:Related>meta</ext:related></item></channel></rss>`,
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title>${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description><p invalid=unquoted>${longBody}</p></description></item></channel></rss>`,
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title>${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description>${longBody}</description></item></channel></RSS>`,
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title>${item1}<item attr="1" attr="2"><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description>${longBody}</description></item></channel></rss>`,
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><!-- bad -- comment -->${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description>${longBody}</description></item></channel></rss>`,
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><!-- broken --->${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description>${longBody}</description></item></channel></rss>`,
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><??>${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description>${longBody}</description></item></channel></rss>`,
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title><!garbage>${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description>${longBody}</description></item></channel></rss>`,
      `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title>${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description>${longBody} ]]> stray</description></item></channel></rss>`
    ];
    for (const badXml of badFeeds) {
      assert.equal(parseFeedDetailed(badXml, src).well_formed, false);
      const col = createCollector({
        sources: [src], now: newUpper + 60000, lower: prevUpper, upper: newUpper,
        fetchImpl: async () => new Response(badXml, { status: 200, headers: { 'content-type': 'application/rss+xml' } })
      });
      const res = await col.collect([src]);
      assert.equal(res[0].health.stop_reason, 'truncated_feed');
      assert.equal(res[0].health.coverage, null);
      const staged = stageCapture({ source_upper: { [src.id]: prevUpper } }, [src], res, { lower: prevUpper, upper: newUpper }, null, newUpper);
      assert.equal(staged.checkpoint.source_upper[src.id], prevUpper);
    }
    const goodXml = `<?xml version="1.0"?><rss version="2.0"><channel><title>F</title>${item1}<item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${tOld}</pubDate><description><p class="lead">${longBody}</p></description><ext:Related><item><title>Ignored nested item</title></item></ext:Related></item></channel></rss>`;
    assert.equal(parseFeedDetailed(goodXml, src).well_formed, true);
    const goodCol = createCollector({
      sources: [src], now: newUpper + 60000, lower: prevUpper, upper: newUpper,
      fetchImpl: async () => new Response(goodXml, { status: 200, headers: { 'content-type': 'application/rss+xml' } })
    });
    const goodRes = await goodCol.collect([src]);
    assert.equal(goodRes[0].health.coverage_basis, 'ordered_date_horizon');
    assert.deepEqual(goodRes[0].health.coverage, { lower: prevUpper, upper: newUpper });
  }

  // 2) P0-2: Same-clause binding rejects reporting-clause US + foreign rate clause (Lisbon/Reykjavik), negated movement, apps %, and Treasury bps across validateIssue and pipeline/evidence_rebound.
  {
    const buildDec1Issue = rawItem => {
      const frozen = freezeEditorEvidence(rawItem);
      const body1 = frozen.editor_evidence.find(r => r.id === 'body-1')?.text || rawItem.title;
      const item = {
        ...frozen, section: 'national', capital_focus: false, importance: 4, tags: ['housing', 'national', 'rates'],
        primary_event: 'market_research_policy', event_evidence_id: 'body-1', event_evidence: body1,
        market_scope: 'us', market_evidence_id: 'body-1', market_evidence: body1, market_role: 'market_policy',
        geo_evidence: null, title_zh: '美国按揭利率观察', summary_zh: '报道梳理最新按揭利率与市场背景信息。',
        impact: 'neutral', evidence_quote: body1
      };
      return {
        schema_version: 2, editorial_schema: 2, kind: 'daily', date: '2026-12-01', publish_date: '2026-12-01', generated_at: upper,
        window: { lower, upper, date: '2026-12-01' }, editorial_protocol: frozen.editorial_protocol,
        selection_target: 20, selection_count: 1, selection_shortfall: 19, writing_policy: DAILY_WRITING_POLICY,
        content_target: 1, summary_status: 'unavailable', publication_status: 'complete',
        coverage_status: 'complete', coverage_reasons: [], content_status: 'passed',
        items: [item], executive_summary: null, themes: []
      };
    };

    const badCases = [
      { ...sample('r7-lisbon-clause', upper - 3600000), source_id: 'a', source_family: 'a', title: 'U.S. 30-Year Fixed Mortgage Rates Fall', description: 'U.S. mortgage lenders reported that mortgage rates in Lisbon fell to 4.8% this week across Portuguese retail banks following regional bond adjustments and local central bank guidance.' },
      { ...sample('r7-reyk-clause', upper - 3600000), source_id: 'a', source_family: 'a', title: 'U.S. 30-Year Fixed Mortgage Rates Fall', description: 'U.S. mortgage lenders reported that mortgage rates in Reykjavik fell to 4.8% this week across local retail banks following regional bond adjustments and Icelandic funding shifts.' },
      { ...sample('r7-negated', upper - 3600000), source_id: 'a', source_family: 'a', title: 'U.S. 30-Year Fixed Mortgage Rates Fall', description: 'U.S. 30-year fixed mortgage rates did not fall to 5% this week across the United States housing market despite earlier investor optimism around slowing inflation readings.' },
      { ...sample('r7-apps-clause', upper - 3600000), source_id: 'a', source_family: 'a', title: 'U.S. 30-Year Fixed Mortgage Rates Fall', description: 'With U.S. 30-year fixed mortgage rates in focus, refinance mortgage applications rose 25% this week across the United States housing market according to lender volume tallies.' },
      { ...sample('r7-treasury-bps', upper - 3600000), source_id: 'a', source_family: 'a', title: 'U.S. 30-Year Fixed Mortgage Rates Fall', description: 'U.S. 30-year fixed mortgage rates were in focus after the 10-year Treasury yield rose 12 basis points across bond trading desks in New York following CPI disclosures.' },
      { ...sample('r8-freddie-reyk', upper - 3 * 86400000), source_id: 'a', source_family: 'a', title: 'U.S. 30-Year Fixed Mortgage Rates Fall', description: 'Freddie Mac reported that Reykjavik mortgage rates fell to 4.8% this week across local retail banks following Nordic bond yield shifts and domestic funding adjustments.' },
      { ...sample('r8-no-evidence', upper - 3 * 86400000), source_id: 'a', source_family: 'a', title: 'U.S. 30-Year Fixed Mortgage Rates Drop', description: 'There was no evidence that U.S. 30-year fixed mortgage rates fell to 5% this week across the United States housing market according to lender pricing records.' }
    ];
    for (const bad of badCases) {
      assert.equal(isQualifiedLeadRateStory(bad, { upper }), false, `${bad.id} must fail isQualifiedLeadRateStory`);
      const issue = buildDec1Issue(bad);
      assert.throws(() => assertDailyLeadRate(issue), /Daily issue must place the latest mortgage rate story first|contradicts US market scope|lacks explicit US market subject evidence/, `${bad.id} must fail assertDailyLeadRate`);
      assert.throws(() => validateIssue(issue), /Daily issue must place the latest mortgage rate story first|US scope contradicts the selected country|contradicts US market scope|lacks explicit US market subject evidence/, `${bad.id} must fail validateIssue`);
    }

    // Pipeline simulation: both direct run AND 2-step cold resume from frozen editor.json (testing evidence_rebound on 10-day backlog) must reject all bad rate stories.
    for (const mode of ['direct_keep', 'cold_resume_rejected_backlog']) {
      const root = await sandbox(t);
      const dataDir = path.join(root, 'data'), stateDir = path.join(root, 'state');
      await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources: [{ id: 'a', name: 'Source A', family: 'a', tier: 1, weight: 8, tags: ['housing'], url: 'https://a.invalid/rss' }] }, null, 2));
      const backlogItems = [
        { ...badCases[5], content_hash: 'h-reyk', acquisition_window: { lower: upper - 4 * 86400000, upper: upper - 2 * 86400000 } },
        { ...badCases[6], content_hash: 'h-noev', acquisition_window: { lower: upper - 4 * 86400000, upper: upper - 2 * 86400000 } }
      ];
      await fs.writeFile(path.join(stateDir, 'collection-checkpoint.json'), JSON.stringify({
        schema_version: 2,
        initialized_sources: ['a'],
        source_upper: { a: lower },
        pending: mode === 'cold_resume_rejected_backlog'
          ? { schema_version: 3, provenance: 'live', coverage_status: 'unverified', cutoff_upper: upper - 2 * 86400000, window: { lower: upper - 4 * 86400000, upper: upper - 2 * 86400000, hours: 48 }, items: backlogItems, source_health: [] }
          : null
      }));
      const normalStory = { ...sample('r7-normal', upper - 7200000), source_id: 'a', source_family: 'a', title: 'U.S. housing inventory expands across major metros', description: 'U.S. active housing inventory expanded 11% year-over-year across major metropolitan areas in November according to national brokerage disclosures and regional MLS housing market reports.' };
      const itemsIn = mode === 'direct_keep'
        ? [badCases[0], badCases[1], { ...badCases[5], published_at: upper - 3600000 }, { ...badCases[6], published_at: upper - 3600000 }, normalStory]
        : [normalStory];
      const collector = {
        cache: {},
        collect: async () => [{ items: itemsIn, health: { id: 'a', status: 'ok', articles: itemsIn.length, undated: 0, coverage: { lower, upper } } }],
        enrich: async batch => batch
      };
      const fetchImpl = async (_url, req) => {
        const input = JSON.parse(JSON.parse(req.body).messages[1].content);
        const okJson = body => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(body) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
        if (Array.isArray(input)) {
          return okJson({ decisions: input.map(it => mode === 'cold_resume_rejected_backlog' && it.title.includes('Mortgage Rates')
            ? { id: it.id, keep: false, duplicate_of: null, reason: 'model rejected' }
            : modelDecision(it.id, { importance: 4 })) });
        }
        if (input.review_target) return okJson({ status: 'pass', issues: [], items: [] });
        return okJson({
          items: input.items.map(it => ({ id: it.id, title_zh: '美国住宅动态 ' + it.id, summary_zh: '美国住宅市场最新动态梳理与趋势观察。', impact: 'neutral', evidence_quote: it.editor_evidence?.[1]?.text || it.title })),
          executive_summary: { sentences: [{ text: '美国住宅库存扩大。', text_en: 'U.S. housing inventory expanded.', item_ids: [input.items[0].id] }] }, themes: []
        });
      };
      const baseEnv = { PUBLISH_NOW: '2026-12-01T01:00:00Z', NEWS_DATA_DIR: dataDir, NEWS_STATE_DIR: stateDir, LLM_ENDPOINT: 'https://offline.invalid', LLM_API_KEY: 'k' };
      if (mode === 'cold_resume_rejected_backlog') {
        const editorStep = await runPipeline('daily', { root, env: { ...baseEnv, PIPELINE_UNTIL: 'editor' }, collector, llmOptions: { fetchImpl, retryDelays: [0, 0], sleep: async () => {} } });
        const savedEditor = JSON.parse(await fs.readFile(path.join(editorStep.issue_dir, 'editor.json'), 'utf8'));
        assert(savedEditor.some(row => row.id === 'r8-freddie-reyk' && row.keep === false));
        assert(savedEditor.some(row => row.id === 'r8-no-evidence' && row.keep === false));
      }
      await assert.rejects(
        runPipeline('daily', { root, env: { ...baseEnv, PIPELINE_UNTIL: 'ready' }, collector, llmOptions: { fetchImpl, retryDelays: [0, 0], sleep: async () => {} } }),
        /Daily issue must place the latest mortgage rate story first|lacks explicit US market subject evidence|contradicts US market scope/
      );
    }
  }

  // 3) P1-1: Legacy daily-pool-v1 preserves EXACT HEAD behavior (Lisbon & Toronto-based accepted, Canada-based rejected on both evidence-refs-v1 & v2), while daily-pool-v2 rejects Lisbon and accepts Toronto-based & Canada-based California stories.
  {
    const v1Lower = Date.parse('2026-11-18T05:00:00+08:00');
    const v1Upper = Date.parse('2026-11-19T05:00:00+08:00');
    const mkScopeIssue = ({ date, lower: wLower, upper: wUpper, writingPolicy, protocol, id, text, rateLead = false }) => {
      const baseItem = { ...sample(id, wUpper - 3600000), title: 'Regional housing inventory expands in October', description: text + ' Active listings rose across major metropolitan markets.' };
      const frozen = protocol === 'evidence-refs-v2'
        ? freezeEditorEvidence(baseItem, { protocol })
        : { ...baseItem, editorial_protocol: 'evidence-refs-v1', editor_evidence: [{ id: 'title', text: baseItem.title }, { id: 'body-1', text }, { id: 'body-2', text: 'Active listings rose across major metropolitan markets.' }] };
      const storyCard = {
        ...frozen, section: 'national', capital_focus: false, importance: 4, tags: ['housing', 'national'],
        primary_event: 'market_research_policy', event_evidence_id: 'body-1', event_evidence: text,
        market_scope: 'us', market_evidence_id: 'body-1', market_evidence: text, market_role: 'market_policy',
        geo_evidence: null, title_zh: '区域十月住宅库存回升', summary_zh: '研究报告显示区域十月主要都会区住宅库存有所增长。',
        impact: 'neutral', evidence_quote: baseItem.description
      };
      const items = [];
      if (rateLead) {
        const rateBase = { ...sample(id + '-rate', wUpper - 1800000), source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true, title: 'Mortgage Rates Move Slightly Lower', description: 'Mortgage News Daily reports U.S. 30-year fixed mortgage rates edged lower to 6.40% across the United States housing market today with steady national lender quotes.' };
        const rateFrozen = freezeEditorEvidence(rateBase, { protocol });
        items.push({
          ...rateFrozen, section: 'national', capital_focus: false, importance: 5, tags: ['housing', 'national', 'rates'],
          primary_event: 'market_research_policy', event_evidence_id: 'body-1', event_evidence: rateBase.description,
          market_scope: 'us', market_evidence_id: 'body-1', market_evidence: rateBase.description, market_role: 'market_policy',
          geo_evidence: null, title_zh: '美国按揭利率小幅回落', summary_zh: '美国三十年期固定按揭利率小幅回落至 6.40%。',
          impact: 'neutral', evidence_quote: rateBase.description
        });
      }
      items.push(storyCard);
      return {
        schema_version: 2, editorial_schema: 2, kind: 'daily', date, publish_date: date, generated_at: wUpper,
        window: { lower: wLower, upper: wUpper, date },
        editorial_protocol: protocol, selection_target: 20, selection_count: items.length, selection_shortfall: 20 - items.length,
        writing_policy: writingPolicy, content_target: items.length, summary_status: 'unavailable',
        publication_status: 'complete', coverage_status: 'complete', coverage_reasons: [], content_status: 'passed',
        items, executive_summary: null, themes: []
      };
    };
    const torontoText = 'A Toronto-based research firm reported that California housing inventory grew across major metropolitan areas in October.';
    const canadaBasedText = 'A Canada-based research firm reported that California housing inventory grew across major metropolitan areas in October.';
    const lisbonText = 'A local research firm reported that Lisbon housing inventory grew across major metropolitan areas in October.';
    for (const protocol of ['evidence-refs-v1', 'evidence-refs-v2']) {
      assert.doesNotThrow(() => validateIssue(mkScopeIssue({ date: '2026-11-19', lower: v1Lower, upper: v1Upper, writingPolicy: LEGACY_DAILY_WRITING_POLICY, protocol, id: 'v1-tor-' + protocol, text: torontoText })));
      assert.doesNotThrow(() => validateIssue(mkScopeIssue({ date: '2026-11-19', lower: v1Lower, upper: v1Upper, writingPolicy: LEGACY_DAILY_WRITING_POLICY, protocol, id: 'v1-lis-' + protocol, text: lisbonText })));
      assert.throws(() => validateIssue(mkScopeIssue({ date: '2026-11-19', lower: v1Lower, upper: v1Upper, writingPolicy: LEGACY_DAILY_WRITING_POLICY, protocol, id: 'v1-can-' + protocol, text: canadaBasedText })), /US scope contradicts the selected country/);
    }
    // New daily-pool-v2 contract: accepts Toronto-based & Canada-based participant background on California stories, rejects Lisbon market.
    assert.doesNotThrow(() => validateIssue(mkScopeIssue({ date: '2026-12-01', lower, upper, writingPolicy: DAILY_WRITING_POLICY, protocol: 'evidence-refs-v2', id: 'v2-tor', text: torontoText, rateLead: true })));
    assert.doesNotThrow(() => validateIssue(mkScopeIssue({ date: '2026-12-01', lower, upper, writingPolicy: DAILY_WRITING_POLICY, protocol: 'evidence-refs-v2', id: 'v2-can', text: canadaBasedText, rateLead: true })));
    assert.throws(() => validateIssue(mkScopeIssue({ date: '2026-12-01', lower, upper, writingPolicy: DAILY_WRITING_POLICY, protocol: 'evidence-refs-v2', id: 'v2-lis', text: lisbonText, rateLead: true })), /US scope contradicts the selected country/);
  }

  // 4) P1-2: Real config/sources.json har-research (prefer_link_title: true) must run canary evidence check AFTER title trimming so short post-trim body sets canary_error, trips 403 circuit breaker, and disables cache reuse.
  {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const realSources = JSON.parse(await fs.readFile(path.join(repoRoot, 'config/sources.json'), 'utf8')).sources;
    const realHar = realSources.find(s => s.id === 'har-research');
    assert(realHar && realHar.prefer_link_title === true, 'real config/sources.json must contain har-research with prefer_link_title');
    const harSrc = { ...realHar, max_articles: 6 };
    const listingHtml = `<html><body>${[9001, 9002, 9003, 9004, 9005, 9006].map(pid => `<a href="/content/department/newsroom?pid=${pid}">HOUSTON HOUSING Market Monthly Statistical Update ${pid}</a>`).join('')}</body></html>`;
    const preamble = 'Navigation menu Houston Association of Realtors newsroom archive and site links directory banner header '.repeat(4);
    const trimmedShortHtml = `<html><head><title>HAR Newsroom</title></head><body><article><p>${preamble} HOUSTON HOUSING Market Monthly Statistical Update 9001</p></article></body></html>`;

    // Case A: post-trim < 160 chars on index 0 + 403s on subsequent links -> canary_error set, live_articles=0, circuit breaks at 4 requests (not 6).
    const fetchedA = [];
    const colA = createCollector({
      sources: [harSrc], now: upper + 60000, lower, upper,
      fetchImpl: async url => {
        if (url === harSrc.url) return new Response(listingHtml, { status: 200, headers: { 'content-type': 'text/html' } });
        fetchedA.push(url);
        if (url.includes('pid=9001')) return new Response(trimmedShortHtml, { status: 200, headers: { 'content-type': 'text/html' } });
        return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      }
    });
    const [{ items: itemsA, health: healthA }] = await colA.collect([harSrc]);
    assert.equal(itemsA[0].evidence_status, 'insufficient');
    assert.equal(healthA.live_articles, 0);
    assert.equal(healthA.canary_error?.code, 'insufficient_evidence');
    assert.equal(healthA.stop_reason, 'access_blocked');
    assert.equal(healthA.status, 'unreadable');
    assert.equal(healthA.coverage, null);
    assert.equal(fetchedA.length, 4);

    // Case B: with cached old articles on pid=9002..9003, post-trim unreadable canary MUST disable cache reuse and freeze source_upper.
    const oldDate = lower - 3 * 86400000;
    const cacheB = {
      docs: Object.fromEntries([9002, 9003].map(pid => [`https://www.har.com/content/department/newsroom?pid=${pid}`, {
        article: { title: `HOUSTON HOUSING Market Monthly Statistical Update ${pid}`, description: longBody, published_at: oldDate, date_precision: 'timestamp', canonical: `https://www.har.com/content/department/newsroom?pid=${pid}`, content_hash: 'har-' + pid, access: 'public', extraction: 'semantic' },
        final_url: `https://www.har.com/content/department/newsroom?pid=${pid}`,
        checked_at: upper - 86400000
      }]))
    };
    const harShort = { ...realHar, max_articles: 3 };
    const colB = createCollector({
      cache: cacheB, sources: [harShort], now: upper + 60000, lower, upper,
      fetchImpl: async url => {
        if (url === harShort.url) return new Response(listingHtml, { status: 200, headers: { 'content-type': 'text/html' } });
        if (url.includes('pid=9001')) return new Response(trimmedShortHtml, { status: 200, headers: { 'content-type': 'text/html' } });
        return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      }
    });
    const resB = await colB.collect([harShort]);
    assert.equal(resB[0].health.live_articles, 0);
    assert.equal(resB[0].health.cached_articles, 0);
    assert.equal(resB[0].health.canary_error?.code, 'insufficient_evidence');
    assert.equal(resB[0].health.status, 'unreadable');
    assert.equal(resB[0].health.coverage, null);
    assert.equal(stageCapture({ source_upper: { 'har-research': lower } }, [harShort], resB, { lower, upper }, null, upper).checkpoint.source_upper['har-research'], lower);
  }

  // 5) Round 8 P1-2: Paginated RSS whose page 2 redirects to Google News aggregator must mark route_kind='aggregator', stop with aggregator_redirect, refuse coverage, and freeze source_upper.
  {
    const src = { id: 'feed-agg-r8', name: 'Agg Redirect Feed', url: 'https://pub.example.com/feed/', family: 'pub-agg', region: 'national', tier: 'A', weight: 8, tags: ['housing'], rss_max_pages: 3 };
    const prevUpper = Date.parse('2026-11-29T21:00:00Z');
    const newUpper = Date.parse('2026-11-30T21:00:00Z');
    const p1Xml = rssXml([{ title: 'Publisher page one housing update today', link: 'https://pub.example.com/p1', published_at: newUpper - 3600000, description: longBody }]);
    const p2AggXml = rssXml([{ title: 'Aggregator page two old tail story', link: 'https://news.google.com/rss/articles/abc', published_at: prevUpper - 7200000, description: longBody }]);
    const col = createCollector({
      sources: [src], now: newUpper + 60000, lower: prevUpper, upper: newUpper,
      fetchImpl: async url => {
        if (url.includes('paged=2')) {
          const resp = new Response(p2AggXml, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
          Object.defineProperty(resp, 'url', { value: 'https://news.google.com/rss/search?q=housing' });
          return resp;
        }
        return new Response(p1Xml, { status: 200, headers: { 'content-type': 'application/rss+xml' } });
      }
    });
    const res = await col.collect([src]);
    assert.equal(res[0].health.route_kind, 'aggregator');
    assert.equal(res[0].health.stop_reason, 'aggregator_redirect');
    assert.equal(res[0].health.pages_fetched, 2);
    assert.equal(res[0].health.page_trace[1].raw_entries, 1);
    assert.equal(res[0].health.page_trace[1].total_items, 1);
    assert.equal(res[0].health.coverage, null);
    assert.equal(stageCapture({ source_upper: { [src.id]: prevUpper } }, [src], res, { lower: prevUpper, upper: newUpper }, null, newUpper).checkpoint.source_upper[src.id], prevUpper);
  }

  // 6) Round 8 P1-3: Malformed archive benchmark item (e.g. description: 42) must be rejected cleanly without aborting prepared.
  {
    const root = await sandbox(t);
    const dataDir = path.join(root, 'data'), stateDir = path.join(root, 'state');
    const sources = [
      { id: 'mnd-rates', name: 'Mortgage News Daily — Rate Watch', family: 'mnd', tier: 1, weight: 8, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://mnd.invalid/rss' },
      { id: 'freddie-pmms', name: 'Freddie Mac PMMS', family: 'freddie-mac', tier: 1, weight: 10, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://pmms.invalid/' }
    ];
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({ sources }, null, 2));
    const corruptArchPmms = {
      ...sample('pmms-corrupt-r8', upper - 4 * 86400000),
      source_id: 'freddie-pmms', source_family: 'freddie-mac', rate_benchmark: true,
      title: 'Freddie Mac PMMS Weekly Mortgage Rates',
      description: 42
    };
    await fs.writeFile(path.join(dataDir, '2026-11-26.json'), JSON.stringify({ kind: 'daily', date: '2026-11-26', items: [corruptArchPmms] }));
    const validMnd = {
      ...sample('mnd-live-r8', upper - 2 * 3600000),
      source_id: 'mnd-rates', source_family: 'mnd', rate_benchmark: true,
      title: 'Mortgage Rates Move Slightly Lower',
      description: 'Mortgage News Daily reports U.S. 30-year fixed mortgage rates moved slightly lower to 6.40% across the United States housing market today with steady national lender pricing and modest bond gains.'
    };
    const collector = {
      cache: {},
      collect: async () => [{ items: [validMnd], health: { id: 'mnd-rates', status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } }],
      enrich: async batch => batch
    };
    const prepStep = await runPipeline('daily', { root, env: { PUBLISH_NOW: '2026-12-01T01:00:00Z', NEWS_DATA_DIR: dataDir, NEWS_STATE_DIR: stateDir, PIPELINE_UNTIL: 'prepared' }, collector });
    const prepared = JSON.parse(await fs.readFile(path.join(prepStep.issue_dir, 'prepared.json'), 'utf8'));
    assert(prepared.snapshot.items.some(it => it.id === 'mnd-live-r8'));
    assert(prepared.snapshot.rate_fallback_audit.rejected.some(entry => entry.id === 'pmms-corrupt-r8' && entry.reason === 'malformed_item'));
  }
});

test('Round 9 regressions: invalid/duplicate DOCTYPE, HTTP 304 aggregator redirect, empty-body lead rate rejection, and real frozen MND 703089089466dfad replay', async t => {
  const upper = Date.parse('2026-12-01T05:00:00+08:00');
  const lower = Date.parse('2026-11-30T05:00:00+08:00');

  // 1) P1-1: Duplicate DOCTYPE and garbage DOCTYPE header must return well_formed: false and freeze source_upper.
  {
    const src = { id: 'feed-dt-r9', name: 'DT Feed', url: 'https://example.com/feed/', family: 'dt', region: 'national', tier: 'A', weight: 8, tags: ['housing'], rss_max_pages: 2 };
    const prevUpper = Date.parse('2026-11-29T21:00:00Z');
    const newUpper = Date.parse('2026-11-30T21:00:00Z');
    const body = `<rss version="2.0"><channel><title>F</title><item><title>US housing market update one today</title><link>https://example.com/1</link><pubDate>${new Date(newUpper - 3600000).toUTCString()}</pubDate><description>${longBody}</description></item><item><title>US housing market update two older</title><link>https://example.com/2</link><pubDate>${new Date(prevUpper - 3600000).toUTCString()}</pubDate><description>${longBody}</description></item></channel></rss>`;
    for (const bad of [`<?xml version="1.0"?><!DOCTYPE rss><!DOCTYPE rss>${body}`, `<?xml version="1.0"?><!DOCTYPE rss garbage>${body}`]) {
      assert.equal(parseFeedDetailed(bad, src).well_formed, false);
      const col = createCollector({
        sources: [src], now: newUpper + 60000, lower: prevUpper, upper: newUpper,
        fetchImpl: async () => new Response(bad, { status: 200, headers: { 'content-type': 'application/rss+xml' } })
      });
      const res = await col.collect([src]);
      assert.equal(res[0].health.stop_reason, 'truncated_feed');
      assert.equal(res[0].health.coverage, null);
      assert.equal(stageCapture({ source_upper: { [src.id]: prevUpper } }, [src], res, { lower: prevUpper, upper: newUpper }, null, newUpper).checkpoint.source_upper[src.id], prevUpper);
    }
    assert.equal(parseFeedDetailed(`<?xml version="1.0"?><!DOCTYPE rss SYSTEM "https://example.com/rss.dtd">${body}`, src).well_formed, true);
  }

  // 2) P1-2: Cached 2-page RSS where page 1 returns 304 and page 2 redirects to news.google.com/rss with 304 must mark aggregator_redirect and freeze source_upper.
  {
    const src = { id: 'feed-304-agg', name: '304 Agg Feed', url: 'https://pub.example.com/feed/', family: 'pub-304', region: 'national', tier: 'A', weight: 8, tags: ['housing'], rss_max_pages: 3 };
    const prevUpper = Date.parse('2026-11-29T21:00:00Z');
    const newUpper = Date.parse('2026-11-30T21:00:00Z');
    const p1Xml = rssXml([{ title: 'Publisher page one housing update today', link: 'https://pub.example.com/p1', published_at: newUpper - 3600000, description: longBody }]);
    const p2Xml = rssXml([{ title: 'Publisher page two housing update older', link: 'https://pub.example.com/p2', published_at: prevUpper - 7200000, description: longBody }]);
    const cache = {};
    const seedCol = createCollector({
      cache, sources: [src], now: newUpper + 30000, lower: prevUpper, upper: newUpper,
      fetchImpl: async url => new Response(url.includes('paged=2') ? p2Xml : p1Xml, { status: 200, headers: { 'content-type': 'application/rss+xml', etag: url.includes('paged=2') ? '"e2"' : '"e1"' } })
    });
    const seedRes = await seedCol.collect([src]);
    assert.equal(seedRes[0].health.coverage_basis, 'ordered_date_horizon');
    const revalCol = createCollector({
      cache, sources: [src], now: newUpper + 60000, lower: prevUpper, upper: newUpper,
      fetchImpl: async url => {
        const resp = new Response(null, { status: 304 });
        Object.defineProperty(resp, 'url', { value: url.includes('paged=2') ? 'https://news.google.com/rss/search?q=housing' : url });
        return resp;
      }
    });
    const revalRes = await revalCol.collect([src]);
    assert.equal(revalRes[0].health.route_kind, 'aggregator');
    assert.equal(revalRes[0].health.stop_reason, 'aggregator_redirect');
    assert.equal(revalRes[0].health.pages_fetched, 2);
    assert.equal(revalRes[0].health.coverage, null);
    assert.equal(stageCapture({ source_upper: { [src.id]: prevUpper } }, [src], revalRes, { lower: prevUpper, upper: newUpper }, null, newUpper).checkpoint.source_upper[src.id], prevUpper);
  }

  // 3) P1-3: Empty-body lead rate story (description: "") with title-only evidence must fail isQualifiedLeadRateStory, assertDailyLeadRate, and validateIssue.
  {
    const emptyLeadBase = {
      ...sample('empty-lead-r9', upper - 3600000),
      source_id: 'a', source_family: 'a',
      title: 'U.S. 30-Year Fixed Mortgage Rates Fall',
      description: ''
    };
    assert.equal(isQualifiedLeadRateStory(emptyLeadBase, { upper }), false);
    const frozen = freezeEditorEvidence(emptyLeadBase);
    const issue = {
      schema_version: 2, editorial_schema: 2, kind: 'daily', date: '2026-12-01', publish_date: '2026-12-01', generated_at: upper,
      window: { lower, upper, date: '2026-12-01' }, editorial_protocol: frozen.editorial_protocol,
      selection_target: 20, selection_count: 1, selection_shortfall: 19, writing_policy: DAILY_WRITING_POLICY,
      content_target: 1, summary_status: 'unavailable', publication_status: 'complete',
      coverage_status: 'complete', coverage_reasons: [], content_status: 'passed',
      items: [{
        ...frozen, section: 'national', capital_focus: false, importance: 4, tags: ['housing', 'national', 'rates'],
        primary_event: 'market_research_policy', event_evidence_id: 'title', event_evidence: emptyLeadBase.title,
        market_scope: 'us', market_evidence_id: 'title', market_evidence: emptyLeadBase.title, market_role: 'market_policy',
        geo_evidence: null, title_zh: '美国三十年期固定按揭利率回落', summary_zh: '报道显示美国三十年期固定按揭利率出现回落。',
        impact: 'neutral', evidence_quote: emptyLeadBase.title
      }],
      executive_summary: null, themes: []
    };
    assert.throws(() => assertDailyLeadRate(issue), /lacks explicit US market subject evidence/);
    assert.throws(() => validateIssue(issue), /lacks explicit US market subject evidence/);
  }

  // 4) P1-4: Real frozen-input MND story 703089089466dfad ("Mortgage Rates Just a Hair Higher Despite Early Volatility") qualifies and seals offline daily pipeline to ready as sole benchmark.
  {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
    const frozen25 = JSON.parse(await fs.readFile(path.join(repoRoot, 'state/inputs/daily-2026-11-25.json'), 'utf8'));
    const realMnd = frozen25.items.find(it => it.id === '703089089466dfad');
    assert(realMnd, 'frozen state/inputs/daily-2026-11-25.json must contain 703089089466dfad');
    assert.equal(isQualifiedLeadRateStory(realMnd, { upper: frozen25.window.upper }), true);

    const root = await sandbox(t);
    const dataDir = path.join(root, 'data'), stateDir = path.join(root, 'state');
    await fs.writeFile(path.join(root, 'config/sources.json'), JSON.stringify({
      sources: [{ id: 'mnd-rates', name: 'Mortgage News Daily — Rate Watch', family: 'mortgage-news-daily', tier: 'A', weight: 10, is_research: true, rate_benchmark: true, tags: ['housing', 'rates'], url: 'https://mnd.invalid/rss' }]
    }, null, 2));
    await fs.writeFile(path.join(stateDir, 'collection-checkpoint.json'), JSON.stringify({ schema_version: 2, initialized_sources: ['mnd-rates'], source_upper: { 'mnd-rates': lower }, pending: null }));
    const soleMnd = { ...realMnd, published_at: upper - 3600000, acquisition_window: { lower, upper } };
    delete soleMnd.editor_evidence;
    const collector = {
      cache: {},
      collect: async () => [{ items: [soleMnd], health: { id: 'mnd-rates', status: 'ok', articles: 1, undated: 0, coverage: { lower, upper } } }],
      enrich: async batch => batch
    };
    const fetchImpl = async (_url, req) => {
      const input = JSON.parse(JSON.parse(req.body).messages[1].content);
      const okJson = body => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(body) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
      if (Array.isArray(input)) return okJson({ decisions: input.map(it => modelDecision(it.id, { importance: 5, topics: ['rates'], event_evidence_id: 'body-8', market_evidence_id: 'body-8' })) });
      if (input.review_target) return okJson({ status: 'pass', issues: [], items: [] });
      return okJson({
        items: input.items.map(it => ({ id: it.id, title_zh: '美国按揭利率盘中波动后微升', summary_zh: '多数贷款机构将初始按揭报价调高，随后债市企稳带动盘中重新定价。', impact: 'neutral', evidence_quote: it.editor_evidence?.[1]?.text || it.title })),
        executive_summary: { sentences: [{ text: '美国按揭利率在盘初波动后小幅走高。', text_en: 'U.S. mortgage rates edged slightly higher after early volatility.', item_ids: [input.items[0].id] }] }, themes: []
      });
    };
    const readyStep = await runPipeline('daily', {
      root,
      env: { PUBLISH_NOW: '2026-12-01T01:00:00Z', NEWS_DATA_DIR: dataDir, NEWS_STATE_DIR: stateDir, PIPELINE_UNTIL: 'ready', LLM_ENDPOINT: 'https://offline.invalid', LLM_API_KEY: 'k' },
      collector,
      llmOptions: { fetchImpl, retryDelays: [0, 0], sleep: async () => {} }
    });
    const { payload } = JSON.parse(await fs.readFile(path.join(readyStep.issue_dir, 'ready.json'), 'utf8'));
    assert.doesNotThrow(() => validateIssue(payload));
    assert.equal(payload.items[0].id, '703089089466dfad');
  }

  // 5) Round 10 P1 & P2: Relative-clause predicate ("for borrowers whose incomes fell") must NOT bind to mortgage rates, "remained steady at 6.30%" MUST pass, and empty page 2 must record pages_fetched === 2.
  {
    const relClauseItem = {
      ...sample('r10-rel-clause', upper - 3600000),
      source_id: 'a', source_family: 'a',
      title: 'A Slightly Lower U.S. Mortgage Rates Index',
      description: 'U.S. mortgage rates for borrowers whose incomes fell are listed in the following table along with standard documentation criteria for retail loan officers.'
    };
    assert.equal(isObservedRateSentence(relClauseItem.description), false);
    assert.equal(isQualifiedLeadRateStory(relClauseItem, { upper }), false);
    const relFrozen = freezeEditorEvidence(relClauseItem);
    const relIssue = {
      schema_version: 2, editorial_schema: 2, kind: 'daily', date: '2026-12-01', publish_date: '2026-12-01', generated_at: upper,
      window: { lower, upper, date: '2026-12-01' }, editorial_protocol: relFrozen.editorial_protocol,
      selection_target: 20, selection_count: 1, selection_shortfall: 19, writing_policy: DAILY_WRITING_POLICY,
      content_target: 1, summary_status: 'unavailable', publication_status: 'complete',
      coverage_status: 'complete', coverage_reasons: [], content_status: 'passed',
      items: [{
        ...relFrozen, section: 'national', capital_focus: false, importance: 4, tags: ['housing', 'national', 'rates'],
        primary_event: 'market_research_policy', event_evidence_id: 'body-1', event_evidence: relFrozen.editor_evidence[1].text,
        market_scope: 'us', market_evidence_id: 'body-1', market_evidence: relFrozen.editor_evidence[1].text, market_role: 'market_policy',
        geo_evidence: null, title_zh: '美国按揭利率列表', summary_zh: '文中列出借款人按揭利率明细表。',
        impact: 'neutral', evidence_quote: relClauseItem.description
      }],
      executive_summary: null, themes: []
    };
    assert.throws(() => assertDailyLeadRate(relIssue), /lacks explicit US market subject evidence/);
    assert.throws(() => validateIssue(relIssue), /lacks explicit US market subject evidence/);

    for (const nonObs of [
      'U.S. mortgage rates for buyers with lower credit scores are listed in the following table for retail loan officers.',
      'U.S. mortgage rates in markets facing a drop in sales are listed in the following table for retail loan officers.',
      'U.S. mortgage rates on loans borrowers dropped are listed in the following table for retail loan officers.',
      'U.S. mortgage rates higher than 7% are listed in the following table for retail loan officers.',
      'U.S. mortgage rates drop-down menu options are listed in the following table for retail loan officers.',
      'U.S. mortgage rates average calculation steps are listed in the following table for retail loan officers.',
      'U.S. mortgage rates hold period disclosures are listed in the following table for retail loan officers.'
    ]) {
      assert.equal(isObservedRateSentence(nonObs), false, `Must reject non-observation sentence: ${nonObs}`);
      assert.equal(isQualifiedLeadRateStory({ ...relClauseItem, description: nonObs }, { upper }), false, `Must reject lead story: ${nonObs}`);
    }

    // Positive controls: "remained steady at 6.30%", "in the U.S. fell", "through the Federal Housing Administration (FHA) dropped", "held near two-week lows"
    for (const obs of [
      'U.S. mortgage rates remained steady at 6.30% this week across major lenders as Treasury yields traded in a narrow range ahead of inflation releases.',
      'Mortgage rates in the U.S. fell to 6.20% this week as bond yields eased following cooler labor market data.',
      'Rates for 30-year loans through the Federal Housing Administration (FHA) dropped 7 bps to 7.30% this week across U.S. lenders.',
      'U.S. mortgage rates held near two-week lows on Tuesday after Treasury markets stabilized following morning auction demand.'
    ]) {
      const steadyItem = {
        ...sample('r10-remained-steady', upper - 3600000),
        source_id: 'a', source_family: 'a',
        title: 'U.S. Mortgage Rates Steady at 6.30%',
        description: obs
      };
      assert.equal(isObservedRateSentence(steadyItem.description), true, `Must accept observation: ${obs}`);
      assert.equal(isQualifiedLeadRateStory(steadyItem, { upper }), true, `Must qualify lead story: ${obs}`);
    }

    // P2: Empty page 2 returns pages_fetched === 2 while keeping coverage null and source_upper frozen.
    const emptySrc = { id: 'feed-empty-p2', name: 'Empty P2', url: 'https://empty.example.com/feed/', family: 'empty', region: 'national', tier: 'A', weight: 8, tags: ['housing'], rss_max_pages: 3 };
    const prevUpper = Date.parse('2026-11-29T21:00:00Z');
    const newUpper = Date.parse('2026-11-30T21:00:00Z');
    const col = createCollector({
      sources: [emptySrc], now: newUpper + 60000, lower: prevUpper, upper: newUpper,
      fetchImpl: async url => new Response(
        url.includes('paged=2')
          ? '<?xml version="1.0"?><rss version="2.0"><channel><title>F</title></channel></rss>'
          : rssXml([{ title: 'US housing market update one today', link: 'https://empty.example.com/1', published_at: newUpper - 3600000, description: longBody }]),
        { status: 200, headers: { 'content-type': 'application/rss+xml' } }
      )
    });
    const res = await col.collect([emptySrc]);
    assert.equal(res[0].health.stop_reason, 'empty_page');
    assert.equal(res[0].health.pages_fetched, 2);
    assert.equal(res[0].health.page_trace.length, 2);
    assert.equal(res[0].health.coverage, null);
    assert.equal(stageCapture({ source_upper: { [emptySrc.id]: prevUpper } }, [emptySrc], res, { lower: prevUpper, upper: newUpper }, null, newUpper).checkpoint.source_upper[emptySrc.id], prevUpper);
  }
});
