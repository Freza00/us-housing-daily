import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchFxCalendar } from '../lib/fx-calendar.mjs';

const origin = 'https://rl.fx678.com';
const currentWeek = `${origin}/Index_week.html`;
const now = Date.parse('2026-12-16T09:00:00+08:00');
const columns = '<tr><th>时间</th><th>区域</th><th>指标</th><th>前值</th><th>预测值</th><th>公布值</th><th>重要性</th></tr>';
const dated = (date, rows = '', headings = columns) => `<tr><td colspan="7">${date} &nbsp; (周三)</td></tr>${headings}${rows}`;
const display = (cells, tag = 'td') => `<tr>${cells.map(cell => `<${tag}>${cell}</${tag}>`).join('')}</tr>`;
const indicator = (time, title, previous, forecast, actual) => display([time, '', title, previous, forecast, actual, '高']);
const response = html => new Response(`<table>${html}</table>`);
const only = (map, calls = []) => async url => {
  calls.push(url);
  return map.get(url) ?? new Response('unavailable', {status: 404});
};

function indexBy(events, series) {
  const event = events.find(event => event.series === series);
  assert.ok(event, series);
  return event;
}

test('reads Beijing rows, units, revisions, negative and zero values; preserves distinct CPI measures', async () => {
  const rows = `
    <tr>
      <td rowspan="3">21:30</td><td rowspan="3"><img alt="美国"></td>
      <td><a href="/id/123.html">美国 11月 未季调CPI年率 (%)</a></td>
      <td><span>-0.1 修正前</span><br><strong>0</strong></td><td>0.2</td><td><strong>0</strong></td><td>高</td>
    </tr>
    ${display(['-- 美国 11月 季调后CPI月率 (%)', '0.3', '&minus;0.1', '−0.2', '高'])}
    ${display(['-- 美国 11月 核心CPI年率未季调 (%)', '2.6', '2.8', '未公布', '高'])}
    ${indicator('22:00', '加拿大 11月 CPI年率 (%)', '0', '0', '99')}
    ${indicator('23:00', '美国 11月 季调后新屋销售年化总数 (万户)', '65.7', '66', '66.2')}
    ${indicator('23:10', '美国 11月 新屋开工年化月率 (%)', '3', '0', '—')}
  `;
  const {events, errors} = await fetchFxCalendar({
    from: '2026-12-16', to: '2026-12-16', now, fetchImpl: only(new Map([[currentWeek, response(dated('2026-12-16', rows))]]))
  });
  assert.deepEqual(errors, []);
  assert.equal(events.length, 5);
  assert.equal(new Set(events.map(event => event.id)).size, 5);
  const headline = indexBy(events.filter(event => event.code === 'cpi'), 'yoy');
  assert.equal(headline.scheduled_at, Date.parse('2026-12-16T13:30:00Z'));
  assert.equal(headline.period, '2026-11');
  assert.equal(headline.adjustment, 'nsa');
  assert.equal(headline.previous, '0');
  assert.equal(headline.previous_unrevised, '-0.1');
  assert.equal(headline.forecast, '0.2');
  assert.equal(headline.actual, '0');
  assert.equal(headline.unit, '%');
  assert.equal(headline.detail_url, `${origin}/id/123.html`);
  assert.equal(headline.source_url, currentWeek);
  assert.equal(indexBy(events, 'mom').actual, '-0.2');
  assert.equal(indexBy(events, 'mom').forecast, '-0.1');
  assert.equal(events.find(event => event.code === 'core-cpi').actual, null);
  assert.equal(events.find(event => event.code === 'new-sales').unit, '万户');
  assert.equal(events.find(event => event.code === 'starts').actual, null);
  assert.equal(events.find(event => event.code === 'starts').forecast, '0');
});

