import { dailyView, eventSourceLink, makeDailyEventMarketPlan } from './daily-cards.mjs?v=2026-12-18-events-r2';
// 数据：/data/latest.json + /data/YYYY-MM-DD.json + /data/dates.json (静态 JSON, GitHub Actions cron 生成)

const $ = (id) => document.getElementById(id);
const newsList = $('newsList');
const filterbar = $('filterbar');
const datestrip = $('datestrip');
const updatedEl = $('updated');
const refreshBtn = $('refreshBtn');
const langSeg = $('langSeg');
const calendarDialog = $('calendarDialog');
const calGrid = $('calGrid');
const calTitle = $('calTitle');
const calPrev = $('calPrev');
const calNext = $('calNext');
const calClose = $('calClose');
const digestTabs = $('digestTabs');
const windowBanner = $('windowBanner');
const themesBlock = $('themesBlock');

let currentMode = 'daily'; // 'daily' | 'weekly' | 'monthly'

function digestDataUrl(mode, period) {
  // `period` is optional: weekly = "YYYY-MM-DD" period_start, monthly = "YYYY-MM" label.
  // Without period, return /latest.json which always points to the most recent published period.
  if (mode === 'weekly')  return period ? `/data/weekly/${period}.json`  : '/data/weekly/latest.json';
  if (mode === 'monthly') return period ? `/data/monthly/${period}.json` : '/data/monthly/latest.json';
  return period ? `/data/${encodeURIComponent(period)}.json` : '/data/latest.json';
}

function initialMode() {
  const h = (location.hash || '').replace('#', '');
  return ['weekly', 'monthly'].includes(h) ? h : 'daily';
}

// ========== i18n ==========
const I18N = {
  zh: {
    tagline: 'Housing news, data and research',
    cron_info: '北京可读目标：日报 09:00；周报周一 15:00；月报月初首个工作日 16:00',
    contact_label: '纠错与线索',
    sources_label: '采集检查通过 ',
    updated_prefix: '更新于 ',
    timezone_label: '北京',
    loading: '加载中…',
    section_empty: '本期暂无已入选内容',
    no_filter_match: '该 filter 下暂无新闻',
    load_failed: '加载失败',
    load_failed_hint: '请重试，或选择其他日期／期刊。',
    history_unavailable: '目录读取失败',
    history_unavailable_hint: '保留已知日期，点击刷新可重试。',
    archive_missing: p => `该期归档暂不可读取：${p}`,
    source_excerpt: '原文节选',
    event_attribution: { primary: '主要来源', supporting: '补充来源', hard_data: '硬数据来源', excerpt: '主要来源节选' },
    excerpt_unavailable: '本条暂无可核验原文节选，请查看原文。',
    outlook_title: '未来 30 天前瞻',
    hard_data: {
      title: '硬数据', released: '已公布', published: '已发布', pending: '待核实',
      confirmed_late: '本期补证', discrepancy: '与官方数据不一致',
      adopted_actual: '本期采用官方值', official_release: '官方原文', calendar_note: '汇通前值可能与本次官方修订值不同。',
      actual: '实际值', previous: '前值', forecast: '预测', period: '统计期',
      source: '出处', unit: '单位', scheduled: '计划发布时间（北京）',
      scheduled_day: '计划发布日期（时刻未确认）',
      partial: '本期部分数据来源或发布值待核实。',
      unavailable: '本期暂无法核实官方发布数据。',
      empty: '本期未收录指标发布。',
      review_fallback: '终审回退，保留已通过校验的成稿。',
      review_skipped: '本期跳过终审，保留已通过校验的成稿。',
      rate_published: date => '房贷利率采用此前报价，原发布日期为 ' + date + '（美东）。',
      rate_archive: date => '房贷利率采用此前报价，原归档期号为 ' + date + '。',
      rate_fallback: '房贷利率采用此前报价。',
    },
    invalid_data: '期刊数据与所选类型或日期不符',
    cal_more: '更早',
    cal_close: '关闭',
    cal_legend_has: '有报告',
    cal_title: (y, m) => `${y} 年 ${m + 1} 月`,
    weekdays: ['一', '二', '三', '四', '五', '六', '日'],
    sec: {
      national: '全国住宅市场',
      sunbelt: 'Sunbelt 住宅',
      btr: '全国 BTR / SFR',
      cre: '全国 CRE',
      institutional: '全国机构资本',
    },
    sec_desc: {
      national: '全国住宅市场、宏观利率、政策、NAR / Realtor / Zillow / Calculated Risk',
      sunbelt: 'Sun Belt 各州住宅与租赁市场',
      btr: 'Build-to-Rent / Single-Family Rental',
      cre: '办公 / 工业 / 数据中心 / 仓储 / 多户 / 酒店等 CRE',
      institutional: 'PE / REIT 募资、并购、IPO、机构持仓',
    },
    filters: {
      __all: '全部', 'btr-sfr': 'BTR/SFR', multifamily: '多户', office: '办公',
      industrial: '工业', 'data-center': '数据中心', 'sun-belt': 'Sun Belt',
      institutional: '机构', rates: '利率', policy: '政策',
    },
    impact: { 'long-pos': '长期利好', 'short-pos': '短期利好', neutral: '中性', 'short-neg': '短期利空', 'long-neg': '长期利空' },
    importance_title: '重要性',
    extended_pill: '扩窗',
    extended_title: '今日 US 房产媒体发稿少（周末或美国假期），此条来自更早的时间窗，以保持栏目完整。',
    tab_daily: '日报',
    tab_weekly: '周报',
    tab_monthly: '月报',
    themes_weekly_title: '本周主线',
    themes_monthly_title: '本月主线',
    window_banner: (h) => `本期汇总 ${h} 小时内的新闻与研究；周一合并周末，截稿后的消息进入下一期。`,
    window_banner_holiday_window: (h, label) => `本期汇总 ${h} 小时，窗口包含${label}，假日期间通常发稿较少。`,
    window_banner_holiday_today: (name, n, rec) => `本期窗口包含美国联邦假期 ${name}，假日期间通常发稿较少${rec ? `（后续正常工作日，如 ${rec} 起通常逐步恢复）` : ''}。${n > 0 ? `本期含 ${n} 条来自更早时间窗。` : ''}`,
    window_banner_holiday_shoulder: (name, n, rec) => `前一日为美国联邦假期 ${name}，假日期间通常发稿较少${rec ? `（后续正常工作日，如 ${rec} 起通常逐步恢复）` : ''}。${n > 0 ? `本期含 ${n} 条来自更早时间窗。` : ''}`,
    period_label_week: '周',
    period_label_month: '月',
    period_month_suffix: '',
    period_empty: '暂无历史',
    monthly_not_yet: '月报暂未发布',
    monthly_not_yet_hint: '月报覆盖上一个完整美东自然月，目标在次月首个工作日北京 16:00 前可读。',
  },
  en: {
    tagline: 'Housing news, data and research',
    cron_info: 'Published weekdays · Weekly on Mondays · Monthly on the first weekday',
    contact_label: 'Corrections & Tips',
    sources_label: 'Sources checked ',
    updated_prefix: 'Updated ',
    timezone_label: 'ET',
    loading: 'Loading…',
    section_empty: 'No selected items in this issue',
    no_filter_match: 'No items matching filter',
    load_failed: 'Failed to load',
    load_failed_hint: 'Try again or choose another date or digest.',
    history_unavailable: 'History unavailable',
    history_unavailable_hint: 'Known dates are retained. Refresh to try again.',
    archive_missing: p => `This archive is unavailable: ${p}`,
    source_excerpt: 'Source excerpt',
    event_attribution: { primary: 'Primary source', supporting: 'Additional sources', hard_data: 'Hard data sources', excerpt: 'Primary source excerpt' },
    excerpt_unavailable: 'No verified excerpt is available. Read the original article.',
    outlook_title: '30-day outlook',
    hard_data: {
      title: 'Hard data', released: 'Released', published: 'Published', pending: 'Pending verification',
      confirmed_late: 'Confirmed late', discrepancy: 'Disagrees with official data',
      adopted_actual: 'This issue uses the official value', official_release: 'Official release', calendar_note: 'Previous figures from FX678 may differ from official revisions.',
      actual: 'Actual', previous: 'Previous', forecast: 'Forecast', period: 'Period',
      source: 'Source', unit: 'Unit', scheduled: 'Scheduled (ET)',
      scheduled_day: 'Scheduled date (time unconfirmed)',
      partial: 'Some sources or release values are pending verification.',
      unavailable: 'Official releases could not be verified for this issue.',
      empty: 'This issue has no recorded releases.',
      review_fallback: 'Final review fell back to the validated draft.',
      review_skipped: 'Final review was skipped. The validated draft was retained.',
      rate_published: date => 'Mortgage rates use a previous quote, originally published on ' + date + ' (ET).',
      rate_archive: date => 'Mortgage rates use a previous quote from the ' + date + ' archive.',
      rate_fallback: 'Mortgage rates use a previous quote.',
    },
    invalid_data: 'The issue does not match the requested type or period',
    cal_more: 'More',
    cal_close: 'Close',
    cal_legend_has: 'Published issues',
    cal_title: (y, m) => `${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][m]} ${y}`,
    weekdays: ['M', 'T', 'W', 'T', 'F', 'S', 'S'],
    sec: {
      national: 'U.S. Housing Market',
      sunbelt: 'Sun Belt Housing',
      btr: 'BTR / SFR',
      cre: 'Commercial Real Estate',
      institutional: 'Institutional Capital',
    },
    sec_desc: {
      national: 'Home prices, sales, mortgage rates and policy',
      sunbelt: 'Local sales and rental trends',
      btr: 'Build-to-Rent / Single-Family Rental',
      cre: 'Office / Industrial / Data Center / Multifamily / Hotel',
      institutional: 'PE / REIT fundraising, M&A, IPO, holdings',
    },
    filters: {
      __all: 'All', 'btr-sfr': 'BTR/SFR', multifamily: 'Multifamily', office: 'Office',
      industrial: 'Industrial', 'data-center': 'Data Center', 'sun-belt': 'Sun Belt',
      institutional: 'Institutional', rates: 'Rates', policy: 'Policy',
    },
    impact: { 'long-pos': 'Long-term ↑', 'short-pos': 'Short-term ↑', neutral: 'Neutral', 'short-neg': 'Short-term ↓', 'long-neg': 'Long-term ↓' },
    importance_title: 'Importance',
    extended_pill: 'Earlier coverage',
    extended_title: 'This story appeared before the current reporting period.',
    tab_daily: 'Daily',
    tab_weekly: 'Weekly',
    tab_monthly: 'Monthly',
    themes_weekly_title: 'Weekly themes',
    themes_monthly_title: 'Monthly themes',
    window_banner: (h) => `This edition covers ${h} hours. Monday’s edition includes the weekend. Later releases appear in the next edition.`,
    window_banner_holiday_window: (h, label) => `This ${h}-hour window includes ${label}. Fewer reports typically come out over a holiday.`,
    window_banner_holiday_today: (name, n, rec) => `This edition covers ${name || 'a U.S. federal holiday'}. Coverage may be lighter${rec ? ` until around ${rec}` : ''}.${n ? ` We included ${n} earlier ${n === 1 ? 'story' : 'stories'}.` : ''}`,
    window_banner_holiday_shoulder: (name, n, rec) => `Yesterday was ${name || 'a U.S. federal holiday'}. Coverage may be lighter${rec ? ` until around ${rec}` : ''}.${n ? ` We included ${n} earlier ${n === 1 ? 'story' : 'stories'}.` : ''}`,
    period_label_week: 'Wk',
    period_label_month: 'Mo',
    period_month_suffix: '',
    period_empty: 'No issues yet',
    monthly_not_yet: 'Monthly digest not yet published',
    monthly_not_yet_hint: 'The monthly digest covers the previous calendar month in Eastern Time and is published on the first weekday of the new month.',
  },
};

