import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DAILY_CARD_POLICY, DAILY_EVENT_POLICY, makeMarketPlan, dailyView, mndQuote, withMarketCards } from '../../public/daily-cards.mjs';
import { isQualifiedLeadRateStory, isStandaloneRateQuote, selectItems, writingPrompt, validateWritingMetadata } from '../lib/editorial.mjs';
import { assembleDailyEdition } from '../lib/daily-edition.mjs';
import { EDITORIAL_PROTOCOL } from '../lib/editor-evidence.mjs';
import { runPipeline } from '../lib/pipeline.mjs';
import { validateIssue } from '../lib/issue-contract.mjs';
import { marketOutlook } from '../lib/market-calendar.mjs';
import { fakeClient, sample, sandbox } from './helpers.mjs';

const upper = Date.parse('2026-12-16T05:00:00+08:00'), lower = upper - 86400000;
const window = {lower, upper};
const release = (code, series, actual, extra = {}) => ({
  code, id: code + '-' + series, name_zh: code.toUpperCase(), name_en: code.toUpperCase(),
  series, period: '2026-11', unit: '%', status: 'published', scheduled_at: upper - 3600000, actual,
  source_url: 'https://example.com/' + code, source: 'Test', ...extra
});
const ppi = [
  release('ppi','core-mom','0.4',{forecast:'0.2'}), release('ppi','core-yoy','4.9'),
  release('ppi','ex-food-energy-trade-mom','0.4'), release('ppi','ex-food-energy-trade-yoy','4.9'),
  release('ppi','mom','-0.1',{forecast:'-0.2'}), release('ppi','yoy','5.7',{forecast:'5.9'})
];
const mnd = {...sample('mnd-rates',lower + 3600000), title:'U.S. Mortgage Rates Hold Steady',
  section:'national', rate_benchmark:true,
  description:'The average US 30-year fixed mortgage rate was 7.24%. The original research report finds housing sales rose 5% in September 2026. Inventory and affordability remain important market constraints. Today’s Mortgage Rates | Mortgage Calculators 12/15/2026 30 Yr. Fixed Rate 7.24% -0.01% 0.00'};
const pmms = {...sample('freddie-pmms',upper - 5 * 86400000), title:'Mortgage Rates',
  section:'national', rate_benchmark:true, rate_fallback_origin:'archive',
  description:'Freddie Mac reported that U.S. mortgage rates averaged 7.23% on Thursday. The original research report finds housing sales rose 5% in September 2026. Inventory and affordability remain important market constraints.'};

test('six same-release PPI observations replace one old weekly quote without mutating the archived issue', () => {
  const archive = {kind:'daily', window, hard_data:ppi, items:[mnd, ...Array.from({length:18},(_,i)=>({id:'other-'+i,section:'national'})), pmms]};
  const copy = structuredClone(archive);
  const view = dailyView(archive);
  assert.deepEqual(archive,copy);
  assert.equal(view.items.length,20);
  assert.equal(view.items[0].rate_quote.rate,'7.24');
  assert.equal(view.items[0].rate_quote.date,'2026-12-15');
  const card = view.items[3];
  assert.equal(card.market_ids.length,6);
  assert.match(card.title_zh,/11 月美国 PPI 环比下降 0.1%，核心 PPI 上涨 0.4%/);
  assert.match(card.summary_zh,/5\.7%.*5\.9%/);
  assert.match(card.summary_zh,/比预期高 0\.2 个百分点/);
  assert.match(card.summary_en,/5\.7%.*5\.9%/);
  assert.equal(view.items.some(item=>item.id===pmms.id),false);
  assert.equal(dailyView({...archive,kind:'weekly'}).items,archive.items);
  assert.equal(dailyView({...archive,daily_card_policy:DAILY_CARD_POLICY}).items,archive.items);
  assert.equal(dailyView({...archive,hard_data:[]}).items,archive.items);
});

test('dated MND quotes exclude invalid days, prior tables, other sources, conflicting values and post-cutoff dates', () => {
  assert.equal(mndQuote(pmms,upper),null);
  assert.equal(mndQuote({...mnd,description:'Forecast for 12/15/2026 30 Yr. Fixed Rate 7.31%'},upper),null);
  for (const text of ['02/30/2026','12/13/2026','12/16/2026']) {
    assert.equal(mndQuote({...mnd, description:mnd.description.replace('12/15/2026',text)},upper),null);
  }
  assert.equal(mndQuote({...mnd,description:mnd.description+' 12/15/2026 30 Yr. Fixed Rate 7.31%'},upper),null);
  assert.equal(mndQuote({...mnd,description:'x'.repeat(1800)+mnd.description},upper),null);
});