test('separates GDP estimate, claims dates, FOMC limits, distinct housing indexes and PMMS from MBA', async () => {
  const thisWeek =  [
    indicator('03:00', '美国 1月 联邦基金利率目标上限 (%)', '4.25', '4.25', '4'),
    indicator('03:00', '美国 1月 联邦基金利率目标下限 (%)', '4', '4', '3.75'),
    indicator('03:00', '美国 第四季度 联邦基金利率FFR预期-当前年度 (%)', '4', '4', '4.1'),
    indicator('20:00', '美国 截至12月28日当周 MBA30年期固定抵押贷款利率 (%)', '6.5', '', '6.4'),
    indicator('20:30', '美国 截至12月27日当周 初请失业金人数 (万)', '19.5', '19.0', '20.0'),
    indicator('20:30', '美国 截至12月20日当周 续请失业金人数 (万)', '165.3', '166.0', '164.1'),
    indicator('21:30', '美国 第四季度 实际GDP年化季率初值 (%)', '3.1', '3.3', '2.5'),
    indicator('21:30', '美国 第四季度 GDP隐性平减指数季率-季调后初值 (%)', '0.7', '', '0.6'),
    indicator('22:00', '美国 11月 S&P/CS20座大城市未季调房价指数年率 (%)', '2.0', '', '2.3'),
    indicator('22:00', '美国 11月 S&P/CS10座大城市未季调房价指数年率 (%)', '2.9', '', '2.7'),
    indicator('22:00', '美国 11月 FHFA房价指数月率 (%)', '0.2', '', '0.3'),
    indicator('23:00', '美国 Freddie Mac 30年期固定房贷利率 (%)', '6.2', '', '6.15')
  ].join('');
  const bigEvents = dated('2027-01-01', display(['03:00', '美国', '---', '<img>', '美联储FOMC公布利率决议和经济预期摘要。'])
    + display(['04:00', '美国', '---', '<img>', '美联储FOMC公布货币政策会议纪要。'])
    + display(['05:00', '美国', '---', '<img>', '美联储主席召开新闻发布会。']),
  display(['时间', '国家地区', '地点', '重要性', '事件'], 'th'));
  const {events, errors} = await fetchFxCalendar({from: '2027-01-01', to: '2027-01-01', now, fetchImpl: only(new Map([
    [`${origin}/index_week/20261228.html`, response(dated('2027-01-01', thisWeek) + bigEvents)]
  ]))});
  assert.deepEqual(errors, []);
  assert.equal(events.length, 11);
  assert.equal(indexBy(events, 'upper-bound').scheduled_at, Date.parse('2026-12-31T19:00:00Z'));
  assert.equal(indexBy(events, 'lower-bound').actual, '3.75');
  assert.equal(indexBy(events, 'initial').period, '2026-12-27');
  assert.equal(indexBy(events, 'continuing').period, '2026-12-20');
  assert.equal(indexBy(events, 'annualized-qoq').period, '2026-Q4');
  assert.equal(indexBy(events, 'annualized-qoq').stage, 'preliminary');
  assert.equal(indexBy(events, '10-city-yoy').actual, '2.7');
  assert.equal(indexBy(events, '20-city-yoy').actual, '2.3');
  assert.equal(indexBy(events, 'release').code, 'fomc-minutes');
  assert.equal(indexBy(events, 'release').actual, null);
  assert.equal(events.find(event => event.code === 'pmms').actual, '6.15');
  assert.equal(events.find(event => event.code === 'mba').actual, '6.4');
});

test('uses a matching public detail row only, rejecting another period, a later time and a foreign URL', async () => {
  const detail = `${origin}/id/123.html`;
  const calls = [];
  const days = dated('2026-12-15', indicator('21:30', '<a href="/id/123.html">美国 11月 PPI年率 (%)</a>', '3', '3.1', '')
    + indicator('21:30', '<a href="/id/456.html">美国 11月 PPI月率 (%)</a>', '0.1', '0.3', '')
    + indicator('21:30', '<a href="https://other.example/id/123.html">美国 11月 核心PPI月率 (%)</a>', '0.1', '0.1', ''));
  const historyHeader = display(['公布时间', '指标周期', '现值', '前值', '预测值'], 'th');
  const wrong = display(['2026-12-15, 21:30', '10月', '5', '4', '4'])
    + display(['2026-12-15, 21:45', '11月', '9', '4', '4']);
  const {events, errors} = await fetchFxCalendar({from: '2026-12-15', to: '2026-12-15', now, fetchImpl: only(new Map([
    [currentWeek, response(days)],
    [detail, response(historyHeader + wrong + display(['2026-12-15, 21:30', '11月', '0', '3.2', '3.0']))],
    [`${origin}/id/456.html`, response(historyHeader + wrong)]
  ]), calls)});
  assert.deepEqual(errors, []);
  assert.deepEqual(calls, [currentWeek, detail, `${origin}/id/456.html`]);
  assert.equal(indexBy(events, 'yoy').source_url, detail);
  assert.equal(indexBy(events, 'yoy').actual, '0');
  assert.equal(indexBy(events, 'yoy').previous, '3.2');
  assert.equal(indexBy(events, 'yoy').forecast, '3.1');
  assert.equal(indexBy(events, 'mom').actual, null);
  assert.equal(indexBy(events, 'core-mom').actual, null);
});