const LANG_STORAGE_KEY = 'us-housing-lang';
let currentLang = 'en';
let languageChosenManually = false;
const t = () => I18N[currentLang]; // 当前语言字典快捷方式

function shouldCheckRegionalLanguage() {
  let saved;
  try { saved = localStorage.getItem(LANG_STORAGE_KEY); }
  catch { /* An unavailable store has no saved preference. */ }
  if (saved === 'en' || saved === 'zh') {
    currentLang = saved;
    return false;
  }
  const systemLanguage = navigator.languages?.[0] || navigator.language || '';
  if (/^zh(?:-|$)/i.test(systemLanguage)) {
    currentLang = 'zh';
    return false;
  }
  return true;
}

async function applyRegionalLanguage() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 2500);
  let locale;
  try {
    const response = await fetch('/api/locale', {
      cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
    });
    if (!response.ok) return;
    locale = await response.json();
  } catch { return; }
  finally { clearTimeout(timeout); }
  if (!controller.signal.aborted && !languageChosenManually && locale?.language === 'zh') {
    currentLang = 'zh';
    applyLanguage();
  }
}

const STORAGE_KEY = 'us-housing-active-tag';
let currentData = null;
let loadSerial = 0, activeLoad = null, loadStatus = 'loading', loadFailure = null;
const indexFailures = { daily: false, weekly: false, monthly: false };
let activeTag = '__all';
try { activeTag = sessionStorage.getItem(STORAGE_KEY) || activeTag; } catch { /* Private browsing. */ }
let availableDates = new Set();
let selectedDate = null;
let calendarMonth = null;
// Weekly/monthly period navigation
let weeklyPeriods = [];     // ["2026-05-18", ...] — period_start of each saved issue (legacy ET / current Beijing), sorted asc
let monthlyPeriods = [];    // ["2026-05", ...] — YYYY-MM, sorted asc
let selectedWeekly = null;  // currently displayed period_start (weekly mode)
let selectedMonthly = null; // currently displayed YYYY-MM (monthly mode)

// ========== 工具 ==========
const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
const todayBeijingKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const dateKey = (y, m0, d) => `${y}-${pad2(m0 + 1)}-${pad2(d)}`;
const parseKey = (k) => {
  const [y, m, d] = k.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
// 周日为 0 索引（Date.getUTCDay() 返回 0=Sun, 1=Mon, ..., 6=Sat）
// i18n weekdays 数组按周一开始（中文/英文都是周一一周首）— 用 weekdayLabel(idx) 取
function weekdayLabel(jsDay) {
  // jsDay: 0=Sun ... 6=Sat → 周一首索引
  const idx = jsDay === 0 ? 6 : jsDay - 1;
  return t().weekdays[idx];
}

function articleDate(item) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(item.published_date || '') ? item.published_date : null;
  const validTime = Number.isFinite(item.published_at) && item.published_at > 0;
  const label = day || (validTime ? new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(item.published_at) : '');
  const exact = item.date_precision === 'timestamp' && validTime;
  const title = exact
    ? (currentLang === 'zh' ? '原文发布时间（美东）：' : 'Original publication time (ET): ') + new Intl.DateTimeFormat(currentLang === 'zh' ? 'zh-CN' : 'en-US', {timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'short'}).format(item.published_at)
    : (currentLang === 'zh' ? '原文发布日期；具体时刻未确认' : 'Original publication date; exact time unconfirmed');
  return {label,title};
}

function periodWindowText(data) {
  const w=data.window,zone=w?.timezone || (data.kind === 'monthly' ? 'America/New_York' : null);
  const prefix=currentLang === 'zh' ? '覆盖：' : 'Coverage: ';
  if(w && Number.isFinite(w.lower) && Number.isFinite(w.upper) && ['Asia/Shanghai','America/New_York'].includes(zone)) {
    const timeZone=currentLang === 'zh' ? zone : 'America/New_York';
    const format=ms=>new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(ms).replace(',','');
    const name=timeZone === 'Asia/Shanghai' ? '北京' : (currentLang === 'zh' ? '美东' : 'ET');
    return prefix+format(w.lower)+' '+(currentLang === 'zh' ? '至' : 'to')+' '+format(w.upper)+(currentLang === 'zh' ? '（'+name+'）' : ' ('+name+')');
  }
  return data.period_start && data.period_end ? prefix+data.period_start+' '+(currentLang === 'zh' ? '至' : 'to')+' '+data.period_end : '';
}

// "2026-05-28" → zh "5/28 (周四)" | en "5/28 (Thu)". Null in → null out.
function formatBjRecoveryDate(iso) {
  if (!iso) return null;
  const d = new Date(iso + 'T12:00:00Z');
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  const dowZh = ['周日','周一','周二','周三','周四','周五','周六'][d.getUTCDay()];
  const dowEn = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getUTCDay()];
  return currentLang === 'en' ? `${m}/${day} (${dowEn})` : `${m}/${day} (${dowZh})`;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ========== 渲染：tag chip ==========
// 固定 filter 集 — 行业惯例 + BTR 视角的核心 9 个 tag
// 每天稳定显示，count = 当天数据中匹配的条数；count=0 时灰色 disabled 但保留 chip
const FIXED_FILTERS = [
  { id: '__all',         label: '全部' },
  { id: 'btr-sfr',       label: 'BTR/SFR' },
  { id: 'multifamily',   label: '多户' },
  { id: 'office',        label: '办公' },
  { id: 'industrial',    label: '工业' },
  { id: 'data-center',   label: '数据中心' },
  { id: 'sun-belt',      label: 'Sun Belt' },
  { id: 'institutional', label: '机构' },
  { id: 'rates',         label: '利率' },
  { id: 'policy',        label: '政策' },
];

const SUNBELT_GEOS = new Set(['sun-belt', 'texas', 'dfw', 'houston', 'austin', 'phoenix', 'florida', 'atlanta', 'carolinas', 'nashville', 'las-vegas']);
function filterItems(items, tag) {
  if (tag === '__all') return items;
  return items.filter(it => tag === 'sun-belt' ? (it.tags || []).some(id => SUNBELT_GEOS.has(id)) : (it.tags || []).includes(tag));
}
function selectTag(tag) {
  activeTag = tag;
  try { sessionStorage.setItem(STORAGE_KEY, activeTag); } catch { /* Keep the in-memory selection. */ }
}
function retainMatchingFilter(items) {
  if (activeTag !== '__all' && !filterItems(items, activeTag).length) {
    selectTag('__all');
  }
}

function renderTags(items) {
  // 先算每个 tag 在当天 items 里的频次
  const counter = new Map();
  for (const it of items) {
    for (const t of (it.tags || [])) {
      counter.set(t, (counter.get(t) || 0) + 1);
    }
  }
  const sunBeltCount = filterItems(items, 'sun-belt').length;

  filterbar.innerHTML = '';
  for (const f of FIXED_FILTERS) {
    const b = document.createElement('button');
    let count;
    if (f.id === '__all') count = items.length;
    else if (f.id === 'sun-belt') count = sunBeltCount;
    else count = counter.get(f.id) || 0;
    b.className = 'chip' +
      (activeTag === f.id ? ' active' : '') +
      (count === 0 && f.id !== '__all' ? ' disabled' : '');
    b.dataset.tag = f.id;
    b.disabled = count === 0 && f.id !== '__all';
    // i18n filter label
    const label = t().filters[f.id] || (currentLang === 'zh' ? f.label : tagLabelEn(f.id));
    b.textContent = `${label} ${count}`;
    filterbar.appendChild(b);
  }
}

// ========== 渲染：一张 card ==========
// 利好利空 pill class（label 由 i18n 提供）
const IMPACT_CLS = {
  'long-pos':  'imp-lp', 'short-pos': 'imp-sp',
  'neutral':   'imp-n',  'short-neg': 'imp-sn', 'long-neg': 'imp-ln',
};
function renderStars(n) {
  const v = Math.max(1, Math.min(5, Math.round(n || 3)));
  return '★'.repeat(v) + '☆'.repeat(5 - v);
}

// Canonical UI tags; coverage and dimensions are checked against config/tags.json.
const TAG_DEFINITIONS = {
  "housing": ["asset", "住宅市场", "Housing"],
  "multifamily": ["asset", "多户", "Multifamily"],
  "btr-sfr": ["asset", "BTR/SFR", "BTR/SFR"],
  "office": ["asset", "办公", "Office"],
  "industrial": ["asset", "工业", "Industrial"],
  "data-center": ["asset", "数据中心", "Data Center"],
  "hotel": ["asset", "酒店", "Hotel"],
  "retail": ["asset", "零售", "Retail"],
  "self-storage": ["asset", "自存储", "Self Storage"],
  "senior-housing": ["asset", "老年住房", "Senior Housing"],
  "life-sciences": ["asset", "生命科学", "Life Sciences"],
  "mixed-asset": ["asset", "跨资产", "Mixed-Asset"],
  "national": ["geo", "全国", "National"],
  "sun-belt": ["geo", "Sun Belt", "Sun Belt"],
  "texas": ["geo", "德州", "Texas"],
  "dfw": ["geo", "DFW", "DFW"],
  "houston": ["geo", "Houston", "Houston"],
  "austin": ["geo", "Austin", "Austin"],
  "phoenix": ["geo", "Phoenix", "Phoenix"],
  "florida": ["geo", "佛州", "Florida"],
  "atlanta": ["geo", "Atlanta", "Atlanta"],
  "carolinas": ["geo", "Carolinas", "Carolinas"],
  "nashville": ["geo", "Nashville", "Nashville"],
  "las-vegas": ["geo", "Las Vegas", "Las Vegas"],
  "nyc": ["geo", "NYC", "NYC"],
  "california": ["geo", "California", "California"],
  "rates": ["topic", "利率", "Rates"],
  "macro": ["topic", "宏观", "Macro"],
  "policy": ["topic", "政策", "Policy"],
  "data": ["topic", "数据", "Data"],
  "deals": ["topic", "交易", "Deals"],
  "earnings": ["topic", "业绩", "Earnings"],
  "fundraising": ["topic", "募资", "Fundraising"],
  "ipo": ["topic", "IPO", "IPO"],
  "trend": ["topic", "趋势", "Trend"],
  "construction": ["topic", "新建", "Construction"],
  "distress": ["topic", "违约 / 困境", "Distress"],
  "tech-adoption": ["topic", "技术应用", "Technology Adoption"],
  "regulation": ["topic", "监管动作", "Regulation"],
  "institutional": ["actor", "机构", "Institutional"],
  "homebuilder": ["actor", "建造商", "Homebuilder"],
  "lender": ["actor", "贷款方", "Lender"],
  "landlord": ["actor", "业主", "Landlord"],
  "brokerage": ["actor", "经纪", "Brokerage"],
  "regulator": ["actor", "监管", "Regulator"],
  "developer": ["actor", "开发商", "Developer"],
  "btr-operator": ["actor", "BTR/SFR 运营商", "BTR Operator"],
};
const TAG_LABEL = Object.fromEntries(Object.entries(TAG_DEFINITIONS).map(([id, row]) => [id, row[1]]));
const TAG_LABEL_EN = Object.fromEntries(Object.entries(TAG_DEFINITIONS).map(([id, row]) => [id, row[2]]));
const TAG_DIM = Object.fromEntries(Object.entries(TAG_DEFINITIONS).map(([id, row]) => [id, row[0]]));
const HEAT_TAGS = new Set([
  'btr-sfr','texas','dfw','houston','austin','sun-belt',
  'institutional','policy','rates',
]);
const TAG_DIM_ORDER = ['asset','geo','topic','actor'];
function tagLabel(id) { return TAG_LABEL[id] || id; }
function sortTags(ids) {
  // 先 asset → geo → topic → actor，每组内按字母序
  return [...ids].filter(t => t !== 'national' && TAG_LABEL[t]).sort((a, b) => {
    const da = TAG_DIM_ORDER.indexOf(TAG_DIM[a] || 'topic');
    const db = TAG_DIM_ORDER.indexOf(TAG_DIM[b] || 'topic');
    if (da !== db) return da - db;
    return a.localeCompare(b);
  });
}

