import assert from 'node:assert/strict';
import test from 'node:test';
import { collectMarketCalendar, marketOutlook } from '../lib/market-calendar.mjs';
import { parseFredCalendar } from '../lib/market-calendar-fred.mjs';

const CPI = '<h1>Schedule</h1><table><tr><th>Reference Month</th></tr>'
  + '<tr><td>November 2026</td><td>Dec. 10, 2026</td><td>8:30 AM</td></tr></table>';
const census = '<h1>2026 Census calendar</h1><table><tr><td>New Residential Construction</td>'
  + '<td>December 17, 2026</td><td>8:30 AM</td><td>November 2026</td></tr></table>';
const PMMS = '<table><tr><td>December 10, 2026</td><td><strong>30&#8209;Yr</strong>7.23%</td>'
  + '<td><strong>Rate Change</strong>+0.02%</td><td>15-Year 6.51%</td><td>+0.01%</td></tr></table>';
const FX = '<table><tr><th>2026-12-10 (星期四)</th></tr>'
  + '<tr><th>时间</th><th>区域</th><th>指标</th><th>前值</th><th>预测值</th><th>公布值</th></tr>'
  + '<tr><td>21:30</td><td>美国</td><td>11月季调后CPI月率(%)</td><td>0.4</td><td>0.2</td><td>-0.1</td></tr>'
  + '<tr><td>21:30</td><td>美国</td><td>10月CPI年率(%)</td><td>3.1</td><td>3.2</td><td>8.9</td></tr></table>';
const fxMoved = FX.replaceAll('21:30', '22:00');
const dateRow = day => '<tr><td colspan="2"><span style="font-weight: bold;">' + day + '</span></td></tr>';
const fredRow = (rid, time, label) => '<tr>' + (time ? '<td>' + time + '</td>' : '')
  + '<td><a href="/release?rid=' + rid + '">' + label + '</a></td></tr>';
const fredTable = rows => '<form id="release-calendar-form"></form><table>' + rows.join('') + '</table>';
const claims = fredTable([dateRow('Thursday December 10, 2026'), fredRow(180, '7:30 am', 'Claims')]);
const zillow = fredTable([dateRow('Thursday December 17, 2026'), fredRow(503, null, 'Zillow')]);

function mock({ fx = FX, censusHtml = census, failCpi = false } = {}) {
  return async function fetchImpl(raw) {
    const url = new URL(raw);
    const path = url.pathname;
    let body;
    if (path.endsWith('/cpi.htm') && !failCpi) body = CPI;
    if (path.includes('calendar-listview-2026')) body = censusHtml;
    if (path === '/pmms/pmms_archives') body = PMMS;
    if (path.includes('/releases/calendar') && url.searchParams.get('rid') === '180') body = claims;
    if (path.includes('/releases/calendar') && url.searchParams.get('rid') === '503') body = zillow;
    if (path.includes('/series/ICSA')) body = '<meta name="description" content="Graph and download data (ICSA) from 1967-01-07 to 2026-12-05">'
      + '<span title="Dec 10, 2026 7:34 AM CST"><span class="series-meta-updated-date">Dec 10, 2026</span></span>';
    if (path === '/graph/fredgraph.csv' && url.searchParams.get('id') === 'ICSA') {
      body = 'observation_date,ICSA\n2026-11-28,181000\n2026-12-05,193000';
    }
    if (url.hostname === 'rl.fx678.com') body = fx;
    if (path.endsWith('/CUSR0000SA0')) body = JSON.stringify({
      status: 'REQUEST_SUCCEEDED',
      Results: { series: [{ seriesID: 'CUSR0000SA0', data: [
        { year: '2026', period: 'M11', value: '337.196' },
        { year: '2026', period: 'M10', value: '337.476' },
        { year: '2026', period: 'M09', value: '336.298' }
      ] }] }
    });
    return new Response(body ?? '', { status: body == null ? 503 : 200 });
  };
}

const cutoff = value => Date.parse(value);
const range = { from: '2026-12-10', to: '2026-12-18', fredApiKey: '' };

