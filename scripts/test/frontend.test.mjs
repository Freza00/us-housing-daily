import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import { eventSourceLink } from '../../public/daily-cards.mjs';

class Element {
 constructor(tag){this.tagName=tag;this.children=[];this.hidden=false;}
 replaceChildren(...nodes){this.children=nodes;}
 append(...nodes){this.children.push(...nodes);}
 set textContent(value){this.children=[value];}
 get textContent(){return this.children.map(node=>node instanceof Element ? node.textContent : node).join('');}
}

function readerHarness(app, extra = {}, start = 'function sourceAuditSummary(') {
 const ids=Object.fromEntries(['briefBlock','briefText','briefTitle','coverageNote','coverageHint','researchCoverage','researchStatus','researchTitle'].map(id=>[id,new Element()]));
 const ctx=vm.createContext({document:{createElement:tag=>new Element(tag)},$:id=>ids[id],currentLang:'zh',eventSourceLink,URL,...extra});
 vm.runInContext(app.slice(app.indexOf('const I18N'),app.indexOf('const LANG_STORAGE_KEY')),ctx);
 const labels=vm.runInContext('I18N',ctx);
 ctx.t=()=>labels[ctx.currentLang];
 vm.runInContext(app.slice(app.indexOf(start)),ctx);
 return {ctx,ids};
}

test('summary and source status render safely with stable publisher references',async()=>{
 const app=await fs.readFile(new URL('../../public/app.js',import.meta.url),'utf8');
 const {ctx,ids}=readerHarness(app);
 const archiveLink='https://news.google.com/rss/articles/archive-example';
 const items=[{id:'cre',link:'https://example.com/cre',source_name:'Research Publisher'},
  {id:'legacy',link:archiveLink,source_name:'Original publisher'},
  {id:'unsafe',link:'javascript:alert(1)',source_name:'Unsafe source'},
  {id:'credential',link:'https://reader:fixture@example.com/article',source_name:'Private source'}];
 ctx.renderBrief({items,publication_status:'degraded',executive_summary:{sentences:[{text:'增长5%,需要核实<script>。',item_ids:['cre','legacy','unsafe','credential','cre','missing']}]},_diagnostics:{source_health:[{name:'HAR',research:true,status:'ok'},{name:'Zillow',research:true,status:'error'}]}});
 assert.equal(ids.briefBlock.hidden,false);assert.equal(ids.coverageNote.hidden,false);
 assert.doesNotMatch(ids.coverageNote.textContent,/补齐后可更新/);
 const p=ids.briefText.children[0],sources=p.children.at(-1);
 assert.match(p.textContent,/增长 5%，需要核实/);assert.match(p.textContent,/<script>/);
 assert.ok(p.children.filter(node=>node instanceof Element).every(node=>node.tagName!=='script'));
 assert.match(sources.className,/\bsource-list\b/);
 assert.deepEqual(sources.children.map(link=>[link.href,link.textContent,link.rel,link.target]),
  [['https://example.com/cre','Research Publisher','noopener noreferrer','_blank'],
   [archiveLink,'Original publisher','noopener noreferrer','_blank']]);
 assert.equal(ids.researchStatus.children.length,3);assert.equal(ids.researchTitle.textContent,'来源与行业覆盖');
 assert.match(ids.researchStatus.children[1].textContent,/Zillow.*首错未记录/);
 ctx.renderBrief({items:[]});assert.equal(ids.briefBlock.hidden,true);assert.equal(ids.researchCoverage.hidden,true);
});
test('weekend API guard returns before GitHub dispatch even without GH_PAT',async()=>{
 const {makeHandler}=await import('../lib/dispatch.mjs');let calls=0,code,body;
 const handler=makeHandler('daily',{now:()=>new Date('2026-10-31T01:00:00Z'),fetchImpl:async()=>{calls++;throw new Error('must not dispatch');}});
 const res={status(n){code=n;return this;},json(x){body=x;return this;}};
 const old=process.env.CRON_SECRET;delete process.env.CRON_SECRET;
 try{await handler({headers:{}},res);assert.equal(code,200);assert.equal(body.skipped,true);assert.equal(calls,0);}finally{if(old!==undefined)process.env.CRON_SECRET=old;}
});

