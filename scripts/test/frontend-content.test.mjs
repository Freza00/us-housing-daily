import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { eventSourceLink, makeDailyEventMarketPlan } from '../../public/daily-cards.mjs';

const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
const between = (start, end) => app.slice(app.indexOf(start), app.indexOf(end, app.indexOf(start)));

test('UI taxonomy covers every configured tag and dimension, hiding national explicitly', async () => {
  const tags = JSON.parse(await fs.readFile(new URL('../../config/tags.json', import.meta.url), 'utf8'));
  const ctx = vm.createContext({});
  vm.runInContext(between('const TAG_DEFINITIONS', 'function renderCard('), ctx);
  const definitions = vm.runInContext('TAG_DEFINITIONS', ctx);
  const expected = Object.entries(tags.dimensions).flatMap(([dim, row]) => row.tags.map(tag => [tag.id, dim]));
  assert.deepEqual(Object.keys(definitions).sort(), expected.map(([id]) => id).sort());
  for (const [id, dim] of expected) {
    assert.equal(definitions[id][0], dim, id);
    assert.ok(definitions[id][1].trim(), id);
    assert.ok(definitions[id][2].trim(), id);
    assert.doesNotMatch(definitions[id][2], /\p{Script=Han}/u, id);
  }
  assert.deepEqual(Array.from(ctx.sortTags(expected.map(([id]) => id))).sort(), expected.map(([id]) => id).filter(id => id !== 'national').sort());
  assert.deepEqual(Array.from(ctx.sortTags(['lender', 'fundraising', 'florida', 'housing'])), ['housing', 'florida', 'fundraising', 'lender']);
});

test('Sun Belt count and filtering include every member once and reset only unmatched filters', () => {
  const writes = [];
  const ctx = vm.createContext({ activeTag: 'office', STORAGE_KEY: 'filter', sessionStorage: { setItem: (...args) => writes.push(args) } });
  vm.runInContext(between('const SUNBELT_GEOS', 'function renderTags('), ctx);
  const members = ['sun-belt', 'texas', 'dfw', 'houston', 'austin', 'phoenix', 'florida', 'atlanta', 'carolinas', 'nashville', 'las-vegas'];
  const items = members.map(id => ({ tags: [id, 'multifamily'] }));
  items.push({ tags: ['phoenix', 'texas'] }, { tags: ['national'] }, { tags: ['california'] }, {});
  assert.equal(ctx.filterItems(items, 'sun-belt').length, 12);
  assert.equal(ctx.filterItems(items, '__all'), items);
  ctx.retainMatchingFilter(items);
  assert.equal(ctx.activeTag, '__all');
  assert.deepEqual(writes, [['filter', '__all']]);
  ctx.activeTag = 'multifamily'; ctx.retainMatchingFilter(items);
  assert.equal(ctx.activeTag, 'multifamily'); assert.equal(writes.length, 1);
  ctx.activeTag = 'data-center'; ctx.retainMatchingFilter([]);
  assert.equal(ctx.activeTag, '__all'); assert.equal(writes.length, 2);
  ctx.sessionStorage = { setItem() { throw new Error('Storage disabled'); } };
  ctx.selectTag('office');
  assert.equal(ctx.activeTag, 'office');
  ctx.retainMatchingFilter([]);
  assert.equal(ctx.activeTag, '__all');
});

test('English cards show the full escaped evidence quote and never raw navigation prefixes', () => {
  const ctx = vm.createContext({ currentLang: 'en', URL, eventSourceLink, articleDate: () => ({ label: '2026-11-05', title: '' }),
    t: () => ({ source_excerpt: 'Source excerpt', card_sources: { primary: 'Source', other: 'Other sources' }, excerpt_unavailable: 'Read the original article.', impact: { neutral: 'Neutral' }, importance_title: 'Importance' }),
    renderStars: () => '***', IMPACT_CLS: {}, formatChinese: x => x, creSubcategoryEn: x => x });
  vm.runInContext(between('function escapeHtml(', '// ========== 渲染：tag chip'), ctx);
  vm.runInContext(between('const TAG_DEFINITIONS', 'function renderItems('), ctx);
  vm.runInContext(between('function hasHardData(', 'function hasReleaseValue('), ctx);
  const item = { title: 'Original news', link: 'https://example.com', tags: [], description: 'Sign up for our newsletter. National CRE News In Your Inbox.', evidence_quote: 'Quoted evidence <script>alert(1)</script> & the full final sentence.', source_name: 'Source' };
  let html = ctx.renderCard(item, 1);
  assert.match(html, /Source excerpt: Quoted evidence &lt;script&gt;alert\(1\)&lt;\/script&gt; &amp; the full final sentence\./);
  assert.doesNotMatch(html, /Sign up|In Your Inbox|<script>/);
  for (const quote of ['', null, '中文内容', 'English mixed 中文']) {
    html = ctx.renderCard({ ...item, evidence_quote: quote }, 1);
    assert.match(html, /Read the original article\./); assert.doesNotMatch(html, /Sign up|In Your Inbox/);
  }
  for (const quote of ['Today’s ResiClub letter is brought to you by Example!', 'Press Release Media Contact US: media@example.com Subscribe to our newsletter']) {
    html = ctx.renderCard({ ...item, evidence_quote: quote }, 1);
    assert.match(html, /Original news/);
    assert.match(html, /href="https:\/\/example\.com\/"/);
    assert.doesNotMatch(html, /brought to you|Media Contact|media@example|Subscribe|Source excerpt/i);
  }
  const sentence = 'The average top-tier 30yr fixed rate barely budged today, rising only 0.01%.';
  html = ctx.renderCard({ ...item, source_id: 'mnd-rates', evidence_quote: 'Original news By: Author Wed, Dec 16 2026, 4:04 PM ' + sentence }, 1);
  assert.ok(html.includes('Source excerpt: ' + sentence));
  assert.doesNotMatch(html, /By: Author/);
  for (const time of ['45 Min, 37 Secs ago','1 Hour, 12 Min ago','3 Hours, 59 Min ago','4 Hours, 7 Min ago']) {
    const relative = ctx.renderCard({...item,source_id:'mnd-rates',evidence_quote:'Original news By: Author '+time+' '+sentence},1);
    assert.ok(relative.includes('Source excerpt: '+sentence),time);
    assert.doesNotMatch(relative,/By: Author|Min ago|Secs ago/);
  }
  assert.equal(ctx.englishExcerpt({...item,source_id:'mnd-rates',evidence_quote:'Original news By: Author unknown time '+sentence},true),'');
  html = ctx.renderCard({ ...item, evidence_quote: 'The project was sponsored by a developer and opened in May.' }, 1);
  assert.match(html, /Source excerpt: The project was sponsored by a developer/);
  html = ctx.renderCard({ ...item, title: '中文标题', source_name: '新闻社', cre_subcategory: '新分类', importance: '重要',
    market_ids: ['a'], summary_en: '混合 English', rate_release: { en: '利率' } }, 1);
  assert.doesNotMatch(html, /\p{Script=Han}/u);
  assert.match(html, /example\.com/);
  assert.match(html, /href="https:\/\/example\.com\/"/);
  ctx.currentLang = 'zh'; html = ctx.renderCard({ ...item, summary_zh: '中文摘要。' }, 1);
  assert.match(html, /中文摘要。/); assert.doesNotMatch(html, /Source excerpt/);
});

