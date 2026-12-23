import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { extractArticle, createCollector } from '../lib/sources.mjs';
import { nativeFetch } from '../lib/source-http.mjs';

test('a matching article h3 removes div-based government navigation before evidence slicing', () => {
  const title = 'Federal Reserve issues FOMC statement';
  const html = '<meta property="og:title" content="' + title + '"><body><div>Skip to main content An official website ' + 'Navigation links '.repeat(80)
    + '</div><h3>' + title + '</h3><p>October 28, 2026</p><p>The Committee maintained the target range at 3.75 to 4 percent.</p></body>';
  const article = extractArticle(html, 'https://www.federalreserve.gov/story');
  assert.ok(article.description.startsWith(title));
  assert.doesNotMatch(article.description, /Navigation|Skip to main/);
  assert.match(article.description.slice(0, 500), /3\.75 to 4/);
});

test('the article headline wins over a branding heading and sidebar statistics', () => {
  const html = '<meta property="og:title" content="Real housing research"><body><h1>Company investor relations</h1><aside>Wrong data 999%</aside><h2>Real housing research</h2><p>Housing sales rose 5%.</p></body>';
  const article = extractArticle(html, 'https://example.com/report');
  assert.equal(article.description, 'Real housing research Housing sales rose 5%.');
});

test('navigation-only government pages cannot satisfy body qualification', () => {
  const article = extractArticle('<title>Unavailable research</title><body>Skip to main content An official website ' + 'Navigation links '.repeat(80) + '</body>', 'https://example.com/report');
  assert.equal(article.description, '');
});

test('SEC failures fall back to relative IR links without changing the release timestamp or headline', async () => {
  const published = Date.parse('2026-10-28T20:15:00Z'), calls = [];
  const source = { id: 'invh', name: 'Invitation Homes', url: 'https://www.sec.gov/feed', alternates: ['https://invh.example.com/rss'], ua_style: 'sec', required_for_section: 'btr', tags: ['btr-sfr'], weight: 10 };
  const xml = '<rss><item><title>Invitation Homes Reports Third Quarter 2026 Results</title><link>/results.pdf</link><description/><pubDate>Wed, 28 Oct 2026 16:15:00 -0400</pubDate></item></rss>';
  const collector = createCollector({ now: published + 3600000, upper: published + 2700000, lower: published - 86400000, fetchImpl: async (url, options) => {
    calls.push({ url, agent: options.headers['User-Agent'] });
    if (url.includes('sec.gov')) return new Response('', { status: 403 });
    if (url.endsWith('/rss')) return new Response(xml);
    return new Response('<script type="application/ld+json">' + JSON.stringify({ '@type': 'NewsArticle', headline: 'Generic earnings document', articleBody: 'The company reported quarterly operating results and rental growth. '.repeat(8) }) + '</script>');
  } });
  const [result] = await collector.collect([source]);
  assert.equal(result.health.status, 'ok');
  assert.equal(result.health.required_for_section, 'btr');
  assert.equal(result.items[0].link, 'https://invh.example.com/results.pdf');
  assert.equal(result.items[0].published_at, published);
  assert.match(result.items[0].title, /Invitation Homes Reports/);
  assert.match(calls[0].agent, /^US-Housing-Research/);
  assert.match(calls[1].agent, /^Mozilla/);
});

test('RSS hydration and later enrichment inherit the registered source transport', async () => {
  const source = { id: 'ir', name: 'Official IR', url: 'https://example.com/feed', http_client: 'https', tags: ['btr-sfr'] };
  const calls = [], body = 'The company reported quarterly operating results and rental growth. '.repeat(8);
  const xml = '<rss><item><title>Quarterly operating results</title><link>https://example.com/report</link><description/><pubDate>Wed, 28 Oct 2026 16:15:00 -0400</pubDate></item></rss>';
  const collector = createCollector({ now: Date.parse('2026-10-28T21:00:00Z'), fetchImpl: async () => { assert.fail('source must retain HTTPS transport'); }, nativeFetchImpl: async url => {
    calls.push(url);
    return new Response(url.endsWith('/feed') ? xml : '<article><h1>Quarterly operating results</h1><p>' + body + '</p></article>');
  } });
  const [result] = await collector.collect([source]);
  assert.equal(result.items[0].evidence_status, 'article');
  const [enriched] = await collector.enrich(result.items);
  assert.equal(enriched.evidence_status, 'article');
  assert.deepEqual(calls, [source.url, 'https://example.com/report', 'https://example.com/report']);
});