test('empty sections distinguish source failures, observed candidates and selection limits',async()=>{
 const app=await fs.readFile(new URL('../../public/app.js',import.meta.url),'utf8');
 const ctx={currentLang:'zh',t:()=>({section_empty:'本期暂无已入选内容'})};
 vm.createContext(ctx);vm.runInContext(app.slice(app.indexOf('function sectionEmptyMessage('),app.indexOf('function applyFilter(')),ctx);
 const audit=row=>({_diagnostics:{editorial_coverage:{sections:{btr:row}}}});
 assert.match(ctx.sectionEmptyMessage(audit({source_failures:[{id:'invh'}]}),'btr'),/不能据此判断/);
 assert.match(ctx.sectionEmptyMessage(audit({qualified:2}),'btr'),/已合并或因选稿限制/);
 assert.match(ctx.sectionEmptyMessage(audit({candidates:2}),'btr'),/已观察到候选/);
 assert.match(ctx.sectionEmptyMessage({sources_attempted:77,sources_ok:65},'btr'),/来源未完成检查/);
 assert.equal(ctx.sectionEmptyMessage({},'btr'),'本期暂无已入选内容');
 ctx.currentLang='en';assert.match(ctx.sectionEmptyMessage(audit({source_failures:[{id:'invh'}]}),'btr'),/Key sources/);
});

test('sector coverage renders zero counts and historical gaps without claiming complete monitoring',async()=>{
 const app=await fs.readFile(new URL('../../public/app.js',import.meta.url),'utf8');
 const {ctx,ids}=readerHarness(app);
 ctx.renderBrief({kind:'daily',items:[],_diagnostics:{editorial_coverage:{assets:[{id:'self-storage',label:'自存储',selected:0,recent_selected:0}],unclassified_selected:2,sections:{btr:{source_failures:[{name:'INVH'}]}},history:{missing_dates:['2026-10-28']}}}});
 assert.equal(ids.researchCoverage.hidden,false);
 assert.equal(ids.researchTitle.textContent,'来源与行业覆盖');
 assert.match(ids.researchStatus.children[0].textContent,/自存储：本期 0 条/);
 assert.match(ids.researchStatus.children[1].textContent,/未标注资产类型：本期 2 条/);
 assert.match(ids.researchStatus.children[2].textContent,/INVH：关键来源尚未取全/);
 assert.match(ids.researchStatus.children[3].textContent,/不能视为完整行业覆盖/);
});

test('all digest modes choose bilingual overviews on first render and both language switches, including legacy archives', async () => {
 const app=await fs.readFile(new URL('../../public/app.js',import.meta.url),'utf8');
 for(const mode of ['daily','weekly','monthly']) for(const legacy of [false,true]) {
  const ul=new Element(),title=new Element(),themesBlock={hidden:false,querySelector:selector=>selector==='.themes-list'?ul:title};
  ul.appendChild=node=>ul.append(node);
  const {ctx,ids}=readerHarness(app,{currentLang:'en',currentMode:mode,themesBlock},'function renderThemes(data)');
  const data={kind:mode,items:[],executive_summary:{sentences:[{text:'住宅市场分化。',...(!legacy?{text_en:'Housing markets diverge.'}:{}),item_ids:[]}]},themes:[{title:'库存压力',...(!legacy?{title_en:'Inventory pressure'}:{}),item_ids:[]}]};
  for(const lang of ['en','zh','en']) {
   ctx.currentLang=lang;ctx.renderBrief(data);ctx.renderThemes(data);
   assert.equal(ids.briefTitle.textContent,lang==='en'?'Executive summary':'速读摘要');
   assert.equal(ids.briefText.children[0].textContent,lang==='zh'?'住宅市场分化。':legacy?'English summary is unavailable for this archive.':'Housing markets diverge.');
   assert.equal(themesBlock.hidden,mode==='daily');
   if(mode!=='daily')assert.equal(ul.children[0].textContent,lang==='zh'?'库存压力':legacy?'English themes are unavailable for this archive.':'Inventory pressure');
  }
 }
});

test('daily executive summary renders 30-day upcoming release outlook paragraph at the end in both ZH and EN', async () => {
 const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
 const { ctx, ids } = readerHarness(app, { currentMode: 'daily' });
 const data = {
  kind: 'daily',
  items: [{ id: '1', link: 'https://example.com/rates', source_name: 'Mortgage News Daily' }],
  executive_summary: {
   sentences: [{ text: '按揭利率微降。', text_en: 'Mortgage rates edged lower.', item_ids: ['1'] }],
   outlook: {
    text: '未来30天内，11月19日将公布NAR成屋销售，12月10日将公布美联储FOMC利率决议。',
    text_en: 'Over the next 30 days, NAR Existing-Home Sales on Nov 19 and the FOMC rate decision on Dec 10 will be released.'
   }
  }
 };
 ctx.renderBrief(data);
 assert.equal(ids.briefText.children.length, 2);
 assert.equal(ids.briefText.children[1].className, 'brief-outlook');
 assert.equal(ids.briefText.children[1].textContent, '未来 30 天内，11 月 19 日将公布 NAR 成屋销售，12 月 10 日将公布美联储 FOMC 利率决议。');
 assert.deepEqual(ids.briefText.children[1].children.filter(node => node.tagName === 'strong').map(node => node.textContent),
  ['11 月 19 日', '12 月 10 日']);
 ctx.currentLang = 'en';
 ctx.renderBrief(data);
 assert.equal(ids.briefText.children.length, 2);
 assert.equal(ids.briefText.children[1].className, 'brief-outlook');
 assert.equal(ids.briefText.children[1].textContent, data.executive_summary.outlook.text_en);
 assert.deepEqual(ids.briefText.children[1].children.filter(node => node.tagName === 'strong').map(node => node.textContent),
  ['Nov 19', 'Dec 10']);
});