function renderAttributionLink(href, name, title = '') {
  if (!name) return '';
  return href ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(title)}">${escapeHtml(name)}</a>`
    : `<span>${escapeHtml(name)}</span>`;
}

function renderAttributionRow(label, links) {
  if (!links.length) return '';
  return `<div class="card-attribution-row"><span>${escapeHtml(label)}</span><ul>${links.map(link => `<li>${link}</li>`).join('')}</ul></div>`;
}

function renderEventAttribution(item, hardData) {
  const labels = t().event_attribution;
  const primary = [], supporting = [], metrics = [];
  const seen = new Set();
  for (const source of item.daily_event?.sources || []) {
    const href = safeSourceUrl(source.link);
    if (!source.source_name || (href && seen.has(href))) continue;
    if (href) seen.add(href);
    const links = source.role === 'primary' ? primary : supporting;
    links.push(renderAttributionLink(href, sourceLabel(source.source_name, href), localizedText(source.title)));
  }
  const ids = new Set([...(item.event_market_ids || []), ...(item.market_ids || []), ...(item.rate_release?.market_ids || [])]);
  for (const id of ids) {
    const row = hardData.get(id);
    if (!row) continue;
    const name = releaseName(row);
    const label = [name, sourceLabel(row.source, row.source_url)].filter(Boolean).join(' · ');
    const link = renderAttributionLink(safeSourceUrl(row.source_url), label);
    if (link) metrics.push(link);
  }
  const rows = renderAttributionRow(labels.primary, primary) + renderAttributionRow(labels.supporting, supporting)
    + renderAttributionRow(labels.hard_data, metrics);
  return rows ? `<div class="card-attribution">${rows}</div>` : '';
}

const excerptPromotion = /\b(?:brought to you by|subscribe to our newsletter|media contacts?\b.{0,50}@)/i;

function frozenEnglishExcerpt(item) {
  const source = item.daily_event?.sources?.[0];
  if (!source || source.id !== item.id || source.role !== 'primary' || source.link !== item.link
    || !safeSourceUrl(source.link) || typeof item.title !== 'string' || typeof Intl.Segmenter !== 'function') return '';
  const evidence = localizedText(source.evidence);
  const metricWords = text => text.toLowerCase().match(/\b(?:price|rent|sale|payment|rate|listing|inventory|vacancy|confidence)s?\b/g)
    ?.map(word => word.replace(/s$/, '')) || [];
  const headlineMetrics = metricWords(item.title).filter((word, _, words) => word !== 'price' || !words.includes('rent'));
  const headlineValues = new Set(item.title.match(/\d+(?:\.\d+)?%/g));
  const sentences = new Intl.Segmenter('en-US', { granularity: 'sentence' }).segment(evidence);
  let firstMatch = '';
  for (const { segment } of sentences) {
    const sentence = segment.trim();
    if (!/^[A-Z].+\.$/.test(sentence) || sentence.length > 240 || !/\d%/.test(sentence)
      || excerptPromotion.test(sentence) || /@|https?:|\b(?:subscribe|sign up|learn more|click here|try (?:it|our)|our (?:product|offer|plan)|sponsored)\b/i.test(sentence)
      || !/\b(?:rose|fell|increased|declined|dropped|down|up|slipped|jumped|edged|grew|decreased|gained)\b/i.test(sentence)
      || !metricWords(sentence).some(word => headlineMetrics.includes(word))) continue;
    if (sentence.match(/\d+(?:\.\d+)?%/g).some(value => headlineValues.has(value))) return sentence;
    firstMatch ||= sentence;
  }
  return firstMatch;
}

function englishExcerpt(item, primary, originalDate) {
  let quote = localizedText(item.evidence_quote).trim();
  const afterTitle = item.title && quote.startsWith(item.title) ? quote.slice(item.title.length).trimStart() : quote;
  const greeting = /^(?:Published on [^.!?]{1,140}? )?Happy holidays[!.]/i.test(afterTitle);
  if (excerptPromotion.test(quote) || (primary && greeting)) {
    quote = primary ? frozenEnglishExcerpt(item) : '';
    if (!quote) return '';
  }
  if (item.source_id === 'mnd-rates' && quote.startsWith(item.title + ' By: ')) {
    quote = quote.slice(item.title.length).replace(/^ By: .{1,100}?\b\d{1,2}:\d{2} (?:AM|PM)\s+/, '').trim();
    if (quote.startsWith('By:')) return '';
  }
  if (!/[A-Za-z]/.test(quote)) return t().excerpt_unavailable;
  let label = primary ? t().event_attribution.excerpt : t().source_excerpt;
  if (primary && item.source_id === 'mnd-rates' && item.rate_quote?.date && item.rate_quote.date !== originalDate
    && /^\d{4}-\d{2}-\d{2}$/.test(originalDate) && Number.isFinite(Date.parse(originalDate))) {
    const date = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
    label += ' (' + date.format(new Date(originalDate)) + ')';
  }
  return `${label}: ${quote}`;
}

function renderCard(it, i, eventHardData = null) {
  const date = articleDate(it);
  const title = it.rate_quote || it;
  const market = Boolean(it.market_ids || it.rate_release || (eventHardData && it.event_market_ids?.length));
  const marketLabel = market ? `<span class="card-tag market-label">${currentLang === 'zh' ? '硬数据' : 'Hard data'}</span>` : '';
  // keyword tags
  const sorted = sortTags(it.tags || []).filter(tag => !market || tag !== 'data').slice(0, 6);
  const keywordTags = sorted.map(id => {
    const isHeat = HEAT_TAGS.has(id);
    const dim = TAG_DIM[id] || 'topic';
    // tag label — zh 用中文 label，en 用 canonical id（首字母大写）
    const label = currentLang === 'zh' ? tagLabel(id) : tagLabelEn(id);
    return `<span class="card-tag tag-${dim}${isHeat ? ' heat' : ''}" data-id="${escapeHtml(id)}">${escapeHtml(label)}</span>`;
  }).join('');
  const category = currentLang === 'zh' ? it.cre_subcategory : creSubcategoryEn(it.cre_subcategory);
  const creTag = category
    ? `<span class="card-tag cre-cat">${escapeHtml(category)}</span>`
    : '';
  const numHtml = `<span class="card-num">${i}</span>`;

  // 中文卡片保留英文副标题。英文卡片使用原文标题和证据节选。
  let titleBlock;
  if (currentLang === 'zh' && title.title_zh) {
    titleBlock = `<div class="card-title-zh">${numHtml}${escapeHtml(formatChinese(title.title_zh))}</div>
      <h2 class="card-title">${escapeHtml(title.title)}</h2>`;
  } else {
    // en mode 或 zh 模式但无 title_zh → EN 主标
    const headline = localizedText(title.title) || localizedText(it.title_en) || 'Read the original article';
    titleBlock = `<div class="card-title-zh">${numHtml}${escapeHtml(headline)}</div>`;
  }
  const mainSummary = currentLang === 'zh' ? formatChinese(it.summary_zh || '')
    : it.market_ids ? localizedText(it.summary_en)
    : englishExcerpt(it, eventHardData && it.daily_event, date.label);

  const summary = [mainSummary, localizedText(it.rate_release?.[currentLang])].filter(Boolean).join(currentLang === 'zh' ? '' : ' ');
  const importance = Number.isFinite(it.importance) ? it.importance : 3;
  const stars = `<span class="card-stars" title="${t().importance_title} ${importance}/5">${renderStars(importance)}</span>`;
  const impactLabel = (t().impact[it.impact] || t().impact.neutral);
  const impactCls = IMPACT_CLS[it.impact] || 'imp-n';
  const impactPill = `<span class="impact-pill ${impactCls}">${impactLabel}</span>`;
  const evidencePill = it.evidence_basis === 'title' || it.access === 'preview' || it.evidence_status === 'feed_excerpt' ? `<span class="card-tag">${currentLang === 'zh' ? '公开摘要' : 'Public excerpt'}</span>` : '';
  const extPill = it.extended_window
    ? `<span class="ext-pill" title="${t().extended_title}">${t().extended_pill}</span>`
    : '';
  const attribution = eventHardData ? renderEventAttribution(it, eventHardData) : '';
  const link = eventHardData ? safeSourceUrl(it.link) : it.link;
  const headline = link || !eventHardData
    ? `<a class="card-link" href="${escapeHtml(link)}" target="_blank" rel="${eventHardData ? 'noopener noreferrer' : 'noopener'}">${titleBlock}</a>`
    : titleBlock;
  return `
    <article class="card">
      ${headline}
      ${summary ? `<p class="card-summary">${escapeHtml(summary)}</p>` : ''}
      <div class="card-meta">
        ${stars}
        ${impactPill}${marketLabel}
        ${evidencePill}${it.late_discovery ? `<span class="card-tag">${currentLang === 'zh' ? '补采' : 'Late discovery'}</span>` : ''}
        ${extPill}
        ${attribution ? '' : `<span class="card-source">${escapeHtml(sourceLabel(it.source_name, it.link))}</span>`}
        <span title="${escapeHtml(date.title)}">${it.rate_quote ? (currentLang === 'zh' ? '原文 ' : 'Article ') : ''}${escapeHtml(date.label)}</span>
        ${creTag}
        ${keywordTags}
      </div>
      ${attribution}
    </article>
  `;
}