test('new English rate excerpts date the original commentary only when the quote date differs', () => {
  const { ctx } = releaseHarness();
  ctx.currentLang = 'en';
  vm.runInContext(between('function escapeHtml(', '// ========== 渲染：tag chip'), ctx);
  vm.runInContext(between('const TAG_DEFINITIONS', 'function renderItems('), ctx);
  ctx.IMPACT_CLS = {};
  ctx.renderStars = () => '***';
  const item = {
    id: 'rate', source_id: 'mnd-rates', title: 'Mortgage Rates Hold Steady', link: 'https://example.com/rates',
    published_at: Date.parse('2026-12-17T00:04:00Z'), date_precision: 'timestamp',
    rate_quote: { date: '2026-12-17', title: 'Mortgage rates at 7.33% on Dec 17', title_zh: '房贷利率 7.33%' },
    evidence_quote: 'Mortgage Rates Hold Steady By: Author Wed, Dec 16 2026, 7:04 PM The average fixed rate barely budged today.',
    daily_event: { sources: [] }, summary_zh: '房贷利率变化不大。',
  };
  const hardData = new Map();
  assert.match(ctx.renderCard(item, 1, hardData), /Source excerpt \(Dec 16, 2026\): The average fixed rate barely budged today\./);
  assert.match(ctx.renderCard({ ...item, rate_quote: { ...item.rate_quote, date: '2026-12-16' } }, 1, hardData),
    /Source excerpt: The average fixed rate barely budged today\./);
  assert.match(ctx.renderCard(item, 1), /Source excerpt: The average fixed rate barely budged today\./);
  ctx.currentLang = 'zh';
  assert.match(ctx.renderCard(item, 1, hardData), /<h2 class="card-title">Mortgage rates at 7\.33% on Dec 17<\/h2>/);
});

const sourceLabels = html => [...html.matchAll(/class="source-list-label">([^<]+)<\/span>/g)].map(match => match[1]);
const sourceLinks = html => [...html.matchAll(/href="([^"]+)" target="_blank" rel="noopener noreferrer"/g)]
  .map(match => match[1].replaceAll('&amp;', '&'));
const sourceRow = html => html.split('<div class="card-attribution source-list">')[1] || '';