test('official schedule defeats a mismatched FX time and protects every future current value', async () => {
  const { events, errors } = await collectMarketCalendar({
    ...range, now: cutoff('2026-12-10T13:25:00Z'), fetchImpl: mock({ fx: fxMoved })
  });
  const cpi = events.find(event => event.code === 'cpi' && event.period === '2026-11');
  assert.equal(cpi.scheduled_at, cutoff('2026-12-10T13:30:00Z'));
  assert.equal(cpi.status, 'scheduled');
  assert.equal(cpi.actual, null);
  assert.equal(cpi.forecast, null);
  assert.equal(cpi.schedule_source, 'BLS');
  assert.ok(errors.some(error => error.code === 'schedule_conflict' && error.event === 'cpi'));
  assert.equal(events.find(event => event.code === 'starts').scheduled_at, cutoff('2026-12-17T13:30:00Z'));
  assert.equal(events.find(event => event.code === 'pmms').actual, null);
  assert.ok(events.every(event => event.status === 'scheduled'));
});

test('official observations and FRED dated observation evidence are separate from forecasts', async () => {
  const { events } = await collectMarketCalendar({
    ...range, now: cutoff('2026-12-11T02:00:00Z'), fetchImpl: mock()
  });
  const cpi = events.find(event => event.code === 'cpi' && event.series === 'mom');
  assert.equal(cpi.actual, '-0.1');
  assert.equal(cpi.previous, '0.4');
  assert.equal(cpi.forecast, '0.2');
  assert.equal(cpi.source, 'BLS');
  assert.ok(events.every(event => event.code !== 'cpi' || event.period !== '2026-10'));
  assert.equal(cpi.status, 'published');
  assert.equal(events.find(event => event.code === 'pmms' && event.series === '30-year-rate').actual, '7.23');
  const latestClaims = events.find(event => event.code === 'claims');
  assert.deepEqual([latestClaims.period, latestClaims.actual, latestClaims.previous, latestClaims.unit],
    ['2026-12-05', '193', '181', '千人']);
  const zillow = events.find(event => event.code === 'zillow');
  assert.deepEqual([zillow.release_day, zillow.time_precision, zillow.actual], ['2026-12-17', 'day', null]);
});

test('FRED CT clock handles daylight saving and leaves date-only releases explicit', () => {
  const parsed = parseFredCalendar(fredTable([
    dateRow('Thursday July 9, 2026'), fredRow(190, '11:00 am', 'PMMS'), fredRow(503, null, 'Zillow')
  ]), 'https://fred.stlouisfed.org/releases/calendar');
  assert.equal(parsed[0].scheduled_at, cutoff('2026-07-09T16:00:00Z'));
  assert.equal(parsed[1].time_precision, 'day');
  assert.equal(parsed[1].release_day, '2026-07-09');
});

test('Beijing bounds retain a decision at 03:00 the next day but zero out predecision rates', async () => {
  const fed = '<h4><a>2026 FOMC Meetings</a></h4><div class="fomc-meeting--shaded row fomc-meeting">'
    + '<div class="fomc-meeting__month">December</div><div class="fomc-meeting__date">8-9*</div>'
    + '<a href="/newsevents/pressreleases/monetary20261209a.htm">Statement</a><div class="panel-footer">';
  const statement = '<p class="article__time">December 09, 2026</p><h3>FOMC statement</h3>'
    + '<p>The Committee decided to raise the target range for the federal funds rate by 1/4 percentage point to 4 to 4-1/4 percent.</p>';
  const fetchImpl = async raw => {
    const { pathname } = new URL(raw);
    if (pathname.endsWith('fomccalendars.htm')) return new Response(fed);
    if (pathname.endsWith('monetary20261209a.htm')) return new Response(statement);
    return new Response('', { status: 503 });
  };
  const options = { from: '2026-12-10', to: '2026-12-10', fredApiKey: '', fetchImpl };
  const before = await collectMarketCalendar({ ...options, now: cutoff('2026-12-09T18:59:59Z') });
  const after = await collectMarketCalendar({ ...options, now: cutoff('2026-12-09T19:00:00Z') });
  assert.deepEqual([before.events[0].status, before.events[0].actual], ['scheduled', null]);
  assert.deepEqual([after.events[0].status, after.events[0].actual], ['published', '4–4.25']);
  assert.deepEqual((await collectMarketCalendar({
    ...options, from: '2026-12-09', to: '2026-12-09', now: cutoff('2026-12-09T19:00:00Z')
  })).events, []);
});