// EN 模式下的 tag label (英文、首字母大写)
function tagLabelEn(id) { return TAG_LABEL_EN[id] || id; }
function creSubcategoryEn(zh) {
  return ({ '数据中心': 'Data Center', '生命科学': 'Life Sciences',
    '仓储 / 物流': 'Warehouse', '工业': 'Industrial', '办公': 'Office',
    '零售': 'Retail', '酒店': 'Hotel', '多户': 'Multifamily', '老年住房': 'Senior Housing', '自存储': 'Self Storage', '跨资产': 'Mixed Asset' })[zh] || localizedText(zh);
}

function renderItems(items) {
  if (items.length === 0) {
    newsList.innerHTML = `<div class="empty">${t().no_filter_match}</div>`;
    return;
  }
  const sections = (currentData && currentData.sections) || [];
  const eventHardData = isDailyEventIssue(currentData)
    ? new Map((currentData.hard_data || []).filter(Boolean).map(row => [row.id, row])) : null;
  if (sections.length === 0 || activeTag !== '__all') {
    // 1-based numbering — matches the grouped-section path (++globalIdx starting at 1)
    newsList.innerHTML = items.map((it, i) => renderCard(it, i + 1, eventHardData)).join('');
    return;
  }
  const bySection = new Map(sections.map(s => [s.id, []]));
  for (const it of items) {
    const sid = it.section || 'national';
    if (bySection.has(sid)) bySection.get(sid).push(it);
    else bySection.get('national').push(it);
  }
  const blocks = [];
  let globalIdx = 0;
  for (const sec of sections) {
    const arr = bySection.get(sec.id) || [];
    const cardsHtml = arr.length === 0
      ? `<p class="section-empty">${sectionEmptyMessage(currentData, sec.id)}</p>`
      : arr.map(it => renderCard(it, ++globalIdx, eventHardData)).join('');
    const label = t().sec[sec.id] || localizedText(sec.label) || 'More news';
    const desc = t().sec_desc[sec.id] || localizedText(sec.description);
    blocks.push(`
      <section class="news-section">
        <header class="section-head">
          <span class="section-emoji">${escapeHtml(localizedText(sec.emoji))}</span>
          <h3 class="section-label">${escapeHtml(label)}</h3>
          <span class="section-desc">${escapeHtml(desc)}</span>
        </header>
        ${cardsHtml}
      </section>
    `);
  }
  newsList.innerHTML = blocks.join('');
}

function sectionEmptyMessage(data, sectionId) {
  const audit = data?._diagnostics?.editorial_coverage?.sections?.[sectionId];
  if (audit?.source_failures?.length) return currentLang === 'zh'
    ? '本栏部分关键来源尚未取全，不能据此判断没有重要消息。'
    : 'Key sources for this section are incomplete; important news may be missing.';
  if (audit?.qualified > 0) return currentLang === 'zh'
    ? '本栏有可用候选，已合并或因选稿限制未单列。' : 'Candidates were merged or were not selected for this issue.';
  if (audit?.candidates > 0) return currentLang === 'zh'
    ? '本栏已观察到候选，本期未入选。' : 'Candidates were observed; none were selected for this issue.';
  const attempted = Number(data?.sources_attempted), ok = Number(data?.sources_ok);
  if (Number.isFinite(attempted) && attempted > 0 && Number.isFinite(ok) && ok >= 0 && ok < attempted) {
    return currentLang === 'zh' ? '本期有来源未完成检查；本栏暂无已入选内容。' : 'Some sources could not be checked; no items were selected for this section.';
  }
  return t().section_empty;
}

function applyFilter() {
  if (!currentData) return;
  const items = currentData.items || [];
  const filtered = filterItems(items, activeTag);
  renderTags(items);
  renderItems(filtered);
}

// ========== 渲染：顶部 14 天 date strip ==========
function renderDateStrip() {
  const todayKey = todayBeijingKey();
  const today = parseKey(todayKey);
  const cells = [];
  for (let i = 13; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    const key = d.toISOString().slice(0, 10);
    const dayNum = d.getUTCDate();
    const wd = weekdayLabel(d.getUTCDay());
    const has = availableDates.has(key);
    const isToday = key === todayKey;
    const isActive = key === (selectedDate || todayKey) && (has || isToday);
    const cls = ['ds-day'];
    if (has) cls.push('ds-has');
    if (isToday) cls.push('ds-today');
    if (isActive) cls.push('ds-active');
    cells.push(
      `<button class="${cls.join(' ')}" data-date="${key}" ${!has ? 'disabled' : ''}>` +
      `<span class="ds-wd">${wd}</span>` +
      `<span class="ds-num">${dayNum}</span>` +
      `</button>`
    );
  }
  cells.push(`<button class="ds-more" id="dsMore" title="${currentLang === 'zh' ? '查看更早历史' : 'View older history'}">${t().cal_more}</button>`);
  datestrip.innerHTML = cells.join('');
  appendIndexWarning('daily');
  datestrip.scrollLeft = datestrip.scrollWidth;
}

// ========== 渲染：日历 modal ==========
function openCalendar() {
  if (!calendarMonth) {
    const t = parseKey(selectedDate || todayBeijingKey());
    calendarMonth = { year: t.getUTCFullYear(), month: t.getUTCMonth() };
  }
  renderCalendar();
  calendarDialog.showModal();
}

function renderCalendar() {
  const { year, month } = calendarMonth;
  calTitle.textContent = t().cal_title(year, month);
  // 周名 header
  const calWeekdays = $('calWeekdays');
  if (calWeekdays) calWeekdays.innerHTML = t().weekdays.map(w => `<span>${w}</span>`).join('');
  // 周一为一周开始（中文习惯）
  const first = new Date(Date.UTC(year, month, 1));
  let firstWeekday = first.getUTCDay();             // 0 = Sun
  firstWeekday = firstWeekday === 0 ? 6 : firstWeekday - 1; // 转成 Mon=0...Sun=6
  const lastDate = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const todayKey = todayBeijingKey();
  const cells = [];
  for (let i = 0; i < firstWeekday; i++) {
    cells.push(`<div class="cal-cell cal-empty"></div>`);
  }
  for (let d = 1; d <= lastDate; d++) {
    const key = dateKey(year, month, d);
    const has = availableDates.has(key);
    const isToday = key === todayKey;
    const isActive = key === selectedDate;
    const cls = ['cal-cell'];
    if (has) cls.push('cal-has');
    if (isToday) cls.push('cal-today');
    if (isActive) cls.push('cal-active');
    cells.push(
      `<button class="${cls.join(' ')}" data-date="${key}" ${!has ? 'disabled' : ''}>${d}</button>`
    );
  }
  calGrid.innerHTML = cells.join('');
}

// ========== 数据加载 ==========
// 静态站点：/data/latest.json (今日) + /data/YYYY-MM-DD.json (历史) + /data/dates.json (索引)
// 数据由 GitHub Actions 每日 cron 生成、commit 并触发 Vercel 自动部署
function formatUpdated(generatedAt) {
  // zh: 北京时间; en: 美东 (EDT/EST 自动)
  const opts = currentLang === 'zh'
    ? { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }
    : { timeZone: 'America/New_York', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true };
  const locale = currentLang === 'zh' ? 'zh-CN' : 'en-US';
  return t().updated_prefix + new Date(generatedAt).toLocaleString(locale, opts) + ' (' + t().timezone_label + ')';
}

// 首次加载 latest 时优先用预渲染的 inline 数据（pipeline 在 public/index.html 注入）
// 避免首屏闪烁，让 SEO / 分享预览能拿到内容
let initialDataConsumed = false;
function readInlineInitialData() {
  const el = document.getElementById('initial-data');
  if (!el) return null;
  try {
    const txt = el.textContent || '';
    return txt ? JSON.parse(txt) : null;
  } catch { return null; }
}
function applyLoadedData(data) {
  data = dailyView(data);
  $('researchCoverage').open = false;
  currentData = data; loadStatus = 'ready'; loadFailure = null;
  retainMatchingFilter(data.items || []);
  filterbar.hidden = false;
  rememberLoadedPeriod(data, currentMode);
  renderBrief(data);
  renderHardData(data);
  selectedDate = currentData.date || null;
  updatedEl.textContent = formatUpdated(currentData.generated_at);
  renderSourceCheck(data);

  // Date strip is mode-aware: daily shows 14 days, weekly shows past weeks, monthly shows past months
  datestrip.hidden = false;
  renderPeriodStrip(currentMode);

  renderWindowBanner(data);

  renderThemes(data);

  applyFilter();
  if (currentMode === 'daily') renderDateStrip();
}

function renderWindowBanner(data) {
  // Holiday / sparse-window banner — daily only.
  // Triggers on: explicit US federal holiday today/yesterday OR pool auto-expand.
  // Copy is picked by priority: today's holiday > yesterday's > generic weekend/sparse.
  if (currentMode === 'daily') {
    const diag = data._diagnostics || {};
    const usH = diag.us_holiday || {};
    const extCount = (data.items || []).filter(it => it.extended_window).length;
    const expanded = diag.window_hours > 24;
    const rec = formatBjRecoveryDate(usH.expected_recovery_bj_date);
    let msg = null;
    const holidayName = name => currentLang === 'en' && /\p{Script=Han}/u.test(name) ? '' : name;
    if (Array.isArray(usH.holidays) && usH.holidays.length) {
      const label = currentLang === 'zh'
        ? (usH.label_zh || usH.holidays.map(row => row.name_zh || row.name).join('、'))
        : (holidayName(usH.label_en) || usH.holidays.map(row => holidayName(row.name)).filter(Boolean).join(', ') || 'a U.S. federal holiday');
      msg = t().window_banner_holiday_window(diag.window_hours || data.window?.hours || 24, label);
    } else if (usH.today_us_holiday) {
      msg = t().window_banner_holiday_today(holidayName(usH.today_us_holiday) || '', extCount, rec);
    } else if (usH.yesterday_us_holiday) {
      msg = t().window_banner_holiday_shoulder(holidayName(usH.yesterday_us_holiday) || '', extCount, rec);
    } else if (expanded) {
      msg = t().window_banner(diag.window_hours, extCount, rec);
    }
    if (msg) { windowBanner.textContent = msg; windowBanner.hidden = false; }
    else     { windowBanner.hidden = true; }
  } else {
    windowBanner.textContent = periodWindowText(data);
    windowBanner.hidden = !windowBanner.textContent;
  }

}