test('card attribution groups editorial and data references with safe links', () => {
  const { ctx } = releaseHarness();
  vm.runInContext(between('function escapeHtml(', '// ========== 渲染：tag chip'), ctx);
  vm.runInContext(between('const TAG_DEFINITIONS', 'function renderItems('), ctx);
  ctx.IMPACT_CLS = {};
  ctx.renderStars = () => '***';
  const first = 'https://example.com/main';
  const second = 'https://example.com/support';
  const third = 'https://example.com/metric';
  const item = {
    title: 'November home sales', link: first, source_name: 'Property Report',
    daily_event: { sources: [
      { link: first, source_name: 'Property Report', role: 'primary' },
      { link: second, source_name: 'Housing Research', role: 'supporting' },
      { link: second, source_name: 'Duplicate', role: 'supporting' },
      { link: 'javascript:alert(1)', source_name: '<img>', role: 'supporting' },
    ] },
    event_market_ids: ['sales'],
  };
  const metrics = new Map([['sales', { name_en: 'Sales', name_zh: '销量', source: 'Market Data', source_url: third }]]);
  for (const [lang, primary, other] of [
    ['en', 'Source', 'Other sources'],
    ['zh', '来源', '其他来源'],
  ]) {
    ctx.currentLang = lang;
    const html = ctx.renderCard(item, 1, metrics);
    const row = sourceRow(html);
    assert.deepEqual(sourceLabels(row), [primary, other]);
    assert.deepEqual(sourceLinks(row), [first, second, third]);
    assert.match(row, new RegExp(other + '</span><a[^>]+>Housing Research</a>'));
    assert.match(row, /(?:Sales|销量) · Market Data/);
    assert.match(row, /&lt;img&gt;/);
    assert.doesNotMatch(row, /javascript:|<img>|Duplicate/);
    assert.doesNotMatch(ctx.renderCard({ ...item, link: 'javascript:alert(1)' }, 1), /javascript:|class="card-link"/);
    assert.doesNotMatch(ctx.renderCard({ ...item, link: 'https://reader:fixture@example.com/article' }, 1), /fixture|class="card-link"/);
    const archive = { ...item, link: 'https://news.google.com/rss/articles/archive-example' };
    const legacy = sourceRow(ctx.renderCard({ ...archive, market_ids: ['sales'] }, 1, null, metrics));
    assert.deepEqual(sourceLabels(legacy), [primary]);
    assert.deepEqual(sourceLinks(legacy), [archive.link]);
    assert.doesNotMatch(ctx.renderCard(archive, 1, metrics), /class="card-link"/);
    const empty = ctx.renderCard({ title: 'No attribution', link: 'file:///archive', source_name: ' ' }, 1);
    assert.doesNotMatch(empty, /source-list|card-link|file:\/\//);
  }
});

test('current archive source rows preserve every metric link and group a standalone release once', async () => {
  const { ctx } = releaseHarness();
  vm.runInContext(between('function escapeHtml(', '// ========== 渲染：tag chip'), ctx);
  vm.runInContext(between('const TAG_DEFINITIONS', 'function renderItems('), ctx);
  ctx.IMPACT_CLS = {};
  ctx.renderStars = () => '***';
  const archive = JSON.parse(await fs.readFile(new URL('../../data/2026-12-18.json', import.meta.url), 'utf8'));
  const hardData = new Map(archive.hard_data.map(row => [row.id, row]));
  for (const [lang, primary, other] of [['en', 'Source', 'Other sources'], ['zh', '来源', '其他来源']]) {
    ctx.currentLang = lang;
    for (const [index, expectedLabels, count] of [
      [0, [primary, other], 3], [1, [primary, other], 6], [3, [primary], 3],
      [4, [primary, other], 10], [6, [primary], 1],
    ]) {
      const item = archive.items[index];
      const row = sourceRow(ctx.renderCard(item, index + 1, hardData));
      const ids = [...item.event_market_ids || [], ...item.market_ids || [], ...item.rate_release?.market_ids || []];
      const expectedLinks = [...(item.daily_event?.sources || []).map(source => source.link),
        ...ids.map(id => hardData.get(id).source_url)];
      assert.equal(expectedLinks.length, count);
      assert.deepEqual(sourceLabels(row), expectedLabels);
      assert.deepEqual(sourceLinks(row), expectedLinks.map(href => new URL(href).href));
      for (const id of ids) {
        const metric = hardData.get(id);
        assert.ok(row.includes(ctx.escapeHtml(ctx.releaseName(metric))));
        assert.ok(row.includes(ctx.escapeHtml(metric.source)));
      }
    }
  }
});

test('card tags retain canonical asset IDs, distinct categories and the raw filtering inputs', () => {
  const { ctx } = releaseHarness();
  vm.runInContext(between('function escapeHtml(', '// ========== 渲染：tag chip'), ctx);
  vm.runInContext(between('const SUNBELT_GEOS', 'function renderTags('), ctx);
  vm.runInContext(between('const TAG_DEFINITIONS', 'function renderItems('), ctx);
  ctx.IMPACT_CLS = {};
  ctx.renderStars = () => '***';
  const item = {
    title: 'Recorded commercial property transaction', link: 'https://example.com/transaction',
    tags: Object.freeze(['industrial', 'texas', 'texas', 'data', 'institutional', 'industrial']),
    cre_subcategory: '工业',
  };
  const tagIds = html => [...html.matchAll(/data-id="([^"]+)"/g)].map(match => match[1]);
  for (const [lang, canonical, warehouse, office, mixed] of [
    ['en', 'Industrial', 'Warehouse', 'Office', 'Mixed-Asset'],
    ['zh', '工业', '仓储 / 物流', '办公', '跨资产'],
  ]) {
    ctx.currentLang = lang;
    for (const alias of ['工业', ' INDUSTRIAL ']) {
      const fixture = { ...item, cre_subcategory: alias };
      const html = ctx.renderCard(fixture, 1);
      assert.deepEqual(tagIds(html), ['industrial', 'texas', 'data', 'institutional']);
      assert.ok(html.includes('data-id="industrial">' + canonical + '</span>'));
      assert.doesNotMatch(html, /cre-cat|class="[^"]*\bheat\b|market-label/);
      assert.equal(ctx.filterItems([fixture], 'industrial')[0], fixture);
      assert.equal(ctx.filterItems([fixture], 'sun-belt')[0], fixture);
    }
    const warehouseHtml = ctx.renderCard({ ...item, cre_subcategory: '仓储 / 物流' }, 1);
    assert.ok(warehouseHtml.includes('data-id="industrial">' + canonical + '</span>'));
    assert.ok(warehouseHtml.includes('class="card-tag cre-cat">' + warehouse + '</span>'));
    const legacy = ctx.renderCard({ ...item, tags: ['deals'], cre_subcategory: '办公' }, 1);
    assert.ok(legacy.includes('class="card-tag cre-cat">' + office + '</span>'));
    assert.deepEqual(tagIds(legacy), ['deals']);
    const mixedHtml = ctx.renderCard({ ...item, tags: ['mixed-asset'], cre_subcategory: 'Mixed Asset' }, 1);
    assert.ok(mixedHtml.includes('data-id="mixed-asset">' + mixed + '</span>'));
    assert.doesNotMatch(mixedHtml, /cre-cat/);
  }
  assert.deepEqual(item.tags, ['industrial', 'texas', 'texas', 'data', 'institutional', 'industrial']);
});