test('busy days cap released cards at three including PMMS in the lead and preserve every observation once', () => {
  const reports = [...ppi,release('cpi','mom',0),release('core-cpi','mom','0.3'),
    release('fed','target-range','4–4.25'),release('fomc-minutes','release',null),
    release('payrolls','change',65,{unit:'千人'}),release('unemployment','rate','4.1')];
  const pending = release('gdp','qoq',null,{status:'pending',forecast:3});
  const noRates = makeMarketPlan([...reports,pending]);
  assert.equal(noRates.cards.length,3);
  assert.match(noRates.cards[1].title_zh,/环比持平/);
  const rows = [...reports,release('pmms','30-year-rate','7.21'),release('pmms','15-year-rate','6.51')];
  const plan = makeMarketPlan([...rows,pending]);
  const items = withMarketCards([mnd],plan,window);
  assert.equal(items.length,3);
  assert.match(items[0].rate_release.zh,/房地美.*30 年期.*7\.21%/);
  assert.deepEqual(items.flatMap(it=>it.market_ids ?? it.rate_release.market_ids).sort(),rows.map(r=>r.id).sort());
  assert.equal(makeMarketPlan([pending,release('gdp','qoq','--'),release('cpi','mom',2,{source_url:'javascript:void(0)'})]).cards.length,0);
  assert.equal(makeMarketPlan([ppi[0],{...ppi[0],id:'prior',period:'2026-10'}]).cards.length,2);
  assert.equal(makeMarketPlan([release('starts','level',5),release('permits','level',6),release('completions','level',4)]).cards.length,1);
});

test('an unflagged four-star archive stays in reserve after fresh MND wins, including in sparse editions', () => {
  const applications={...sample('applications',upper-1000),title:'Mortgage applications jump as mortgage rates fall',section:'national'};
  const items=[pmms,applications,mnd];
  const decisions=items.map(it=>({id:it.id,keep:true,importance:4,section:'national',tags:['housing','national','rates']}));
  const options={pinMortgageRate:true,windowLower:lower,windowUpper:upper,spareTarget:19,limit:25};
  const legacy=selectItems(items,decisions,options);
  assert.equal(legacy.primary_count,3);
  const selection=selectItems(items,decisions,{...options,singleRate:true});
  const primary=selection.items.slice(0,selection.primary_count);
  assert.deepEqual(primary.map(it=>it.id),[mnd.id,applications.id]);
  assert.equal(selection.items.at(-1).rate_reserve_only,true);
  assert(selection.exclusions.some(row=>row.id===pmms.id && row.reason==='duplicate_rate_quote'));
  const fallback=assembleDailyEdition(primary,selection.items,selection.items.slice(1),null,
    {requireLeadRate:true,windowLower:lower,windowUpper:upper});
  assert.deepEqual(fallback.items.map(it=>it.id),[pmms.id,applications.id]);
  assert.equal(fallback.items[0].rate_reserve_only,undefined);
});

test('a qualified current US quote beats an older survey even when the current publisher is not a benchmark', () => {
  const fresh = { ...sample('fresh',upper-3600000),title:'U.S. Mortgage Rates Fell to 7.24%',
    description:'U.S. mortgage rates fell to 7.24% on Tuesday, according to a report released today. Individual buyers can get a quote from their lenders and compare individual loan terms across several banks.' };
  const items=[pmms,fresh];
  const decisions=items.map(it=>({id:it.id,keep:true,importance:4,section:'national',tags:['housing','national','rates']}));
  const selection=selectItems(items,decisions,{pinMortgageRate:true,windowLower:lower,windowUpper:upper,singleRate:true});
  assert.equal(selection.items[0].id,'fresh');
  assert.equal(selection.primary_count,1);
  assert.equal(selection.items[1].rate_reserve_only,true);
});

test('after reserving one hard-data slot, the twentieth story cannot appear in the overview', () => {
  const articles = Array.from({length:20},(_,i)=>({...sample('item-'+i,upper-1000),section:'national'}));
  const context = {fixedEvidence:true,primaryCount:19,issueDate:'2026-12-16'};
  const prompt = JSON.parse(writingPrompt('daily',articles,context));
  assert.equal(prompt.items[18].reserve,undefined);
  assert.equal(prompt.items[19].reserve,true);
  const metadata = {executive_summary:{sentences:[{text:'住宅销售增长 5%。',text_en:'Sales rose 5%.',item_ids:['item-19']}]},themes:[]};
  assert.throws(()=>validateWritingMetadata(metadata,articles,'daily',context),/cannot reference reserve items/);
  metadata.executive_summary.sentences[0].item_ids=['item-18'];
  assert.doesNotThrow(()=>validateWritingMetadata(metadata,articles,'daily',context));
});