function isCurrentLoad(request) { return activeLoad === request && currentMode === request.mode; }
function rememberLoadedPeriod(data, mode) {
  const period = mode === 'daily' ? data.date : mode === 'weekly' ? data.period_start : data.period_label;
  if (!period) return;
  if (mode === 'daily') availableDates.add(period);
  else if (mode === 'weekly' && !weeklyPeriods.includes(period)) weeklyPeriods = [...weeklyPeriods, period].sort();
  else if (mode === 'monthly' && !monthlyPeriods.includes(period)) monthlyPeriods = [...monthlyPeriods, period].sort();
}
function renderContactLink() {
  const link = $('contactLink');
  const label = t().contact_label;
  const period = currentMode === 'daily' ? currentData?.date
    : currentMode === 'weekly' ? currentData?.period_start : currentData?.period_label;
  let subject = `US Housing Daily -- ${label}`;
  if (typeof period === 'string') {
    const day = currentMode === 'monthly' ? `${period}-01` : period;
    if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      const date = new Date(`${day}T00:00:00Z`);
      if (!Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day) {
        subject += ` -- ${t()[`tab_${currentMode}`]} ${period}`;
      }
    }
  }
  const address = link.getAttribute('href').split('?')[0];
  link.textContent = label;
  link.setAttribute('href', `${address}?subject=${encodeURIComponent(subject)}`);
}
function clearIssueView() {
  currentData = null;
  renderContactLink();
  for (const id of ['briefBlock', 'coverageNote', 'researchCoverage', 'hardDataBlock']) $(id).hidden = true;
  $('briefText').replaceChildren(); $('researchStatus').replaceChildren();
  $('hardDataRows').replaceChildren();
  $('hardDataQuality').textContent = '';
  $('hardDataQuality').hidden = true;
  themesBlock.hidden = true; themesBlock.querySelector('.themes-list').replaceChildren();
  windowBanner.hidden = true; windowBanner.textContent = '';
  filterbar.replaceChildren(); filterbar.hidden = true;
  renderSourceCheck(null);
}
function renderLoadStatus() {
  if (currentData) return;
  updatedEl.textContent = loadStatus === 'error' ? t().load_failed : t().loading;
  const message = document.createElement('div');
  message.className = loadStatus === 'error' ? 'empty' : 'loader';
  if (loadStatus !== 'error') { message.textContent = t().loading; newsList.replaceChildren(message); return; }
  const missingLatestMonth = loadFailure?.missing && activeLoad?.mode === 'monthly' && !activeLoad.period;
  const detail = loadFailure?.code === 'invalid_data' ? t().invalid_data : localizedText(loadFailure?.detail);
  message.textContent = loadFailure?.missing && activeLoad?.period ? t().archive_missing(localizedText(activeLoad.period))
    : missingLatestMonth ? t().monthly_not_yet : [t().load_failed, detail].filter(Boolean).join(': ');
  const hint = document.createElement('div');
  hint.textContent = missingLatestMonth ? t().monthly_not_yet_hint : t().load_failed_hint;
  newsList.replaceChildren(message, hint);
}
function appendIndexWarning(mode) {
  if (!indexFailures[mode]) return;
  const warning = document.createElement('span'); warning.className = 'ds-empty';
  warning.textContent = t().history_unavailable; warning.title = t().history_unavailable_hint;
  warning.setAttribute('role', 'status'); datestrip.appendChild(warning);
}
async function loadIssueIndex(request) {
  const mode = request.mode, prefix = mode === 'daily' ? '/data' : `/data/${mode}`;
  try {
    const response = await fetch(prefix + '/dates.json', { cache: 'no-store', signal: request.controller.signal });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    const rows = await response.json();
    if (!Array.isArray(rows)) throw new Error('Invalid period index');
    if (!isCurrentLoad(request)) return;
    const pattern = mode === 'monthly' ? /^\d{4}-\d{2}$/ : /^\d{4}-\d{2}-\d{2}$/;
    const periods = [...new Set(rows.filter(row => typeof row === 'string' && pattern.test(row)))].sort();
    if (mode === 'daily') availableDates = new Set(periods);
    else if (mode === 'weekly') weeklyPeriods = periods;
    else monthlyPeriods = periods;
    indexFailures[mode] = false;
  } catch {
    if (!isCurrentLoad(request)) return;
    indexFailures[mode] = true; // Preserve known dates; unreadable does not mean absent.
  }
  if (!isCurrentLoad(request)) return;
  if (currentData) rememberLoadedPeriod(currentData, mode);
  renderPeriodStrip(mode);
  if (mode === 'daily' && calendarDialog.open) renderCalendar();
}
async function loadIssue(mode, period = null, { useInline = false } = {}) {
  if (!['daily', 'weekly', 'monthly'].includes(mode)) mode = 'daily';
  activeLoad?.controller.abort();
  const request = { id: ++loadSerial, mode, period: period || null, controller: new AbortController() };
  activeLoad = request; currentMode = mode; loadStatus = 'loading'; loadFailure = null;
  if (mode === 'daily') selectedDate = period || null;
  else if (mode === 'weekly') selectedWeekly = period || null;
  else selectedMonthly = period || null;
  for (const button of digestTabs.querySelectorAll('.tab')) {
    const active = button.dataset.tab === mode;
    button.classList.toggle('active', active); button.setAttribute('aria-selected', String(active));
  }
  const hash = mode === 'daily' ? '' : `#${mode}`;
  if (location.hash !== hash) history.replaceState(null, '', location.pathname + hash);
  clearIssueView(); renderPeriodStrip(mode); renderLoadStatus();
  const indexTask = loadIssueIndex(request);
  try {
    let data;
    if (mode === 'daily' && !period && useInline && !initialDataConsumed) {
      initialDataConsumed = true; data = readInlineInitialData();
    }
    if (!data) {
      const response = await fetch(digestDataUrl(mode, period), { cache: 'no-store', signal: request.controller.signal });
      if (!response.ok) { const error = new Error('HTTP ' + response.status); error.status = response.status; throw error; }
      data = await response.json();
    }
    if (!isCurrentLoad(request)) return;
    const actualPeriod = mode === 'daily' ? data?.date : mode === 'weekly' ? data?.period_start : data?.period_label;
    if (!data || !Array.isArray(data.items) || (data.kind || 'daily') !== mode || (period && actualPeriod !== period)) {
      const error = new Error('Invalid issue data'); error.code = 'invalid_data'; throw error;
    }
    if (mode === 'daily') selectedDate = actualPeriod || null;
    else if (mode === 'weekly') selectedWeekly = actualPeriod || null;
    else selectedMonthly = actualPeriod || null;
    applyLoadedData(data);
    renderContactLink();
  } catch (error) {
    if (!isCurrentLoad(request)) return;
    clearIssueView();
    loadStatus = 'error'; loadFailure = { missing: error.status === 404, code: error.code, detail: error.message };
    renderLoadStatus();
  }
  await indexTask;
}
async function loadNews(date) { return loadIssue('daily', date, { useInline: !date }); }

// Render the period strip into the datestrip element. Mode-aware:
//   daily   → 14-day strip (existing renderDateStrip)
//   weekly  → list of past weeks (each cell = saved period_start, labeled M/D)
//   monthly → list of past months (each cell = YYYY-MM, labeled `<MM>月`)
function renderPeriodStrip(mode) {
  if (mode === 'daily') {
    renderDateStrip();
    return;
  }
  const periods = mode === 'weekly' ? weeklyPeriods : monthlyPeriods;
  const selected = mode === 'weekly' ? selectedWeekly : selectedMonthly;
  // Safely clear via removeChild loop (hook is sensitive to innerHTML=)
  while (datestrip.firstChild) datestrip.removeChild(datestrip.firstChild);
  if (periods.length === 0) {
    const empty = document.createElement('span');
    empty.className = 'ds-empty';
    empty.textContent = indexFailures[mode] ? t().history_unavailable : t().period_empty;
    if (indexFailures[mode]) empty.title = t().history_unavailable_hint;
    datestrip.appendChild(empty);
    return;
  }
  for (const p of periods) {
    const btn = document.createElement('button');
    btn.className = 'ds-day ds-has';
    if (p === selected) btn.classList.add('ds-active');
    btn.dataset.period = p;
    btn.title = p; btn.setAttribute('aria-label', `${mode === 'weekly' ? t().period_label_week : t().period_label_month} ${p}`);
    const wd = document.createElement('span');
    wd.className = 'ds-wd';
    const num = document.createElement('span');
    num.className = 'ds-num';
    if (mode === 'weekly') {
      const [, mm, dd] = p.split('-');
      wd.textContent = t().period_label_week;
      num.textContent = `${Number(mm)}/${Number(dd)}`;
    } else {
      const [, mm] = p.split('-');
      wd.textContent = t().period_label_month;
      num.textContent = `${Number(mm)}${t().period_month_suffix}`;
    }
    btn.appendChild(wd);
    btn.appendChild(num);
    datestrip.appendChild(btn);
  }
  appendIndexWarning(mode);
  datestrip.scrollLeft = datestrip.scrollWidth;
}

async function setDigestMode(mode) { return loadIssue(mode, null, { useInline: mode === 'daily' }); }

digestTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.tab');
  if (btn) setDigestMode(btn.dataset.tab);
});

window.addEventListener('hashchange', () => setDigestMode(initialMode()));

// ========== 事件 ==========
filterbar.addEventListener('click', (e) => {
  const t = e.target;
  if (!(t instanceof HTMLButtonElement) || !t.dataset.tag) return;
  selectTag(t.dataset.tag);
  applyFilter();
});

refreshBtn.addEventListener('click', () => {
  const period = currentMode === 'daily' ? selectedDate : currentMode === 'weekly' ? selectedWeekly : selectedMonthly;
  loadIssue(currentMode, period);
});

datestrip.addEventListener('click', (e) => {
  const btn = e.target.closest('button');
  if (!btn) return;
  if (btn.id === 'dsMore') {
    openCalendar();
    return;
  }
  // Weekly/monthly: data-period click → load that specific digest
  if (currentMode !== 'daily' && btn.dataset.period) {
    const p = btn.dataset.period;
    if (currentMode === 'weekly')  selectedWeekly  = p;
    if (currentMode === 'monthly') selectedMonthly = p;
    loadIssue(currentMode, p);
    return;
  }
  // Daily: existing data-date click
  if (btn.classList.contains('ds-day') && btn.dataset.date && !btn.disabled) {
    loadNews(btn.dataset.date);
  }
});

calGrid.addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t || t.disabled || !t.dataset.date) return;
  loadNews(t.dataset.date);
  calendarDialog.close();
});

calPrev.addEventListener('click', () => {
  if (!calendarMonth) return;
  let { year, month } = calendarMonth;
  month -= 1;
  if (month < 0) { month = 11; year -= 1; }
  calendarMonth = { year, month };
  renderCalendar();
});

calNext.addEventListener('click', () => {
  if (!calendarMonth) return;
  let { year, month } = calendarMonth;
  month += 1;
  if (month > 11) { month = 0; year += 1; }
  calendarMonth = { year, month };
  renderCalendar();
});

calClose.addEventListener('click', () => calendarDialog.close());