test('source check shows bilingual warnings and lists non-research and historical sources in attention order', async () => {
 const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
 const ids = Object.fromEntries(['sourcesInfo', 'sourcesCount', 'researchTitle', 'researchCoverage', 'researchStatus'].map(id => [id, new Element()]));
 const ctx = { $: id => ids[id], document: { createElement: () => new Element() }, currentLang: 'zh',
  t: () => ({ sources_label: ctx.currentLang === 'zh' ? '采集检查通过 ' : 'Checked ' }) };
 vm.createContext(ctx);
 vm.runInContext(app.slice(app.indexOf('function sourceAuditSummary('), app.indexOf('function renderBrief(data)')), ctx);
 const data = { sources_ok: 3, sources_attempted: 4, items: [{ source_id: 'stable' }], _diagnostics: {
  source_health: [{ id: 'stable', name: 'Stable', status: 'ok', effective_status: 'ok', primary_error: null },
   { id: 'legacy', name: 'Legacy', research: false, status: 'ok', attempted_urls: ['primary', 'alternate'] },
   { id: 'blocked', name: 'Blocked', research: false, status: 'error', effective_status: 'error', primary_error: { code: 'http_403' } },
   { id: 'limited', name: 'Limited', status: 'ok', effective_status: 'warning', primary_error: null,
    health_reasons: ['recent_insufficient', 'pagination_coverage_unverified', 'page_cap_exhausted', 'partial_listing'] }],
  source_funnel: { stable: { evidence_insufficient: 0, published: 1 }, limited: { evidence_insufficient: 2, dropped_short: 1, published: 0 } },
  sources_health_summary: { entry_failures: 2, fallback: 1, insufficient_evidence_items: 3, published_sources: 1 }
 } };
 for (const lang of ['zh', 'en']) {
  ctx.currentLang = lang;
  ctx.renderSourceCheck(data);
  ctx.renderSourceCoverage(data, ids.researchCoverage, ids.researchStatus);
  assert.equal(ids.sourcesInfo.children[0], lang === 'zh' ? '采集检查通过 ' : 'Checked ');
  assert.equal(ids.sourcesCount.textContent, '3/4');
  assert.equal(ids.sourcesInfo.children.length, 2);
  const [summary, failed, legacy, limited, stable] = ids.researchStatus.children.map(node => node.textContent);
  assert.match(summary, lang === 'zh' ? /入口失败 2.*使用备用 1.*正文不足 3.*有稿刊出 1/
   : /Entry failures 2.*Alternate sources used 1.*Insufficient evidence 3.*Published sources 1/);
  assert.match(failed, /Blocked.*HTTP 403/);
  assert.match(legacy, lang === 'zh' ? /Legacy.*已用备用.*首错未记录/ : /Legacy.*Fallback used.*First error unrecorded/);
  assert.match(limited, lang === 'zh' ? /Limited.*正文不足 3/ : /Limited.*Insufficient evidence 3/);
  assert.match(limited, lang === 'zh' ? /分页覆盖待核实.*已达分页上限.*列表仅部分可用/
   : /Pagination coverage unverified.*Page limit reached.*Partial listing/);
  assert.doesNotMatch(limited, /pagination_coverage_unverified|page_cap_exhausted|partial_listing/);
  assert.match(stable, /Stable/);
 }
 ctx.renderSourceCheck(null);
 assert.equal(ids.sourcesCount.textContent, '—');
 assert.equal(ids.sourcesInfo.hidden, true);
});

