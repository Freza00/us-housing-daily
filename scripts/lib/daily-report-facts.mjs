import { contradictsUsScope, editorFactEvidenceReferences, US_SCOPE_RE } from './editor-evidence.mjs';
import { LlmError } from './llm-client.mjs';

export const DAILY_FACT_POLICY = 'report-facts-v1';
export const ARCHIVED_RATE_SUMMARY_LEAD = Object.freeze({
  text: '本期房贷利率沿用此前发布的基准。',
  text_en: 'This edition uses a previously published mortgage-rate benchmark.'
});

const months = 'January February March April May June July August September October November December'.split(' ');
const monthPattern = months.map(month => month === 'May' ? month : month.slice(0, 3) + '(?:' + month.slice(3) + ')?').join('|');
const monthInText = new RegExp('\\b(' + monthPattern + ')\\b\\.?(?!\\s+\\d{1,2}(?!\\d)(?:st|nd|rd|th)?(?:,|\\b))', 'gi');
const dateZone = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: 'numeric' });
const splitClaims = /[；;。！？!?]|(?<!\d)[.](?=\s+[A-Z]|$)/u;
const forecast = /\b(?:expected to|forecast (?:to|for|of)|projected (?:that|to|(?:an?\s+)?\d)|projects? (?:an?\s+)?\d|will be|would be|may be|could be|could rise|could fall|target of)\b|预计|预测|预期|有望|可能|或将/i;

const seriesRules = [
  ['nar-existing-sales', /\b(?:NAR|National Association of Realtors)\b/i, /\bexisting[- ]homes?\b/i, ['sales', 'price', 'inventory', 'supply']],
  ['nar-pending-sales', /\b(?:NAR|National Association of Realtors|PHSI)\b/i, /\bpending[- ](?:home[- ])?sales\b/i, ['pending-sales']],
  ['realtor-inventory', /\bRealtor\.com\b/i, /\b(?:active|new) listings\b|inventory/i, ['inventory', 'new-inventory']],
  ['realpage-concessions', /\bRealPage\b/i, /\bconcessions?\b/i, ['concessions', 'discount']],
  ['zillow-concessions', /\bZillow\b/i, /\bconcessions?\b/i, ['concessions', 'discount']],
  ['redfin-inventory', /\bRedfin\b/i, /\b(?:active|new) listings\b|inventory/i, ['inventory', 'new-inventory']],
  ['bls-jolts', /\b(?:BLS|Bureau of Labor Statistics|JOLTS|Job Openings and Labor Turnover Survey)\b/i, /\b(?:job openings|unfilled jobs|vacancies)\b/i, ['openings']],
  ['bls-employment', /\b(?:BLS|Bureau of Labor Statistics|nonfarm payrolls?|jobs report|employment situation)\b/i, /\b(?:payrolls?|jobs|employment|unemployment|earnings)\b/i, ['employment', 'unemployment', 'earnings']],
  ['census-construction', /\b(?:Census|HUD|New Residential Construction)\b/i, /\b(?:housing starts|building permits|completions)\b/i, ['starts', 'permits', 'completions']],
  ['census-new-sales', /\b(?:Census|HUD|New Residential Sales)\b/i, /\bnew[- ]home sales\b/i, ['sales', 'price', 'inventory', 'supply']],
  ['fhfa-price', /\b(?:FHFA|Federal Housing Finance Agency)\b/i, /\b(?:house|home) prices?\b/i, ['price']],
  ['case-shiller-price', /\bCase[-– ]Shiller\b/i, /\b(?:house|home) prices?\b/i, ['price']],
  ['mba-applications', /\b(?:MBA|Mortgage Bankers Association)\b/i, /\bapplications?\b/i, ['applications']],
  ['fed-financial-accounts', /\b(?:Financial Accounts of the United States|Flow of Funds)\b/i, /\bmortgage debt\b/i, ['debt']],
  ['mortgage-equity-withdrawal', /\b(?:Mortgage Equity Withdrawal|MEW)\b/i, /\b(?:equity withdrawal|equity extraction)\b/i, ['equity']]
];
const metricRules = {
  sales: [/\b(?:(?:existing|new)[- ]home )?(?:sales|closings)\b/gi, /成屋|新屋|二手房|住宅(?:销量|销售|成交)|成交量|销量/g],
  'pending-sales': [/\b(?:pending[- ](?:home[- ])?sales(?: index)?|PHSI)\b/gi, /(?:成屋|住宅)?(?:签约销售|待完成销售|待售签约)(?:指数)?/g],
  price: [/\b(?:(?:median|sale|home|house|existing[- ]home) )*prices?\b/gi, /(?:成交|销售)?中位价(?:格)?|成交价|房价|价格/g],
  'new-inventory': [/\bnew (?:listings|inventory)\b/gi, /新增挂牌|新挂牌|新房源/g],
  inventory: [/\b(?:active listings|inventory|(?:available|unsold) (?:homes|units))\b/gi, /在售(?:房源|库存)|(?:未售|住房|住宅)?库存|活跃挂牌|挂牌房源/g],
  supply: [/\b(?:months?['’]?[- ]of[- ]supply|[\d.]+[- ]months? (?:of )?supply|months?['’] supply)\b/gi, /(?:库存|供应|去化)(?:月数|周期)|个月(?:的)?供应/g],
  concessions: [/\b(?:apartment )?concession(?:s| use| usage| coverage)?\b/gi, /(?:公寓|租赁|租金)?优惠(?:覆盖率|使用率|使用比例|覆盖|的比例)?|提供优惠/g],
  discount: [/\b(?:average )?discount\b/gi, /优惠幅度|折扣(?:幅度)?/g],
  equity: [/\b(?:mortgage|home|housing)?\s*equity\s+(?:withdrawal|extraction)|\bMEW\b/gi, /(?:住房|住宅|房屋|按揭)?净值提取|净按揭权益提取/g],
  debt: [/\bmortgage debt\b/gi, /(?:按揭|抵押贷款)债务/g],
  openings: [/\b(?:job openings|unfilled jobs|vacancies)\b/gi, /职位空缺|岗位空缺|招聘缺口/g],
  employment: [/\b(?:nonfarm )?(?:payrolls?|employment|jobs|job count|job creation)\b/gi, /(?:非农)?(?:就业|岗位|职位)(?!率)/g],
  unemployment: [/\bunemployment(?: rate)?\b/gi, /失业率/g],
  earnings: [/\b(?:(?:hourly|average) )?(?:earnings|wages)\b/gi, /(?:平均)?(?:时薪|工资)/g],
  starts: [/\b(?:housing )?starts\b/gi, /(?:住房|住宅|新屋)?开工/g],
  permits: [/\b(?:building )?permits\b/gi, /(?:建筑|营建|建设|住房|住宅)?许可/g],
  completions: [/\bcompletions\b/gi, /(?:住房|住宅|新屋)?竣工/g],
  applications: [/\b(?:mortgage |purchase |refinance )?applications\b/gi, /(?:按揭|贷款|购房|再融资)申请/g]
};

const evidenceConcepts = [
  [/(?:\bacquir|\bpurchas|\bbought|\bacquisition|\bbuys?\b)/i, /收购|买下|购入|购买/],
  [/\b(?:sold|sells?|sales? of|(?:home|housing|property|residential) sales|dispos(?:al|ed)|divest)/i, /出售|卖出|剥离|销售|成交/],
  [/\b(?:loan|financ(?:ing|ed)|debt|refinan|lending|borrow)/i, /融资|贷款|债务|贷出|借款/],
  [/\b(?:develop\w*|construction|pipeline|underway|breaks? ground|building|break ground)\b/i, /在建|建设|开发|开工|施工/],
  [/\b(?:leased?|leasing|pre[- ]?leasing|occupancy|occupied|tenant|renewal|rental)\b/i, /预租|租赁|出租|入住|续租|租户/],
  [/\b(?:invest(?:ment|ed|s)|raises?|raised|capital commitment|fundrais\w*|funding|funds?)\b/i, /投资|募资|筹资|资本承诺|资金|基金/],
  [/\b(?:fil(?:e|es|ed|ing)|lawsuit|lawsuits|su(?:e|es|ed)|settlement|regulation|rulemaking|legislation|approved|rejected|ordered|adopt(?:s|ed))\b/i, /提交|诉讼|起诉|和解|法规|立法|通过|批准|驳回|裁定|采用|颁布/],
  [/\b(?:delinquenc\w*|defaults?|foreclosures?|losses)\b/i, /拖欠|逾期|违约|止赎|损失/],
  [/\b(?:rate|rates|yield|yields|cap rates?|spread|spreads)\b/i, /利率|利差|收益率|资本化率/],
  [/\b(?:rents?|rent growth|affordability|costs?|mortgage payments?)\b/i, /租金|可负担|负担能力|成本|按揭支出/],
  [/\b(?:supply|delivery|deliveries|oversupply|shortage|vacancy|absorption|absorb(?:ed|s|ing)?)\b/i, /供应|供给|交付|短缺|空置|吸纳/],
  [/\b(?:permitting|(?:building|housing|construction) permits?|permits? (?:issued|approved|granted))\b/i, /许可|审批/],
  [/\b(?:increase|rose|rise|grew|higher|expanded|growth)\b/i, /增|升|涨|扩大|扩张/],
  [/\b(?:decrease|fell|declin\w*|dropped|lower|reduc\w*)\b/i, /降|跌|下滑|减少|下调/]
];