test('expired cache is skipped and a fresh response cache only backs the failed provider', async () => {
  const cache = new Map();
  const options = { ...range, now: cutoff('2026-12-10T13:25:00Z'), cache };
  const normal = await collectMarketCalendar({ ...options, fetchImpl: mock() });
  const outage = await collectMarketCalendar({ ...options, fetchImpl: mock({ failCpi: true }) });
  assert.equal(normal.events.find(event => event.code === 'cpi').scheduled_at,
    outage.events.find(event => event.code === 'cpi').scheduled_at);
  assert.ok(outage.errors.some(error => error.code === 'cached_after_http_503'));
  for (const entry of cache.values()) entry.saved_at -= 25 * 3_600_000;
  const expired = await collectMarketCalendar({ ...options, fetchImpl: mock({ failCpi: true }) });
  assert.ok(expired.events.every(event => event.schedule_source !== 'BLS'));
});

test('an invalid range throws and an outage has honest bilingual outlook', async () => {
  await assert.rejects(collectMarketCalendar({ from: '2026-02-30', to: '2026-03-01' }), /inclusive Beijing/);
  const { events, errors } = await collectMarketCalendar({
    ...range, now: cutoff('2026-12-10T13:25:00Z'), fredApiKey: 'fixture-private-key',
    fetchImpl: async () => new Response('', { status: 503 })
  });
  assert.deepEqual(events, []);
  assert.equal(JSON.stringify(errors).includes('fixture-private-key'), false);
  const outlook = marketOutlook(events);
  assert.match(outlook.text, /未核实/);
  assert.match(outlook.text_en, /no verified release times/);
  assert.doesNotMatch(outlook.text, /\d+\s*月\s*\d+\s*日/);
});