test('ordinary data topics and evidence stay visible without a verified hard data association', () => {
  const { ctx } = releaseHarness();
  vm.runInContext(between('function escapeHtml(', '// ========== 渲染：tag chip'), ctx);
  vm.runInContext(between('const TAG_DEFINITIONS', 'function renderItems('), ctx);
  ctx.IMPACT_CLS = { positive: 'imp-sp' };
  ctx.renderStars = () => '***';
  const item = {
    title: 'Housing release', link: 'https://example.com/release', tags: ['housing', 'data'],
    event_market_ids: ['released-series'], importance: 4, impact: 'positive', evidence_basis: 'title',
    late_discovery: true, extended_window: true,
  };
  const unrelated = new Map([['other-series', {}]]);
  const confirmed = new Map([['released-series', { name_zh: '新屋销售', source: 'Census', source_url: 'https://example.com/series' }]]);
  assert.match(ctx.renderCard(item, 1, unrelated), /data-id="data">数据<\/span>/);
  assert.doesNotMatch(ctx.renderCard(item, 1, unrelated), /market-label/);
  const html = ctx.renderCard(item, 1, confirmed);
  assert.match(html, /market-label">硬数据/);
  assert.match(html, /evidence-label">公开摘要/);
  assert.match(html, /class="card-stars" title="[^"]* 4\/5"/);
  assert.match(html, /impact-pill imp-sp/);
  assert.match(html, /class="card-tag">补采/);
  assert.match(html, /class="ext-pill"/);
  assert.match(html, /href="https:\/\/example.com\/series"/);
});

test('new English cards rescue promotional or holiday excerpts only from relevant frozen primary evidence', () => {
  const { ctx } = releaseHarness();
  ctx.currentLang = 'en';
  vm.runInContext(between('function escapeHtml(', '// ========== 渲染：tag chip'), ctx);
  vm.runInContext(between('const TAG_DEFINITIONS', 'function renderItems('), ctx);
  const title = 'Single-family rent prices up 2.4% in October';
  const link = 'https://example.com/rent';
  const expected = 'Single-family rent prices in October 2026 increased by 2.4% year over year.';
  const source = {
    id: 'article', link, role: 'primary',
    evidence: 'Press Release Media Contact US: news@example.com. Subscribe to our newsletter. Rent prices in Chicago rose 5.0%. ' + expected,
  };
  const item = { id: source.id, title, link, daily_event: { sources: [source] } };
  for (const evidence_quote of [
    'Media Contact US: news@example.com Subscribe to our newsletter',
    title + ' Published on December 17th, 2026 by Author Happy holidays! We’ll be back on Jan.',
  ]) {
    const promoted = { ...item, evidence_quote };
    const excerpt = ctx.englishExcerpt(promoted, true);
    assert.equal(excerpt, 'Source excerpt: ' + expected);
    assert.doesNotMatch(ctx.englishExcerpt(promoted, false), new RegExp(expected));
    for (const update of [
      { id: 'another-source' }, { link: 'https://example.com/other' }, { role: 'supporting' },
      { evidence: 'Rent prices increased by 2.4% but the fragment continues' },
      { evidence: 'Home prices fell 0.4%. Sign up and rent prices drop 2.4% with our plan.' },
    ]) {
      assert.equal(ctx.englishExcerpt({ ...promoted, daily_event: { sources: [{ ...source, ...update }] } }, true), '');
    }
  }
  const evidence_quote = 'Rent rose 0.8%.';
  assert.equal(ctx.englishExcerpt({ ...item, evidence_quote }, true), 'Source excerpt: ' + evidence_quote);
});

test('daily issue today follows Beijing midnight while source dates stay in New York', () => {
  const ctx = vm.createContext({ currentLang: 'en' });
  vm.runInContext(between('const pad2', 'function periodWindowText('), ctx);
  for (const [instant, day] of [['2026-11-05T15:59:59Z', '2026-11-05'], ['2026-11-05T16:00:00Z', '2026-11-06'], ['2026-11-05T21:41:00Z', '2026-11-06']]) {
    vm.runInContext(`Date = class extends globalThis.Date { constructor(...args) { super(...(args.length ? args : [${JSON.stringify(instant)}])); } }`, ctx);
    assert.equal(vm.runInContext('todayBeijingKey()', ctx), day);
    assert.equal(ctx.articleDate({ published_at: Date.parse('2026-11-05T21:41:00Z'), date_precision: 'timestamp' }).label, '2026-11-05');
  }
});

test('daily holiday banners preserve priority and recovery information in both languages', () => {
  const ctx = vm.createContext({ currentLang: 'zh', currentMode: 'daily', activeLoad: {period: '2026-09-08'}, windowBanner: {}, periodWindowText: () => 'Period window' });
  vm.runInContext(between('const I18N', 'const LANG_STORAGE_KEY'), ctx);
  vm.runInContext(between('function formatBjRecoveryDate(', 'function escapeHtml('), ctx);
  vm.runInContext(between('function renderWindowBanner(', 'function isCurrentLoad('), ctx);
  ctx.t = () => vm.runInContext('I18N[currentLang]', ctx);
  for (const hours of [24, 72]) for (const holidayField of ['today_us_holiday', 'yesterday_us_holiday']) {
    const data = { items: [{ extended_window: true }], _diagnostics: { window_hours: hours, us_holiday: { [holidayField]: 'Labor Day', expected_recovery_bj_date: '2026-09-09' } } };
    for (const lang of ['zh', 'en', 'zh']) {
      ctx.currentLang = lang; ctx.renderWindowBanner(data);
      assert.equal(ctx.windowBanner.hidden, false); assert.match(ctx.windowBanner.textContent, /Labor Day/); assert.match(ctx.windowBanner.textContent, /9\/9/);
      if (lang === 'en') assert.doesNotMatch(ctx.windowBanner.textContent, /\p{Script=Han}/u);
    }
  }
  ctx.currentLang = 'en';
  for (const us_holiday of [
    { holidays: [{ name: '假日' }], label_en: 'Holiday 假日' },
    { today_us_holiday: '假日' }, { yesterday_us_holiday: '假日' },
  ]) {
    ctx.renderWindowBanner({ items: [], _diagnostics: { window_hours: 24, us_holiday } });
    assert.match(ctx.windowBanner.textContent, /federal holiday/);
    assert.doesNotMatch(ctx.windowBanner.textContent, /\p{Script=Han}/u);
  }
  ctx.renderWindowBanner({ items: [], _diagnostics: { window_hours: 24 } }); assert.equal(ctx.windowBanner.hidden, true);
  ctx.currentMode = 'monthly'; ctx.renderWindowBanner({ items: [] }); assert.equal(ctx.windowBanner.textContent, 'Period window');
});


test('latest daily reader reports actual and due editions at the Beijing weekday deadline only', () => {
  const ctx = vm.createContext({ currentLang: 'en', currentMode: 'daily', activeLoad: {period:null}, windowBanner: {}, periodWindowText: () => 'Period window' });
  vm.runInContext(between('const I18N', 'const LANG_STORAGE_KEY'), ctx);
  vm.runInContext(between('function formatBjRecoveryDate(', 'function escapeHtml('), ctx);
  vm.runInContext(between('function renderWindowBanner(', 'function isCurrentLoad('), ctx);
  ctx.t = () => vm.runInContext('I18N[currentLang]', ctx);
  const check = (date, instant, expected) => {
    ctx.renderWindowBanner({date, items:[], _diagnostics:{window_hours:24}}, Date.parse(instant));
    assert.equal(ctx.windowBanner.hidden,!expected);
    if (expected) { assert.match(ctx.windowBanner.textContent,new RegExp(expected)); assert.match(ctx.windowBanner.textContent,new RegExp(date)); }
  };
  check('2026-12-23','2026-12-24T00:59:59Z',null);
  check('2026-12-23','2026-12-24T01:00:00Z','2026-12-24');
  check('2026-12-24','2026-12-24T01:00:00Z',null);
  check('2026-12-25','2026-12-27T08:00:00Z',null);
  check('2026-12-24','2026-12-27T08:00:00Z','2026-12-25');
  check('2026-12-25','2026-12-28T00:59:00Z',null);
  check('2026-12-25','2026-12-28T01:00:00Z','2026-12-28');
  ctx.currentLang='zh'; check('2026-12-23','2026-12-24T01:00:00Z','2026-12-24');
  assert.match(ctx.windowBanner.textContent,/尚未在此显示/);
  ctx.activeLoad.period='2026-12-23'; check('2026-12-23','2026-12-24T02:00:00Z',null);
  ctx.currentMode='weekly'; ctx.renderWindowBanner({}, Date.parse('2026-12-24T02:00:00Z'));
  assert.equal(ctx.windowBanner.textContent,'Period window');
});

function releaseHarness() {
  class Element {
    constructor(tag) { this.tag = tag; this.parts = []; }
    append(...nodes) { this.parts.push(...nodes); }
    replaceChildren(...nodes) { this.parts = nodes; }
    set textContent(value) { this.parts = [String(value)]; }
    get textContent() { return this.parts.map(part => typeof part === 'string' ? part : part.textContent).join(''); }
    all(tag) {
      return this.parts.filter(part => part instanceof Element)
        .flatMap(part => [...(part.tag === tag ? [part] : []), ...part.all(tag)]);
    }
  }
  const ids = Object.fromEntries(['hardDataBlock', 'hardDataTitle', 'hardDataRows', 'hardDataQuality',
    'briefBlock', 'briefTitle', 'briefText', 'coverageNote', 'coverageHint', 'researchCoverage', 'researchStatus',
    'researchTitle'].map(id => [id, new Element(id)]));
  const ctx = vm.createContext({
    currentLang: 'zh', document: { createElement: tag => new Element(tag) }, $: id => ids[id], URL, eventSourceLink, makeDailyEventMarketPlan,
  });
  vm.runInContext(between('const I18N', 'const LANG_STORAGE_KEY'), ctx);
  vm.runInContext(between('function articleDate(', 'function periodWindowText('), ctx);
  vm.runInContext(app.slice(app.indexOf('function sourceAuditSummary(')), ctx);
  ctx.t = () => vm.runInContext('I18N[currentLang]', ctx);
  return { ctx, ids };
}

test('daily data displays zero, safe links and the same release instant in Beijing or Eastern time', () => {
  const { ctx, ids } = releaseHarness();
  const metric = {
    name_zh: '核心CPI月率', name_en: 'Core CPI (month over month)', period: '2026-11',
    scheduled_at: Date.parse('2026-12-16T19:00:00Z'), actual: '0', previous: '0.30', forecast: null,
    unit: '%', source: 'Test BLS', source_url: 'https://example.com/release',
  };
  const report = { kind: 'daily', hard_data: [metric], data_pending: [], data_quality: { status: 'complete' } };
  for (const [lang, title, name, released] of [['zh', '硬数据', '核心 CPI 月率', '已公布'], ['en', 'Hard data', metric.name_en, 'Released']]) {
    ctx.currentLang = lang;
    ctx.renderHardData(report);
    assert.equal(ids.hardDataBlock.hidden, false);
    assert.equal(ids.hardDataTitle.textContent, title);
    assert.equal(ids.hardDataQuality.hidden, true);
    const row = ids.hardDataRows.all('article')[0];
    assert.equal(row.all('h3')[0].textContent, name);
    assert.match(row.textContent, new RegExp(released));
    assert.deepEqual(row.all('dd').map(el => el.textContent), ['0%', '0.30%', '—']);
    assert.match(row.textContent, /2026-11/);
    assert.equal(row.all('time')[0].textContent, lang === 'zh' ? '2026-12-17 03:00' : '2026-12-16 14:00');
    assert.match(row.textContent, lang === 'zh' ? /计划发布时间（北京）/ : /Scheduled \(ET\)/);
    assert.equal(row.all('time')[0].dateTime, '2026-12-16T19:00:00.000Z');
    assert.equal(row.all('a')[0].href, 'https://example.com/release');
    assert.equal(row.all('a')[0].rel, 'noopener noreferrer');
  }
});

test('only a clear comparison with the matching official release changes an overflow row’s status', () => {
  const { ctx, ids } = releaseHarness();
  const official_link = 'https://www.nar.realtor/newsroom/pending-sales';
  const release = {
    issuer: 'nar', series: 'pending-sales', version: 'current', period: '2026-11', released_on: '2026-12-17',
    official_link, claims: [{ code: 'pending-sales', measure: 'yoy', value: -18.8 }],
  };
  const row = {
    id: 'pending-sales:2026-11:yoy:sa', code: 'pending-sales', series: 'yoy', adjustment: 'sa',
    name_en: 'Pending Home Sales (YoY, SA)', name_zh: '季调后成屋签约销售指数年率',
    status: 'published', period: '2026-11', scheduled_at: Date.parse('2026-12-17T15:00:00Z'),
    actual: '-16.4', previous: '-17.1', unit: '%', source: 'FX678', source_url: 'https://rl.fx678.com/Index_week.html',
    schedule_source_url: 'https://www.nar.realtor/statistical-release-schedule',
  };
  const sources = [{ link: official_link, evidence: 'Pending home sales in November decreased by 0.6% month-over-month and 18.8% year-over-year.' }];
  const report = {
    kind: 'daily', daily_event_policy: 'daily-events-v1', market_overflow_ids: [row.id],
    items: [{ id: 'official-report', daily_event: { release, sources } }], hard_data: [row],
  };
  for (const [language, status, adopted] of [
    ['zh', /与官方数据不一致/, /本期采用官方值 -18\.8%/],
    ['en', /Disagrees with official data/, /This issue uses the official value -18\.8%/],
  ]) {
    ctx.currentLang = language;
    ctx.renderHardData(report);
    const [article] = ids.hardDataRows.all('article');
    assert.match(article.textContent, status);
    assert.match(article.textContent, adopted);
    assert.equal(article.all('dt')[0].textContent, 'FX678');
    assert.equal(article.all('dd')[0].textContent, '-16.4%');
    assert.deepEqual(article.all('a').map(link => link.href), [row.source_url, official_link]);
    assert.equal(article.all('a')[1].rel, 'noopener noreferrer');
  }

  for (const update of [
    { actual: '-18.8' }, { actual: '-18.7' }, { period: '2026-10' }, { series: 'mom' },
    { adjustment: 'nsa' }, { adjustment: null }, { unit: '百分点' }, { stage: 'revised' },
    { scheduled_at: Date.parse('2026-12-16T15:00:00Z') }, { schedule_source_url: 'https://example.com/calendar' },
  ]) {
    ctx.renderHardData({ ...report, hard_data: [{ ...row, ...update }] });
    assert.match(ids.hardDataRows.textContent, /Released/);
    assert.doesNotMatch(ids.hardDataRows.textContent, /Disagrees|official value/);
  }
  for (const update of [
    { official_link: null }, { official_link: 'javascript:alert(1)' }, { official_link: 'https://example.com/report' },
    { claims: [] }, { claims: null },
    { claims: [...release.claims, { ...release.claims[0], value: -19 }] },
    { claims: [{ ...release.claims[0], rounding: 3 }] },
  ]) {
    ctx.renderHardData({ ...report, items: [{ daily_event: { release: { ...release, ...update }, sources } }] });
    assert.doesNotMatch(ids.hardDataRows.textContent, /Disagrees|official value/);
  }
  const secondaryOnly = [
    { link: official_link, evidence: 'Pending home sales in November decreased by 0.6% month-over-month.' },
    { link: 'https://example.com/report', evidence: sources[0].evidence },
  ];
  ctx.renderHardData({ ...report, items: [{ daily_event: { release, sources: secondaryOnly } }] });
  assert.doesNotMatch(ids.hardDataRows.textContent, /Disagrees|official value/);
  for (const update of [{ daily_event_policy: undefined }, { market_overflow_ids: [] }, { items: [] }]) {
    ctx.renderHardData({ ...report, ...update });
    assert.doesNotMatch(ids.hardDataRows.textContent, /Disagrees|official value/);
  }
});

test('English releases keep source links and codes without Chinese fallbacks, including daylight saving time', () => {
  const {ctx, ids} = releaseHarness();
  const row = { name_zh: '新屋销售', code: 'New home sales', unit: '未知单位', source: '人口普查局',
    source_url: 'https://www.census.gov/', period: '六月', scheduled_at: Date.parse('2026-07-14T14:00:00Z'), actual: 1 };
  ctx.currentLang = 'en';
  ctx.renderHardData({ hard_data: [row] });
  const release = ids.hardDataRows.all('article')[0];
  assert.doesNotMatch(release.textContent, /\p{Script=Han}/u);
  assert.equal(release.all('h3')[0].textContent, 'New home sales');
  assert.equal(release.all('time')[0].textContent, '2026-07-14 10:00');
  assert.equal(release.all('a')[0].textContent, 'www.census.gov');
  ctx.currentLang = 'zh';
  ctx.renderHardData({ hard_data: [row] });
  assert.match(ids.hardDataRows.textContent, /新屋销售.*未知单位.*人口普查局/);
});

test('late confirmations and previous-value revision notices remain distinct from new releases', () => {
  const {ctx,ids}=releaseHarness();
  for (const [lang, late, note] of [['zh',/本期补证/,/汇通前值/],['en',/Confirmed late/,/official revisions/]]) {
    ctx.currentLang=lang;
    ctx.renderHardData({hard_data:[{source:'FX678',name_en:'Prices',late_confirmation:true,actual:0,previous:'0.5'}]});
    assert.match(ids.hardDataRows.all('article')[0].textContent,late);
    assert.match(ids.hardDataQuality.textContent,note);
    assert.equal(ids.hardDataQuality.hidden,false);
  }
});

test('date-only releases use the published calendar date without a synthetic time', () => {
  const { ctx, ids } = releaseHarness();
  const row = {
    name_zh: '月度住房数据', name_en: 'Monthly housing data', time_precision: 'day',
    release_day: '2026-12-16', scheduled_at: Date.parse('2026-12-16T18:00:00Z'), actual: null,
  };
  for (const [lang, label] of [['zh', /计划发布日期（时刻未确认）/], ['en', /Scheduled date \(time unconfirmed\)/]]) {
    ctx.currentLang = lang;
    ctx.renderHardData({ data_pending: [row] });
    const article = ids.hardDataRows.all('article')[0];
    const time = article.all('time')[0];
    assert.match(article.textContent, label);
    assert.equal(time.textContent, '2026-12-16');
    assert.equal(time.dateTime, '2026-12-16');
    assert.doesNotMatch(article.textContent, /02:00|Beijing|北京/);
  }
  const { release_day, ...fredAnchor } = row;
  ctx.renderHardData({ data_pending: [{ ...fredAnchor, scheduled_at: Date.parse('2026-12-16T06:00:00Z') }] });
  assert.equal(ids.hardDataRows.all('time')[0].textContent, '2026-12-16');
});

test('pending, published and unavailable data preserve verification status through archive navigation', () => {
  const { ctx, ids } = releaseHarness();
  ctx.renderHardData({
    hard_data: [{ name_zh: 'FOMC 纪要', status: 'published', actual: null, period: null, source_url: 'http://example.com/minutes' }],
    data_pending: [{ name_zh: '<img>', actual: '1000', forecast: '3.1', unit: '千户', source: '<script>', source_url: 'javascript:alert(1)' }],
    data_quality: { status: 'partial' },
  });
  const [published, pending] = ids.hardDataRows.all('article');
  assert.match(published.textContent, /已发布/);
  assert.equal(published.all('dl').length, 0);
  assert.equal(published.all('a')[0].href, 'http://example.com/minutes');
  assert.match(pending.textContent, /待核实/);
  assert.deepEqual(pending.all('dd').map(el => el.textContent), ['—', '—', '3.1']);
  assert.match(pending.textContent, /单位 千户/);
  assert.match(pending.textContent, /<img>.*<script>/);
  assert.equal(pending.all('a').length, 0);
  assert.equal(pending.all('time').length, 0);
  ctx.currentLang = 'en';
  ctx.renderHardData({
    hard_data: [{ name_en: 'Federal funds target range', status: 'published', actual: '4–4.25', unit: '%' }],
    data_pending: [{ name_en: 'Home sales', forecast: '3.1', unit: '千户' }],
  });
  const [range, sales] = ids.hardDataRows.all('article');
  assert.match(range.textContent, /Released/);
  assert.equal(range.all('dd')[0].textContent, '4–4.25%');
  assert.equal(sales.all('dd')[2].textContent, '3.1');
  assert.match(sales.textContent, /Unit thousand units/);
  ctx.currentLang = 'zh';
  ctx.renderHardData({ hard_data: [], data_quality: { status: 'unavailable' } });
  assert.match(ids.hardDataQuality.textContent, /暂无法核实/);
  assert.equal(ids.hardDataRows.all('article').length, 0);
  for (const archive of [{ kind: 'daily' }, { kind: 'monthly', hard_data: [{}] }]) {
    ctx.renderHardData(archive);
    assert.equal(ids.hardDataBlock.hidden, true);
    assert.equal(ids.hardDataQuality.textContent, '');
    assert.equal(ids.hardDataRows.all('article').length, 0);
  }
});

test('daily outlook and prior quote provenance survive without showing internal review states', () => {
  const { ctx, ids } = releaseHarness();
  const report = {
    kind: 'daily', hard_data: [], window: { lower: Date.parse('2026-12-16T01:00:00Z') },
    items: [{ published_at: Date.parse('2026-12-16T00:00:00Z') }],
    executive_summary: { sentences: [{ text: '速读。', text_en: 'A brief.' }], outlook: { text: '关注下次发布。', text_en: 'Watch the next release.' } },
    _diagnostics: { review: { status: 'fallback', fallback_reason: 'test internal error' } },
  };
  ctx.renderBrief(report);
  assert.match(ids.coverageNote.textContent, /采用此前报价.*2026-12-15（美东）/);
  assert.doesNotMatch(ids.coverageNote.textContent, /终审|回退|test internal error/);
  assert.equal(ids.briefText.all('h3')[0].textContent, '未来 30 天前瞻');
  ctx.currentLang = 'en';
  report._diagnostics.review.status = 'skipped';
  ctx.renderBrief(report);
  assert.match(ids.coverageNote.textContent, /previous quote.*2026-12-15 \(ET\)/);
  assert.doesNotMatch(ids.coverageNote.textContent, /review|skipped|test internal error/i);
  assert.equal(ids.briefText.all('h3')[0].textContent, '30-day outlook');
  const { hard_data, ...oldArchive } = report;
  ctx.renderBrief(oldArchive);
  assert.equal(ids.coverageNote.hidden, true);
  assert.equal(ids.briefText.all('h3').length, 0);
  assert.match(ids.briefText.textContent, /Watch the next release/);
});

test('bilingual summary emphasis highlights a verbatim market fact without changing the archived text', () => {
  const { ctx, ids } = releaseHarness();
  const report = {
    kind: 'daily', items: [],
    executive_summary: { sentences: [
      { text: '独栋租金同比涨2.4%，但环比跌0.4%。', text_en: 'Single-family rents rose 2.4% annually, but fell 0.4% monthly.' },
      { text: '市场动向仍需关注。', text_en: 'Market developments warrant attention.' },
    ] },
  };
  for (const [lang, expected, emphasis] of [
    ['zh', '独栋租金同比涨 2.4%，但环比跌 0.4%。', '独栋租金同比涨 2.4%'],
    ['en', 'Single-family rents rose 2.4% annually, but fell 0.4% monthly.', 'Single-family rents rose 2.4% annually'],
  ]) {
    ctx.currentLang = lang;
    ctx.renderBrief(report);
    const [metric, general] = ids.briefText.all('p');
    assert.equal(metric.textContent, expected);
    assert.deepEqual(metric.all('strong').map(node => node.textContent), [emphasis]);
    assert.equal(general.textContent, report.executive_summary.sentences[1][lang === 'zh' ? 'text' : 'text_en']);
    assert.equal(general.all('strong').length, 0);
  }
});

test('a market data gap does not claim a gap in news sources or stories', () => {
  const { ctx, ids } = releaseHarness();
  const report = { kind: 'daily', items: [], coverage_status: 'degraded', coverage_reasons: ['market_data_gap'] };
  for (const [lang, market, research, hint] of [
    ['zh', /部分市场数据缺失或待核实/, /部分关键研究来源或栏目未获完整覆盖/, /市场数据/],
    ['en', /Some market data is unavailable or pending verification/, /Some key research sources or sections could not be fully covered/, /Market data/],
  ]) {
    ctx.currentLang = lang;
    ctx.renderBrief(report);
    assert.equal(ids.coverageNote.hidden, false);
    assert.match(ids.coverageNote.textContent, market);
    assert.doesNotMatch(ids.coverageNote.textContent, /历史材料|historical inputs|market_data_gap/);
    assert.doesNotMatch(ids.coverageNote.textContent, research);
    assert.equal(ids.researchCoverage.hidden, false);
    assert.equal(ids.coverageHint.hidden, false);
    assert.match(ids.coverageHint.textContent, hint);
    ctx.renderBrief({ ...report, coverage_reasons: ['market_data_gap', 'required_source'] });
    assert.match(ids.coverageNote.textContent, market);
    assert.match(ids.coverageNote.textContent, research);
    ctx.renderBrief({ ...report, coverage_status: 'complete', coverage_reasons: [] });
    assert.equal(ids.coverageNote.hidden, true);
    assert.equal(ids.coverageHint.hidden, true);
  }
});

test('the frozen bilingual market outlook survives a missing summary and takes precedence over a draft outlook', () => {
  const { ctx, ids } = releaseHarness();
  const report = {
    kind: 'daily', items: [], summary_status: 'unavailable', executive_summary: null,
    market_outlook: { text: '关注12月16日（NAHB住房市场指数） 的发布安排。', text_en: 'Watch the NAHB Housing Market Index on Dec 16.' },
  };
  for (const [lang, missing, heading, outlook] of [
    ['zh', '本期暂无速读摘要。', '未来 30 天前瞻', '关注 12 月 16 日（NAHB 住房市场指数）的发布安排。'],
    ['en', 'No executive summary for this issue.', '30-day outlook', report.market_outlook.text_en],
  ]) {
    ctx.currentLang = lang;
    ctx.renderBrief(report);
    assert.equal(ids.briefBlock.hidden, false);
    assert.deepEqual(ids.briefText.parts.map(part => [part.tag, part.textContent]),
      [['p', missing], ['h3', heading], ['p', outlook]]);
    assert.deepEqual(ids.briefText.all('strong').map(node => [node.className, node.textContent]),
      [['brief-outlook-date', lang === 'zh' ? '12 月 16 日' : 'Dec 16']]);
    ctx.renderBrief({
      ...report, summary_status: 'complete',
      executive_summary: { sentences: [{ text: '速读。', text_en: 'A summary.' }], outlook: { text: '旧前瞻。', text_en: 'Draft outlook.' } },
    });
    assert.deepEqual(ids.briefText.parts.slice(1).map(part => part.textContent), [heading, outlook]);
  }
  ctx.renderBrief({ ...report, kind: 'weekly' });
  assert.equal(ids.briefText.all('h3').length, 0);
  assert.doesNotMatch(ids.briefText.textContent, /NAHB/);
});

test('outlook emphasizes only calendar dates while keeping the full bilingual period and literal text', () => {
  const { ctx, ids } = releaseHarness();
  const mustRemainPlain = {
    text: '未来 30 天关注 2027 年 CPI、5.2% 的利率和 3 项发布。2 月 31 日无效。<em>7</em>',
    text_en: 'The next 30 days bring 3 releases and a 2027 outlook. Feb 31 is invalid. May 5% and May 2.5% are metric labels. <em>7</em>',
  };
  const range = {
    text: '12 月 29 日至 2027 年 1 月 5 日期间关注 CPI 与 3 项指标（年率 5.2%）。<em>7</em>',
    text_en: 'Dec 29 to January 5, 2027: three CPI releases at a 5.2% annual rate. <em>7</em>',
  };
  const sharedMonth = {
    text: '12 月 15--17 日关注 2027 年 CPI、3 项数据和 PPI。',
    text_en: 'December 17, 23, 29, and 31; December 15 to 17; January 7–8, 2027 (CPI).',
  };
  for (const [lang, field, dates] of [
    ['zh', 'text', ['12 月 29 日', '1 月 5 日']],
    ['en', 'text_en', ['Dec 29', 'January 5']],
  ]) {
    ctx.currentLang = lang;
    const sameMonthDates = lang === 'zh' ? ['12 月 15', '17 日']
      : ['December 17', '23', '29', '31', 'December 15', '17', 'January 7', '8'];
    for (const [data, emphasis] of [[range, dates], [sharedMonth, sameMonthDates], [mustRemainPlain, []]]) {
      ctx.renderBrief({ kind: 'daily', items: [], market_outlook: data });
      const [paragraph] = ids.briefText.all('p');
      assert.equal(paragraph.textContent, data[field]);
      assert.equal(paragraph.all('em').length, 0);
      assert.deepEqual(paragraph.all('strong').map(node => node.textContent), emphasis);
      assert.ok(paragraph.all('strong').every(node => node.className === 'brief-outlook-date'));
    }
  }
});
