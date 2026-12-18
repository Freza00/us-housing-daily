import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';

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
  const ctx = vm.createContext({ currentLang: 'en', URL, articleDate: () => ({ label: '2026-11-05', title: '' }),
    t: () => ({ source_excerpt: 'Source excerpt', excerpt_unavailable: 'Read the original article.', impact: { neutral: 'Neutral' }, importance_title: 'Importance' }),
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
    assert.match(html, /href="https:\/\/example.com"/);
    assert.doesNotMatch(html, /brought to you|Media Contact|media@example|Subscribe|Source excerpt/i);
  }
  const sentence = 'The average top-tier 30yr fixed rate barely budged today, rising only 0.01%.';
  html = ctx.renderCard({ ...item, source_id: 'mnd-rates', evidence_quote: 'Original news By: Author Wed, Dec 16 2026, 4:04 PM ' + sentence }, 1);
  assert.ok(html.includes('Source excerpt: ' + sentence));
  assert.doesNotMatch(html, /By: Author/);
  html = ctx.renderCard({ ...item, evidence_quote: 'The project was sponsored by a developer and opened in May.' }, 1);
  assert.match(html, /Source excerpt: The project was sponsored by a developer/);
  html = ctx.renderCard({ ...item, title: '中文标题', source_name: '新闻社', cre_subcategory: '新分类', importance: '重要',
    market_ids: ['a'], summary_en: '混合 English', rate_release: { en: '利率' } }, 1);
  assert.doesNotMatch(html, /\p{Script=Han}/u);
  assert.match(html, /example\.com/);
  assert.match(html, /href="https:\/\/example\.com"/);
  ctx.currentLang = 'zh'; html = ctx.renderCard({ ...item, summary_zh: '中文摘要。' }, 1);
  assert.match(html, /中文摘要。/); assert.doesNotMatch(html, /Source excerpt/);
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
  const ctx = vm.createContext({ currentLang: 'zh', currentMode: 'daily', windowBanner: {}, periodWindowText: () => 'Period window' });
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
    'briefBlock', 'briefTitle', 'briefText', 'coverageNote'].map(id => [id, new Element(id)]));
  const ctx = vm.createContext({
    currentLang: 'zh', document: { createElement: tag => new Element(tag) }, $: id => ids[id], URL,
  });
  vm.runInContext(between('const I18N', 'const LANG_STORAGE_KEY'), ctx);
  vm.runInContext(between('function articleDate(', 'function periodWindowText('), ctx);
  vm.runInContext(app.slice(app.indexOf('function hasHardData(')), ctx);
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

test('daily outlook and provenance localize without leaking review errors or changing old archives', () => {
  const { ctx, ids } = releaseHarness();
  const report = {
    kind: 'daily', hard_data: [], window: { lower: Date.parse('2026-12-16T01:00:00Z') },
    items: [{ published_at: Date.parse('2026-12-16T00:00:00Z') }],
    executive_summary: { sentences: [{ text: '速读。', text_en: 'A brief.' }], outlook: { text: '关注下次发布。', text_en: 'Watch the next release.' } },
    _diagnostics: { review: { status: 'fallback', fallback_reason: 'test internal error' } },
  };
  ctx.renderBrief(report);
  assert.match(ids.coverageNote.textContent, /终审回退.*采用此前报价.*2026-12-15（美东）/);
  assert.doesNotMatch(ids.coverageNote.textContent, /test internal error/);
  assert.equal(ids.briefText.all('h3')[0].textContent, '未来 30 天前瞻');
  ctx.currentLang = 'en';
  report._diagnostics.review.status = 'skipped';
  ctx.renderBrief(report);
  assert.match(ids.coverageNote.textContent, /review was skipped.*previous quote.*2026-12-15 \(ET\)/);
  assert.equal(ids.briefText.all('h3')[0].textContent, '30-day outlook');
  const { hard_data, ...oldArchive } = report;
  ctx.renderBrief(oldArchive);
  assert.equal(ids.coverageNote.hidden, true);
  assert.equal(ids.briefText.all('h3').length, 0);
  assert.match(ids.briefText.textContent, /Watch the next release/);
});

test('a market data gap does not claim a gap in news sources or stories', () => {
  const { ctx, ids } = releaseHarness();
  const report = { kind: 'daily', items: [], coverage_status: 'degraded', coverage_reasons: ['market_data_gap'] };
  for (const [lang, market, research] of [
    ['zh', /市场数据覆盖存在缺口.*硬数据区/, /必需研究来源故障或重要栏目/],
    ['en', /Market data coverage is incomplete.*Hard data/, /Required research sources failed or key sections/],
  ]) {
    ctx.currentLang = lang;
    ctx.renderBrief(report);
    assert.equal(ids.coverageNote.hidden, false);
    assert.match(ids.coverageNote.textContent, market);
    assert.doesNotMatch(ids.coverageNote.textContent, /历史材料|historical inputs|market_data_gap/);
    assert.doesNotMatch(ids.coverageNote.textContent, research);
    ctx.renderBrief({ ...report, coverage_reasons: ['market_data_gap', 'required_source'] });
    assert.match(ids.coverageNote.textContent, market);
    assert.match(ids.coverageNote.textContent, research);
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
