/* Static, reader-facing projection of the existing published daily archives.
 * No model calls, no writes to data/, no copies of raw evidence or diagnostics. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { eventSourceLink } from '../public/daily-cards.mjs';

const origin = 'https://news-agent-mu.vercel.app';
const root = fileURLToPath(new URL('../', import.meta.url));
export const pilotStart = '2026-12-08';
const dateName = /^\d{4}-\d{2}-\d{2}$/;
const sections = { national: 'U.S. housing market', sunbelt: 'Sun Belt housing', btr: 'Build-to-rent and single-family rentals', cre: 'Commercial real estate', institutional: 'Institutional capital' };
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
const english = value => typeof value === 'string' && /[A-Za-z]/.test(value) && !/[\p{Script=Han}]/u.test(value);
function sourceUrl(value) {
  try { const u = new URL(value); const credentials = /token|api.?key|secret|password|^(?:.*[_-])?(?:credential|signature|authorization|auth|jwt|session(?:[_-]?id)?|key|access[_-]?code)$/i; return /^https?:$/.test(u.protocol) && !u.username && !u.password && ![...u.searchParams.keys()].some(key=>credentials.test(key)) ? u.href : ''; } catch { return ''; }
}
function calendarDate(value) {
  const d = new Date(value);
  return Number.isFinite(+d) ? d.toISOString().slice(0, 10) : '';
}
function labelDate(date) {
  return new Intl.DateTimeFormat('en-US', { year:'numeric', month:'long', day:'numeric', timeZone:'UTC' }).format(new Date(date));
}
function sources(item) {
  const candidates = [{link:item.link, source_name:item.source_name, published_at:item.published_at}, ...(item.daily_event?.sources || [])];
  const seen = new Set();
  return candidates.flatMap(s => {
    const href = sourceUrl(s.link);
    if (!href || seen.has(href)) return [];
    seen.add(href);
    return [{href, name:english(s.source_name) ? s.source_name : new URL(href).hostname, date:s.published_at ? calendarDate(s.published_at) : ''}];
  });
}

// Mirrors the existing English live-reader excerpt guards. Only the already
// visible excerpt can be published; frozen evidence may provide exactly one
// verified metric sentence under the same event/attribution constraints.
const localized = value => english(value) ? value : '';
const excerptPromotion = /\b(?:brought to you by|subscribe to our newsletter|media contacts?\b.{0,50}@)/i;

function frozenEnglishExcerpt(item) {
  const source = item.daily_event?.sources?.[0];
  if (!source || source.id !== item.id || source.role !== 'primary' || source.link !== item.link
    || !eventSourceLink(source.link) || !sourceUrl(source.link) || typeof item.title !== 'string' || typeof Intl.Segmenter !== 'function') return '';
  const evidence = localized(source.evidence);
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
  let quote = localized(item.evidence_quote).trim();
  const afterTitle = item.title && quote.startsWith(item.title) ? quote.slice(item.title.length).trimStart() : quote;
  const greeting = /^(?:Published on [^.!?]{1,140}? )?Happy holidays[!.]/i.test(afterTitle);
  if (excerptPromotion.test(quote) || (primary && greeting)) {
    quote = primary ? frozenEnglishExcerpt(item) : '';
    if (!quote) return '';
  }
  if (item.source_id === 'mnd-rates' && quote.startsWith(item.title + ' By: ')) {
    // Older MND archives contain a captured relative timestamp instead of the
    // absolute clock. Strip only the recognized byline/timestamp, never expand
    // the stored excerpt or use the source description.
    quote = quote.slice(item.title.length).replace(/^ By: .{1,100}?\b(?:\d{1,2}:\d{2} (?:AM|PM)|\d{1,3} Min, \d{1,2} Secs? ago|\d{1,2} Hours?, \d{1,2} Mins? ago)\s+/, '').trim();
    if (quote.startsWith('By:')) return '';
  }
  if (!/[A-Za-z]/.test(quote)) return '';
  let label = 'Source excerpt';
  if (primary && item.source_id === 'mnd-rates' && item.rate_quote?.date && item.rate_quote.date !== originalDate
    && /^\d{4}-\d{2}-\d{2}$/.test(originalDate) && Number.isFinite(Date.parse(originalDate))) {
    const date = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
    label += ' (' + date.format(new Date(originalDate)) + ')';
  }
  return `${label}: ${quote}`;
}

function articleDate(item) {
  const day = dateName.test(item.published_date || '') ? item.published_date : null;
  return day || (Number.isFinite(item.published_at) && item.published_at > 0
    ? new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(item.published_at) : '');
}
export function cardBody(item, issue) {
  const primary = issue.daily_event_policy === 'daily-events-v1' && item.daily_event;
  const main = item.market_ids ? localized(item.summary_en) : englishExcerpt(item, primary, articleDate(item));
  return [main, localized(item.rate_release?.en)].filter(Boolean).join(' ');
}

// Publication quality and coverage completeness are separate contracts.
function marketDataGapOnly(issue) {
  return issue?.publication_status === 'degraded' &&
    issue.coverage_status === 'degraded' &&
    Array.isArray(issue.coverage_reasons) &&
    issue.coverage_reasons.length === 1 &&
    issue.coverage_reasons[0] === 'market_data_gap';
}

export function eligible(issue, date) {
  return dateName.test(date) && date >= pilotStart && calendarDate(date) === date &&
    issue?.kind === 'daily' && issue.date === date &&
    (issue.publication_status === 'complete' || marketDataGapOnly(issue)) && issue.content_status === 'passed' && issue.delivery_state === 'ready' &&
    english(issue.executive_summary?.text_en) && Array.isArray(issue.items) && issue.items.length > 0 &&
    issue.items.every(item => english(item.rate_quote?.title || item.title) && sources(item).some(s => s.date)) &&
    // At most 5% of cards may have a suppressed/unverified excerpt, matching
    // the live reader while preventing index-only headline shells.
    issue.items.filter(item => cardBody(item, issue)).length / issue.items.length >= .95;
}
function description(issue) {
  const text = issue.executive_summary.text_en.trim().replace(/\s+/g, ' ');
  return text.length <= 160 ? text : text.slice(0, 157).replace(/\s+\S*$/, '') + '…';
}
// Host-specific analytics is opt-in; self-hosted archive builds need no tracker.
const vercelAnalyticsScript = '<script defer src="/_vercel/insights/script.js"></script>';
const link = (url, text) => `<a href="${escape(url)}">${escape(text)}</a>`;
function page(title, desc, route, content, vercelAnalytics) {
  const canonical = origin + route;
  return `<!DOCTYPE html>
<html lang="en-US"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title><meta name="description" content="${escape(desc)}">
<link rel="canonical" href="${escape(canonical)}"><meta property="og:type" content="website"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(desc)}"><meta property="og:url" content="${escape(canonical)}"><meta property="og:locale" content="en_US">
<link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="/archive.css?v=2026-12-24-home"></head>
<body class="archive-page"><header class="topbar"><div class="brand"><span class="logo" aria-hidden="true">🏠</span><a class="archive-brand" href="/">US Housing Daily</a><span class="tagline">Housing news, data and research</span></div><a class="archive-app" href="/" aria-label="Back to home">← Home</a></header>
<main class="archive-main">${content}</main><footer class="bottombar"><a href="/">Home</a><a href="/daily">Daily archive</a><a href="/about">About</a><a href="mailto:casa@lasca.ai?subject=US%20Housing%20Daily">Contact us</a></footer>${vercelAnalytics ? vercelAnalyticsScript : ''}</body></html>`;
}
function aboutPage(vercelAnalytics) {
  return page('About & editorial method | US Housing Daily',
    'Learn how US Housing Daily selects, checks and attributes U.S. housing news and real estate research.',
    '/about', `
<div class="archive-heading"><p class="archive-kicker">US HOUSING DAILY</p><h1>About this publication</h1>
<p>US Housing Daily is an AI-assisted news and research digest for readers following the U.S. housing market. Our coverage includes mortgage rates, Sun Belt housing, build-to-rent and single-family rentals, commercial real estate, and institutional capital.</p>
<p><a href="/">Read the latest edition</a> · <a href="/daily">Browse the daily archive</a></p></div>
<section class="archive-section"><h2>How we select and check stories</h2>
<p>We draw on public economic releases, research reports, and published news. Stories are selected for relevance and evidence, rather than filling a fixed quota. Our automated workflow collects and checks source material, selects stories, prepares summaries, and reviews them before publication. AI-generated summaries can still contain errors.</p>
<p>Examples of sources used include the <a href="https://www.federalreserve.gov/">Federal Reserve</a>, <a href="https://www.census.gov/construction/nrc/current/index.html">U.S. Census Bureau</a>, <a href="https://www.freddiemac.com/pmms">Freddie Mac</a>, <a href="https://www.mortgagenewsdaily.com/">Mortgage News Daily</a>, <a href="https://www.redfin.com/news/">Redfin</a>, and <a href="https://www.colliers.com/en/research">Colliers Research</a>. Source links and publication dates are provided alongside stories so you can check the original reporting.</p>
<p>Unconfirmed releases are marked as pending and coverage gaps are identified where detected. We may refer to a previous mortgage-rate quote when newer data is unavailable; its source date is shown. The archive does not include every edition.</p></section>
<section class="archive-section"><h2>When editions are published</h2>
<p>Daily editions are published on weekdays, with weekly and monthly research digests also available. The live reader identifies the issue date and highlights a delayed daily edition when an older issue is displayed. The English archive provides stable links for eligible published daily editions. The live reader also offers Chinese summaries.</p></section>
<section class="archive-section"><h2>Using the reader</h2>
<p>The live reader does not require an account. It uses <a href="https://vercel.com/docs/analytics/privacy-policy">Vercel Web Analytics</a> to measure website traffic; the language choice and selected filters are stored in your browser. The initial language can be selected using your browser preferences or the country reported by the hosting provider. You can change the language manually.</p>
<p>Read the underlying source before relying on a summary. The digest is provided for research and information, not as a personalized investment recommendation.</p></section>
<section class="archive-summary" aria-label="Corrections and contact"><h2>Questions or corrections?</h2>
<p>If a figure, source link, or summary appears incorrect, send us the edition date and the item in question.</p>
<p><a href="mailto:casa@lasca.ai?subject=US%20Housing%20Daily%20%7C%20Feedback">casa@lasca.ai</a></p></section>`,vercelAnalytics);
}
function summaryBlock(issue) {
  const rows = issue.executive_summary.sentences;
  const items = new Map(issue.items.map(item => [item.id, item]));
  const sentences = Array.isArray(rows) && rows.length && rows.every(r => english(r.text_en)) ?
    rows.map(r => {
      const refs = [...new Set((r.item_ids || []).flatMap(id => sources(items.get(id) || {}).map(s => s.href)))];
      const refsHtml = refs.map((url,i) => link(url, 'Source ' + (i+1))).join(' · ');
      return `<p>${escape(r.text_en)}${refsHtml ? ` <span class="archive-cites">[${refsHtml}]</span>` : ''}</p>`;
    }).join('') : `<p>${escape(issue.executive_summary.text_en)}</p>`;
  return `<section class="archive-summary" aria-label="Executive summary"><h2>Executive summary</h2>${sentences}</section>`;
}
function card(item, issue) {
  const refs = sources(item);
  const heading = item.rate_quote?.title || item.title;
  return `<article class="card archive-card"><h3>${link(refs[0].href, heading)}</h3>
${cardBody(item, issue) ? `<p class="card-summary">${escape(cardBody(item, issue))}</p>` : '<p class="card-summary archive-no-excerpt">No verified excerpt is available. Read the original article.</p>'}
<ul class="archive-sources">${refs.map(s => `<li>${link(s.href,s.name)}${s.date ? ` · <time datetime="${s.date}">${labelDate(s.date)}</time> (UTC)` : ''}</li>`).join('')}</ul></article>`;
}
function issuePage(issue, previous, next, vercelAnalytics) {
  const date = issue.date;
  const navigation = `<nav class="archive-nav" aria-label="Editions">${previous ? link('/daily/'+previous,'← '+labelDate(previous)) : '<span></span>'}${link('/daily','All editions')}${next ? link('/daily/'+next,labelDate(next)+' →') : '<span></span>'}</nav>`;
  const coverage = issue.window?.lower && issue.window?.upper ? `<p class="archive-date">Coverage: ${escape(new Date(issue.window.lower).toISOString().slice(0,16).replace('T',' '))} to ${escape(new Date(issue.window.upper).toISOString().slice(0,16).replace('T',' '))} UTC</p>` : '';
  const coverageNotice = marketDataGapOnly(issue)
    ? '<p class="archive-date" role="note">Coverage note: Some scheduled market data was unavailable when this edition was published. The articles shown passed content checks. Open the live reader and select this edition for coverage details.</p>'
    : '';
  const groups = new Map();
  for(const item of issue.items) {
    const section = sections[item.section] || 'Other housing and real estate news';
    if(!groups.has(section)) groups.set(section,[]);
    groups.get(section).push(item);
  }
  const body = [...groups].map(([heading,items]) => `<section class="archive-section"><h2>${escape(heading)}</h2>${items.map(item=>card(item,issue)).join('')}</section>`).join('');
  return page('U.S. Housing Market News – '+labelDate(date)+' | US Housing Daily',description(issue),'/daily/'+date,
    `<div class="archive-heading"><p class="archive-kicker">DAILY EDITION · ENGLISH ARCHIVE</p><h1>U.S. housing market news — ${labelDate(date)}</h1><p class="archive-date">Edition date: <time datetime="${date}">${labelDate(date)}</time></p>${coverage}${coverageNotice}</div>${navigation}${summaryBlock(issue)}${body}${navigation}`,vercelAnalytics);
}
export async function buildArchives(dataDir = path.join(root,'data'), outDir = path.join(root,'public'), { vercelAnalytics = false } = {}) {
  const issues = [];
  for (const file of await fs.readdir(dataDir)) {
    if (!/^\d{4}-\d{2}-\d{2}\.json$/.test(file)) continue;
    const date = file.slice(0,-5), issue = JSON.parse(await fs.readFile(path.join(dataDir,file),'utf8'));
    if (eligible(issue,date)) issues.push(issue);
  }
  issues.sort((a,b)=>a.date.localeCompare(b.date));
  const dir = path.join(outDir,'daily');
  await fs.mkdir(dir,{recursive:true});
  // Existing generated files are never reused by a fresh deployment. An in-place
  // rebuild also makes a retracted edition return 404 rather than serve stale content.
  const wanted = new Set(issues.map(i=>i.date+'.html'));
  for (const file of await fs.readdir(dir)) {
    if (/^\d{4}-\d{2}-\d{2}\.html$/.test(file) && !wanted.has(file)) await fs.unlink(path.join(dir,file));
  }
  for (const [idx,issue] of issues.entries())
    await fs.writeFile(path.join(dir,issue.date+'.html'),issuePage(issue,issues[idx-1]?.date,issues[idx+1]?.date,vercelAnalytics));
  const list = [...issues].reverse().map(i=>`<article class="card archive-card"><h2>${link('/daily/'+i.date,labelDate(i.date))}</h2><p>${escape(description(i))}</p>${marketDataGapOnly(i) ? '<p class="archive-date">Market data coverage incomplete.</p>' : ''}</article>`).join('');
  await fs.writeFile(path.join(outDir,'daily.html'),page('Daily archive | US Housing Daily','Browse published English editions of US Housing Daily, with original reporting and source dates.','/daily',`<div class="archive-heading"><p class="archive-kicker">RESEARCH ARCHIVE</p><h1>Daily editions</h1><p>Published English editions with original source links. For Chinese or the latest edition, open the live reader.</p></div>${list}`,vercelAnalytics));
  await fs.writeFile(path.join(outDir,'about.html'),aboutPage(vercelAnalytics));
  const routes = ['/', '/about', '/daily', ...issues.map(i=>'/daily/'+i.date)];
  await fs.writeFile(path.join(outDir,'sitemap.xml'),`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${routes.map(r=>`  <url><loc>${origin+r}</loc></url>`).join('\n')}\n</urlset>\n`);
  await fs.writeFile(path.join(outDir,'robots.txt'),`User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`);
  return issues.map(i=>i.date);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log('Indexed:', (await buildArchives(undefined,undefined,{vercelAnalytics:process.argv.includes('--vercel-analytics')})).join(', '));