test('twenty total cards include one verified PPI release with a full independent pool and six reserves',async t=>{
  const root=await sandbox(t);
  const env={PUBLISH_NOW:'2026-12-16T06:00:00+08:00',NEWS_DATA_DIR:path.join(root,'data'),NEWS_STATE_DIR:path.join(root,'state')};
  const items=[mnd,...Array.from({length:28},(_,i)=>sample('research-'+i,upper-3600000-i))];
  const sources=items.map(it=>({id:it.source_id,family:it.source_family,name:it.source_name,tags:['housing'],weight:9,rate_benchmark:!!it.rate_benchmark}));
  await fs.writeFile(path.join(root,'config/sources.json'),JSON.stringify({sources}));
  const collector={cache:{},enrich:async x=>x,collect:async()=>items.map(it=>({items:[it],health:{id:it.source_id,status:'ok',articles:1,undated:0,coverage:window}}))};
  const marketProvider={marketOutlook,collectMarketCalendar:async()=>({events:ppi,errors:[]})};
  const fake=fakeClient();
  let writer;
  const client={usage:fake.usage,async call(system,user,options){
    if (options.label==='editor') {
      assert.match(system,/仅复述相同数字的报道/);
      assert.match(system,/"ppi","2026-11","core-mom","0.4"/);
      assert(!system.includes('https://example.com/ppi'));
    }
    if(options.label!=='writer') return fake.call(system,user,options);
    writer=JSON.parse(user).items;
    return fake.call(system,user,{...options,validate:data=>{
      data.executive_summary.sentences[0].item_ids=[writer[0].id];
      return options.validate(data);
    }});
  }};
  const payload=await runPipeline('daily',{root,env,collector,client,marketProvider});
  assert.equal(writer.length,25);
  assert.equal(writer.filter(it=>it.reserve).length,6);
  assert.equal(payload.items.length,20);
  assert.equal(payload.selection_count,20);
  assert.equal(payload.content_target,20);
  assert.equal(payload.selection_shortfall,0);
  assert.equal(payload.items[0].rate_quote.rate,'7.24');
  assert.equal(payload.items[3].market_ids.length,6);
  assert.equal(payload._diagnostics.editorial_coverage.sections.national.selected,20);
  assert.equal(payload._diagnostics.source_counts['economic-calendar'],1);
  validateIssue(payload);
  const forged=structuredClone(payload);
  forged.items[0].rate_quote.rate='6.99';
  assert.throws(()=>validateIssue(forged),/frozen releases/);
});

test('MND lead accepts direct observed changes in the 30-year quote and rejects other metrics and conditional or overseas rates', () => {
  const base = {
    ...mnd, title: 'Mortgage Rates Continue Moderately Higher',
    published_at: Date.parse('2026-12-21T17:00:00Z')
  };
  const cutoff = Date.parse('2026-12-22T21:00:00Z');
  const article = (sentence, table = '12/21/2026 30 Yr. Fixed Rate 7.40%') => ({
    ...base, description: sentence + ' Borrowers compared newly issued loan offers throughout the afternoon as lenders adjusted their mortgage pricing. ' + table
  });
  for (const sentence of [
    'The average top-tier 30yr fixed rate is up 0.03% to start the week at 7.40%.',
    'The average top tier 30yr fixed rate was effectively unchanged, although our index technically increased 0.01% (the minimum daily increment).'
  ]) {
    const item = article(sentence);
    assert(isQualifiedLeadRateStory(item, { upper: cutoff }));
    assert.equal(mndQuote(item, cutoff).rate, '7.40');
    assert.equal(mndQuote(item, cutoff).date, '2026-12-21');
  }
  for (const sentence of [
    'The average top-tier 30yr fixed rate would be up 0.03% if lenders repriced.',
    'The average top-tier 30yr fixed rate is not up 0.03% at the start of the week.',
    'The average top-tier 30yr fixed rate in Canada is up 0.03%.',
    'The average top-tier 30yr fixed rate application count is up 0.03%.',
    'The average top-tier 30yr fixed rate is up 0.03% of surveyed applicants.',
    'The average top-tier 30yr fixed rate stayed in focus as Treasury yields climbed 0.03%.'
  ]) assert(!isQualifiedLeadRateStory(article(sentence), { upper: cutoff }), sentence);
});

