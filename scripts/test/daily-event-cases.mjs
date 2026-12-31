import { sample } from './helpers.mjs';

export const now = new Date('2026-12-18T01:00:00Z');
export const upper = Date.parse('2026-12-17T21:00:00Z');
export const lower = upper - 86_400_000;
export const window = { lower, upper, date: '2026-12-18' };
const scheduledAt = Date.parse('2026-12-17T13:30:00Z');

export function article(id, source, title, description, options = {}) {
  return {
    ...sample(id, scheduledAt + 3600000), source_id: source, source_name: source,
    source_family: source, title, description, ...options
  };
}

// Small synthetic evidence sentences modeled on the frozen December 18 issue.
export const starts = article('census-starts-story', 'realtor-com', 'November 2026 New Residential Construction: Housing Starts Fall',
  'In November 2026, the U.S. Census Bureau reported that U.S. housing starts fell 7.1% to an annual rate of 1,191,000 units. Single-family starts fell to 786,000 units. October starts were revised from 1,309,000 units to 1,282,000 units.');
export const completions = article('census-completions-story', 'zillow-research', 'November 2026: Single-family housing completions fell to a decade low',
  'The U.S. Census Bureau reported that U.S. housing completions fell in November 2026. Single-family completions fell 17.7% to 741,000 units, the lowest level since September 2016.');
export const permits = article('census-permits-story', 'nahb-eyeonhousing', 'November 2026 building permits fell',
  'The U.S. Census Bureau reported that U.S. building permits fell 8.2% in November 2026 to an annual rate of 1,191,000 units. Single-family permits fell to 743,000 units.');
export const nar = article('nar-official-story', 'nar-research', 'NAR: Pending Home Sales Decreased in November 2026',
  'The National Association of Realtors reported that U.S. pending home sales fell 0.6% month over month in November 2026. Pending home sales fell 18.8% year over year.',
  { link: 'https://nar.realtor/newsroom/pending-home-sales-november-2026' });
export const narMedia = article('nar-housingwire-story', 'housingwire', 'NAR Pending Home Sales Index falls to a record low in November 2026',
  'The National Association of Realtors reported that the U.S. Pending Home Sales Index fell to 62.7 in November 2026. Pending home sales fell 0.6% month over month and 18.8% year over year. A separate HousingWire estimate tracks weekly contract signings.');
export const nahb = article('nahb-confidence-story', 'realtor-news', 'NAHB Homebuilder Confidence fell in December 2026',
  'The National Association of Home Builders reported that the U.S. NAHB/Wells Fargo Housing Market Index fell to 24 in December 2026. This survey measures confidence among homebuilders.');
export const nahbOfficial = article('nahb-official-story', 'nahb-eyeonhousing', 'Housing Market in Deep Freeze as 2027 Approaches',
  'Builder sentiment weakened in the U.S. housing market. The National Association of Home Builders reports that the NAHB/Wells Fargo Housing Market Index fell to 24 in December 2026. The reading was tied for the lowest since December 2011. The association expects construction to weaken in 2027.',
  { published_at: Date.parse('2026-12-16T15:01:00Z'), link: 'https://eyeonhousing.org/2026/12/housing-market-in-deep-freeze-as-2027-approaches/' });
export const rate = article('mnd-rate-story', 'mnd-rates', 'U.S. Mortgage Rates Bounce Moderately Higher',
  'Mortgage News Daily reported that U.S. 30-year fixed mortgage rates rose to 7.33% on Thursday. U.S. lenders raised rates as bond prices slipped. 12/17/2026 30 Yr. Fixed Rate 7.33%',
  { published_at: upper - 30 * 60_000, rate_benchmark: true, source_family: 'mortgage-news-daily' });


export const financing = article('meridian-first', 'real-estate-trade', 'Orion Capital buys Meridian Commerce Park in Phoenix for $24 million',
  'Orion Capital bought Meridian Commerce Park in Phoenix for $24 million. The property includes 410,000 square feet of distribution space.');
export const sameTransaction = article('meridian-second', 'regional-business', 'Orion Capital closes $24 million Meridian Commerce Park purchase in Phoenix',
  'Orion Capital bought Meridian Commerce Park in Phoenix for $24 million. The property currently has 18 tenants, including several logistics companies.');