test('pending candidates retain source transport even when the source is not recollected', async () => {
  const source = { id: 'ir', http_client: 'https' };
  const collector = createCollector({ sources: [source], fetchImpl: async () => { assert.fail('pending source must retain HTTPS transport'); }, nativeFetchImpl: async () => new Response('<article><h1>Quarterly results</h1><p>' + 'Verified official operating results. '.repeat(10) + '</p></article>') });
  const [item] = await collector.enrich([{ id: 'saved', source_id: 'ir', title: 'Saved headline', link: 'https://example.com/report', description: '' }]);
  assert.equal(item.evidence_status, 'article');
  assert.equal(item.title, 'Saved headline');
});

test('recent empty feed bodies remain a source gap after failed enrichment', async () => {
  const xml = '<rss><item><title>Invitation Homes Reports Quarterly Results</title><link>https://example.com/report</link><description/><pubDate>Wed, 28 Oct 2026 16:15:00 -0400</pubDate></item></rss>';
  const collector = createCollector({ now: Date.parse('2026-10-28T21:00:00Z'), fetchImpl: async url => url.endsWith('/feed') ? new Response(xml) : new Response('', { status: 403 }) });
  const [result] = await collector.collect([{ id: 'invh', name: 'INVH', url: 'https://example.com/feed', tags: ['btr-sfr'] }]);
  assert.equal(result.health.status, 'unreadable');
  assert.equal(result.health.unreadable_recent, 1);
});

function fakeRequest(responses, seen = []) {
  return (url, options, callback) => {
    const req = new EventEmitter(); seen.push({ url: String(url), options });
    process.nextTick(() => { const next = responses.shift(); const res = Readable.from([Buffer.from(next.body || '')]); Object.assign(res, { statusCode: next.status, headers: next.headers || {} }); callback(res); });
    return req;
  };
}

test('native source HTTP handles relative redirects and bodyless conditional responses', async () => {
  const seen = [];
  const response = await nativeFetch('https://example.com/feed', {}, 3, fakeRequest([{ status: 302, headers: { location: '/rss' } }, { status: 200, body: '<rss/>' }], seen));
  assert.equal(await response.text(), '<rss/>');
  assert.equal(seen[1].url, 'https://example.com/rss');
  const cached = await nativeFetch('https://example.com/rss', {}, 3, fakeRequest([{ status: 304 }]));
  assert.equal(cached.status, 304);
  assert.equal(cached.body, null);
});

test('native source HTTP bounds redirects and propagates abort failures', async () => {
  await assert.rejects(nativeFetch('https://example.com/rss', {}, 0, fakeRequest([{ status: 302, headers: { location: '/again' } }])), /redirect limit/);
  const controller = new AbortController();
  const pending = nativeFetch('https://example.com/rss', { signal: controller.signal }, 3, (url, options) => {
    const req = new EventEmitter(); options.signal.addEventListener('abort', () => req.emit('error', options.signal.reason)); return req;
  });
  controller.abort(new Error('fixture abort'));
  await assert.rejects(pending, /fixture abort/);
});

const narListing = 'https://www.nar.realtor/research-and-statistics/research-reports/research-update';
const narBlog = 'https://www.nar.realtor/news/economists-outlook/';
const narSource = { id: 'nar-research', name: 'NAR Research', type: 'html', url: narListing, required: true, include: '/news/economists-outlook/' };
const narBrokenHref = narBlog + 'first-research-story%E2%80%9D%3E%3Cstrong%3EFirst%3C/strong%3E%3C/a%3E%3Cbr%3E%20this%20doesn&#x27;t%20end%20correctly%3C/a%3E%3C/a%3E%3Ca%20href=';
const narAttributes = 'https:="" www.nar.realtor="" news="" economists-outlook="" second-research-story=""';
const sourceTestUpper = Date.parse('2026-12-22T21:00:00Z');
const sourceTestLower = sourceTestUpper - 86400000;
const datedStory = (title, canonical, date = '2026-12-19T17:00:00Z') => new Response(
  '<link rel="canonical" href="' + canonical + '"><meta property="article:published_time" content="' + date + '"><article><h1>' + title
  + '</h1><p>' + 'The researchers found that residential prices increased in their detailed national survey. '.repeat(8) + '</p></article>');

