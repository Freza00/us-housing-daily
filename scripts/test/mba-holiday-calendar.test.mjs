import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {collectMarketCalendar,marketOutlook} from '../lib/market-calendar.mjs';
import {freezeMarket,assertMarketSnapshot} from '../lib/market-snapshot.mjs';
import {validateWritingMetadata,summaryCharacterCount,englishWordCount} from '../lib/editorial.mjs';

const day=86400000, clock=Date.parse, release=clock('2027-01-06T05:00:00Z');
const original=JSON.parse(fs.readFileSync(new URL('../../data/2026-12-29.json',import.meta.url)));
const oldRows=original.release_schedule.filter(r=>r.code==='mba');
const types=['30年期固定抵押贷款利率(%)','抵押贷款申请活动指数','抵押贷款申请活动指数周环比(%)','抵押贷款购买指数','抵押贷款再融资活动指数'];
const fxDay=(date)=>{const prior=new Date(clock(date+'T00:00:00Z')-5*day);const period=(prior.getUTCMonth()+1)+'月'+prior.getUTCDate()+'日当周 ';return '<tr><th>'+date+' (星期三)</th></tr><tr><th>时间</th><th>区域</th><th>指标</th><th>前值</th><th>预测值</th><th>公布值</th></tr>'+types.map(t=>'<tr><td>20:00</td><td>美国</td><td>'+period+'MBA'+t+'</td><td>7.3</td><td>9</td><td>'+(date==='2026-12-23'&&t.includes('周环比')?'-6.0':'8')+'</td></tr>').join('')+'<tr><td>20:00</td><td>美国</td><td>MBA抵押贷款申请指数</td><td>7.3</td><td>9</td><td>8</td></tr>';};
const fx='<table><tr><th>时间</th><th>区域</th><th>指标</th><th>前值</th><th>预测值</th><th>公布值</th></tr>'+['2026-12-23','2026-12-30','2027-01-06','2027-01-13'].map(fxDay).join('')+'</table>';
const oldLink='/news-and-research/newsroom/news/2026/12/23/mortgage-applications-decrease-in-latest-mba-weekly-survey';
const nextLink='/news-and-research/newsroom/news/2027/01/06/mortgage-applications-decreased-over-a-two-week-period-in-latest-mba-weekly-survey';
function mock(report=null) {
 return async raw=>{
  const url=new URL(raw);
  if(url.hostname==='www.mba.org') {
    if(report==null) return new Response('',{status:403});
    if(url.pathname.includes('/weekly-applications-survey/')) return new Response('<a href="'+oldLink+'">Mortgage Applications</a><a href="'+nextLink+'">Mortgage Applications</a>');
    if(url.pathname===oldLink) return new Response('<p>WASHINGTON, D.C. (December 23, 2026) — Mortgage applications decreased 6.0 percent from one week earlier, according to data from the Mortgage Bankers Association’s (MBA) Weekly Mortgage Applications Survey for the week ending December 18, 2026.</p>');
    if(url.pathname===nextLink) return new Response('<p>WASHINGTON, D.C. (January 6, 2027) — Mortgage applications '+report+', according to data from the Mortgage Bankers Association’s (MBA) Weekly Mortgage Applications Survey for the week ending January 1, 2027.</p>');
  }
  if(url.hostname==='rl.fx678.com')return new Response(fx);
  return new Response('',{status:503});
 };
}
const lookup=(now,report=null,from='2026-12-23',to='2027-01-15')=>collectMarketCalendar({from,to,now:clock(now),fetchImpl:mock(report),fredApiKey:''});
const affected=r=>r.code==='mba'&&['2026-12-25','2027-01-01'].includes(r.period);
test('official notice retains two date-only observation weeks, removes bad FX clock and value despite MBA 403',async()=>{
 const {events,errors}=await lookup('2026-12-29T00:00:00Z');
 const rows=events.filter(affected);
 assert.deepEqual(rows.map(r=>r.period),['2026-12-25','2027-01-01']);
 assert(!events.some(r=>r.code==='mba'&&r.source==='FX678'&&['2026-12-30','2027-01-06'].some(date=>new Date(r.scheduled_at).toISOString().startsWith(date))));
 assert(rows.every(r=>r.series==='release'&&r.scheduled_at===release&&r.release_day==='2027-01-06'&&r.time_precision==='day'&&r.status==='scheduled'&&r.source==='MBA'&&r.actual===null&&r.previous===null&&r.forecast===null&&r.unit===null));
 assert(errors.some(e=>e.source==='MBA'&&e.code==='http_403'));
 const outlook=marketOutlook(events,{now:clock('2026-12-29T00:00:00Z')});
 assert.match(outlook.text,/美东 1 月 6 日.*12 月 25 日及 1 月 1 日.*时刻未确认/);
 assert.match(outlook.text_en,/Dec 25 and Jan 1 on Jan 6.*time unconfirmed/);
 assert.doesNotMatch(outlook.text,/12 月 30 日（MBA/);
 assert(events.some(r=>r.code==='mba'&&r.period==='2027-01-08'&&r.source==='FX678'));
});
test('before notification cannot imply known future release date',async()=>{
 const {events}=await lookup('2026-12-01T00:00:00Z');
 assert.equal(events.filter(affected).some(r=>r.source==='MBA'),false);
});
test('actual frozen old FX rows do not reappear as pending after December 30',async()=>{
 assert.equal(oldRows.length,5);
 const upper=clock('2026-12-31T21:00:00Z'),window={lower:upper-day,upper};
 const old=structuredClone(original),result=await freezeMarket({window,previous:old,collect:args=>collectMarketCalendar({...args,fetchImpl:mock(),fredApiKey:''}),outlook:marketOutlook});
 assert(![...result.hard_data,...result.data_pending,...result.release_schedule].some(r=>oldRows.some(o=>o.id===r.id)));
 const rows=result.release_schedule.filter(affected);
 assert.equal(rows.length,2);assert(rows.every(r=>r.scheduled_at===release&&r.actual===null));
 assert(result.data_quality.problems.includes('MBA/http_403'));
 assertMarketSnapshot({kind:'daily',window,...result,market_outlook:result.fixedOutlook});
 assert.deepEqual(old,original);
});
test('January 6 without readable report: two pending, no FX actual or one-week number', async()=>{
 const {events}=await lookup('2027-01-07T12:00:00Z');
 assert.deepEqual(events.filter(affected).map(r=>[r.period,r.status,r.actual]),[['2026-12-25','pending',null],['2027-01-01','pending',null]]);
});
test('only explicit two-week report supplies one two-week reading; both observation markers resolved, no premature numeric values',async()=>{
 const report='decreased 9.7 percent from two weeks earlier';
 const future=await lookup('2027-01-06T12:00:00Z',report);assert(future.events.filter(affected).every(r=>r.actual===null));
 const {events}=await lookup('2027-01-07T12:00:00Z',report);
 const rows=events.filter(affected),reading=rows.find(r=>r.series==='applications-2wow');
 assert.deepEqual([reading.period,reading.actual,reading.status,reading.source],['2027-01-01','-9.7','published','MBA']);
 assert(!rows.some(r=>r.series==='applications-wow'));
 assert.deepEqual(rows.filter(r=>r.series==='release').map(r=>[r.period,r.status,r.actual]),[['2026-12-25','published',null],['2027-01-01','published',null]]);
 const upper=clock('2027-01-07T21:00:00Z'),window={lower:upper-2*day,upper};
 const before=await lookup('2027-01-07T04:59:59Z');
 const previous={data_pending:before.events.filter(affected).map(r=>({...r,status:'pending',actual:null})),release_schedule:[]};
 const snapshot=await freezeMarket({window,previous,collect:args=>collectMarketCalendar({...args,fetchImpl:mock(report),fredApiKey:''}),outlook:marketOutlook});
 assertMarketSnapshot({kind:'daily',window,...snapshot,market_outlook:snapshot.fixedOutlook});
 assert.equal(snapshot.data_pending.filter(affected).length,0);
 assert.equal(snapshot.hard_data.filter(affected).length,3);
});
test('if one-week reading reported, only its own period resolves; normal 12/18 observation remains one-week',async()=>{
 const {events}=await lookup('2027-01-07T12:00:00Z','increased 1.5 percent from one week earlier');
 const rows=events.filter(affected);
 assert.equal(rows.find(r=>r.period==='2027-01-01'&&r.series==='applications-wow').actual,'1.5');
 assert.equal(rows.find(r=>r.period==='2026-12-25'&&r.series==='release').status,'pending');
 const prev=events.find(r=>r.code==='mba'&&r.period==='2026-12-18'&&r.series==='applications-wow');
 assert.equal(prev.actual,'-6.0');
});