export function observation(code, series, period, actual, extra = {}) {
  const issuer = {
    starts: 'U.S. Census Bureau', permits: 'U.S. Census Bureau', completions: 'U.S. Census Bureau',
    'pending-sales': 'FX678', claims: 'FRED', pmms: 'Freddie Mac', nahb: 'FX678'
  }[code] || 'Federal Reserve';
  const stage = ['starts', 'permits', 'completions'].includes(code) ? 'preliminary' : null;
  return {
    id: [code, period, stage, series].filter(Boolean).join(':'), code, series, period, stage,
    name_zh: { starts: '住宅开工', permits: '营建许可', completions: '住宅竣工', 'pending-sales': '成屋签约', claims: '初请失业金', pmms: '房地美 30 年期固定房贷利率', nahb: 'NAHB 住房市场指数' }[code] || code,
    name_en: { starts: 'Housing starts', permits: 'Building permits', completions: 'Housing completions', 'pending-sales': 'Pending home sales', claims: 'Unemployment insurance claims', pmms: '30-year fixed mortgage', nahb: 'NAHB Housing Market Index' }[code] || code,
    source: issuer, source_url: issuer === 'U.S. Census Bureau' ? 'https://www.census.gov/construction/nrc/' : 'https://example.test/calendar/' + code, scheduled_at: scheduledAt,
    actual, unit: series === 'annualized-level' ? '千户' : '%', status: 'published', ...extra
  };
}

export const constructionRows = [
  observation('starts', 'annualized-level', '2026-11', '1191'),
  observation('starts', 'mom', '2026-11', '-7.1', { source: 'FX678', source_url: 'https://example.test/calendar/starts' }),
  observation('permits', 'annualized-level', '2026-11', '1191'),
  observation('permits', 'mom', '2026-11', '-8.2', { source: 'FX678', source_url: 'https://example.test/calendar/permits' }),
  observation('completions', 'annualized-level', '2026-11', '1109')
];
export const pendingRows = [
  observation('pending-sales', 'mom', '2026-11', '-0.6'),
  observation('pending-sales', 'index', '2026-11', '62.7', { unit: '点' })
];
export const conflictingPending = observation('pending-sales', 'yoy', '2026-11', '-16.4');
export const claims = observation('claims', 'initial', '2026-12-12', '181', { unit: '千人' });
export const pmms = observation('pmms', '30-year-rate', '2026-12-17', '7.15');
export const nahbRow = observation('nahb', 'index', '2026-12', '24', { unit: '点' });

// An official minutes release is a distinct event from the policy decision.
export const fomcMinutesPress = article('fed-minutes-notice', 'fed-press', 'Minutes of the Federal Open Market Committee, November 24-25, 2026',
  'The Federal Reserve released the minutes of the Federal Open Market Committee meeting that was held on November 24–25, 2026. The descriptions of economic and financial conditions contained in these minutes are based solely on the information that was available to the Committee at the time of the meeting.',
  { link: 'https://www.federalreserve.gov/newsevents/pressreleases/monetary20261217a.htm', published_at: Date.parse('2026-12-17T19:00:00Z') });
export const fomcMinutesDocument = { ...fomcMinutesPress, id: 'fed-minutes-doc',
  link: 'https://www.federalreserve.gov/monetarypolicy/fomcminutes20261125.htm' };
export const fomcMinutesRow = observation('fomc-minutes', 'release', '2026-11-25', null, {
  source: 'Federal Reserve', source_url: fomcMinutesDocument.link,
  schedule_source: 'Federal Reserve', schedule_source_url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
  scheduled_at: fomcMinutesPress.published_at, unit: null
});

// Monthly PCE's abbreviated headline and separate quarterly GDP-derived price
// index can appear on the same date. They are distinct releases.
export const pceNews = article('pce-news', 'nahb-eyeonhousing', 'Core PCE Inflation Accelerates to Three-Year High',
  'The headline Personal Consumption Expenditures (PCE) Price Index increased 3.8% in November from a year ago, down from 3.9% in October, according to the Bureau of Economic Analysis. The “core” PCE price index, which excludes food and energy, rose 3.4% over the past twelve months. Consumer spending rose 0.4% in November.',
  { link: 'https://eyeonhousing.org/2026/12/core-pce-inflation/' });
const beaLink = 'https://www.bea.gov/news/2026/personal-income-and-outlays-november-2026';
export const pceRows = [
  observation('pce', 'mom', '2026-11', '0.1', { source: 'BEA', source_url: beaLink, adjustment: 'sa' }),
  observation('pce', 'yoy', '2026-11', '3.8', { source: 'BEA', source_url: beaLink }),
  observation('core-pce', 'mom', '2026-11', '0.2', { source: 'BEA', source_url: beaLink, adjustment: 'sa' }),
  observation('core-pce', 'yoy', '2026-11', '3.4', { source: 'BEA', source_url: beaLink })
];
export const quarterlyPce = observation('pce', 'annualized-qoq', '2026-Q3', '2.2', {
  source: 'BEA', source_url: 'https://www.bea.gov/news/2026/gross-domestic-product-third-quarter-2026', stage: 'final'
});