function periods(text, published, language = 'en') {
  const formatted = dateZone.formatToParts(Number.isFinite(published) ? published : 0);
  const current = Object.fromEntries(formatted.map(part => [part.type, part.value]));
  const results = [];
  const quarter = language === 'en' ? /\bQ([1-4])(?:\s+(20\d{2}))?\b/g : /(?:(20\d{2})\s*年\s*)?(?:第\s*)?([1-4一二三四])\s*季(?:度)?|\bQ([1-4])\b/g;
  for (const match of text.matchAll(quarter)) {
    const q = language === 'en' ? match[1] : match[2] || match[3];
    const quarterNumber = ({ 一: 1, 二: 2, 三: 3, 四: 4 })[q] || Number(q);
    const year = (language === 'en' ? match[2] : match[1]) || Number(current.year) - (quarterNumber > Math.ceil(Number(current.month) / 3) ? 1 : 0);
    results.push({ period: year + '-Q' + quarterNumber, index: match.index });
  }
  // Official releases also spell out quarters; align the reporting period,
  // not the literal wording of a source sentence and its translation.
  if (language === 'en') {
    const names = { first: 1, second: 2, third: 3, fourth: 4 };
    for (const match of text.matchAll(/\b(?:([1-4])(?:st|nd|rd|th)\s+quarter|(first|second|third|fourth)\s+quarter|(first three months))\b/gi)) {
      const before = text.slice(Math.max(0, match.index - 16), match.index);
      const after = text.slice(match.index + match[0].length);
      const explicitYear = before.match(/\b(20\d{2})(?:['’]s)?\s*$/)?.[1] || after.match(/^\s+(?:of\s+)?(20\d{2})\b/i)?.[1];
      // "First three months" is Q1 only if it is anchored in a calendar year.
      if (match[3] && !explicitYear) continue;
      const quarterNumber = Number(match[1]) || names[match[2]?.toLowerCase()] || 1;
      const year = explicitYear || Number(current.year) - (quarterNumber > Math.ceil(Number(current.month) / 3) ? 1 : 0);
      results.push({ period: year + '-Q' + quarterNumber, index: match.index });
    }
  } else {
    for (const match of text.matchAll(/(20\d{2})\s*年\s*前\s*[三3]\s*个月/g)) {
      results.push({ period: match[1] + '-Q1', index: match.index });
    }
  }
  const matches = language === 'en' ? text.matchAll(monthInText) : text.matchAll(/(?:(20\d{2})\s*年\s*)?(1[0-2]|0?[1-9])\s*月(?!\s*\d{1,2}\s*日)/g);
  for (const match of matches) {
    const before = text.slice(Math.max(0, match.index - 26), match.index);
    const after = text.slice(match.index + match[0].length);
    if (language === 'en' && (match[1] === 'may' || /\b(?:since|mid|as of|posted|from|versus|vs\.?|reversing|compared (?:to|with))\s*-?\s*$/i.test(before) || /^\s*\d{1,2},/.test(after))) continue;
    if (language === 'zh' && /(?:由|从|较)\s*$/.test(before) && /^\s*(?:的|相比|约)?\s*[+-]?\d[\d,.]*\s*%/.test(after)) continue;
    const month = language === 'en' ? months.findIndex(name => name.toLowerCase().startsWith(match[1].toLowerCase())) + 1 : Number(match[2]);
    const year = (language === 'en' ? after.match(/^\s+(20\d{2})\b/)?.[1] : match[1]) || Number(current.year) - (month > Number(current.month) ? 1 : 0);
    results.push({ period: year + '-' + String(month).padStart(2, '0'), index: match.index });
  }
  return results.sort((a, b) => a.index - b.index);
}

function metricMatches(text, language) {
  const rows = Object.entries(metricRules).flatMap(([metric, expressions]) => [...text.matchAll(expressions[language === 'en' ? 0 : 1])].map(match =>
    ({ metric, from: match.index, to: match.index + match[0].length })));
  return rows.filter(row => !rows.some(other => other !== row && other.from <= row.from && other.to >= row.to
    && other.to - other.from > row.to - row.from));
}

function closest(rows, position, distance = 110) {
  return rows.map(row => ({ row, distance: Math.max(0, row.from - position, position - row.to) }))
    .filter(row => row.distance <= distance).sort((a, b) => a.distance - b.distance)[0]?.row;
}

const switches = {
  yoy: /\b(?:year[- ]over[- ]year|yoy|annual (?:decline|growth|decrease|increase|drop|fall|gain|rise)|(?:from|than|compared (?:with|to)) (?:a year|one year|last year)(?: ago)?|same (?:month|period) (?:a year|last year))\b|同比|较上年|较去年|年增|年降/gi,
  mom: /\b(?:month[- ]over[- ]month|mom|(?:on|for) the month|monthly (?:decline|growth|decrease|increase)|from (?:a month|last month|the month before)|previous month)\b|环比|月增|月降|较上月/gi,
  wow: /\b(?:week[- ]over[- ]week|wow|from (?:a week|last week)|previous week)\b|周环比|周增|周降|较上周/gi
};
const change = {
  down: /\b(?:down|fell|fall(?:en|ing|s)?|drop(?:ped|ping|s)?|declin\w*|decreas\w*|lower(?:ed)?|slid|shrank|slump\w*|dip\w*|lost|loss|shed)\b|下降|下跌|下滑|降|跌|减|回落|缩减/gi,
  up: /\b(?:up|rose|risen|increas\w*|grow\w*|grew|gain\w*|climb\w*|higher|jump\w*|rebound\w*|added|adding)\b|上涨|上升|升|涨|增|回升|扩大/gi
};
const termMatches = (text, map) => Object.entries(map).flatMap(([key, re]) => [...text.matchAll(re)].map(match => ({ key, from: match.index, to: match.index + match[0].length })));
const factors = { trillion: 1e12, billion: 1e9, million: 1e6, thousand: 1e3, t: 1e12, b: 1e9, m: 1e6, k: 1e3, 万亿: 1e12, 亿: 1e8, 万: 1e4 };

function quantities(raw, language) {
  const text = raw.normalize('NFKC').replace(/−/g, '-');
  const terms = /(?<![\d.])([$]?\s*[+-]?\d(?:[\d,]*\d)?(?:\.\d+)?)\s*(trillion|billion|million|thousand|万亿|亿|万|[TBMK](?![A-Za-z]))?\s*((?:percentage points?|points?|percent(?:age)?|per cent|pct|basis points?|dollars?|units?|homes?|jobs?|beds?|months?)\b|%|个?百分点|基点|美元|套|人|个\s*(?:就业)?岗位|个月)?/gi;
  const scale = termMatches(text, switches), direction = termMatches(text, change), metrics = metricMatches(text, language);
  const rows = [...text.matchAll(terms)];
  return rows.flatMap((match, index) => {
    const display = match[1].trim(), value = Math.abs(Number(display.replace(/[$,\s]/g, ''))) * (factors[match[2]?.toLowerCase()] || 1);
    const rawUnit = match[3]?.toLowerCase() || '', end = match.index + match[0].trimEnd().length;
    const isYear = value >= 1900 && value <= 2100 && !match[2] && !/^[$+-]/.test(display)
      && (!rawUnit || new RegExp('\\b(?:' + monthPattern + ')\\s*$', 'i').test(text.slice(0, match.index).trimEnd()) || /report\b/i.test(text.slice(end, end + 10)));
    if (isYear || (!rawUnit && text.slice(end).match(/^\s*(?:年|月|日|years?\b|days?\b)/)) || !Number.isFinite(value)) return [];
    const position = match.index + match[0].indexOf(display);
    const metric = closest(metrics.filter(row => row.from <= position), position)?.metric || closest(metrics, position)?.metric;
    const unit = /^%|^(?:percent(?:age)?|per cent|pct)$/.test(rawUnit) ? 'percent'
      : /^(?:percentage points?|points?|个?百分点)$/.test(rawUnit) ? 'points'
        : /^basis points?|^基点$/.test(rawUnit) ? 'basis-points'
          : display.startsWith('$') || /美元|dollars?/.test(rawUnit) ? 'dollars'
            : /months?|个月/.test(rawUnit) ? 'months' : rawUnit || match[2] || (['employment', 'openings'].includes(metric) && value > 100) ? 'count' : null;
    const lower = index ? rows[index - 1].index + rows[index - 1][0].length : 0;
    const upper = rows[index + 1]?.index ?? text.length;
    const nearbyScale = scale.filter(row => row.from >= lower && row.to <= upper);
    const leadingBasis = closest(nearbyScale.filter(row => row.to <= position), position, 36)?.key;
    const trailingBasis = closest(nearbyScale.filter(row => row.from >= end && !/[，,;；、]/.test(text.slice(end, row.from))), end, 36)?.key;
    const explicitBasis = language === 'zh' ? leadingBasis || trailingBasis : trailingBasis || leadingBasis;
    const basis = unit === 'percent' || unit === 'points' ? explicitBasis || 'level' : metric === 'employment' && unit === 'count' ? 'change' : 'level';
    const before = direction.filter(row => row.from >= lower && row.to <= position).at(-1);
    const after = direction.find(row => row.from >= end && row.to <= upper && row.from - end <= 22);
    const earlierClaim = language === 'zh' && /(?:涨幅|增幅|跌幅|降幅)(?:由|从)[^。；;]*?(?:放缓|扩大|收窄|回落|升|降)(?:至|到)\s*$/.test(text.slice(0, position));
    const growthRateBasis = earlierClaim ? scale.filter(row => row.to < lower).at(-1)?.key : null;
    const originalDirection = earlierClaim && /(?:涨幅|增幅)(?:由|从)/.test(text.slice(0, position)) ? 'up' : earlierClaim ? 'down' : null;
    const direct = display.startsWith('-') ? 'down' : display.startsWith('+') ? 'up' : originalDirection || (before || after)?.key;
    const inherited = /(?:^|[\s、])(?:and|或|和|、)?\s*$/i.test(text.slice(lower, position)) || explicitBasis ? direction.filter(row => row.to <= position).at(-1)?.key : null;
    return unit ? [{ value: String(Number(value.toPrecision(12))), unit, basis: growthRateBasis || basis,
      direction: direct || (basis !== 'level' && inherited) || null, metric, position }] : [];
  });
}

const alias = {
  'nar-existing-sales': /\bNAR\b|National Association of Realtors|全美(?:房地产|地产)经纪人协会|全美房地产经纪人协会/i,
  'realtor-inventory': /Realtor\.com/i,
  'redfin-inventory': /Redfin/i,
  'realpage-concessions': /RealPage/i,
  'zillow-concessions': /Zillow/i
};
const distinctAlias = (text, series) => Object.entries(alias).some(([key, marker]) =>
  key !== series && seriesRules.find(row => row[0] === key)?.[3].some(metric => seriesRules.find(row => row[0] === series)?.[3].includes(metric)) && marker.test(text) && !alias[series]?.test(text));

function sameFact(a, b) {
  return ['series', 'period', 'metric', 'basis', 'value', 'unit', 'scope', 'direction', 'revised_period', 'streak_basis', 'revision_direction']
    .every(key => a[key] === b[key]);
}
function uniqueFacts(facts) {
  return facts.filter((fact, index) => !facts.slice(0, index).some(prior => sameFact(prior, fact)));
}

const revision = /\b(?:revis\w*|correct(?:ed|ion))\b|修订|修正|下修|上修|调低|调高/i;
function revisionDirection(text) {
  if (/下修|调低|下调|\b(?:downward(?:s)?|lower)\b[^.,;]{0,18}\brevis\w*\b|\brevis\w*\b[^.,;]{0,42}\b(?:downwards?|lower|down)\b/i.test(text)) return 'down';
  if (/上修|调高|上调|\b(?:upward(?:s)?|higher)\b[^.,;]{0,18}\brevis\w*\b|\brevis\w*\b[^.,;]{0,42}\b(?:upwards?|higher|up)\b/i.test(text)) return 'up';
  return null;
}

const streakCount = text => {
  const english = text.match(/\b(second|third|fourth|fifth|sixth|two|three|four|five|six|\d+)(?:th|nd|rd)?\s+(?:(?:straight|consecutive)\s+months?|months?\s+in a row)\b/i)?.[1]?.toLowerCase();
  const chinese = text.match(/(?:连续(?:第)?|连(?:降|跌|涨|升))\s*(\d+|二|两|三|四|五|六)\s*(?:个)?月/u)?.[1];
  const word = english || chinese;
  return word && String(({ second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, two: 2, three: 3, four: 4, five: 5, six: 6, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6 })[word] || Number(word));
};
function streakDetails(text) {
  const statements = text.split(/\b(?:after|following|when)\b|[，,；;]|后(?=\s*(?:\d|\p{Script=Han}))/iu);
  const statement = statements.find(part => streakCount(part));
  if (!statement) return null;
  const count = streakCount(statement);
  const direction = termMatches(statement, change).at(0)?.key;
  const basis = termMatches(statement, switches).at(0)?.key || 'level';
  return direction ? { count, direction, basis } : null;
}
const positive = /\b(?:was positive|turned positive|net positive|were positive)\b|为正|转正|正值|净提取额为正/i;

const scopeRules = {
  'single-family': /\bsingle[- ]family\b|独栋|单户/i, multifamily: /\bmulti[- ]?family\b|\bapartments? (?:starts|construction|permits|completions)\b|多户|公寓(?:开工|建设|许可|竣工)/i,
  northeast: /\bnortheast\b|东北部/i, midwest: /\bmidwest\b|中西部/i,
  south: /\b(?:the )?south\b|南部/i, west: /\b(?:the )?west\b|西部/i
};
function scopeOf(text) {
  if (/\bresidential construction (?:sector )?employment\b|住宅(?:建筑|施工)就业/i.test(text)) return 'residential-construction';
  if (/\bconstruction (?:sector )?employment\b|建筑(?:业)?就业/i.test(text)) return 'construction';
  const standard = Object.entries(scopeRules).find(([, re]) => re.test(text))?.[0];
  if (standard) return standard;
  const location = text.match(/\b(?:in|across|for)\s+(?:the\s+)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})(?=\s*[,;!]\s+|\s+(?:existing|new|home|housing|apartment|sales|prices?|inventory))/)?.[1]
    || text.match(/^([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2}?)\s+(?=[Ee]xisting[- ][Hh]ome|[Nn]ew[- ][Hh]ome|[Hh]ousing (?:[Ss]tarts|[Pp]ermits|[Cc]ompletions))/)?.[1];
  return location && !months.some(month => location.startsWith(month) || location === month.slice(0, 3)) && !/^(?:America|National|United States)$/.test(location)
    ? location.toLowerCase().replace(/\s+/g, '-') : 'national';
}

function sourceRows(item) {
  const refs = editorFactEvidenceReferences(item).filter(ref => typeof ref.text === 'string' && ref.text);
  const corpus = refs.map(ref => ref.text).join(' ');
  const source = [item.source_id, item.source_name].filter(Boolean).join(' ');
  const titleScope = scopeOf(item.title);
  const openingsReport = /\b(?:JOLTS|Job Openings and Labor Turnover Survey)\b/i.test(corpus)
    && /\b(?:job openings|unfilled jobs|vacancies)\b/i.test(item.title);
  const localization = segment => periods(segment, item.published_at);
  const leadReport = refs.slice(1).find(ref => !revision.test(ref.text) && metricMatches(ref.text, 'en').length && localization(ref.text).length);
  const defaultPeriod = localization(item.title).at(0)?.period || localization(leadReport?.text || '').at(0)?.period;
  return refs.map(({ id, text }, index) => {
    const prev = refs.slice(Math.max(0, index - 3), index).map(ref => ref.text);
    const context = [item.title, ...prev].join(' ');
    const fallbackPeriod = defaultPeriod;
    const currentPeriods = localization(text);
    const localScope = scopeOf(text);
    const scope = localScope !== 'national' || /\b(?:nationwide|nationally|across the country|United States)\b|\bU\.S\.(?![A-Za-z])/i.test(text) ? localScope : titleScope;
    let atoms = [];
    if (!forecast.test(text) || /[.;!?]\s+/.test(text)) {
      const metrics = metricMatches(text, 'en');
      const pickSeries = metric => seriesRules.filter(([, , , supported]) => supported.includes(metric))
        .map(([series, marker, subject]) => {
          const owns = marker.test(source);
          const local = marker.test(text);
          const near = [...prev].reverse().findIndex(part => marker.test(part));
          const identifiable = marker.test(corpus) && subject.test(context + ' ' + text);
          const narSalesReference = series === 'nar-existing-sales' && metric === 'sales' && subject.test(context + ' ' + text);
          const confidence = local ? 6 : owns ? 5 : near >= 0 ? 4 - near : identifiable || narSalesReference ? 1 : 0;
          return { series, confidence };
        }).filter(row => row.confidence && !distinctAlias(text, row.series))
        .sort((a, b) => b.confidence - a.confidence)[0]?.series;
      atoms = quantities(text, 'en').flatMap(({ metric: observedMetric, position, direction, basis, unit, value }) => {
        const metric = openingsReport && observedMetric === 'employment' ? null : observedMetric;
        const series = metric && pickSeries(metric);
        const earlier = currentPeriods.filter(row => row.index < position).at(-1)?.period;
        const later = currentPeriods.find(row => row.index >= position)?.period;
        const comparative = /\b(?:from|versus|vs\.?|compared (?:to|with))\s+(?:(?:the|an?|roughly|about|around|upwardly|downwardly|revised)\s+)*[$]?\s*$/i.test(text.slice(0, position));
        if (comparative && basis === 'level') return [];
        const period = earlier || later || fallbackPeriod;
        if (!series || !period || (basis !== 'level' && !direction)
            || /^\s*[+$-]?\d[\d,.]*\s*(?:jobs?\s+)?(?:forecast(?:ers)? expected|were expected)/i.test(text.slice(position))
            || (revision.test(text) && currentPeriods.length > 1 && /combined|total for both/i.test(text))) return [];
        return [{ series, period, metric, basis, unit, value,
          direction: basis === 'level' ? null : direction, scope }];
      });
      const revisedMetric = metrics.find(row => ['price', 'sales', 'employment', 'inventory', 'starts', 'permits', 'concessions'].includes(row.metric))?.metric;
      const streak = streakDetails(text);
      if (revisedMetric && revision.test(text) && streak) {
        const series = pickSeries(revisedMetric), period = fallbackPeriod && fallbackPeriod !== currentPeriods.at(-1)?.period ? fallbackPeriod : currentPeriods[0]?.period;
        const revisedPeriod = currentPeriods.at(-1)?.period;
        if (series && period && revisedPeriod && revisedPeriod !== period) {
          atoms.push({ series, period, metric: revisedMetric, basis: 'revision-streak', unit: 'months', value: streak.count,
            direction: streak.direction, scope, revised_period: revisedPeriod, revision_direction: revisionDirection(text), streak_basis: streak.basis });
        }
      }
      if (metrics.some(row => row.metric === 'equity') && positive.test(text)) {
        const series = pickSeries('equity'), period = currentPeriods[0]?.period || fallbackPeriod;
        if (series && period) atoms.push({ series, period, metric: 'equity', basis: 'level', unit: 'status', value: 'positive', direction: null, scope });
      }
    }
    const previous = refs[index - 1];
    const previousMetrics = metricMatches(previous?.text || '', 'en');
    const correction = previous && revision.test(previous.text) && !revision.test(text)
      && localization(previous.text).some(row => atoms.some(atom => atom.period === row.period
        && (!previousMetrics.length || previousMetrics.some(metric => metric.metric === atom.metric))));
    if (correction && (previous.text + ' ' + text).length <= 400) {
      return { id: 'change-' + id, text: previous.text + ' ' + text, atoms: uniqueFacts(atoms.map(atom => ({ ...atom, revised: true }))) };
    }
    return { id, text, atoms: uniqueFacts(atoms.map(atom => revision.test(text.split(/,\s+(?:from|down from|up from|compared|versus)\b/i)[0]) ? { ...atom, revised: true } : atom)) };
  });
}

function mentionsFact(raw, fact, published, language = 'zh', { looseBasis = false } = {}) {
  const text = String(raw || '');
  if (!text || forecast.test(text) || distinctAlias(text, fact.series)) return false;
  if (!metricMatches(text, language).some(row => row.metric === fact.metric)) return false;
  const times = periods(text, published, language);
  const matchesPeriod = !times.length || times.some(row => row.period === fact.period);
  if (fact.basis === 'revision-streak') {
    const streak = streakDetails(text);
    return revision.test(text) && revisionDirection(text) === fact.revision_direction && streak?.count === fact.value
      && streak.direction === fact.direction && streak.basis === fact.streak_basis && matchesPeriod
      && times.some(row => row.period === fact.revised_period);
  }
  if (fact.unit === 'status') return matchesPeriod && positive.test(text);
  if (!matchesPeriod || (scopeOf(text) !== fact.scope && scopeOf(text) !== 'national')) return false;
  const measures = quantities(text, language);
  return measures.some(row => row.value === fact.value && row.unit === fact.unit && (row.basis === fact.basis || (looseBasis && row.basis === 'level'))
    && (row.metric === fact.metric || !row.metric) && (fact.basis === 'level' || row.direction === fact.direction));
}

function chineseCardClaims({ title_zh: title = '', summary_zh: summary = '' }) {
  const sentences = String(summary || '').split(splitClaims).map(text => text.trim()).filter(Boolean);
  const withTimeContext = sentences.map((text, index) => /^(?:同期|当期|同月|同季)/.test(text)
    ? [title, sentences[index - 1], text].filter(Boolean).join('，') : text);
  return [title, ...withTimeContext, [title, sentences[0]].filter(Boolean).join('，')].filter(Boolean);
}

export function reportFacts(item, { sentences = [] } = {}) {
  const rows = sourceRows(item);
  const facts = uniqueFacts(rows.flatMap(row => row.atoms));
  const chinese = [...chineseCardClaims(item), ...sentences.map(row => row.text).filter(Boolean).flatMap(text => text.split(splitClaims))];
  const english = sentences.map(row => row.text_en).filter(Boolean).flatMap(text => text.split(splitClaims));
  const written = facts.filter(fact => chinese.some(text => mentionsFact(text, fact, item.published_at)) || english.some(text => mentionsFact(text, fact, item.published_at, 'en')));
  if (!item.daily_fact?.claim_facts?.length) return written;
  try {
    assertRenderedDailyFact(item);
    return uniqueFacts([...written, ...item.daily_fact.claim_facts]);
  } catch (error) {
    if (!(error instanceof LlmError)) throw error;
    return written;
  }
}

const publishedFacts = recent => uniqueFacts(recent.flatMap(row => row.report_facts || (row.description ? reportFacts(row) : [])));
const factsIn = rows => uniqueFacts(rows.flatMap(row => row.atoms));
const isArchiveRate = item => item.rate_fallback_origin === 'archive';
const isFallbackRate = item => isArchiveRate(item) || item.rate_fallback_origin === 'normalized';
const sameRelease = (a, b) => a.series === b.series && a.period === b.period && a.scope === b.scope;
const priorSameMeasure = (a, b) => sameRelease(a, b) && a.metric === b.metric && a.basis === b.basis && a.unit === b.unit;
const hasAction = text => /\b(?:acquired|bought|sold|leased|approved|enacted|adopted|announced|launched|signed|closed|revised|canceled|paused|filed|sued|settled|issued|released)\b/i.test(text);

function freshFacts(facts, known, evidence) {
  return facts.filter(fact => !known.some(prior => sameFact(fact, prior))
    && (revision.test(evidence) || !known.some(prior => priorSameMeasure(fact, prior))));
}

function evidenceProfile(item, history, rows = sourceRows(item), includeQualified = true) {
  const general = new Map(rows.map(row => [row.id, row.text.length >= 20 && row.text.length <= 400
    && !row.atoms.length ? generalEvidence(row.text, item) : null]));
  const qualified = new Map(rows.map(row => [row.id, includeQualified ? qualifiedFacts(general.get(row.id)) : []]));
  const newReportFacts = uniqueFacts([...qualified.values()].flat());
  const facts = uniqueFacts([...factsIn(rows), ...newReportFacts]);
  const known = history.filter(prior => facts.some(fact => sameRelease(prior, fact)));
  const covered = facts.filter(fact => known.some(prior => sameFact(fact, prior)));
  const titleMetrics = metricMatches(item.title, 'en');
  const titlePeriod = periods(item.title, item.published_at)[0]?.period;
  const principal = facts.filter(fact => newReportFacts.includes(fact) || ((!titlePeriod || titlePeriod === fact.period)
    && (titleMetrics.some(row => row.metric === fact.metric)
      || (fact.series === 'bls-employment' && /\b(?:jobs|employment|payrolls?)\s+report\b/i.test(item.title)
        && ['employment', 'unemployment', 'earnings'].includes(fact.metric)))));
  const repeated = known.some(prior => principal.some(fact => priorSameMeasure(fact, prior)));
  const required = !isFallbackRate(item) && (item.late_discovery === true || repeated);
  const choices = rows.flatMap(row => {
    if (!row.text || row.text.length > 400 || row.text.length < 20) return [];
    const options = forecast.test(row.text) ? [] : freshFacts(row.atoms, known, row.text);
    if (options.length) return [{ ...row, atoms: options }];
    const claim = general.get(row.id);
    if (claim?.attribution_only) return [];
    const claimFacts = qualified.get(row.id);
    if (claimFacts.length) {
      const fresh = freshFacts(claimFacts, known, row.text);
      if (!fresh.length) return [];
      if (claim.type === 'retail_change') {
        const measures = claim.measures.filter(measure => fresh.some(fact => fact.metric === measure.subject
          && fact.value === measure.value && fact.basis === measure.basis && fact.direction === measure.direction));
        return [{ ...row, claim: { ...claim, measures } }];
      }
      return [{ ...row, claim }];
    }
    if ((repeated && !hasAction(row.text)) || row.atoms.length) return [];
    return claim?.type === 'reported_fact' ? [{ ...row, claim }] : [];
  });
  const materialRevision = choices.some(row => row.atoms.some(fact => fact.basis === 'revision-streak'));
  const retained = materialRevision && covered.length ? choices.filter(row => row.atoms.some(fact => fact.basis === 'revision-streak'
    || covered.every(prior => prior.series !== fact.series))) : choices;
  const rank = row => (row.atoms.length ? 4 : 0) + (row.atoms.some(fact => covered.some(prior => prior.series === fact.series)) ? 2 : 0)
    + (quantities(row.text, 'en').length ? 2 : 0) + (row.id === 'title' ? 1 : 0);
  retained.sort((a, b) => rank(b) - rank(a));
  return { rows, facts, principal, covered, required, choices: required ? retained.slice(0, 4) : [] };
}

export function filterDailyReportCandidates(items, recent) {
  const history = publishedFacts(recent);
  const excluded = [], kept = [];
  for (const item of items) {
    const profile = evidenceProfile(item, history);
    if (!isFallbackRate(item) && profile.required && profile.covered.length && profile.facts.length === profile.covered.length
        && !profile.choices.length && !profile.rows.some(row => row.id !== 'title' && !row.atoms.length && hasAction(row.text))) {
      excluded.push({ id: item.id, reason: 'covered_report_facts' });
      continue;
    }
    kept.push(profile.facts.length || profile.required ? { ...item, daily_report_facts: profile } : item);
  }
  return { items: kept, excluded };
}

const claimText = value => typeof value === 'string' ? value.normalize('NFKC').toLowerCase().replace(/[\s，。；、：,.!！;:（）()“”"'’]+/gu, '') : '';
const exactNames = text => [...text.matchAll(/\b(?:[A-Z][A-Za-z0-9&.-]+(?:\s+(?!(?:In|For|On|The|Of|And|With)\b)[A-Z][A-Za-z0-9&.-]+){1,3}|[A-Z](?:[a-z]+[A-Z])\w+|[A-Z]{3,})\b/g)]
  .map(match => match[0]).filter(name => !/^(?:United States|The Federal|National Association|Q[1-4]|(?:In|On|For|US|USD|MORE|SIGN UP))$/i.test(name));

const comparisonSubjects = {
  en: {
    new_loans: /\b(?:(?:new(?:ly issued|ly originated)?|fresh) (?:mortgage |multifamily )?(?:loans?|financing|borrowings?)|loan originations?)\b/gi,
    maturing_debt: /\b(?:(?:maturing|expiring) (?:multifamily |apartment )?(?:debt|loans?)|(?:debt|loans?) (?:now |soon )?(?:coming|falling) due|(?:debt|loans?) (?:now |soon )?(?:maturing|expiring|due))\b/gi
  },
  zh: {
    new_loans: /新(?:近|发放的?|发|增|借)?(?:的)?(?:多户住宅|公寓)?(?:贷款|融资|借款)/g,
    maturing_debt: /(?:即将|将要|临近|临)?到期(?:的)?(?:多户(?:住宅)?|住宅|公寓)?(?:债务|贷款|借款)|(?:债务|贷款|借款)(?:即将|将要|临近)到期/g
  }
};

function comparisonAmounts(text, language) {
  const normalized = text.normalize('NFKC');
  const amounts = quantities(normalized, language).filter(row => row.unit === 'percent' || row.unit === 'points');
  const subjects = termMatches(normalized, comparisonSubjects[language]).sort((a, b) => a.from - b.from);
  if (/\brespectively\b|分别/i.test(normalized) && subjects.length > 1 && subjects.length === amounts.length) {
    return amounts.map((amount, index) => ({ ...amount, subject: subjects[index].key }));
  }
  const boundaries = [...normalized.matchAll(/[,;，；。](?!\d)|(?<=\.)\s+|\b(?:while|whereas|versus|compared (?:with|to))\b/gi)].map(match => match.index);
  return amounts.map(amount => {
    const from = boundaries.filter(index => index < amount.position).at(-1) ?? 0;
    const to = boundaries.find(index => index > amount.position) ?? normalized.length;
    const subject = closest(subjects.filter(row => row.from >= from && row.to <= to), amount.position, 85)?.key;
    return { ...amount, subject };
  });
}

function matchesMeasuredSubjects(text, quote) {
  const source = comparisonAmounts(quote, 'en');
  const linked = source.filter(amount => amount.subject);
  if (new Set(linked.map(amount => amount.subject)).size < 2) return true;
  const localized = comparisonAmounts(text, 'zh');
  return localized.length > 0 && localized.every(amount => amount.subject && linked.some(original =>
    original.subject === amount.subject && original.value === amount.value && original.unit === amount.unit));
}

function matchesGeneralClaim(text, quote) {
  if (forecast.test(text) || !/[\p{Script=Han}]/u.test(text)) return false;
  const concepts = evidenceConcepts.filter(([english, chinese]) => english.test(quote) && chinese.test(text));
  const substantive = concepts.filter(row => evidenceConcepts.indexOf(row) < evidenceConcepts.length - 2);
  if (!substantive.length) return false;
  const original = quantities(quote, 'en'), localized = quantities(text, 'zh');
  const sharedMeasure = localized.some(row => original.some(source => source.value === row.value && source.unit === row.unit));
  const sharedName = exactNames(quote).some(name => claimText(text).includes(claimText(name)));
  const action = substantive.some(row => evidenceConcepts.indexOf(row) < 8);
  return (sharedMeasure || (action && sharedName)) && matchesMeasuredSubjects(text, quote);
}

const retailSubjects = {
  retail_visits: /\b(?:retail (?:foot )?traffic|foot traffic)\b/gi,
  core_retail_sales: /\bcore retail sales\b/gi,
  retail_sales: /\b(?<!core )retail sales\b/gi
};
const retailLabels = {
  retail_visits: '(?:实体)?(?:零售|门店|商店)?客流(?:量)?',
  core_retail_sales: '核心零售(?:销售)?额',
  retail_sales: '零售(?:销售)?额'
};
const retailReading = new RegExp('^(?:(?:但|而|同期|同时))*(' + Object.values(retailLabels).join('|')
  + ')(同比|环比|周环比)?(增长|上涨|上升|增加|上扬|下降|下跌|下滑|减少|回落)('
  + '\\d+(?:\\.\\d+)?)%$', 'u');
const retailDate = /^(?:(?:20\d{2})年)?(?:1[0-2]|0?[1-9])月/u;
const reportIntro = /^(?:的)?(?:(?:20\d{2}年)?(?:1[0-2]|0?[1-9])月)?(?:美国|全美)?(?:零售)?(?:研究|分析|报告)(?:显示|指出|表明)$/u;
const cohortClaim = /^(20\d{2})年(?:以|之)?后,?(美国|全美)?(?:每年)?(?:年?满|达到)(\d{1,2})岁(?:的)?(?:人数|人口)(?:将(?:会)?)(?:进入|出现|开始|呈现)?(?:长期|持续|连续|逐年)(?:的)?(下降|下滑|减少|增长|上升|增加)(?:阶段|趋势)?$/u;

const uncertainChange = /\b(?:expected|expect\w*|forecast\w*|projected|projection(?:s)?|projects? (?:that|a|an|\d)|might|would|could|should|will|if|no|not|never)\b|未曾|并未|没有|尚未|不会|预计|预测|预期|有望|可能|或将/i;
const cohortSubject = /\b(?:the )?number of (?:people|(?:young )?adults|Americans)\s+(?:reaching|turning|at(?:taining)?)\s+(?:age\s+)?(\d{1,2})\b/i;
const cohortYear = /\bafter\s+(20\d{2})\b/i;
const prolongedChange = /\b(?:long|sustained|prolonged|continuing|steady)\b/i;
const namedStudy = /^(?:的)?(?:人口(?:队列)?|出生(?:队列)?|年龄(?:结构)?|人口统计|人口趋势)?(?:分析|报告|研究|推算|预测|预计|预估|测算)(?:显示|发现|指出|认为|表明)?$/u;
const unsupportedClaim = /并非|并未|没有|不会|不再|未见|未证|否认|不实|错误|传言|若|假如|如果/u;
function cohortOutlook(text) {
  const year = text.match(cohortYear)?.[1], age = text.match(cohortSubject)?.[1];
  if (!year || !age || !prolongedChange.test(text)) return null;
  const directions = new Set(termMatches(text, change).map(row => row.key));
  if (directions.size !== 1) return null;
  return { year, age, direction: [...directions][0] };
}

function retailAmounts(text) {
  return text.split(/[,;，；](?!\d)|\b(?:while|whereas|despite|but|even as|and)\b|(?:但|而|尽管)/i).flatMap(clause => {
    const matches = termMatches(clause, retailSubjects);
    if (new Set(matches.map(row => row.key)).size !== 1) return [];
    return quantities(clause, 'en').filter(row => row.unit === 'percent' && row.direction).flatMap(row => {
      const subject = closest(matches, row.position, 52)?.key;
      return subject ? [{ subject, value: row.value, direction: row.direction, basis: row.basis }] : [];
    });
  });
}

function substantiveConcepts(text) {
  return evidenceConcepts.slice(0, -2).filter(([english]) => english.test(text));
}

function reportPeriods(quote, item) {
  const quoted = periods(quote, item.published_at);
  if (quoted.length) return quoted;
  const title = periods(item.title, item.published_at);
  if (title.length) return title;
  const heading = editorFactEvidenceReferences(item).slice(1, 3).map(row => row.text).join(' ')
    .match(/\bReport\s*[|:]\s*(Q[1-4]\s+20\d{2})\b/i)?.[1];
  return periods(heading || '', item.published_at);
}

function researchIssuer(item, quote) {
  const cited = quote.match(/^([A-Z][\w.-]*(?:\s+[A-Z][\w.-]*){0,4})\s+(?:said|reported|found|expects?|projects?|forecasts?)\b/u)?.[1]
    || quote.match(/\b[Aa]ccording to ([A-Z][\w.-]*(?:\s+[A-Z][\w.-]*){0,4})/u)?.[1];
  const source = typeof item.source_name === 'string' ? item.source_name.trim() : '';
  const brand = source.split(/\s+/)[0];
  let url;
  try { url = new URL(item.link); } catch { /* Explicit attribution still supports deduplication. */ }
  const direct = item.is_research && url && /^https?:$/.test(url.protocol) && brand.length >= 4
    && url.hostname.replace(/^www\./i, '').split('.')[0] === brand.toLowerCase()
    && (!cited || [source, brand].some(name => claimText(name) === claimText(cited)));
  if (direct) return { source, issuer: brand.toLowerCase() };
  const citedBrand = cited?.split(/\s+/)[0]?.toLowerCase();
  return citedBrand?.length >= 4 ? { source: cited, issuer: citedBrand, attribution_only: true } : null;
}

function generalEvidence(text, item) {
  const cohort = cohortOutlook(text);
  const retail = retailAmounts(text);
  const issuer = cohort || retail.length ? researchIssuer(item, text) : null;
  if ((cohort || retail.length) && !issuer) return null;
  if (cohort && Number(cohort.year) > new Date(item.published_at).getUTCFullYear()
      && !/\b(?:if|could|might|would|not|may)\b/i.test(text) && !contradictsUsScope({ title: item.title, evidence: text })) {
    const us = US_SCOPE_RE.test(text) || editorFactEvidenceReferences(item).slice(1, 3).some(row =>
      /\b(?:births?|babies (?:were )?born)\b/i.test(row.text) && US_SCOPE_RE.test(row.text));
    return { type: 'cohort_outlook', ...issuer, scope: us ? 'national' : 'unspecified', ...cohort };
  }
  if (uncertainChange.test(text) || forecast.test(text)) return null;
  if (retail.length) {
    const period = reportPeriods(text, item)[0]?.period;
    const us = (US_SCOPE_RE.test(text) || (US_SCOPE_RE.test(item.title) && /\bretail\b/i.test(item.title)))
      && !contradictsUsScope({ title: item.title, evidence: text });
    if (!period || !us) return null;
    const storeTraffic = /\bstore (?:foot )?traffic\b/i.test(text)
      || (/\bretail\b/i.test(item.title) && /\bfoot traffic\b/i.test(item.title)
        && editorFactEvidenceReferences(item).some(row => /\bstore (?:(?:foot )?traffic|visits)\b/i.test(row.text)));
    return { type: 'retail_change', ...issuer, period, scope: 'national', measures: retail, store_traffic: storeTraffic };
  }
  const concepts = substantiveConcepts(text);
  if (!concepts.length) return null;
  if (quantities(text, 'en').length || (hasAction(text) && exactNames(text).length)) return { type: 'reported_fact' };
  return null;
}

function qualifiedStatement(text, evidence) {
  const normalized = text.normalize('NFKC').replace(/\s+/g, '').replace(/[。.]$/u, '');
  const split = normalized.indexOf(',');
  if (split < 0) return [];
  // This is a translation of the publisher label, not a substitute publisher.
  const names = [evidence.source.replace(/\s+/g, ''), evidence.source.split(/\s+/)[0]];
  if (/^Colliers(?:\s|$)/i.test(evidence.source)) names.push('高力国际');
  const intro = normalized.slice(0, split), cites = /^(?:根据|据)/u.test(intro);
  const prefix = intro.replace(/^(?:根据|据)/u, '');
  const attributed = (expression, allowBare = false) => names.some(name => prefix.toLowerCase().startsWith(name.toLowerCase())
    && (expression.test(prefix.slice(name.length)) || (allowBare && cites && prefix.length === name.length)));
  const claim = normalized.slice(split + 1);
  if (evidence.type === 'cohort_outlook') {
    const match = claim.match(cohortClaim);
    if (!match || !attributed(namedStudy)) return [];
    const [, year, country, age, direction] = match;
    if ((country && evidence.scope !== 'national') || year !== evidence.year || age !== evidence.age
        || termMatches(direction, change)[0]?.key !== evidence.direction) return [];
    return [{ ...evidence }];
  }
  if (!attributed(reportIntro, true)) return [];
  const readings = claim.split(',').map(part => part.replace(retailDate, '').replace(/^(?:美国|全美)/u, '').match(retailReading));
  if (readings.some(reading => !reading)) return [];
  const measures = readings.map(([, label, basis, direction, value]) => ({
    subject: Object.keys(retailLabels).find(key => new RegExp('^' + retailLabels[key] + '$', 'u').test(label)),
    basis: ({ 同比: 'yoy', 环比: 'mom', 周环比: 'wow' })[basis] || 'level',
    direction: termMatches(direction, change)[0]?.key,
    value: String(Number(value))
  }));
  return measures.every(row => evidence.measures.some(original =>
    ['subject', 'value', 'direction', 'basis'].every(key => original[key] === row[key]))) ? measures : [];
}

function qualifiedFacts(evidence, text) {
  if (!evidence || evidence.type === 'reported_fact') return [];
  const series = evidence.type + ':' + evidence.issuer;
  const { scope } = evidence;
  const accepted = text ? qualifiedStatement(text, evidence)
    : evidence.type === 'retail_change' ? evidence.measures : [evidence];
  return uniqueFacts(accepted.map(row => evidence.type === 'retail_change'
    ? { series, scope, period: evidence.period, metric: row.subject, basis: row.basis, value: row.value, unit: 'percent', direction: row.direction }
    : { series, scope, period: row.year, metric: 'people-reaching-age', basis: 'after', value: row.age, unit: 'age', direction: row.direction }));
}

function qualifiedTemplate(claim, language, facts = qualifiedFacts(claim)) {
  const { source } = claim;
  if (claim.type === 'cohort_outlook') {
    const { year, age, direction, scope } = claim;
    return language === 'zh'
      ? source + ' 的人口分析显示，' + year + ' 年后' + (scope === 'national' ? '美国' : '') + '每年年满 ' + age + ' 岁的人数将进入长期' + (direction === 'down' ? '下降' : '增长') + '阶段。'
      : source + ' projects that the number of people reaching age ' + age + ' will start a long ' +
        (direction === 'down' ? 'decline' : 'increase') + ' after ' + year + '.';
  }
  const [year, month] = claim.period.split('-');
  const labels = {
    retail_sales: ['零售额', 'retail sales'],
    core_retail_sales: ['核心零售额', 'core retail sales'],
    retail_visits: ['门店客流量', 'foot traffic']
  };
  if (language === 'zh') return source + ' 报告显示，' + year + ' 年 ' + Number(month) + ' 月美国' + facts.map(fact =>
    labels[fact.metric][0] + (({ yoy: '同比', mom: '环比', wow: '周环比' })[fact.basis] || '')
    + (fact.direction === 'up' ? '增长' : '下降') + ' ' + fact.value + '%').join('，同期') + '。';
  const details = facts.map(fact => labels[fact.metric][1] + (fact.direction === 'up' ? ' rose ' : ' fell ') + fact.value + '%'
    + (({ yoy: ' year over year', mom: ' month over month', wow: ' week over week' })[fact.basis] || ''));
  return source + ' reports that U.S. ' + details[0] + ' in ' + months[Number(month) - 1] + ' ' + year
    + (details.length > 1 ? ', while ' + details.slice(1).join(', and ') : '') + '.';
}

function matchesQualifiedClaim(text, quote, item, evidence) {
  if (!evidence || evidence.attribution_only || unsupportedClaim.test(text) || !/[\p{Script=Han}]/u.test(text)) return false;
  if (evidence.type === 'cohort_outlook') return qualifiedFacts(evidence, text).length > 0;
  if (uncertainChange.test(text)) return false;
  const times = periods(text, item.published_at, 'zh');
  if (!times.every(({ period }) => reportPeriods(quote, item).some(original => original.period === period))) return false;
  if (evidence.type === 'retail_change') return times.length > 0 && qualifiedFacts(evidence, text).length > 0;
  if (!matchesGeneralClaim(text, quote)) return false;
  const original = quantities(quote, 'en');
  return quantities(text, 'zh').every(row => original.some(source =>
    row.value === source.value && row.unit === source.unit && row.basis === source.basis
    && (!source.direction || source.direction === row.direction || (row.basis === 'level' && !row.direction))));
}

export const DAILY_NEW_FACT_FIELDS = ['new_fact_evidence_id', 'new_fact_zh'];

export function dailyReportCandidatePrompt(item) {
  const profile = item.daily_report_facts;
  if (!profile?.required) return {};
  return { new_fact_required: true, ...(profile.covered.length ? { already_reported_facts: profile.covered } : {}),
    new_fact_options: profile.choices.map(({ id, text, atoms, claim }) => ({ id, text, ...(atoms.length ? { facts: atoms } : {}),
      ...(claim && claim.type !== 'reported_fact' ? { claim, claim_zh_example: qualifiedTemplate(claim, 'zh') } : {}) })) };
}

function resolveChoice(item, decision, profile) {
  if (!profile?.required || !profile.choices.length) return null;
  const option = profile.choices.find(row => row.id === decision.new_fact_evidence_id);
  const text = typeof decision.new_fact_zh === 'string' ? decision.new_fact_zh.trim() : '';
  if (!option || [...text.replace(/\s/g, '')].length < 8 || [...text].length > 180) return null;
  const fact = option.atoms.find(row => mentionsFact(text, row, item.published_at) && (!row.revised || revision.test(text))) || null;
  const supported = option.atoms.length ? Boolean(fact)
    : option.claim ? matchesQualifiedClaim(text, option.text, item, option.claim) : matchesGeneralClaim(text, option.text);
  if (!supported) return null;
  const claimFacts = qualifiedFacts(option.claim, text);
  return { evidence_id: option.id, evidence: option.text, claim_zh: text, fact,
    ...(option.claim ? { claim_type: option.claim.type } : {}),
    ...(claimFacts.length ? { claim_facts: claimFacts, claim_en: qualifiedTemplate(option.claim, 'en', claimFacts) } : {}), covered: profile.covered };
}

export function dailyReportDecisionProblems(item, decision) {
  const profile = item?.daily_report_facts;
  if (!decision.keep || decision.importance < 3 || !profile?.required || !profile.choices.length || resolveChoice(item, decision, profile)) return [];
  return [{ error: 'Missing or inaccurate evidenced new fact for ' + item.id, related_fields: DAILY_NEW_FACT_FIELDS }];
}

function rejectDecision(decision) {
  return { ...decision, keep: false, importance: 1, section: null, tags: [], duplicate_of: null };
}

export function applyDailyReportFacts(items, decisions, recent) {
  const source = new Map(items.map(item => [item.id, item])), history = publishedFacts(recent), accepted = [];
  const exclusions = [];
  const byId = new Map(decisions.map(decision => [decision.id, decision]));
  const order = decisions.filter(row => row.keep && row.importance >= 3 && !row.duplicate_of).sort((a, b) => {
    const first = source.get(a.id), second = source.get(b.id);
    return Number(first.late_discovery || false) - Number(second.late_discovery || false)
      || Number(!!second.is_research) - Number(!!first.is_research) || b.importance - a.importance;
  });
  for (const decision of order) {
    const item = source.get(decision.id);
    if (isFallbackRate(item)) continue;
    const profile = item.daily_report_facts || evidenceProfile(item, history);
    const withinIssue = evidenceProfile(item, [...history, ...accepted], profile.rows);
    const required = profile.required || withinIssue.required;
    let choice = resolveChoice(item, decision, profile);
    if (choice?.fact && !withinIssue.choices.some(row => row.id === choice.evidence_id && row.atoms.some(atom => sameFact(atom, choice.fact)))) choice = null;
    if (choice?.claim_facts?.length && freshFacts(choice.claim_facts, [...history, ...accepted], choice.evidence).length !== choice.claim_facts.length) choice = null;
    if (required && !choice && !profile.required) {
      const option = withinIssue.choices.find(row => row.atoms.length);
      if (option) choice = { evidence_id: option.id, evidence: option.text, claim_zh: null, fact: option.atoms[0], covered: withinIssue.covered };
    }
    if (required && !choice) {
      byId.set(decision.id, rejectDecision(decision));
      exclusions.push({ id: decision.id, reason: withinIssue.covered.length ? 'covered_report_facts' : 'backfill_without_evidenced_new_fact' });
      continue;
    }
    if (choice) byId.set(decision.id, { ...decision, daily_fact: { ...choice, covered: withinIssue.covered } });
    else if (withinIssue.covered.length) byId.set(decision.id, { ...decision, prior_report_facts: withinIssue.covered });
    accepted.push(...(choice?.fact ? [choice.fact] : choice?.claim_facts || profile.principal));
  }
  return { decisions: decisions.map(decision => byId.get(decision.id)), exclusions };
}

function citesBoundSubject(text, binding, language, alone = false) {
  if (binding.claim_type === 'cohort_outlook') {
    const { period } = binding.claim_facts[0];
    const relevant = language === 'zh'
      ? /(?:年满|达到)\s*\d+\s*岁|\d+\s*岁(?:人群|人口)/u.test(text) : cohortSubject.test(text);
    const cohort = language === 'zh' ? /出生|队列|年轻人口/u.test(text) : /\b(?:births?|cohort|young adults)\b/i.test(text);
    const demand = language === 'zh'
      ? /(?:公寓|租赁住房|租房)需求[^。；!?]{0,18}(?:下降|下滑|减少|萎缩|增长|上升)/u.test(text)
      : /\b(?:apartment|rental(?: housing)?) demand\b[^.!?]{0,45}\b(?:declin\w*|shrink\w*|fall\w*|fell|ris\w*|grew|grow\w*|drop\w*|weaken\w*)/i.test(text);
    return relevant || ((cohort || demand) && text.includes(period)) || (alone && demand);
  }
  const subject = language === 'zh' ? /零售(?:销售)?额|客流/u.test(text) : termMatches(text, retailSubjects).length > 0;
  const values = quantities(text, language).filter(row => row.unit === 'percent');
  return subject && values.length > 0 && (alone || values.some(row => binding.claim_facts.some(fact => fact.value === row.value)));
}

function statementIdentity(text, evidence, language = 'zh') {
  let statement = String(text || '').normalize('NFKC').toLowerCase().trim();
  if (evidence?.type === 'retail_change') {
    if (language === 'en' && evidence.store_traffic) statement = statement.replace(/(\b(?:u\.s\.|while|and)\s+)store\s+(?=foot\s+traffic\b)/g, '$1');
    if (language === 'zh') statement = statement.replace(/^(?:根据|据)([^,]+),/u, '$1报告显示,');
  }
  return statement.replace(/(?<![\d.])\s+|\s+(?![\d.])/gu, '').replace(/[。.!?]+$/u, '');
}

function assertQualifiedSummary(summary, items) {
  const qualified = items.filter(item => item.daily_fact?.claim_facts?.length);
  if (!qualified.length) return;
  for (const sentence of summary?.sentences || []) {
    const refs = new Set(sentence.item_ids || []);
    for (const item of qualified.filter(row => refs.has(row.id))) {
      const binding = item.daily_fact, original = generalEvidence(binding.evidence, item);
      const chinese = String(sentence.text || '').split(splitClaims).filter(part => part.trim());
      const english = String(sentence.text_en || '').split(splitClaims).filter(part => part.trim());
      const zhMatches = chinese.filter(text => citesBoundSubject(text, binding, 'zh', refs.size === 1));
      const enMatches = english.filter(text => citesBoundSubject(text, binding, 'en', refs.size === 1));
      if (!zhMatches.length && !enMatches.length) continue;
      const zhFacts = uniqueFacts(zhMatches.flatMap(text => qualifiedFacts(original, text)));
      if (!original || !zhFacts.length || !enMatches.length
          || zhMatches.some(text => !matchesQualifiedClaim(text, binding.evidence, item, original))
          || zhFacts.some(fact => !binding.claim_facts.some(bound => sameFact(bound, fact)))
          || enMatches.some(text => statementIdentity(text, original, 'en')
            !== statementIdentity(qualifiedTemplate(original, 'en', zhFacts), original, 'en'))) {
        throw new LlmError('Executive summary must preserve the evidenced new fact in both languages: ' + item.id);
      }
    }
  }
}

export function assertRenderedDailyFact(item, rendered = item) {
  const binding = item.daily_fact;
  if (!binding) return;
  const { evidence_id: id, evidence, claim_zh: claim, claim_type: claimType, claim_facts: boundFacts, fact } = binding;
  const option = sourceRows(item).find(row => row.id === id && row.text === evidence);
  const headline = String(rendered.title_zh || '');
  const core = chineseCardClaims(rendered);
  const phrase = claimText(claim);
  const sourceFact = fact && option?.atoms.find(row => sameFact(row, fact) && row.revised_period === fact.revised_period);
  const special = claimType === 'cohort_outlook' || claimType === 'retail_change';
  const qualified = option && claimType && generalEvidence(evidence, item);
  const sameStatement = text => statementIdentity(text, qualified) === statementIdentity(claim, qualified);
  const written = !!fact || !claim || (special
    ? [headline, ...String(rendered.summary_zh || '').split(/[。！？!?]/u)].some(sameStatement)
    : core.some(text => claimText(text).includes(phrase) && (!claimType || !unsupportedClaim.test(text))));
  const sourceFacts = special && claim ? qualifiedFacts(qualified, claim) : [];
  const supported = fact ? sourceFact && core.some(text => mentionsFact(text, sourceFact, item.published_at) && (!sourceFact.revised || revision.test(text)))
    : option && claim && (claimType ? matchesQualifiedClaim(claim, evidence, item, qualified)
      && (!special || (sourceFacts.length && boundFacts?.length === sourceFacts.length
        && sourceFacts.every(original => boundFacts.some(saved => sameFact(original, saved)))))
      : matchesGeneralClaim(claim, evidence));
  const hasOld = text => binding.covered?.some(prior => mentionsFact(text, prior, item.published_at, 'zh', { looseBasis: true }));
  const hasNew = text => fact ? mentionsFact(text, fact, item.published_at) : special ? sameStatement(text) : claimText(text).includes(phrase);
  const badHeadline = special && boundFacts?.length && citesBoundSubject(headline, binding, 'zh', true)
    && !sameStatement(headline);
  if (!written || !supported || badHeadline || (hasOld(headline) && !hasNew(headline))) {
    throw new LlmError('Card must present its evidenced new fact in the headline or summary: ' + item.id);
  }
}

function firstClauses(text) {
  return String(text || '').split(splitClaims).flatMap(sentence => sentence.split(/，\s*(?=(?:据|另据|同时|此外|另外|随后|而|但|此前|NAR|Redfin|Realtor\.com|RealPage|Zillow|房地美))|,\s+(?=(?:while|whereas|but|and|before|after|separately|NAR|Redfin|Realtor\.com|RealPage|Zillow|Freddie Mac)\b)/i));
}

export function assertFreshSummaryLead(summary, items) {
  assertQualifiedSummary(summary, items);
  const lead = summary?.sentences?.[0];
  if (!lead) return;
  const named = new Set(lead.item_ids || []), cited = items.filter(item => named.has(item.id));
  const archived = cited.filter(isArchiveRate);
  const known = items.flatMap(item => [...(item.daily_fact?.covered || []), ...(item.prior_report_facts || [])].map(fact => ({ fact, published: item.published_at })));
  if (!known.length && !archived.length) return;
  if (archived.length && archived.length === cited.length) {
    if (items.length === 1 && lead.text === ARCHIVED_RATE_SUMMARY_LEAD.text && lead.text_en === ARCHIVED_RATE_SUMMARY_LEAD.text_en) return;
    throw new LlmError('Executive summary cannot lead with only an archived mortgage rate');
  }
  for (const [field, language] of [['text', 'zh'], ['text_en', 'en']]) {
    const clauses = firstClauses(lead[field]).filter(clause => clause.trim());
    for (const clause of clauses) {
      const repeats = known.some(({ fact, published }) => mentionsFact(clause, fact, published, language, { looseBasis: true }));
      const archivedRate = archived.some(item => /Freddie Mac|房地美|房贷利率|按揭(?:平均|固定)?利率|mortgage rates?/i.test(clause)
        && quantities(clause, language).some(row => row.unit === 'percent' && quantities(item.title + ' ' + item.evidence_quote + ' ' + String(item.description || '').slice(0, 450), 'en')
          .some(rate => rate.unit === 'percent' && rate.value === row.value)));
      const novel = cited.some(item => item.daily_fact?.fact && mentionsFact(clause, item.daily_fact.fact, item.published_at, language));
      if (repeats) throw new LlmError('Executive summary cannot lead with a recently reported fact (' + field + ')');
      if (archivedRate) throw new LlmError('Executive summary cannot lead with an archived mortgage rate (' + field + ')');
      if (novel || clause.trim().length > (language === 'zh' ? 14 : 35)) break;
    }
  }
}

export function assertDailyFactPolicy(issue, recent = []) {
  const history = publishedFacts(recent), seen = [];
  for (const item of issue.items) {
    if (isFallbackRate(item)) continue;
    const includeQualified = !!item.daily_fact?.claim_facts?.length
      || [...history, ...seen].some(fact => /^(?:cohort_outlook|retail_change):/.test(fact.series));
    const previousQualified = seen.filter(fact => /^(?:cohort_outlook|retail_change):/.test(fact.series));
    const profile = evidenceProfile(item, [...history, ...previousQualified], sourceRows(item), includeQualified);
    const covered = profile.covered;
    if ((profile.required || (Number.isFinite(issue.window?.lower) && item.published_at < issue.window.lower && !item.rate_fallback_origin))
        && !item.daily_fact) throw new LlmError('Daily story lacks evidenced new fact: ' + item.id);
    const binding = item.daily_fact;
    if (binding) {
      assertRenderedDailyFact({ ...item, daily_fact: { ...binding, covered: uniqueFacts([...covered, ...(binding.covered || [])]) } });
      const bound = binding.fact ? [binding.fact] : binding.claim_facts || [];
      if (freshFacts(bound, [...history, ...seen], binding.evidence).length !== bound.length) {
        throw new LlmError('Daily story new fact was already covered: ' + item.id);
      }
    }
    const written = reportFacts(item);
    const repeated = written.filter(fact => profile.principal.some(principal => sameFact(principal, fact)) && (seen.some(prior => sameFact(fact, prior)) || covered.some(prior => sameFact(fact, prior))));
    if (repeated.length && !written.some(fact => !repeated.some(prior => sameFact(fact, prior))) && !binding?.fact) {
      throw new LlmError('Repeated daily report without an evidenced new fact: ' + item.id);
    }
    seen.push(...written, ...(binding?.fact ? [binding.fact] : []));
  }
  const items = issue.items.map(item => {
    const covered = evidenceProfile(item, history, sourceRows(item), !!item.daily_fact?.claim_facts?.length).covered;
    return covered.length ? { ...item, prior_report_facts: uniqueFacts([...covered, ...(item.prior_report_facts || [])]) } : item;
  });
  assertFreshSummaryLead(issue.executive_summary, items);
}