test('NAR revalidates the old listing cache and requires both recovered official article bodies before certifying coverage', async () => {
  const listing = '<a ' + narAttributes + ' href="' + narBrokenHref + '"><strong>Second story</strong></a>';
  const cache = { docs: { [narListing]: { final_url: narListing, etag: 'old-listing', links: [{ link: narBrokenHref }] } } };
  const calls = [];
  const collect = async (options = {}) => {
    const collector = createCollector({ now: sourceTestUpper, upper: sourceTestUpper, lower: sourceTestLower, ...options, fetchImpl: async (url, { headers }) => {
      calls.push(url);
      if (url === narListing) {
        assert.equal(headers['If-None-Match'], undefined);
        return new Response(listing);
      }
      const canonical = options.mismatched && url.endsWith('second-research-story') ? narBlog + 'a-different-report' : url;
      return datedStory('A dated NAR research article', canonical);
    } });
    return (await collector.collect([narSource]))[0];
  };
  const result = await collect({ cache });
  assert.deepEqual(calls, [narListing, narBlog + 'first-research-story', narBlog + 'second-research-story']);
  assert.equal(result.items.length, 2);
  assert.deepEqual(result.health.coverage, { lower: sourceTestLower, upper: sourceTestUpper });
  const mismatched = await collect({ mismatched: true });
  assert.equal(mismatched.items.length, 1);
  assert.equal(mismatched.health.coverage, null);
  assert.equal(mismatched.health.article_errors[0].code, 'unverified_recovered_link');
});

test('an unrecognized corrupted NAR href freezes coverage even when the other official links remain dated and readable', async () => {
  const listing = '<a href="' + narBrokenHref + '">Unknown corruption</a><a href="' + narBlog + 'ordinary-research-story">Good article</a>';
  const collector = createCollector({ now: sourceTestUpper, upper: sourceTestUpper, lower: sourceTestLower, fetchImpl: async url => {
    if (url === narListing) return new Response(listing);
    assert.equal(url, narBlog + 'ordinary-research-story');
    return datedStory('An ordinary NAR research article', url);
  } });
  const [result] = await collector.collect([narSource]);
  assert.equal(result.items.length, 1);
  assert.equal(result.health.coverage, null);
  assert.equal(result.health.article_errors[0].code, 'malformed_article_link');
});

test('the current NMHC resource takes its date from its own WebPage publication field', () => {
  const url = 'https://www.nmhc.org/resources/nmhc-quarterly-survey-of-apartment-conditions-october-2026/';
  const html = '<script type="application/ld+json">' + JSON.stringify({ '@graph': [
    { '@type': 'WebPage', url: 'https://www.nmhc.org/resources/', datePublished: '2026-12-01T12:00:00Z' },
    { '@type': 'WebPage', url, datePublished: '2026-10-22T15:57:33Z', dateModified: '2026-12-03T16:02:18Z' }
  ] }) + '</script><main><h1>Apartment Market Conditions</h1><p>Quarterly survey results for October 2026.</p></main>';
  assert.equal(extractArticle(html, url).published_at, Date.parse('2026-10-22T15:57:33Z'));
  assert.equal(extractArticle(html, url.replace('october', 'july')).published_at, 0);
});