// ========== 多语言切换 ==========
// 切语言时刷新 UI chrome (header / footer / calendar / cards / filter)
function applyLanguage() {
  const chinese = currentLang === 'zh';
  document.documentElement.lang = chinese ? 'zh-CN' : 'en-US';
  langSeg.title = chinese ? '切换语言' : 'Switch language';
  langSeg.setAttribute('aria-label', chinese ? '语言' : 'Language');
  refreshBtn.title = chinese ? '重新加载' : 'Reload';
  refreshBtn.setAttribute('aria-label', refreshBtn.title);
  datestrip.setAttribute('aria-label', chinese ? '选择期刊日期' : 'Choose an issue date');
  digestTabs.setAttribute('aria-label', chinese ? '刊种' : 'Issue frequency');
  $('filterbar').setAttribute('aria-label', chinese ? '筛选新闻' : 'Filter stories');
  const briefTitle = chinese ? '速读摘要' : 'Executive summary';
  $('briefBlock').setAttribute('aria-label', briefTitle);
  $('briefTitle').textContent = briefTitle;
  $('researchTitle').textContent = chinese ? '来源与行业覆盖' : 'Source and sector coverage';
  $('hardDataTitle').textContent = chinese ? '硬数据' : 'Hard data';
  $('themesTitle').textContent = chinese ? '本期主线' : 'Issue themes';
  calPrev.setAttribute('aria-label', chinese ? '上个月' : 'Previous month');
  calNext.setAttribute('aria-label', chinese ? '下个月' : 'Next month');
  if (calendarMonth) renderCalendar();
  // 高亮当前激活的语言按钮
  for (const btn of langSeg.querySelectorAll('.lang-btn')) {
    const englishButton = btn.dataset.lang === 'en';
    const active = btn.dataset.lang === currentLang;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-pressed', String(active));
    btn.setAttribute('aria-label', englishButton ? (chinese ? '英文' : 'English') : (chinese ? '中文' : 'Chinese'));
    btn.textContent = englishButton ? 'EN' : (chinese ? '中' : 'ZH');
  }
  $('tagline').textContent = t().tagline;
  $('cronInfo').textContent = t().cron_info;
  renderContactLink();
  renderSourceCheck(currentData);
  $('calClose').textContent = t().cal_close;
  $('calLegendText').textContent = t().cal_legend_has;
  // Update digest tab labels
  for (const btn of digestTabs.querySelectorAll('.tab')) {
    const key = `tab_${btn.dataset.tab}`;
    btn.textContent = t()[key] || btn.textContent;
  }
  if (currentData) {
    updatedEl.textContent = formatUpdated(currentData.generated_at);
    renderBrief(currentData);
    renderHardData(currentData);
    applyFilter();         // 重新渲染卡片 + filter chip 用新语言
    renderPeriodStrip(currentMode);
    renderThemes(currentData);
    renderWindowBanner(currentData);
  } else {
    renderLoadStatus(); renderPeriodStrip(currentMode);
  }
}

langSeg.addEventListener('click', (e) => {
  const btn = e.target.closest('.lang-btn');
  const next = btn?.dataset.lang;
  if (next !== 'en' && next !== 'zh') return;
  languageChosenManually = true;
  try { localStorage.setItem(LANG_STORAGE_KEY, next); }
  catch { /* Apply the choice for this page even when storage is unavailable. */ }
  if (next === currentLang) return;
  currentLang = next;
  applyLanguage();
});

// ========== 启动 ==========
(() => {
  const checkRegion = shouldCheckRegionalLanguage();
  currentMode = initialMode();
  applyLanguage();
  void setDigestMode(currentMode);
  if (checkRegion) void applyRegionalLanguage();
})();

function renderThemes(data) {
  const ul = themesBlock.querySelector('.themes-list');
  ul.replaceChildren();
  const themes = data.themes || [];
  themesBlock.hidden = currentMode === 'daily' || !themes.length;
  if (themesBlock.hidden) return;
  const available = currentLang === 'zh' || themes.every(row => typeof row.title_en === 'string' && row.title_en.trim() && !/\p{Script=Han}/u.test(row.title_en));
  for (const theme of available ? themes : [{ title_en: 'English themes are unavailable for this archive.' }]) {
    const li = document.createElement('li');
    li.textContent = currentLang === 'zh' ? formatChinese(theme.title) : theme.title_en;
    ul.appendChild(li);
  }
  themesBlock.querySelector('.themes-title').textContent = currentMode === 'weekly' ? t().themes_weekly_title : t().themes_monthly_title;
}

function sourceAuditSummary(data) {
  const diagnostics = data?._diagnostics;
  if (diagnostics?.sources_health_summary) return diagnostics.sources_health_summary;
  const sources = diagnostics?.source_health;
  const exclusions = diagnostics?.publication_exclusions;
  const items = data?.items;
  return {
    entry_failures: sources?.filter(source => source.attempt_errors?.length || source.primary_error || source.status === 'error' || historicalAlternate(source)).length,
    fallback: sources?.some(source => Object.hasOwn(source, 'used_alternate') || Array.isArray(source.attempted_urls))
      ? sources.filter(source => source.used_alternate ?? historicalAlternate(source)).length : null,
    insufficient_evidence_items: Array.isArray(exclusions) ? exclusions.filter(row => row.reason === 'insufficient_evidence').length : null,
    published_sources: items?.some(item => item.source_id) ? new Set(items.filter(item => item.source_id).map(item => item.source_id)).size : null
  };
}

function historicalAlternate(source) {
  return !Object.hasOwn(source, 'used_alternate') && source.status === 'ok' && source.attempted_urls?.length > 1;
}

function sourceAuditText(summary, overview = false) {
  const labels = currentLang === 'zh' ? ['入口失败', '使用备用', '补文不足', '有稿刊出'] : ['Entry failures', 'Fallbacks', 'Insufficient evidence', 'Published sources'];
  const values = [summary.entry_failures, summary.fallback, summary.insufficient_evidence_items, summary.published_sources];
  const unknown = currentLang === 'zh' ? '未记录' : 'unrecorded';
  return labels.flatMap((label, index) => overview || index < 3 && values[index] > 0
    ? [label + ' ' + (values[index] ?? unknown)] : []).join(' · ');
}

function renderSourceCheck(data) {
  const header = $('sourcesInfo');
  const count = Number.isFinite(data?.sources_ok) && Number.isFinite(data?.sources_attempted) ? `${data.sources_ok}/${data.sources_attempted}` : '—';
  const field = $('sourcesCount');
  if (field) field.textContent = count;
  if (!header || !field) return;
  const warning = sourceAuditText(sourceAuditSummary(data));
  header.replaceChildren(t().sources_label, field, warning ? ' · ' + warning : '');
}

function renderSourceCoverage(data, details, list) {
  const diagnostics = data._diagnostics;
  const health = diagnostics?.source_health || [];
  const funnel = diagnostics?.source_funnel || {};
  const rows = new Map(health.map(source => [source.id || source.name, source]));
  for (const id of Object.keys(funnel)) if (!rows.has(id)) rows.set(id, { id });
  const zh = currentLang === 'zh', unknown = zh ? '未记录' : 'unrecorded';
  const statusLabels = zh
    ? { ok: '已检查', warning: '需关注', error: '异常', empty_listing: '未发现有效条目', unreadable: '正文暂不可读', unknown, disabled: '已停用' }
    : { ok: 'Checked', warning: 'Needs attention', error: 'Failed', empty_listing: 'No matching items', unreadable: 'Body unavailable', unknown, disabled: 'Disabled' };
  const reasonLabels = zh
    ? { used_alternate: '已用备用', aggregator: '聚合入口', aggregator_fallback: '聚合备用', stale: '长期无新稿', undated_all: '全无有效日期', recent_insufficient: '正文不足', access_limited: '访问受限', discovery_only: '仅发现线索', tls_hostname: 'TLS 主机名校验失败', timeout: '超时', empty_feed: '订阅源为空', no_matching_links: '无匹配链接', waf_challenge: 'WAF 拦截', http_202: 'HTTP 202 非正文响应', pagination_error: '分页拉取异常',
        pagination_coverage_unverified: '分页覆盖待核实', page_cap_exhausted: '已达分页上限', partial_listing: '列表仅部分可用',
        canary_failed: '首篇探活失败', access_blocked: '连续受阻熔断', fetch_error: '请求失败', article_fetch_error: '部分正文抓取失败' }
    : { used_alternate: 'Fallback used', aggregator: 'Aggregator entry', aggregator_fallback: 'Aggregator fallback', stale: 'Stale', undated_all: 'All items undated', recent_insufficient: 'Insufficient evidence', access_limited: 'Limited access', discovery_only: 'Discovery only', tls_hostname: 'TLS hostname mismatch', timeout: 'Timeout', empty_feed: 'Empty feed', no_matching_links: 'No matching links', waf_challenge: 'WAF challenge', http_202: 'HTTP 202 non-content', pagination_error: 'Pagination error',
        pagination_coverage_unverified: 'Pagination coverage unverified', page_cap_exhausted: 'Page limit reached', partial_listing: 'Partial listing',
        canary_failed: 'Canary fetch failed', access_blocked: 'Access circuit broken', fetch_error: 'Fetch failed', article_fetch_error: 'Some articles could not be fetched' };
  const attention = source => source.effective_status === 'error' || ['error', 'empty_listing', 'unreadable'].includes(source.status) ? 2
    : source.effective_status === 'warning' || source.used_alternate || historicalAlternate(source) || source.undated > 0 && source.undated === source.articles
      || funnel[source.id]?.evidence_insufficient > 0 || funnel[source.id]?.dropped_short > 0 ? 1 : 0;
  const append = value => { const li = document.createElement('li'); li.textContent = value; list.append(li); };
  list.replaceChildren();
  details.hidden = !rows.size;
  if (!rows.size) return;
  $('researchTitle').textContent = zh ? '来源与行业覆盖' : 'Source and sector coverage';
  append(sourceAuditText(sourceAuditSummary(data), true));
  for (const source of [...rows.values()].sort((a, b) => attention(b) - attention(a))) {
    const counts = funnel[source.id];
    const status = statusLabels[source.status] || statusLabels[source.effective_status] || unknown;
    const elements = [status];
    if (source.effective_status === 'warning' && source.status === 'ok') elements.push(statusLabels.warning);
    const reasons = new Set(source.health_reasons || []);
    if (source.used_alternate || historicalAlternate(source)) reasons.add('used_alternate');
    if (source.undated > 0 && source.undated === source.articles) reasons.add('undated_all');
    if (source.primary_error?.code) reasons.add(source.primary_error.code);
    for (const reason of reasons) elements.push(reasonLabels[reason] || localizedText(reason).replace(/^http_/, 'HTTP ') || unknown);
    if (!Object.hasOwn(source, 'primary_error')) elements.push(zh ? '首错未记录' : 'First error unrecorded');
    if (source.undated > 0 && !reasons.has('undated_all')) elements.push(zh ? `${source.undated} 条日期待核实` : `${source.undated} dates unverified`);
    if (counts) {
      if (source.mode !== 'discovery_only') {
        const insufficient = (counts.evidence_insufficient || 0) + (counts.dropped_short || 0);
        elements.push(zh ? `正文不足 ${insufficient}` : `Insufficient evidence ${insufficient}`);
      }
      elements.push(zh ? `刊出 ${counts.published}` : `Published ${counts.published}`);
    } else elements.push(zh ? '正文检查未记录' : 'Evidence checks unrecorded');
    append((localizedText(source.name) || localizedText(source.id) || unknown) + (zh ? '：' : ': ') + elements.join(' · '));
  }
}