test('MBA holiday announcement retains all twelve standard outlook reports within existing bilingual budgets',async()=>{
 const {events}=await lookup('2026-12-16T00:00:00Z');
 const notices=events.filter(affected);
 assert.equal(notices.length,2);
 const now=clock('2026-12-16T00:00:00Z');
 const codes=['fed','fomc-minutes','case-shiller','fhfa','nahb','sentiment','jolts','claims','pmms','zillow','apartmentlist','payrolls'];
 const timed=codes.map((code,i)=>({code,scheduled_at:now+(i+1)*day}));
 const result=marketOutlook([...timed,...notices],{now});
 const baseline=marketOutlook(timed,{now});
 for(const name of ['美联储利率决议','FOMC 会议纪要','Case-Shiller 房价指数','FHFA 房价指数','NAHB 住房市场指数','消费者信心指数','JOLTS 职位空缺','初请失业金人数','PMMS 房贷利率','Zillow 住房价值指数','Apartment List 租金指数','非农就业报告']){
  assert(baseline.text.includes(name));assert(result.text.includes(name),name);
 }
 assert.match(result.text,/未来 30 天（北京时间）：12 月 17 日 美联储利率决议；18 日 FOMC 会议纪要/);
 assert.match(result.text,/美东 1 月 6 日.*12 月 25 日、1 月 1 日.*时刻未确认/);
 assert(result.text_en.startsWith(baseline.text_en+' '));
 assert(summaryCharacterCount(result.text)<=240,result.text);
 assert(englishWordCount(result.text_en)<=150);
 const item={id:'fixture',title:'住房市场',summary:'住房市场。',description:'Housing market.'};
 const metadata={executive_summary:{sentences:[{text:'关注住房市场。',text_en:'Watch the housing market.',item_ids:[item.id]}],outlook:result}};
 assert.deepEqual(validateWritingMetadata(metadata,[item],'daily',{requireEnglish:true,fixedOutlook:result}).executive_summary.outlook,result);
 // Include two distinct construction report types and a month boundary.
 const extraTimed=[...timed.slice(0,-2),
  {code:'starts',scheduled_at:clock('2026-12-31T12:00:00Z')},
  {code:'permits',scheduled_at:clock('2026-12-31T12:00:00Z')},
  {code:'permits',stage:'revised',scheduled_at:clock('2027-01-01T12:00:00Z')}];
 const extra=marketOutlook([...extraTimed,...notices],{now});
 assert(summaryCharacterCount(extra.text)<=240,extra.text);
 assert.match(extra.text,/12 月/);
 assert.match(extra.text,/1 月 1 日.*修订后营建许可/);
 assert.match(extra.text,/新屋开工及营建许可/);
 assert.deepEqual(validateWritingMetadata({...metadata,executive_summary:{...metadata.executive_summary,outlook:extra}},[item],'daily',{requireEnglish:true,fixedOutlook:extra}).executive_summary.outlook,extra);
});