test('a completed benchmark change binds the current and prior quotes to the direction', () => {
  const base = {
    ...mnd,
    title: 'Mortgage Rates Bounce Moderately Higher',
    published_at: Date.parse('2026-12-17T20:11:00Z')
  };
  const cutoff = Date.parse('2026-12-17T21:00:00Z');
  const valid = 'It brought the average top-tier 30yr fixed rate up to 7.33% from 7.25% yesterday.';
  const article = (sentence, dated = '') => ({
    ...base,
    description: sentence + ' Borrowers compared newly issued loan offers throughout the afternoon as lenders adjusted their pricing. ' + dated
  });
  assert(isQualifiedLeadRateStory(article(valid), { upper: cutoff }));
  assert(isQualifiedLeadRateStory(article('Lenders pushed the 30-year mortgage rate down to 7.25% from 7.33%.'), { upper: cutoff }));
  for (const sentence of [
    'It brought the average top-tier 30yr fixed rate up to 7.25% from 7.33% yesterday.',
    'It brought the average top-tier 30yr fixed rate up to 7.33% from 7.33% yesterday.',
    'It brought the average top-tier 30yr fixed rate application share up to 7.33% from 7.25% yesterday.',
    'It brought the average top-tier 30yr fixed rate up to 7.33% from 7.25% of applicants.',
    'In Toronto, it brought the average top-tier 30yr fixed rate up to 7.33% from 7.25% yesterday.',
    'It would have brought the average top-tier 30yr fixed rate up to 7.33% from 7.25%.',
    'It never brought the average top-tier 30yr fixed rate up to 7.33% from 7.25%.'
  ]) assert(!isQualifiedLeadRateStory(article(sentence), { upper: cutoff }), sentence);
  const dated = article(valid, '12/16/2026 30 Yr. Fixed Rate 7.25% 12/17/2026 30 Yr. Fixed Rate 7.33% 12/18/2026 30 Yr. Fixed Rate 7.40%');
  assert.equal(mndQuote(dated, cutoff).date, '2026-12-17');
  assert.equal(mndQuote(dated, cutoff).rate, '7.33');
});

test('modern writer reserves cover distinct replaceable sections without taking primary or rate backup slots', () => {
  const candidate = (id, section, family, importance, score) => ({
    ...sample(id, lower + 3600000), id, section, source_family: family, importance, score
  });
  const national = (id, family, importance, score) => candidate(id, 'national', family, importance, score);
  const sunbelt = (id, family, importance, score) => candidate(id, 'sunbelt', family, importance, score);
  const other = (id, family, importance, score) => candidate(id, 'cre', family, importance, score);
  const fallback = { ...mnd, id: 'older-mnd', published_at: lower - 3600000, source_family: 'rates',
    rate_reserve_only: true };
  const items = [
    mnd, fallback, national('national-primary', 'A', 4, 10), sunbelt('sunbelt-primary', 'B', 3, 8),
    other('cre-primary', 'C', 3, 9), national('national-reserve', 'D', 3, 7), national('another-national-reserve', 'E', 3, 6),
    sunbelt('sunbelt-reserve', 'B', 3, 1), other('cre-reserve', 'C', 3, 2)
  ];
  const decisions = items.map(item => ({ id: item.id, keep: true, importance: item.importance || 5,
    section: item.section || 'national', tags: ['housing'] }));
  const chosen = selectItems(items, decisions, {
    limit: 7, spareTarget: 4, sourceCap: 1, windowLower: lower, windowUpper: upper,
    dailyEventPolicy: DAILY_EVENT_POLICY, pinMortgageRate: true, singleRate: true
  });
  assert.deepEqual(chosen.items.slice(0, chosen.primary_count).map(item => item.id), [mnd.id, 'national-primary', 'cre-primary', 'sunbelt-primary']);
  assert.deepEqual(chosen.items.slice(chosen.primary_count).map(item => item.id), ['cre-reserve', 'sunbelt-reserve', fallback.id]);
});

test('a capped publisher cannot flood a sparse writer pool when its primary stories are protected', () => {
  const items = Array.from({ length: 30 }, (_, index) => ({
    ...sample('same-publisher-' + index, lower + 1), source_family: 'one-publisher', score: 30 - index
  }));
  const decisions = items.map(item => ({ id: item.id, keep: true, importance: 4, section: 'national', tags: ['housing'] }));
  const selected = selectItems(items, decisions, { limit: 26, spareTarget: 20, dailyEventPolicy: DAILY_EVENT_POLICY });
  assert.equal(selected.primary_count, 3);
  assert.deepEqual(selected.items.map(item => item.id), items.slice(0, 3).map(item => item.id));
  assert.equal(selected.exclusions.filter(row => row.reason === 'source_limit').length, 27);
});