function hasHardData(data) {
  return (data.kind || 'daily') === 'daily' &&
    ['hard_data', 'data_pending', 'data_quality'].some(key => Object.hasOwn(data, key));
}

// Archives can have missing translations or mixed-language source fields.
function localizedText(value) {
  if (typeof value !== 'string' || (currentLang === 'en' && /\p{Script=Han}/u.test(value))) return '';
  return value;
}

function sourceLabel(name, href) {
  if (localizedText(name)) return name;
  try { return new URL(href).hostname; } catch { return currentLang === 'zh' ? '来源' : 'Source'; }
}

function releaseName(row) {
  const name = (currentLang === 'zh' && row.name_zh) || localizedText(row.name_en)
    || localizedText(row.code) || localizedText(row.id) || t().hard_data.title;
  return currentLang === 'zh' ? formatChinese(name) : name;
}

function isDailyEventIssue(data) {
  return (data?.kind || 'daily') === 'daily' && data?.daily_event_policy === 'daily-events-v1';
}

function safeSourceUrl(raw) {
  return eventSourceLink(raw) ? new URL(raw).href : null;
}

function hasReleaseValue(value) {
  return Number.isFinite(value) ||
    (typeof value === 'string' && value.trim() !== '' &&
      (Number.isFinite(Number(value)) || /^[+-]?(?:\d*\.)?\d+\s*–\s*[+-]?(?:\d*\.)?\d+$/.test(value.trim())));
}

function releaseUnit(unit) {
  if (currentLang === 'zh') return unit;
  const units = {
    点: 'pts', 指数点: 'index pts', 百分点: 'pp', 基点: 'bps', 美元: 'USD', 亿美元: '×100M USD',
    户: 'units', 人: 'people', 套: 'units', 千个: 'thousand', 千户: 'thousand units',
    千人: 'thousand people', 千套: 'thousand units', 万: '×10,000',
    万户: '×10,000 units', 万人: '×10,000 people', 万套: '×10,000 units',
    百万: 'million', 百万户: 'million units', 百万人: 'million people', 百万套: 'million units', 亿: '×100M',
  };
  return Object.hasOwn(units, unit) ? units[unit] : localizedText(unit) || 'See original source';
}