test('keeps headline and explicitly scoped inflation rows while dropping industry and housing components', async () => {
  const rows = [
    indicator('21:30', '美国 11月 PPI年率 (%)', '6.5', '5.9', '5.7'),
    indicator('21:30', '美国 11月 核心PPI月率 (%)', '0.2', '', '0.4'),
    indicator('21:30', '美国 11月 扣除食品能源和贸易的最终需求PPI年率 (%)', '4.9', '', '4.9'),
    indicator('21:30', '美国 11月 机械制造PPI', '201.2', '', '201.3'),
    indicator('21:30', '美国 11月 PPI月率-服务 (%)', '0.2', '', '0.4'),
    indicator('21:30', '美国 11月 住房CPI月率 (%)', '0.4', '', '0.5'),
    indicator('21:30', '美国 11月 PCE物价指数月率 (%)', '0.2', '', '0.3'),
    indicator('21:30', '美国 第三季度 核心PCE物价指数年化季率终值 (%)', '2.5', '', '2.6'),
    indicator('21:30', '美国 11月 耐用商品PCE物价指数月率 (%)', '0.2', '', '0.3'),
    indicator('21:30', '美国 11月 住宅单户新屋开工 (万户)', '81.1', '', '80.5'),
    indicator('21:30', '美国 11月 新屋销售库存 (万户)', '45.1', '', '46.2'),
    indicator('21:30', '美国 11月 加油站零售销售月率 (%)', '0.5', '', '1.1'),
    indicator('21:30', '美国 11月 关联GDP的零售额控制组月率-季调后 (%)', '0.1', '', '0.2'),
    indicator('21:30', '美国 11月 JOLTS职位空缺 (万)', '740', '', '749')
  ].join('');
  const {events} = await fetchFxCalendar({from: '2026-12-16', to: '2026-12-16', now,
    fetchImpl: only(new Map([[currentWeek, response(dated('2026-12-16', rows))]]))});
  assert.deepEqual(events.map(event => `${event.code}/${event.series}`).sort(),
    ['core-pce/annualized-qoq', 'jolts/level', 'pce/mom', 'ppi/core-mom', 'ppi/ex-food-energy-trade-yoy', 'ppi/yoy', 'retail/control-group-mom']);
});

test('reports blocked and mismatched weeks, and limits simultaneous requests', async () => {
  const calls = [];
  let active = 0;
  let highest = 0;
  const fetchImpl = async (url, {signal}) => {
    calls.push(url);
    assert.ok(signal instanceof AbortSignal);
    highest = Math.max(highest, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active -= 1;
    if (url.endsWith('20261207.html')) return response(dated('2026-12-06'));
    if (url === currentWeek) return response(dated('2026-12-14', indicator('20:30', '美国 11月 季调后CPI月率 (%)', '0', '0.2', '0.1')));
    return new Response('blocked', {status: 429});
  };
  const {events, errors} = await fetchFxCalendar({from: '2026-12-09', to: '2027-01-15', now, fetchImpl});
  assert.equal(highest, 3);
  assert.ok(calls.length < 6);
  assert.equal(events.length, 1);
  assert.ok(errors.some(error => error.code === 'http_429'));
  assert.ok(errors.some(error => error.code === 'rate_limit_stop'));
  assert.ok(errors.some(error => error.code === 'date_not_covered'));
  await assert.rejects(fetchFxCalendar({from: '2026-02-30', to: '2026-03-01', fetchImpl}), RangeError);
  await assert.rejects(fetchFxCalendar({from: '2026-03-02', to: '2026-03-01', fetchImpl}), RangeError);
});

test('falls back to the date-specific weekly page when the current-week homepage is stale', async () => {
  const dateWeek = `${origin}/index_week/20261214.html`;
  const calls = [];
  const {events, errors} = await fetchFxCalendar({from: '2026-12-16', to: '2026-12-16', now, fetchImpl: only(new Map([
    [currentWeek, response(dated('2026-12-09'))],
    [dateWeek, response(dated('2026-12-16', indicator('21:30', '美国 11月 零售销售月率 (%)', '0.2', '0', '0.3')))]
  ]), calls)});
  assert.deepEqual(calls, [currentWeek, dateWeek]);
  assert.deepEqual(errors, []);
  assert.equal(indexBy(events, 'mom').actual, '0.3');
  assert.equal(indexBy(events, 'mom').source_url, dateWeek);
});