test('outlook groups records of one report in each language and stays within both budgets', async () => {
  const codes = ['fed', 'fomc-minutes', 'cpi', 'core-cpi', 'pce', 'core-pce', 'ppi', 'payrolls', 'unemployment',
    'jolts', 'claims', 'gdp', 'retail', 'sentiment', 'starts', 'permits', 'completions', 'new-sales', 'existing-sales',
    'pending-sales', 'case-shiller', 'fhfa', 'nahb', 'mba', 'pmms', 'zillow', 'apartmentlist'];
  const events = codes.map((code, i) => ({ code, scheduled_at: cutoff('2026-12-16T19:00:00Z') + i * 43_200_000 }));
  const outlook = marketOutlook(events, { now: cutoff('2026-12-16T12:00:00Z') });
  assert.match(outlook.text, /12 月 17 日/);
  assert.match(outlook.text_en, /Dec 17/);
  assert.match(outlook.text_en, /Dec 16 \(FOMC Rate Decision/);
  assert.ok([...outlook.text.replace(/\s/g, '')].length <= 240);
  assert.ok(outlook.text_en.trim().split(/\s+/).length <= 150);
});

test('Eastern dates split and regroup the same releases without changing the Chinese schedule', () => {
  const outlook = marketOutlook([
    { code: 'fed', scheduled_at: cutoff('2026-12-31T19:00:00Z') },
    { code: 'cpi', scheduled_at: cutoff('2027-01-01T13:30:00Z') },
    { code: 'gdp', scheduled_at: cutoff('2027-01-01T18:00:00Z') },
    { code: 'claims', scheduled_at: cutoff('2027-01-01T19:00:00Z'), time_precision: 'day' },
  ], { now: cutoff('2026-12-30T12:00:00Z') });
  assert.match(outlook.text, /1 月 1 日（美联储利率决议、CPI）、1 月 2 日（实际 GDP）/);
  assert.match(outlook.text_en, /Dec 31 \(FOMC Rate Decision\).*Jan 1 \(CPI, Real GDP\).*Eastern/);
  assert.doesNotMatch(outlook.text_en, /Beijing|Jan 2|Claims/);
});

test('Census preliminary construction and revised permits stay distinct from a composite FRED date', async () => {
  const soc = '<h1>Survey of Construction Release Schedule</h1><table><tr><td>November 2026</td>'
    + '<td>December 17, 2026</td><td>December 23, 2026</td></tr></table>';
  const construction = '<h2>MONTHLY NEW RESIDENTIAL CONSTRUCTION, NOVEMBER 2026</h2>'
    + '<time itemprop="datePublished">December 17, 2026</time>'
    + '<p>Privately-owned housing starts in November were at a seasonally adjusted annual rate of 1,309,000.</p>'
    + '<p>Privately-owned housing units authorized by building permits in November were at a seasonally adjusted annual rate of 1,295,000.</p>'
    + '<p>Privately-owned housing completions in November were at a seasonally adjusted annual rate of 1,272,000.</p>';
  const fetchImpl = async raw => {
    const url = new URL(raw);
    if (url.pathname.endsWith('/soc/schedule.html')) return new Response(soc);
    if (url.pathname.endsWith('/nrc/current/index.html')) return new Response(construction);
    if (url.searchParams.get('rid') === '27') return new Response(fredTable([
      dateRow('Thursday December 17, 2026'), fredRow(27, '7:30 am', 'Construction'),
      dateRow('Wednesday December 23, 2026'), fredRow(27, '9:00 am', 'Construction')
    ]));
    return new Response('', { status: 503 });
  };
  const { events } = await collectMarketCalendar({
    from: '2026-12-17', to: '2026-12-23', now: cutoff('2026-12-18T02:00:00Z'), fetchImpl, fredApiKey: ''
  });
  assert.deepEqual(events.filter(event => ['starts', 'permits', 'completions'].includes(event.code))
    .map(event => [event.code, event.stage, new Date(event.scheduled_at).toISOString(), event.actual]), [
    ['completions', 'preliminary', '2026-12-17T13:30:00.000Z', '1272'],
    ['permits', 'preliminary', '2026-12-17T13:30:00.000Z', '1295'],
    ['starts', 'preliminary', '2026-12-17T13:30:00.000Z', '1309'],
    ['permits', 'revised', '2026-12-23T13:00:00.000Z', null]
  ]);
});

test('BEA monthly table and separately labelled year-over-year text use the same PCE period', async () => {
  const bea = '<table><tr><th>Year 2026</th></tr><tr><td>November 25<small>8:30 AM</small></td><td>News</td>'
    + '<td>Personal Income and Outlays, October 2026</td><td><a href="/news/2026/personal-income-october">View</a></td></tr></table>';
  const release = '<title>Personal Income and Outlays, October 2026 | U.S. Bureau of Economic Analysis</title>'
    + '<p>From the same month one year ago, the PCE price index for October increased 3.8 percent.'
    + ' Excluding food and energy, the PCE price index increased 3.3 percent from one year ago.</p>'
    + '<table><tr><td>PCE price index</td><td>0.5</td><td>0.3</td></tr>'
    + '<tr><td>PCE price index excluding food and energy</td><td>0.3</td><td>0.3</td></tr></table>';
  const fetchImpl = async raw => {
    const url = new URL(raw);
    if (url.pathname.endsWith('/schedule/full')) return new Response(bea);
    if (url.pathname.endsWith('/personal-income-october')) return new Response(release);
    return new Response('', { status: 503 });
  };
  const { events } = await collectMarketCalendar({
    from: '2026-11-25', to: '2026-11-26', now: cutoff('2026-11-26T02:00:00Z'), fetchImpl, fredApiKey: ''
  });
  assert.deepEqual(events.map(event => [event.code, event.period, event.series, event.actual, event.previous]), [
    ['core-pce', '2026-10', 'mom', '0.3', '0.3'],
    ['core-pce', '2026-10', 'yoy', '3.3', null],
    ['pce', '2026-10', 'mom', '0.3', '0.5'],
    ['pce', '2026-10', 'yoy', '3.8', null]
  ]);
});

const oldClock = cutoff('2026-12-24T02:00:00Z');
const oldClaims = {
  code: 'claims', period: '2026-12-05', series: 'initial', adjustment: 'sa', stage: null,
  scheduled_at: cutoff('2026-12-10T13:30:00Z'), status: 'pending', actual: null,
  source: 'FRED', source_url: 'https://fred.stlouisfed.org/releases/calendar?rid=180', unit: '千人'
};

test('a 13-day pending release with no remaining schedule uses only its release-day FRED vintage', async () => {
  const vintageRequests = [];
  const fetchImpl = async raw => {
    const url = new URL(raw);
    if (url.searchParams.get('rid') === '180') return new Response(fredTable([
      dateRow('Thursday December 3, 2026'), fredRow(180, '7:30 am', 'Earlier unrequested claims release')
    ]));
    if (url.pathname.endsWith('/series/observations')) {
      vintageRequests.push(url);
      return Response.json({
        realtime_start: '2026-12-09', realtime_end: '2026-12-10',
        observations: [
          { date: '2026-11-28', realtime_start: '2026-12-09', realtime_end: '2026-12-10', value: '181000' },
          { date: '2026-12-05', realtime_start: '2026-12-10', realtime_end: '2026-12-10', value: '193000' }
        ]
      });
    }
    return new Response('', { status: 503 });
  };
  const { events } = await collectMarketCalendar({
    from: '2026-12-03', to: '2026-12-10', now: oldClock, recheck: [oldClaims], fetchImpl, fredApiKey: 'fixture-key'
  });
  assert.equal(vintageRequests.length, 1);
  assert.deepEqual(['series_id', 'realtime_start', 'realtime_end', 'observation_end']
    .map(field => vintageRequests[0].searchParams.get(field)), ['ICSA', '2026-12-09', '2026-12-10', '2026-12-05']);
  assert.deepEqual(events.map(event => [event.status, event.period, event.actual, event.previous]), [
    ['pending', null, null, null],
    ['published', '2026-12-05', '193', '181']
  ]);
});

test('an old pending release stays pending without a matching vintage and never uses a current series', async () => {
  let rollingReads = 0;
  const fetchImpl = async raw => {
    const url = new URL(raw);
    if (url.hostname === 'api.bls.gov' || url.pathname.includes('fredgraph.csv') || url.pathname === '/series/ICSA') rollingReads++;
    if (url.pathname.endsWith('/series/observations')) return Response.json({
      realtime_start: '2026-12-09', realtime_end: '2026-12-10',
      observations: [
        { date: '2026-12-05', realtime_start: '2026-12-09', realtime_end: '2026-12-10', value: '999000' }
      ]
    });
    return new Response('', { status: 503 });
  };
  const options = {
    from: '2026-12-04', to: '2026-12-10', now: oldClock, fetchImpl,
    recheck: [oldClaims, {
      ...oldClaims, code: 'payrolls', period: '2026-11', series: 'change',
      scheduled_at: cutoff('2026-12-04T13:30:00Z'), source: 'BLS', source_url: 'https://www.bls.gov/schedule/news_release/empsit.htm'
    }]
  };
  for (const fredApiKey of ['fixture-key', '']) {
    const { events } = await collectMarketCalendar({ ...options, fredApiKey });
    assert.deepEqual(events.map(event => [event.status, event.actual]), [['pending', null], ['pending', null]]);
  }
  assert.equal(rollingReads, 0);
});

test('a dated Census publication can resolve a matched old row without expanding its series or fetching a prior URL', async () => {
  const calls = [];
  const construction = '<h2>MONTHLY NEW RESIDENTIAL CONSTRUCTION, NOVEMBER 2026</h2>'
    + '<time itemprop="datePublished">December 17, 2026</time>'
    + '<p>Privately-owned housing starts in November were at a seasonally adjusted annual rate of 1,309,000.</p>'
    + '<p>Privately-owned housing units authorized by building permits in November were at a seasonally adjusted annual rate of 1,295,000.</p>'
    + '<p>Privately-owned housing completions in November were at a seasonally adjusted annual rate of 1,272,000.</p>';
  const fetchImpl = async raw => {
    const url = new URL(raw);
    calls.push(url);
    return url.pathname.endsWith('/nrc/current/index.html') ? new Response(construction)
      : new Response('', { status: 503 });
  };
  const seed = {
    ...oldClaims, code: 'permits', period: '2026-11', series: 'annualized-level', stage: 'preliminary', unit: '千户',
    scheduled_at: cutoff('2026-12-17T13:30:00Z'), source: 'U.S. Census Bureau',
    source_url: 'https://invalid.example/pending-calendar', article: 'https://invalid.example/arbitrary-article'
  };
  const options = { from: '2026-12-17', to: '2026-12-17', now: cutoff('2026-12-31T02:00:00Z'), fetchImpl, fredApiKey: '' };
  const { events } = await collectMarketCalendar({ ...options, recheck: [seed] });
  assert.deepEqual(events.map(event => [event.code, event.series, event.status, event.actual, event.source]), [
    ['permits', 'annualized-level', 'published', '1295', 'U.S. Census Bureau']
  ]);
  assert.ok(calls.every(url => url.hostname !== 'invalid.example'));
  const wrongPeriod = await collectMarketCalendar({ ...options, recheck: [{ ...seed, period: '2026-10' }] });
  assert.deepEqual(wrongPeriod.events.map(event => [event.period, event.status, event.actual]), [['2026-10', 'pending', null]]);
});

test('confirmed FRED NSA vintage completes an unknown CPI adjustment under its original ID', async () => {
  const original = {
    ...oldClaims, id: 'cpi:2026-11:yoy', code: 'cpi', period: '2026-11', series: 'yoy',
    adjustment: null, unit: '%', source: 'FX678', source_url: 'https://rl.fx678.com/Index_week.html'
  };
  const fxExplicit = FX.replace('11月季调后CPI月率(%)', '11月未季调CPI年率(%)');
  const vintage = {
    realtime_start: '2026-12-09', realtime_end: '2026-12-10',
    observations: [
      { date: '2025-11-01', realtime_start: '2026-12-09', realtime_end: '2026-12-10', value: '100' },
      { date: '2026-11-01', realtime_start: '2026-12-10', realtime_end: '2026-12-10', value: '104' }
    ]
  };
  const options = { from: '2026-12-10', to: '2026-12-10', now: oldClock, fredApiKey: 'fixture-key' };
  function provider(includeFx) {
    return async raw => {
      const url = new URL(raw);
      if (includeFx && url.hostname === 'rl.fx678.com') return new Response(fxExplicit);
      if (url.pathname.endsWith('/series/observations')) {
        assert.equal(url.searchParams.get('series_id'), 'CPIAUCNS');
        return Response.json(vintage);
      }
      return new Response('', { status: 503 });
    };
  }
  const completed = await collectMarketCalendar({ ...options, recheck: [original], fetchImpl: provider(true) });
  assert.deepEqual(completed.events.filter(row => row.code === 'cpi' && row.period === '2026-11')
    .map(row => [row.id, row.adjustment, row.status, row.actual]), [['cpi:2026-11:yoy', 'nsa', 'published', '4.0']]);

  const conflict = await collectMarketCalendar({
    ...options, recheck: [{ ...original, id: 'cpi:2026-11:yoy:sa', adjustment: 'sa' }], fetchImpl: provider(false)
  });
  assert.deepEqual(conflict.events.map(row => [row.id, row.adjustment, row.status, row.actual]),
    [['cpi:2026-11:yoy:sa', 'sa', 'pending', null]]);
});