function hardDataSource(row, label, eventIssue) {
  const source = document.createElement('span');
  let url;
  try {
    const parsed = new URL(eventIssue ? safeSourceUrl(row.source_url) || '' : row.source_url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') url = parsed;
  } catch {}
  if (!row.source && !url) return null;
  source.textContent = label + ' ';
  if (!url) {
    source.append(localizedText(row.source) || 'Unavailable');
    return source;
  }
  const link = document.createElement('a');
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = localizedText(row.source) || url.hostname;
  source.append(link);
  return source;
}

function renderReleaseValues(row, labels, pending, discrepancy) {
  const values = document.createElement('dl');
  values.className = 'release-values';
  for (const key of ['actual', 'previous', 'forecast']) {
    const entry = document.createElement('div');
    entry.className = 'release-' + key;
    const label = document.createElement('dt');
    label.textContent = key === 'actual' && discrepancy ? sourceLabel(row.source, row.source_url) : labels[key];
    const value = document.createElement('dd');
    const available = (key !== 'actual' || !pending) && hasReleaseValue(row[key]);
    value.textContent = available ? row[key] : '—';
    if (available && row.unit === '%') {
      const unit = document.createElement('span');
      unit.className = 'release-unit';
      unit.textContent = '%';
      value.append(unit);
    }
    entry.append(label, value);
    values.append(entry);
  }
  return values;
}

function renderReleaseTime(row, labels) {
  const instant = new Date(row.scheduled_at);
  if (!Number.isFinite(row.scheduled_at) || !Number.isFinite(instant.getTime())) return null;
  const scheduled = document.createElement('span');
  const time = document.createElement('time');
  if (row.time_precision === 'day') {
    scheduled.textContent = labels.scheduled_day + ' ';
    time.dateTime = /^\d{4}-\d{2}-\d{2}$/.test(row.release_day || '') ? row.release_day : instant.toISOString().slice(0, 10);
    time.textContent = time.dateTime;
  } else {
    scheduled.textContent = labels.scheduled + ' ';
    time.dateTime = instant.toISOString();
    time.textContent = new Intl.DateTimeFormat('sv-SE', {
      timeZone: currentLang === 'zh' ? 'Asia/Shanghai' : 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(instant);
  }
  scheduled.append(time);
  return scheduled;
}

function officialReleaseDiscrepancy(row, items) {
  // The NAR pending-sales comparisons use the seasonally adjusted national index.
  if (row.code !== 'pending-sales' || row.adjustment !== 'sa' || row.unit !== '%'
    || !['mom', 'yoy'].includes(row.series) || (row.stage != null && row.stage !== 'revised')
    || !row.schedule_source_url || !/^[+-]?\d+(?:\.\d+)?$/.test(row.actual)) return null;
  const matching = [];
  for (const item of items) {
    const release = item.daily_event?.release;
    if (release?.issuer !== 'nar' || !Array.isArray(release.claims) || release.claims.some(claim => !claim)) continue;
    const plan = makeDailyEventMarketPlan([row], [item]);
    if (plan.overflow.length || plan.attached.size) matching.push(item.daily_event);
  }
  if (matching.length !== 1) return null;
  const [{ release, sources }] = matching;
  const href = safeSourceUrl(release.official_link);
  if (!href || !/(^|\.)nar\.realtor$/.test(new URL(href).hostname)) return null;
  const claims = release.claims.filter(claim => claim.code === row.code && claim.measure === row.series);
  if (claims.length !== 1 || !Number.isFinite(claims[0].value)) return null;
  const [{ value, rounding }] = claims;
  const official = Array.isArray(sources) && sources.find(source => safeSourceUrl(source?.link) === href);
  if (!official || !/^\d{4}-(?:0[1-9]|1[0-2])$/.test(release.period)) return null;
  // A frozen claim can come from a secondary source. Confirm it in NAR's own report language.
  const month = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long' }).format(new Date(release.period + '-01'));
  const reported = new RegExp(`\\bpending home sales(?: index)? in ${month}(?: ${release.period.slice(0, 4)})? `
    + '(decreased|declined|fell|rose|increased) (?:by )?(\\d+(?:\\.\\d+)?)% (month-over-month|year-over-year)'
    + '(?: and (\\d+(?:\\.\\d+)?)% (month-over-month|year-over-year))?', 'i').exec(official.evidence);
  if (!reported) return null;
  const [, direction, amount, measure, secondAmount, secondMeasure] = reported;
  const change = row.series === 'mom' ? 'month-over-month' : 'year-over-year';
  const officialValue = Number(measure.toLowerCase() === change ? amount : secondMeasure?.toLowerCase() === change ? secondAmount : NaN)
    * (/^(?:rose|increased)$/i.test(direction) ? 1 : -1);
  if (officialValue !== value) return null;
  const halfStep = number => 0.5 * 10 ** -(String(number).split('.')[1]?.length || 0);
  // Leave figures compatible with rounding unlabelled.
  const tolerance = halfStep(row.actual) + Math.max(rounding || 0, halfStep(value));
  return Math.abs(Number(row.actual) - value) > tolerance + 1e-9 ? { href, value } : null;
}

function renderReleaseRow(row, statusKey, eventIssue, discrepancy = null) {
  const labels = t().hard_data;
  const pending = statusKey === 'pending';
  const publication = statusKey === 'published';
  const article = document.createElement('article');
  article.className = 'release-row' + (pending ? ' release-pending' : publication ? ' release-publication' : '');
  const identity = document.createElement('div');
  const heading = document.createElement('h3');
  heading.textContent = releaseName(row);
  const status = document.createElement('span');
  status.className = 'release-status';
  status.textContent = discrepancy ? labels.discrepancy
    : !pending && row.late_confirmation ? labels.confirmed_late : labels[statusKey];
  identity.append(heading, status);
  article.append(identity);
  if (!publication) article.append(renderReleaseValues(row, labels, pending, discrepancy));

  const meta = document.createElement('div');
  meta.className = 'release-meta';
  if (localizedText(row.period)) {
    const period = document.createElement('span');
    period.textContent = labels.period + ' ' + row.period;
    meta.append(period);
  }
  if (!publication && row.unit && row.unit !== '%') {
    const unit = document.createElement('span');
    unit.textContent = labels.unit + ' ' + releaseUnit(row.unit);
    meta.append(unit);
  }
  const scheduled = renderReleaseTime(row, labels);
  if (scheduled) meta.append(scheduled);
  const source = hardDataSource(row, labels.source, eventIssue);
  if (source) meta.append(source);
  if (discrepancy) {
    const note = document.createElement('span');
    note.textContent = labels.adopted_actual + ' ' + discrepancy.value + '% · ';
    const link = document.createElement('a');
    link.href = discrepancy.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = labels.official_release;
    note.append(link);
    meta.append(note);
  }
  article.append(meta);
  return article;
}

function renderHardData(data) {
  const block = $('hardDataBlock'), rows = $('hardDataRows'), quality = $('hardDataQuality');
  rows.replaceChildren();
  block.hidden = !hasHardData(data);
  if (block.hidden) {
    quality.textContent = '';
    quality.hidden = true;
    return;
  }
  const labels = t().hard_data;
  $('hardDataTitle').textContent = labels.title;
  const releases = Array.isArray(data.hard_data) ? data.hard_data.filter(row => row && typeof row === 'object') : [];
  const pending = Array.isArray(data.data_pending) ? data.data_pending.filter(row => row && typeof row === 'object') : [];
  const status = data.data_quality?.status;
  quality.textContent = status === 'partial' || status === 'unavailable' ? labels[status]
    : releases.length || pending.length ? '' : labels.empty;
  if ([...releases,...pending].some(row => row.source === 'FX678' && hasReleaseValue(row.previous))) {
    quality.textContent = [quality.textContent, labels.calendar_note].filter(Boolean).join(currentLang === 'zh' ? '' : ' ');
  }
  quality.hidden = !quality.textContent;
  const eventIssue = isDailyEventIssue(data);
  const overflow = new Set(eventIssue && Array.isArray(data.market_overflow_ids) ? data.market_overflow_ids : []);
  for (const row of releases) {
    const statusKey = hasReleaseValue(row.actual) ? 'released' : row.status === 'published' ? 'published' : 'pending';
    const discrepancy = statusKey === 'released' && overflow.has(row.id)
      ? officialReleaseDiscrepancy(row, data.items || []) : null;
    rows.append(renderReleaseRow(row, statusKey, eventIssue, discrepancy));
  }
  for (const row of pending) rows.append(renderReleaseRow(row, 'pending', eventIssue));
}

function renderBrief(data) {
  const block=$('briefBlock'), text=$('briefText');
  if(!block||!text)return;
  text.replaceChildren();
  const sentences=data.executive_summary?.sentences||[];
  $('briefTitle').textContent=currentLang==='zh'?'速读摘要':'Executive summary';
  const available = currentLang === 'zh' || sentences.every(row => typeof row.text_en === 'string' && row.text_en.trim() && !/\p{Script=Han}/u.test(row.text_en));
  if (sentences.length && !available) { const p=document.createElement('p'); p.textContent='English summary is unavailable for this archive.'; text.append(p); }
  const eventIssue = isDailyEventIssue(data);
  for (const sentence of available ? sentences : []) {
    const p = document.createElement('p');
    p.textContent = currentLang === 'zh' ? formatChinese(sentence.text) : sentence.text_en;
    const citedLinks = new Set();
    for (const id of sentence.item_ids || []) {
      const item = (data.items || []).find(item => item.id === id);
      if (!item) continue;
      const sources = eventIssue && Array.isArray(item.daily_event?.sources)
        ? (item.source_refs ?? ['1']).map(ref => item.daily_event.sources[Number(ref) - 1]).filter(Boolean)
        : [{ link: item.link, source_name: item.source_name }];
      for (const source of sources) {
        const href = eventIssue ? safeSourceUrl(source.link) : source.link;
        if (eventIssue && (!href || citedLinks.has(href))) continue;
        citedLinks.add(href);
        const a = document.createElement('a');
        a.href = href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = ' [' + sourceLabel(source.source_name, href) + ']';
        p.append(a);
      }
    }
    text.append(p);
  }
  const marketOutlook = (data.kind || 'daily') === 'daily' ? data.market_outlook : null;
  const outlook = marketOutlook ?? (available ? data.executive_summary?.outlook : null);
  const outlookText = currentLang === 'zh' ? outlook?.text : localizedText(outlook?.text_en);
  const showOutlook = typeof outlookText === 'string' && outlookText.trim();
  const summaryMissing = data.summary_status === 'unavailable';
  const missingNote = summaryMissing ? document.createElement('p') : null;
  if (missingNote) {
    missingNote.textContent = currentLang === 'zh' ? '本期暂无速读摘要。' : 'No executive summary for this issue.';
    if (marketOutlook) text.append(missingNote);
  }
  if (showOutlook) {
    if (marketOutlook || hasHardData(data)) {
      const heading = document.createElement('h3');
      heading.className = 'brief-outlook-title';
      heading.textContent = t().outlook_title;
      text.append(heading);
    }
    const p = document.createElement('p');
    p.className = 'brief-outlook';
    p.textContent = currentLang === 'zh' ? formatChinese(outlookText) : outlookText;
    if (marketOutlook && currentLang === 'zh') p.textContent = p.textContent.replace(/\s*（\s*/g, '（').replace(/\s*）\s*/g, '）');
    text.append(p);
  }
  if (missingNote && !marketOutlook) text.append(missingNote);
  block.hidden = !sentences.length && !summaryMissing && !((marketOutlook || hasHardData(data)) && showOutlook);
  const note=$('coverageNote');
  if (note) {
    const messages = [];
    if (hasHardData(data)) {
      const labels = t().hard_data;
      const review = data._diagnostics?.review;
      if (review?.status === 'fallback' || (review?.status === 'pass' && review.fallback_reason)) {
        messages.push(labels.review_fallback);
      } else if (review?.status === 'skipped') {
        messages.push(labels.review_skipped);
      }
      const rate = data.items?.[0];
      if (rate?.rate_fallback_origin || (Number.isFinite(rate?.published_at) && rate.published_at > 0 &&
          Number.isFinite(data.window?.lower) && rate.published_at < data.window.lower)) {
        const originalDate = articleDate(rate).label;
        const archiveDate = /^\d{4}-\d{2}-\d{2}$/.test(rate.rate_fallback_archive_date || '') ? rate.rate_fallback_archive_date : '';
        messages.push(originalDate ? labels.rate_published(originalDate)
          : archiveDate ? labels.rate_archive(archiveDate) : labels.rate_fallback);
      }
    }
    const rev = data.edition?.revision || 1;
    const recoveredFrom = data.recovered_from_revision ?? data._diagnostics?.recovered_from_revision;
    if (recoveredFrom && rev >= 2 && (data.kind === 'weekly' || data.kind === 'monthly')) {
      messages.push(currentLang === 'zh'
        ? (data.coverage_status ?? data.publication_status) === 'complete'
          ? `第 ${rev} 版：已补齐此前缺失的历史快照并完成重算。`
          : `第 ${rev} 版：已按补全后的材料重新生成。`
        : (data.coverage_status ?? data.publication_status) === 'complete'
          ? `Edition ${rev}: updated after previously missing snapshot coverage was restored.`
          : `Edition ${rev}: regenerated with updated historical inputs.`);
    }
    if (data.selection_shortfall > 0) messages.push(currentLang === 'zh'
      ? `本期选出 ${data.selection_count}／${data.selection_target} 条；写稿完成 ${data.items.length}／${data.content_target} 条。`
      : `Selected ${data.selection_count} of ${data.selection_target} target stories; writing completed for ${data.items.length} of ${data.content_target} planned stories.`);
    if (data.content_status === 'partial') messages.push(currentLang === 'zh'
      ? `本期刊出 ${data.items.length}／${data.content_target} 条，部分入选稿暂缓刊出。`
      : `This issue includes ${data.items.length} of ${data.content_target} planned stories. Some stories were held back.`);
    if ((data.coverage_status ?? data.publication_status) === 'degraded') {
      const reasons = Array.isArray(data.coverage_reasons) ? data.coverage_reasons : null;
      const fallback = currentLang === 'zh'
        ? '本期部分研究来源、栏目线索正文或历史材料存在缺口，已按已采材料定稿，详情见来源覆盖记录。'
        : 'Some research sources, section lead bodies, or historical inputs had gaps in this edition; see coverage details below.';
      if (reasons) {
        let added = 0;
        if (reasons.includes('market_data_gap')) {
          messages.push(currentLang === 'zh'
            ? '本期市场数据覆盖存在缺口，详情见硬数据区。'
            : 'Market data coverage is incomplete for this issue. See Hard data for details.');
          added++;
        }
        if (reasons.includes('snapshot_gap')) {
          const canAutoRevise = (data.kind === 'weekly' || data.kind === 'monthly') && rev === 1;
          messages.push(currentLang === 'zh'
            ? canAutoRevise
              ? '本期所覆盖周期内的部分历史采集快照暂缺；若在补齐窗口内补全快照，将自动生成第 2 版。'
              : '本期所覆盖周期内的部分历史采集快照存在缺口，已按当前已保留材料定稿，详情见来源与行业覆盖。'
            : canAutoRevise
              ? 'Some historical capture snapshots in this period are missing; if restored within the recovery window, Edition 2 will be generated automatically.'
              : 'Some historical records were unavailable. See Source and sector coverage for details.');
          added++;
        }
        if (reasons.includes('required_source') || reasons.includes('section_lead_gap')) {
          messages.push(currentLang === 'zh'
            ? '本期存在必需研究来源故障或重要栏目候选正文／时效缺口，详情见来源与行业覆盖。'
            : 'Required research sources failed or key sections lacked verified leads in this issue; see Source and sector coverage.');
          added++;
        }
        if (!added) messages.push(fallback);
      } else {
        messages.push(fallback);
      }
    }
    note.textContent = messages.join(currentLang === 'zh' ? '' : ' ');
    note.hidden = !messages.length;
  }
  const details=$('researchCoverage'), list=$('researchStatus');
  if (details && list) renderSourceCoverage(data, details, list);

  const audit = data._diagnostics?.editorial_coverage;
  if (audit && details && list) {
    details.hidden = false;
    $('researchTitle').textContent = currentLang === 'zh' ? '来源与行业覆盖' : 'Source and sector coverage';
    for (const asset of audit.assets || []) {
      const li = document.createElement('li');
      li.textContent = currentLang === 'zh'
        ? asset.label + '：本期 ' + asset.selected + ' 条' + (data.kind === 'daily' ? '；近 5 个工作日已记录 ' + asset.recent_selected + ' 条' : '')
        : (localizedText(tagLabelEn(asset.id)) || 'Other assets') + ': ' + (Number.isFinite(asset.selected) ? asset.selected : '—') + ' selected';
      list.append(li);
    }
    if (audit.unclassified_selected > 0) {
      const li = document.createElement('li');
      li.textContent = currentLang === 'zh' ? '未标注资产类型：本期 ' + audit.unclassified_selected + ' 条。' : 'Unclassified asset type: ' + audit.unclassified_selected + ' selected.';
      list.append(li);
    }
    for (const section of Object.values(audit.sections || {})) for (const source of section.source_failures || []) {
      const li = document.createElement('li');
      li.textContent = (localizedText(source.name) || localizedText(source.id) || 'Source') + (currentLang === 'zh' ? '：关键来源尚未取全。' : ': key source incomplete.');
      list.append(li);
    }
    for (const [id, section] of Object.entries(audit.sections || {})) if (section.evidence_gap || section.qualification_gap) {
      const li = document.createElement('li'), acquisition = section.lead_acquisition, label = I18N[currentLang].sec[id] || localizedText(id.toUpperCase()) || 'Other news';
      li.textContent = currentLang === 'zh'
        ? `${label}：已检查 ${acquisition.attempted} 条线索，正文可读 ${acquisition.readable} 条；${section.evidence_gap ? '正文尚未取全' : '部分线索时效尚待验证'}，不代表市场没有消息。`
        : `${label}: checked ${acquisition.attempted} leads; ${acquisition.readable} bodies readable. ${section.evidence_gap ? 'Some bodies remain unavailable.' : 'Some dates remain unverified.'}`;
      list.append(li);
    }
    if (data.kind === 'daily' && audit.history?.missing_dates?.length) {
      const li = document.createElement('li');
      li.textContent = currentLang === 'zh' ? '近期记录有缺口，不能视为完整行业覆盖。' : 'Recent issue history has gaps; sector coverage is incomplete.';
      list.append(li);
    }
  }
  if (details && hasHardData(data)) {
    details.hidden = false;
    $('researchTitle').textContent = currentLang === 'zh' ? '来源与行业覆盖 · 数据明细' : 'Source and sector coverage · Data details';
  }
}

function formatChinese(value) {
  return String(value || '').replace(/[—–]/g, '--').replace(/([\u3400-\u9fff])([A-Za-z0-9])/g, '$1 $2').replace(/([A-Za-z0-9%])([\u3400-\u9fff])/g, '$1 $2')
    .replace(/([\u3400-\u9fff])[,:;!?]/g, (m, ch) => ch + ({ ',': '，', ':': '：', ';': '；', '!': '！', '?': '？' }[m.at(-1)]))
    .replace(/[,:;!?](?=[\u3400-\u9fff])/g, ch => ({ ',': '，', ':': '：', ';': '；', '!': '！', '?': '？' }[ch])).replace(/\s*([，。！？；：、])\s*/g, '$1');
}