test('HARConnect supplies dated body evidence independently of the blocked required HAR newsroom', async () => {
  const feed = 'https://www.harconnect.com/category/mls/feed/';
  const article = 'https://www.harconnect.com/houston-market-update/';
  const official = 'https://www.har.com/content/department/newsroom?pid=640';
  const sources = [
    { id: 'har-research', url: official, family: 'har-research', type: 'html', include: '\\?pid=\\d+', required: true },
    { id: 'harconnect-mls', url: feed, family: 'har-research', type: 'rss' }
  ];
  const excerpt = 'A feed excerpt with publication metadata. '.repeat(40);
  const body = 'Houston-area single-family home sales decreased while active listings rose across the region. '.repeat(8);
  const xml = '<rss><channel><item><title>Houston MLS Market Update</title><link>' + article
    + '</link><pubDate>Mon, 21 Dec 2026 22:00:00 GMT</pubDate><description>' + excerpt + '</description></item></channel></rss>';
  const collect = async blocked => {
    const collector = createCollector({ now: sourceTestUpper, upper: sourceTestUpper, lower: sourceTestLower, fetchImpl: async url => {
      if (url === feed) return new Response(xml);
      if (url === article && !blocked) return new Response('<main><div class="post-content entry-content"><p>' + body + '</p></div></main>');
      if (url === official) return new Response([1, 2, 3].map(pid => '<a href="?pid=' + pid + '">Market report</a>').join(''));
      return new Response('', { status: 403 });
    } });
    return collector.collect(sources);
  };
  const [main, supplemental] = await collect(false);
  assert.equal(main.health.status, 'unreadable');
  assert.equal(main.health.stop_reason, 'access_blocked');
  assert.equal(main.health.coverage, null);
  assert.equal(supplemental.items[0].source_family, 'har-research');
  assert.equal(supplemental.items[0].evidence_status, 'article');
  assert.equal(supplemental.items[0].description, body.trim());
  assert.equal(supplemental.items[0].published_at, Date.parse('2026-12-21T22:00:00Z'));
  const [, blocked] = await collect(true);
  assert.equal(blocked.items[0].evidence_status, 'insufficient');
  assert.equal(blocked.health.article_errors[0].code, 'http_403');
  assert.equal(blocked.health.coverage, null);
});

test('HARConnect distinguishes blocked current bodies from leads above the article budget', async () => {
  const feed = 'https://www.harconnect.com/category/mls/feed/';
  const source = { id: 'harconnect-mls', url: feed, family: 'har-research', type: 'rss' };
  const urls = Array.from({ length: 7 }, (_, i) => 'https://www.harconnect.com/houston-market-update-' + i + '/');
  const entries = urls.map((url, i) => '<item><title>Houston MLS Report ' + i + '</title><link>' + url + '</link><pubDate>'
    + new Date(sourceTestUpper - (i === 6 ? 48 : i + 1) * 3600000).toUTCString() + '</pubDate><description>'
    + 'This RSS excerpt contains market report details, but has no verified publisher body. '.repeat(5) + '</description></item>');
  const xml = '<rss><channel>' + entries.join('') + '</channel></rss>';
  const body = 'Houston-area single-family home sales decreased as active listings rose. '.repeat(8);
  const collect = async readableCount => {
    const requested = [];
    const collector = createCollector({ now: sourceTestUpper, upper: sourceTestUpper, lower: sourceTestLower, fetchImpl: async url => {
      if (url === feed) return new Response(xml);
      requested.push(url);
      if (urls.slice(0, readableCount).includes(url)) return new Response('<main><div class="post-content entry-content"><p>' + body + '</p></div></main>');
      return new Response('', { status: 403 });
    } });
    const [result] = await collector.collect([source]);
    assert.deepEqual(requested, urls.slice(0, 4));
    return result.health;
  };
  const blocked = await collect(0);
  assert.equal(blocked.status, 'unreadable');
  assert.equal(blocked.unreadable_recent, 6);
  assert.equal(blocked.recent_insufficient, 6);
  assert.equal(blocked.article_budget_skipped, 2);
  assert.deepEqual(blocked.article_errors.map(error => error.code), Array(4).fill('http_403'));
  assert.equal(blocked.coverage, null);
  const partial = await collect(1);
  assert.equal(partial.status, 'ok');
  assert.equal(partial.unreadable_recent, 5);
  assert.equal(partial.article_budget_skipped, 2);
  assert.deepEqual(partial.article_errors.map(error => error.code), Array(3).fill('http_403'));
  assert.equal(partial.coverage, null);
  const budgetOnly = await collect(4);
  assert.equal(budgetOnly.status, 'ok');
  assert.equal(budgetOnly.unreadable_recent, 2);
  assert.equal(budgetOnly.article_budget_skipped, 2);
  assert.equal(budgetOnly.article_errors, undefined);
  assert.equal(budgetOnly.stop_reason, 'date_horizon');
  assert.equal(budgetOnly.coverage, null);
});