test('daily coverage reports the verified stages and distinguishes selection shortfalls from review trims', async () => {
 const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
 const { ctx, ids } = readerHarness(app);
 const cases = [
  [{ selection: 0, writing: 0, review: 1 }, 'partial',
   '选定 20 条，终审精简 1 条，刊出 19 条。', '20 items were selected, 1 was removed in final review, and 19 were published.'],
  [{ selection: 1, writing: 0, review: 0 }, 'complete',
   '目标 20 条，实际选定并刊出 19 条。', 'Selected and published 19 of 20 target items.'],
  [{ selection: 1, writing: 1, review: 1 }, 'partial',
   '目标 20 条，选定 19 条，1 条未进入终审，终审精简 1 条，刊出 17 条。',
   'Of a target of 20, 19 items were selected, 1 did not reach final review, 1 was removed in final review, and 17 were published.'],
  [{ selection: 0, writing: 0, review: 0 }, 'passed', '', ''],
 ];
 for (const [stage_losses, content_status, chinese, english] of cases) {
  const selected = 20 - stage_losses.selection;
  const data = {
   kind: 'daily', content_status, selection_target: 20, selection_count: selected,
   selection_shortfall: stage_losses.selection, content_target: selected,
   items: Array.from({ length: selected - stage_losses.writing - stage_losses.review }, () => ({})),
   _diagnostics: { writing_plan: { stage_losses, deferred: [{ reason: 'internal reason' }] } },
  };
  for (const [language, expected] of [['zh', chinese], ['en', english]]) {
   ctx.currentLang = language;
   ctx.renderCoverage(data);
   assert.equal(ids.coverageNote.textContent, expected);
   assert.equal(ids.coverageNote.hidden, !expected);
  }
 }
});

test('daily coverage ignores incomplete or contradictory stage counts and preserves archive wording', async () => {
 const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
 const { ctx, ids } = readerHarness(app);
 const legacy = {
  kind: 'daily', selection_target: 20, content_target: 20, content_status: 'partial',
  items: Array.from({ length: 19 }, () => ({})),
 };
 const valid = { selection: 0, writing: 0, review: 1 };
 for (const [losses, fields] of [
  [null, {}], [{ ...valid, review: 2 }, {}], [{ ...valid, selection: -1 }, {}],
  [{ ...valid, writing: '0' }, {}], [{ selection: 0, review: 1 }, {}],
  [valid, { selection_target: undefined }], [valid, { selection_count: 19 }],
  [valid, { selection_shortfall: 1 }], [valid, { content_target: 19 }],
  [valid, { content_status: 'passed' }], [valid, { content_status: 'complete' }],
 ]) {
  ctx.renderCoverage({ ...legacy, ...fields, _diagnostics: { writing_plan: { stage_losses: losses } } });
  assert.equal(ids.coverageNote.textContent, '');
 }
 for (const kind of ['daily', 'weekly', 'monthly']) {
  // Older dailies lack a stage breakdown. Other editions retain the original wording.
  const _diagnostics = kind === 'daily' ? {} : { writing_plan: { stage_losses: valid } };
  ctx.renderCoverage({ ...legacy, kind, _diagnostics });
  assert.equal(ids.coverageNote.textContent, '本期刊出 19／20 条，部分稿件暂缓刊出。');
 }
});

test('December 23 hard-data cards and release details round only dollar amounts for readers', async () => {
 const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
 const issue = JSON.parse(await fs.readFile(new URL('../../data/2026-12-23.json', import.meta.url), 'utf8'));
 const [sentiment, zillow] = issue.items.slice(3, 5);
 const rows = new Map(issue.hard_data.map(row => [row.id, row]));
 const dollar = rows.get(zillow.market_ids[0]);
 const { ctx } = readerHarness(app, { renderStars: () => '****', IMPACT_CLS: {} });
 const encode = app.slice(app.indexOf('function escapeHtml('), app.indexOf('// ========== 渲染：tag chip'));
 vm.runInContext(encode + app.slice(app.indexOf('const TAG_DEFINITIONS'), app.indexOf('function renderItems(')), ctx);
 vm.runInContext(app.slice(app.indexOf('function articleDate('), app.indexOf('function periodWindowText(')), ctx);
 for (const [lang, currency, name] of [
  ['zh', '美元', '11 月 Zillow 住房价值指数'],
  ['en', 'USD', 'November Zillow Home Value Index'],
 ]) {
  ctx.currentLang = lang;
  const card = ctx.renderCard(zillow, 5, rows);
  assert.ok(card.includes(`${name} 360,918.02 ${currency}`));
  assert.ok(card.includes(`361,343.56 ${currency}`));
  assert.ok(card.includes('href="https://fred.stlouisfed.org/series/USAUCSFRCONDOSMSAMID"'));
  assert.doesNotMatch(card, /360918\.0157459452|361343\.5580726196/);
  const sentimentCard = ctx.renderCard(sentiment, 4, rows);
  for (const percentage of ['3.5%', '3.7%', '3.2%']) assert.ok(sentimentCard.includes(percentage));
  assert.doesNotMatch(sentimentCard, /3\.50%|3\.20%/);
  const ordinary = { ...zillow, market_ids: undefined, event_market_ids: zillow.market_ids, evidence_quote: zillow.title };
  assert.match(ctx.renderCard(ordinary, 1, rows), /360918\.0157459452/);
  const detail = ctx.renderReleaseRow(dollar, 'released', true);
  assert.match(detail.textContent, /360,918\.02.*361,343\.56/);
  assert.ok(detail.textContent.includes(currency));
 }
 assert.equal(dollar.actual, '360918.0157459452');
 assert.equal(ctx.formatUsdAmount('12,500.005'), '12,500.01');
 assert.equal(ctx.formatUsdAmount(0), '0.00');
 assert.equal(ctx.formatUsdAmount('1e3'), null);
});