test('a current quote with a trailing forecast cannot enter modern daily primary or reserve slots', () => {
  const upper = Date.parse('2026-12-22T21:00:00Z'), lower = upper - 86400000;
  const lead = {
    ...mnd, published_at: lower + 3600000, title: 'Mortgage Rates Roughly Unchanged',
    description: 'The average top tier 30yr fixed rate was effectively unchanged, although our index technically increased 0.01% (the minimum daily increment). The market had a calmer day in the holiday week.'
  };
  const blend = {
    ...sample('mixed-rate', lower + 7200000), section: 'national',
    title: 'Mortgage rates barely moved this week, but AI inflation risk could weaken housing in 2027',
    description: 'At the Mortgage Rates Center on Tuesday, rates for 30-year conforming loans averaged 7.47%. Mortgage rates were relatively calm in the U.S. market but could change next year.'
  };
  const independent = [
    { ...sample('applications', lower + 10), title: 'Mortgage applications fell even as rates stayed steady, but volumes could rebound in 2027' },
    { ...sample('prices', lower + 10), title: 'Mortgage rates barely moved, but home prices rose and could climb further in 2027' },
    { ...sample('policy', lower + 10), title: 'Mortgage rates eased, but the Fed cut its target and could do so again in 2027' },
    { ...sample('forecast', lower + 10), title: 'Mortgage rates could fall, but AI spending may push inflation higher in 2027' }
  ].map(row => ({ ...row, description: blend.description }));
  independent.push(
    ...['hit a record', 'reached a record', 'set a record'].map((event, index) => ({
      ...blend, id: 'home-price-record-' + index,
      title: 'Mortgage rates barely moved this week, but home prices ' + event + ' and could climb again in 2027',
      description: blend.description + ' The S&P CoreLogic Case-Shiller index of U.S. home prices reached a new high in October.'
    })),
    { ...blend, id: 'no-level', description: 'U.S. mortgage rates were relatively calm. Treasury yields rose to 4.20%, and mortgage applications increased 3% from last week according to the survey.' },
    { ...blend, id: 'only-past-rate', description: 'U.S. mortgage rates averaged 4.9% in 2024. Economists say current rates could stay flat through the holiday week before the next policy release.' },
    { ...blend, id: 'foreign-rate', description: 'Canadian mortgage rates averaged 4.9% on Tuesday. Mortgage rates were relatively calm in the U.S. market but could change next year.' },
    { ...blend, id: 'unverified-scope', description: 'At the Mortgage Rates Center on Tuesday, rates for 30-year conforming loans averaged 7.47%. Homebuyers are considering any long-term market risks.' }
  );
  const choose = (items, policy = DAILY_EVENT_POLICY, primary = 20) => {
    const decisions = items.map(item => ({ id: item.id, keep: true, importance: item === blend ? 5 : 3,
      section: 'national', tags: ['housing'], market_scope: 'us', editorial_protocol: EDITORIAL_PROTOCOL, market_evidence_id: 'body-2' }));
    return selectItems(items, decisions, {
      limit: 26, spareTarget: primary, pinMortgageRate: true, singleRate: true, windowLower: lower, windowUpper: upper, dailyEventPolicy: policy
    });
  };
  assert(!isStandaloneRateQuote(blend));
  assert(!isQualifiedLeadRateStory(blend, { upper }));
  assert(choose([lead, blend], null).items.some(item => item.id === blend.id));
  assert(choose([blend]).items.some(item => item.id === blend.id));
  for (const separator of [':', ' —', ' –', ' -']) {
    const punctuation = { ...blend, title: blend.title.replace(', but', separator) };
    assert.deepEqual(choose([lead, punctuation]).exclusions, [{ id: blend.id, reason: 'duplicate_rate_quote' }], separator);
  }
  const selected = choose([lead, blend, ...independent], DAILY_EVENT_POLICY, 3);
  assert.equal(selected.items[0].id, lead.id);
  assert.equal(selected.primary_count, 3);
  assert(selected.exclusions.some(row => row.id === blend.id && row.reason === 'duplicate_rate_quote'));
  assert.deepEqual(new Set(selected.items.slice(1).map(item => item.id)), new Set(independent.map(item => item.id)));
  assert(!selected.items.some(item => item.rate_reserve_only));
});