test('source coverage translates the article fetch limit in both languages', async () => {
 const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
 const { ctx, ids } = readerHarness(app);
 const data = { _diagnostics: { source_health: [{ id: 'source', status: 'warning', primary_error: null,
  health_reasons: ['article_budget_exhausted'] }] } };
 for (const [lang, label] of [['zh', '已达正文抓取上限'], ['en', 'Article fetch limit reached']]) {
  ctx.currentLang = lang;
  ctx.renderCoverage(data);
  assert.ok(ids.researchStatus.textContent.includes(label));
  assert.doesNotMatch(ids.researchStatus.textContent, /article_budget_exhausted/);
 }
});

test('holiday count copy retains both the regular soft target and actual coverage gaps', async () => {
 const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
 const { ctx, ids } = readerHarness(app);
 vm.runInContext(app.slice(app.indexOf('function articleDate('), app.indexOf('function periodWindowText(')), ctx);
 const data = JSON.parse(await fs.readFile(new URL('../../data/2026-12-28.json', import.meta.url), 'utf8'));
 const minimal = {
   kind: 'daily', items: data.items, content_status: data.content_status,
   selection_target: data.selection_target, selection_count: data.selection_count,
   selection_shortfall: data.selection_shortfall, content_target: data.content_target,
   coverage_status: data.coverage_status, coverage_reasons: data.coverage_reasons,
   _diagnostics: { us_holiday: data._diagnostics.us_holiday, writing_plan: data._diagnostics.writing_plan },
 };
 for (const [language, count, gap] of [
   ['zh', /假期窗口：常规软目标 20 条，实际选定并刊出 5 条/, /关键研究来源或栏目未获完整覆盖/],
   ['en', /Holiday window: selected and published 5 of the usual 20 target items/, /key research sources or sections could not be fully covered/],
 ]) {
   ctx.currentLang = language;
   ctx.renderCoverage(minimal);
   assert.match(ids.coverageNote.textContent, count);
   assert.match(ids.coverageNote.textContent, gap);
 }
});

test('MBA official holiday schedule renders both observation weeks and unconfirmed Eastern time in actual brief renderer', async () => {
 const app=await fs.readFile(new URL('../../public/app.js',import.meta.url),'utf8');
 const {collectMarketCalendar,marketOutlook}=await import('../lib/market-calendar.mjs');
 const data=JSON.parse(await fs.readFile(new URL('../../data/2026-12-29.json',import.meta.url),'utf8'));
 const {events}=await collectMarketCalendar({from:'2026-12-29',to:'2027-01-18',now:data.window.upper,fetchImpl:async()=>new Response('',{status:403}),fredApiKey:''});
 const corrected=events.filter(r=>r.code==='mba'&&r.series==='release');
 assert.equal(corrected.length,2);
 data.release_schedule=[...data.release_schedule.filter(r=>r.code!=='mba'||r.period!=='2026-12-25'),...corrected];
 data.market_outlook=marketOutlook(data.release_schedule,{now:data.window.upper});
 const {ctx,ids}=readerHarness(app,{currentMode:'daily'});
 for(const lang of ['zh','en']){
  ctx.currentLang=lang;ctx.renderBrief({kind:'daily',items:[],market_outlook:data.market_outlook});
  const text=ids.briefText.children.find(p=>p.className==='brief-outlook').textContent;
  assert.match(text,lang==='zh'?/美东 1 月 6 日发布截至 12 月 25 日及 1 月 1 日两周的调查结果，时刻未确认/:/Dec 25 and Jan 1 on Jan 6 \(Eastern date; time unconfirmed\)/);
  assert(!text.match(/12 月 30 日（MBA|Dec 30 \(MBA/));
 }
});
