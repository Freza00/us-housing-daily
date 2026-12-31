import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { etMidnight } from './calendar.mjs';
import { detectXmlFeedType, parseFeedDetailed, makeItem, decode, canonicalUrl, itemId } from './news-core.mjs';
import { nativeFetch } from './source-http.mjs';

export async function mapLimit(values, limit, fn) {
  const result = new Array(values.length); let index = 0;
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    for (;;) { const i = index++; if (i >= values.length) return; result[i] = await fn(values[i], i); }
  }));
  return result;
}
const hash = s => createHash('sha256').update(s).digest('hex');
const clean = s => decode(String(s).replace(/<(script|style|svg|nav|footer|header|aside|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' '));
const attr = (s, name) => s.match(new RegExp('\\b' + name + '\\s*=\\s*["\']([^"\']+)["\']', 'i'))?.[1] || '';
const errorMessage = e => e.message + (e.cause?.code ? ' (' + e.cause.code + ')' : '');
const hostname = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
export const isGoogleNews = url => hostname(url) === 'news.google.com';
const scopedPublisher = url => /^(?:resiclubanalytics\.com|news\.btrlist\.com|harconnect\.com|pei-privaterealestate\.com|perenews\.com)$/.test(hostname(url));
const googleShellTitle = title => /^(?:redirect(?:ing)? (?:via|to) )?google news(?:\s*[-|:]\s*(?:redirect|headlines))?$/i.test(typeof title === 'string' ? title : '');
export function hasPublicationEvidence(item) {
  if (!item || typeof item !== 'object' || typeof item.description !== 'string') return false;
  const scoped = scopedPublisher(item.final_url || item.link);
  const minimum = scoped || item.extraction === 'rss' || item.evidence_status === 'feed_excerpt' ? 160 : 80;
  return item.mode !== 'discovery_only' && item.mode !== 'disabled' && !item.google_news_shell
    && !isGoogleNews(item.final_url || item.link) && !googleShellTitle(item.title)
    && item.access !== 'paywalled' && item.evidence_status !== 'insufficient' && item.description.trim().length >= minimum
    && (!scoped || item.extraction === 'publisher_body');
}

// Press announcements announce the publication of a different document. A
// release notification is evidence of its date, not of the discussion itself.
const fedMinutesTitle = /^(?:Minutes of (?:the )?Federal Open Market Committee|FOMC Minutes),?\s+/i;
const minutesMonths = 'January February March April May June July August September October November December'.split(' ');
const minutesNoticePath = /^\/newsevents\/pressreleases\/monetary(\d{4})(\d{2})(\d{2})[a-z]\.htm$/i;
const minutesDocumentPath = /^\/monetarypolicy\/fomcminutes(\d{4})(\d{2})(\d{2})\.htm$/i;
const fedMinutesUrl = url => {
  try { const parsed = new URL(url); return parsed.protocol === 'https:' && hostname(url) === 'federalreserve.gov'
      && !parsed.username && !parsed.password && !parsed.search ? parsed : null; } catch { return null; }
};
function minutesMeetingDay(value) {
  const m = /^(?:[A-Za-z]+\s+\d{1,2}\s*[-–—]\s*)?([A-Za-z]+)\s+(?:\d{1,2}\s*[-–—]\s*)?(\d{1,2}),\s*(20\d{2})$/.exec(String(value || '').trim());
  if (!m) return '';
  const month = minutesMonths.findIndex(name => name.toLowerCase() === m[1].toLowerCase()) + 1;
  const day = [m[3], String(month).padStart(2, '0'), m[2].padStart(2, '0')].join('-');
  const stamp = Date.parse(day + 'T00:00:00Z');
  return month && Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === day ? day : '';
}
function minutesTitleDay(title) { return fedMinutesTitle.test(title || '') ? minutesMeetingDay(title.replace(fedMinutesTitle, '')) : ''; }
function minutesPathDay(match) { return match?.slice(1).join('-') || ''; }
function minutesCandidate(item) {
  const url = fedMinutesUrl(item?.link);
  return !!url && (minutesDocumentPath.test(url.pathname) || (minutesNoticePath.test(url.pathname) && fedMinutesTitle.test(item.title || '')));
}
function minutesNoticeDocument(html, url, title) {
  const notice = fedMinutesUrl(url), day = minutesTitleDay(title);
  if (!notice || !day || !minutesNoticePath.test(notice.pathname) || minutesPathDay(minutesNoticePath.exec(notice.pathname)) <= day) return '';
  const expected = '/monetarypolicy/fomcminutes' + day.replaceAll('-', '') + '.htm';
  // The official HTML anchor is usually just "HTML", so general directory
  // link discovery drops it. Only follow the same-host verified meeting URL.
  const links = [...html.matchAll(/<a\b[^>]*\bhref\s*=\s*["']([^"']+)["'][^>]*>/gi)]
    .map(match => { try { return fedMinutesUrl(new URL(decode(match[1]), url).href); } catch { return null; } })
    .filter(link => link && link.pathname.toLowerCase() === expected);
  return links.length ? 'https://www.federalreserve.gov' + expected : '';
}
const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
// The opening page is the financial-markets briefing, not the policy
// deliberations. Select complete, attributed original sentences from the
// verified report sections into the existing 1,800-character writing budget.
function minutesDiscussion(html, url) {
  const doc = fedMinutesUrl(url), day = minutesPathDay(minutesDocumentPath.exec(doc?.pathname || ''));
  if (!day) return '';
  const article = divContent(html, /\bid=["']article["']/);
  const opening = article.match(/<h3\b[^>]*>\s*Minutes of the Federal Open Market Committee\s*<\/h3>\s*(?:<!--[\s\S]*?-->\s*)*<p\b[^>]*>\s*<strong\b[^>]*>([\s\S]*?)<\/strong>/i);
  if (!opening || minutesMeetingDay(clean(opening[1])) !== day) return '';
  const buckets = { policy: [], financial: [], money: [], outlook: [] };
  let section = '';
  for (const p of article.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    let paragraph = p[1];
    const heading = paragraph.match(/^\s*<strong\b[^>]*>([\s\S]*?)<\/strong>\s*(?:<br\s*\/?>)?/i);
    if (heading) {
      const name = clean(heading[1]);
      if (/^Committee Policy Actions$/i.test(name)) break;
      if (/^Policymakers. Discussion\b/i.test(name)) section = 'policy';
      else if (/^Staff Review of the Financial Situation$/i.test(name)) section = 'financial';
      else if (/^Developments in Financial Markets and Open Market Operations$/i.test(name)) section = 'money';
      else if (/^Staff Economic Outlook$/i.test(name)) section = 'outlook';
      else section = '';
      paragraph = paragraph.slice(heading[0].length);
    }
    if (!section) continue;
    const sentences = [...sentenceSegmenter.segment(clean(paragraph))].map(row => row.segment.trim())
      .filter(text => text.length >= 45 && /[.!?]$/.test(text));
    if (sentences.length) buckets[section].push(...sentences);
  }
  const policy = buckets.policy.filter(s => /\b(?:participants?|members?)\b/i.test(s)
    && /\b(?:policy|target range|neutral rate|interest rates?|inflation|financial conditions|mortgage|housing|credit)\b/i.test(s));
  // Fail closed on a nav-only, truncated or wrong-document response.
  if (policy.length < 2) return '';
  const selected = [];
  const add = (sentence) => {
    if (sentence && !selected.includes(sentence) && [...selected, sentence].join(' ').length <= 1800) selected.push(sentence);
  };
  const pick = (bucket, re) => add(bucket.find(s => re.test(s) && !selected.includes(s)));
  pick(policy, /\boutlook for monetary policy beyond\b/i);
  if (!selected.length) pick(policy, /\b(?:further (?:increases|reductions|cuts|adjustments|policy firming|policy easing)|path of the policy rate|future policy rate)\b/i);
  pick(policy, /\b(?:saw some merit|larger than \d+ basis points|dissent(?:ed)?|different views)\b/i);
  pick(policy, /\b(?:mortgage rates?|commercial real estate|housing (?:market|activity|demand|sector|construction))\b/i);
  pick(buckets.financial, /\b(?:residential mortgage credit|mortgage activity|mortgage credit|mortgage lending|mortgage originations)\b/i);
  pick(policy, /\blarger than \d+ basis points\b/i);
  pick(policy, /\b(?:neutral rate|longer.run policy rate)\b/i);
  pick(policy, /\b(?:inflation risks|inflation had|inflation pressures|inflation remained|inflation data)\b/i);
  pick(policy, /\b(?:financial conditions were|financial conditions as|financial conditions had|financial conditions continued)\b/i);
  // Keep the antecedent if a following sentence uses RMPs as an acronym.
  const rmp = buckets.money.findIndex(s => /reserve management purchases \(RMPs\)/i.test(s));
  if (rmp >= 0) {
    const pair = [buckets.money[rmp], buckets.money[rmp + 1]].filter(Boolean).join(' ');
    if ([...selected, pair].join(' ').length <= 1800) add(pair);
  }
  pick(buckets.outlook, /\b(?:inflation forecast|inflation was expected|forecast for inflation)\b/i);
  for (const sentence of policy) add(sentence);
  return selected.length >= 2 && selected.join(' ').length >= 160 ? selected.join(' ') : '';
}

// A separate generation-only gate preserves all historical archive contracts.
export function hasCurrentPublicationEvidence(item) {
  if (!hasPublicationEvidence(item)) return false;
  if (!minutesCandidate(item)) return true;
  const url = fedMinutesUrl(item.link), expected = minutesTitleDay(item.title);
  return item.extraction === 'fomc_minutes_body' && !!expected
    && minutesPathDay(minutesDocumentPath.exec(url.pathname)) === expected
    && typeof item.description === 'string' && item.description.length >= 160;
}

function attemptError(url, error) {
  const message = errorMessage(error);
  const status = message.match(/^HTTP (\d{3})$/)?.[1];
  const code = error.sourceCode || (status ? 'http_' + status
    : /ERR_TLS_CERT_ALTNAME_INVALID|hostname.*certificate/i.test(message) ? 'tls_hostname'
    : /AbortError|TimeoutError/.test(error.name) || /timeout|ETIMEDOUT/i.test(message) ? 'timeout' : 'fetch_error');
  return { url, code, error: message };
}

function divContent(html, marker) {
  let start;
  for (const match of html.matchAll(/<div\b[^>]*>/gi)) if (marker.test(match[0])) { start = match; break; }
  if (!start) return '';
  const rest = html.slice(start.index + start[0].length);
  let depth = 1;
  for (const match of rest.matchAll(/<\/?div\b[^>]*>/gi)) {
    depth += match[0].startsWith('</') ? -1 : 1;
    if (!depth) return rest.slice(0, match.index);
  }
  return '';
}
function dateFields(value) {
  const text = String(value || '').trim();
  let day = text.match(/^\d{4}-\d{2}-\d{2}$/)?.[0] || (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(text) ? text.slice(0,10) : null);
  if (!day && /^(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+20\d{2}$/i.test(text)) { const n = Date.parse(text + ' UTC'); if (Number.isFinite(n)) day = new Date(n).toISOString().slice(0, 10); }
  const timestamp = day ? etMidnight(day) + 12 * 3600000 : Date.parse(text);
  return { published_at: Number.isFinite(timestamp) ? timestamp : 0, date_precision: day ? 'day' : 'timestamp', ...(day ? { published_date: day } : {}) };
}
const parseDate = value => dateFields(value).published_at;
const calendarDay = String.raw`((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+20\d{2})`;
const calendarDateRe = new RegExp(String.raw`\b${calendarDay}\b`, 'i');
const declaredPdfReleaseDateRe = new RegExp(String.raw`\bData\s+released\s+on\s+(?:[A-Za-z]+,\s+)?${calendarDay}\b`, 'i');
const pressReleaseDatelineRe = new RegExp(String.raw`<p\b[^>]*>\s*<(?:strong|b)\b[^>]*>[^<]{0,110}?\b${calendarDay}\b\s*(?:</(?:strong|b)>\s*)?[-–—]`, 'i');

export function extractArticle(html, url, source = {}) {
  const metadata = {};
  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) metadata[attr(match[0], 'property') || attr(match[0], 'name') || attr(match[0], 'itemprop')] = decode(attr(match[0], 'content'));
  const jsonNodes = [];
  const visit = value => { if (!value || typeof value !== 'object') return; if (Array.isArray(value)) return value.forEach(visit); jsonNodes.push(value); if (value['@graph']) visit(value['@graph']); };
  for (const match of html.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) { try { visit(JSON.parse(match[1])); } catch {} }
  const article = jsonNodes.find(x => /Article|NewsArticle|BlogPosting|Report/i.test(String(x['@type']))) || {};
  let title = clean(article.headline || metadata['og:title'] || html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] || html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '');
  const contentHtml = html.replace(/<(script|style|svg|noscript|header|footer|nav|aside)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const main = contentHtml.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1] || contentHtml.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1];
  const fallback = contentHtml.match(/<body\b[^>]*>([\s\S]*)<\/body>/i)?.[1];
  const marker = source.content_start ? contentHtml.indexOf(source.content_start) : -1;
  let body = clean(marker >= 0 ? contentHtml.slice(marker) : article.articleBody || (clean(main || '').length >= 160 ? main : fallback || main) || fallback || metadata.description || metadata['og:description'] || '');
  if (marker < 0 && !article.articleBody) {
    const headings = [...contentHtml.matchAll(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]>/gi)].map(match => clean(match[1])).filter(value => value.length > 8);
    const matching = headings.find(value => title.toLowerCase().includes(value.toLowerCase()) || value.toLowerCase().includes(title.toLowerCase()));
    const heading = matching || (clean(main || '').length < 160 ? headings[0] : '');
    const at = heading ? body.indexOf(heading) : -1;
    if (at >= 0) body = body.slice(at);
    else if (/^(?:skip to main content|an official website|here.s how you know)\b/i.test(body)) body = clean(metadata.description || metadata['og:description'] || '');
  }
  const host = hostname(url);
  const nmhcRelease = host === 'nmhc.org' && /^\/resources\/nmhc-quarterly-survey-of-apartment-conditions-[a-z]+-20\d{2}\/?$/i.test(new URL(url).pathname);
  const nmhcPageDate = nmhcRelease && jsonNodes.find(node => node['@type'] === 'WebPage' && typeof node.url === 'string'
    && canonicalUrl(node.url) === canonicalUrl(url))?.datePublished;
  const nmhcDate = host === 'nmhc.org' && html.match(/<h4\b[^>]*class=["'][^"']*\bpage__header--date\b[^"']*["'][^>]*>([\s\S]*?)<\/h4>/i)?.[1];
  const explicit = article.datePublished || metadata['article:published_time'] || metadata['datePublished'] || metadata['pubdate'] || html.match(/<time\b[^>]*datetime=["']([^"']+)/i)?.[1];
  const visible = !scopedPublisher(url) && host !== 'nmhc.org' && body.slice(0, 1800).match(/\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+20\d{2}\b/i)?.[0];
  let extraction = marker >= 0 ? 'marker' : article.articleBody ? 'structured' : main ? 'semantic' : fallback ? 'body_fallback' : 'metadata';
  let access = /sign (?:up|in)|unlock (?:the )?(?:full|report)|complete (?:the )?form/i.test(body) ? 'preview' : 'public';
  let pressReleaseDate = null;
  // HAR's independently published monthly archives expose the real headline and
  // dateline inside the press-content block, not the generic page title.
  if (host === 'har.com' && /^\/content\/department\/(?:mls|rental_market_update)\/?$/.test(new URL(url).pathname)) {
    const scope = divContent(contentHtml, /\bid=["']press-content["']/);
    const headline = contentHtml.match(/<h2\b[^>]*\bdata-translate-report\b[^>]*>([\s\S]*?)<\/h2>/i);
    const dated = clean(scope).match(new RegExp(String.raw`\bHOUSTON\s*(?:--|[-–—])?\s*\(\s*${calendarDay}\s*\)`, 'i'));
    title = clean(headline?.[1] || '');
    body = dated && title ? clean(scope) : '';
    pressReleaseDate = dated?.[1] || '';
    extraction = 'publisher_body';
    access = body ? 'public' : 'preview';
  }
  if (host === 'pgim.com' && new URL(url).pathname.startsWith('/us/en/institutional/about/newsroom/press-releases/')) {
    const dateline = contentHtml.match(pressReleaseDatelineRe);
    pressReleaseDate = dateline?.[1] || '';
    // The actual dated release occurs in a rich-text block before the related news list.
    body = dateline ? clean(contentHtml.slice(dateline.index).split(/<\/div\s*>/i, 1)[0]) : '';
    extraction = 'publisher_body';
    access = body ? 'public' : 'preview';
  }
  if (host === 'triconhomes.com' && /^\/insights\/[^/]+\/?$/.test(new URL(url).pathname)) {
    body = clean(divContent(contentHtml, /class=["'][^"']*\bwp-block-post-content\b/));
    extraction = 'publisher_body';
  }
  if (scopedPublisher(url)) {
    const scope = host === 'resiclubanalytics.com'
      ? divContent(contentHtml, /class=["'][^"']*\bdream-post-content-doc\b/)
      : host === 'news.btrlist.com' ? divContent(contentHtml, /\bid=["']content-blocks["']/)
        : host === 'harconnect.com' ? divContent(contentHtml, /class=["'][^"']*\bpost-content\s+entry-content\b/)
          : divContent(contentHtml, /\bid=["']article-body-portal["']/);
    const paragraphs = [...scope.matchAll(/<p\b([^>]*)>([\s\S]*?)<\/p>/gi)]
      .filter(match => !/(?:\shidden(?:\s|=|$)|aria-hidden\s*=\s*["']true|display\s*:\s*none)/i.test(match[1]))
      .map(match => clean(match[2]))
      .filter(text => text.length >= 35 && !/^(?:subscribe|upgrade|log ?in|sign in|this (?:post|article) is (?:for|available)|already a (?:member|subscriber)|you.re currently a free subscriber)\b/i.test(text));
    body = paragraphs.join(' ');
    extraction = 'publisher_body';
    access = body.length >= 160 ? 'public' : 'paywalled';
  }
  if (host === 'arbor.com' && new URL(url).pathname.startsWith('/research/reports/')) {
    const reportPath = new URL(url).pathname.replace(/\/$/, '');
    const report = [...contentHtml.matchAll(/<article\b[^>]*>([\s\S]*?)<\/article>/gi)].find(match =>
      discoverLinks(match[1], new URL('/', url).href, { include: '/research/reports/' })
        .some(({ link }) => new URL(link).pathname.replace(/\/$/, '') === reportPath));
    if (report || /class=["'][^"']*\bpost-items\b/.test(contentHtml)) {
      body = clean(divContent(report?.[1] || '', /class=["'][^"']*\bentry-summary\b/));
      extraction = 'publisher_summary';
      access = 'preview';
    }
  }
  const minutes_document_url = minutesNoticeDocument(contentHtml, url, title);
  const minutesUrl = fedMinutesUrl(url);
  if (minutesUrl && minutesDocumentPath.test(minutesUrl.pathname)) {
    body = minutesDiscussion(contentHtml, url);
    extraction = 'fomc_minutes_body';
    access = body ? 'public' : 'preview';
  }
  const googleNewsShell = isGoogleNews(url) || googleShellTitle(title) || /^(?:google news\s+)?(?:redirecting to|continue to the (?:article|publisher))\b/i.test(body);
  if (googleNewsShell) body = '';
  const canonicalTag = [...html.matchAll(/<link\b[^>]*>/gi)].find(m => attr(m[0], 'rel') === 'canonical')?.[0];
  let canonical = attr(canonicalTag || '', 'href') || url;
  try { if (new URL(canonical, url).hostname.replace(/^www\./, '') !== new URL(url).hostname.replace(/^www\./, '')) canonical = url; } catch { canonical = url; }
  if (host === 'har.com' && /^\/content\/department\/(?:mls|rental_market_update)\/?$/.test(new URL(url).pathname)) {
    const requested = new URL(url);
    if (requested.searchParams.has('y') && requested.searchParams.has('m')) canonical = url;
  }
  return { title, description: body.slice(0, 6000), ...dateFields(pressReleaseDate ?? (explicit || nmhcPageDate || clean(nmhcDate || '') || visible)), modified_at: parseDate(article.dateModified || metadata['article:modified_time']),
    extraction, canonical: canonicalUrl(new URL(canonical, url).href), content_hash: hash(body), access,
    ...(minutes_document_url ? { minutes_document_url } : {}),
    ...(googleNewsShell ? { google_news_shell: true } : {}) };
}

const narSource = source => source.id === 'nar-research';

export function discoverLinks(text, base, source, linkErrors = []) {
  if (source.listing_content_start) {
    const start = text.indexOf(source.listing_content_start);
    if (start < 0) return [];
    text = text.slice(start);
  }
  const found = new Map(), include = source.include ? new RegExp(source.include, 'i') : null;
  const add = (href, title = '', recovered = false) => {
    try { const u = new URL(decode(href).replace(/^[\u2018\u2019\u201c\u201d]+|[\u2018\u2019\u201c\u201d]+$/g, ''), base); if (!/^https?:$/.test(u.protocol)) return;
      if (!source.external_links && u.hostname.replace(/^www\./, '') !== new URL(base).hostname.replace(/^www\./, '')) return;
      const link = u.href;
      if (canonicalUrl(link) === canonicalUrl(base) || /\.(?:jpg|jpeg|png|svg|zip|xlsx?|csv)(?:\?|$)/i.test(link)) return;
      if (include && !include.test(link)) return;
      if (source.exclude && new RegExp(source.exclude, 'i').test(link)) return;
      if (source.link_title_include && !new RegExp(source.link_title_include, 'i').test(clean(title))) return;
      if (/\/(?:tag|category|author|page|search|login|register|subscribe)(?:\/|\?|$)/i.test(link)) return;
      if (!include && !/\.pdf(?:\?|$)/i.test(link) && (clean(title).length < 22 || /privacy|terms of|contact us|sign in|read more|learn more|view all/i.test(clean(title)))) return;
      if (source.strip_link_query) u.search = '';
      const key = canonicalUrl(u.href);
      if (!found.has(key) || title.length > found.get(key).title.length) found.set(key, { link: u.href, title: clean(title), ...(recovered ? { recovered } : {}) });
    } catch {}
  };
  for (const m of text.matchAll(/<a\b([^>]*?)\shref\s*=\s*(?:"([^"]+)"|'([^']+)')[^>]*>([\s\S]*?)<\/a>/gi)) {
    const [, attributes, doubleQuoted, singleQuoted, title] = m;
    const href = doubleQuoted ?? singleQuoted;
    if (narSource(source) && /%3c(?:\/?[a-z]|%2f[a-z])|&lt;\/?[a-z]/i.test(href)) {
      try {
        const bad = new URL(decode(href), base);
        if (hostname(bad.href) !== 'nar.realtor' || !include?.test(bad.href)) continue;
        // The CMS converts the swallowed second href into empty attributes named after its URL segments.
        const first = bad.pathname.match(/^(\/news\/economists-outlook\/[a-z0-9-]+)%e2%80%9d%3e%3cstrong%3e.+%3c\/a%3e.+%3ca%20href=$/i)?.[1];
        const second = attributes.match(/(?:^|\s)https:=""\s+www\.nar\.realtor=""\s+news=""\s+economists-outlook=""\s+([a-z0-9-]+)=""\s*$/i)?.[1];
        if (first && second && !first.endsWith('/' + second) && clean(title)) {
          add(first, '', true);
          add('/news/economists-outlook/' + second, title, true);
        } else {
          linkErrors.push({ url: base, code: 'malformed_article_link', error: 'Directory article link contains embedded HTML' });
        }
      } catch {
        linkErrors.push({ url: base, code: 'malformed_article_link', error: 'Directory article link could not be parsed' });
      }
      continue;
    }
    add(href, title);
  }
  if (/<urlset\b/i.test(text)) {
    const urls = [...text.matchAll(/<url\b[^>]*>([\s\S]*?)<\/url>/gi)].map(m => ({ link: m[1].match(/<loc>([\s\S]*?)<\/loc>/i)?.[1], modified: m[1].match(/<lastmod>([^<]+)/i)?.[1] || '' })).sort((a,b) => b.modified.localeCompare(a.modified));
    for (const u of urls) if (u.link) add(u.link);
  }
  const links = [...found.values()];
  if (source.id === 'har-weekly-activity') {
    const week = link => {
      const m = new URL(link).pathname.match(/(?:har[-_]WAS[-_]|har_weeklystats-)(\d{2})[-_](?:wk)?(\d{1,2})\.pdf$/i);
      return m && +m[2] >= 1 && +m[2] <= 53 ? (2000 + +m[1]) * 100 + +m[2] : 0;
    };
    return links.filter(x => week(x.link)).sort((a, b) => week(b.link) - week(a.link));
  }
  return links;
}

export function extractPdfArticle(body, url, source = {}) {
  const date = source.pdf_declared_release_date
    ? body.match(declaredPdfReleaseDateRe)?.[1]
    : body.slice(0, 2500).match(calendarDateRe)?.[1];
  const report = source.pdf_declared_release_date;
  const lines = body.split('\n').filter(line => line.trim().length > (report ? 0 : 12));
  const description = report ? body.replace(/[ \t]{2,}/g, ' ').trim() : body;
  return { title: clean(lines.slice(0, report ? 3 : 2).join(' ')), description: description.slice(0, 6000), ...dateFields(clean(date || '')), canonical: canonicalUrl(url), content_hash: hash(body), access: 'public', ...(source.id === 'har-weekly-activity' ? { extraction: 'publisher_body' } : {}) };
}

async function pdfText(bytes) {
  return new Promise((resolve, reject) => {
    const child = spawn('pdftotext', ['-layout', '-', '-'], { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = []; let length = 0;
    const timer = setTimeout(() => { child.kill(); reject(new Error('PDF extraction timeout')); }, 15000);
    child.stdout.on('data', chunk => { length += chunk.length; if (length <= 2000000) chunks.push(chunk); });
    child.on('error', error => { clearTimeout(timer); reject(new Error('PDF extractor unavailable: ' + error.message)); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(Buffer.concat(chunks).toString()) : reject(new Error('PDF extraction failed')); });
    child.stdin.on('error', () => {}); child.stdin.end(bytes);
  });
}

const AWS_WAF_HTML_RE = /\baws(?:[-_]?waf|wafintegration)\b|token\.awswaf\.com|awswaf\.com\/[^"']*challenge\.js|AwsWafIntegration|gokuProps|window\.awsWaf/i;
const MAX_RSS_PAGES = 12;

function isXmlFeedDocument(text) {
  return detectXmlFeedType(text) !== null;
}

function isDescendingDated(rows) {
  return Array.isArray(rows) && rows.length > 0 && rows.every((it, idx) =>
    Number.isFinite(it.published_at) && it.published_at > 0 && (!idx || it.published_at <= rows[idx - 1].published_at));
}

function hasValidUniqueLinks(rows) {
  if (!Array.isArray(rows) || !rows.length) return { valid: false, reason: 'empty_page' };
  if (rows.some(it => typeof it?.link !== 'string' || !it.link.trim())) return { valid: false, reason: 'invalid_entry_link' };
  const links = rows.map(it => canonicalUrl(it.link));
  if (new Set(links).size !== links.length) return { valid: false, reason: 'duplicate_links_in_page' };
  return { valid: true, reason: null, links };
}

function checkContinuousSuffixOverlap(prevItems, nextItems, priorSeenLinks) {
  const prevCheck = hasValidUniqueLinks(prevItems);
  const nextCheck = hasValidUniqueLinks(nextItems);
  if (!nextCheck.valid) return { valid: false, reason: nextCheck.reason };
  if (!prevCheck.valid) return { valid: false, reason: prevCheck.reason };
  const prevLinks = prevCheck.links;
  const nextLinks = nextCheck.links;
  let prefixLen = 0;
  while (prefixLen < nextLinks.length && priorSeenLinks.has(nextLinks[prefixLen])) prefixLen++;
  for (let i = prefixLen; i < nextLinks.length; i++) {
    if (priorSeenLinks.has(nextLinks[i])) return { valid: false, reason: 'overlap_mismatch' };
  }
  if (prefixLen === 0) return { valid: true, reason: null };
  if (prefixLen > prevItems.length) return { valid: false, reason: 'overlap_mismatch' };
  const suffixStart = prevItems.length - prefixLen;
  for (let i = 0; i < prefixLen; i++) {
    const prev = prevItems[suffixStart + i];
    const next = nextItems[i];
    if (nextLinks[i] !== prevLinks[suffixStart + i]) return { valid: false, reason: 'overlap_mismatch' };
    if (!Number.isFinite(prev.published_at) || prev.published_at <= 0 || prev.published_at !== next.published_at) {
      return { valid: false, reason: 'overlap_timestamp_mismatch' };
    }
  }
  return { valid: true, reason: null };
}

function feedItemQuality(item) {
  if (!item) return -1;
  let score = 0;
  if (Number.isFinite(item.published_at) && item.published_at > 0) score += 2000;
  if (hasPublicationEvidence(item)) score += 1000;
  if (item.evidence_status === 'article') score += 200;
  else if (item.evidence_status === 'preview') score += 100;
  else if (item.evidence_status === 'feed_excerpt') score += 50;
  return score + Math.min(500, item.description?.trim().length || 0);
}

function preferBetterFeedItem(existing, incoming) {
  if (!existing) return incoming;
  const incomingBetter = feedItemQuality(incoming) > feedItemQuality(existing);
  const base = incomingBetter ? { ...existing, ...incoming } : { ...incoming, ...existing };
  return {
    ...base,
    published_at: existing.published_at > 0 && incoming.published_at > 0
      ? (incomingBetter ? incoming.published_at : existing.published_at)
      : (existing.published_at || incoming.published_at || 0),
    title: (existing.title?.trim().length || 0) >= (incoming.title?.trim().length || 0) ? existing.title : incoming.title,
    description: (existing.description?.trim().length || 0) >= (incoming.description?.trim().length || 0) ? existing.description : incoming.description
  };
}

export function createCollector({ cache = {}, fetchImpl = fetch, nativeFetchImpl = fetchImpl === fetch ? nativeFetch : fetchImpl, sources = [], now = Date.now(), upper = now, lower = upper - 7 * 86400000, lowerBySource = {} } = {}) {
  const docs = cache.docs ||= {}, sourcesState = cache.sources ||= {};
  const sourceById = new Map(sources.map(source => [source.id, source]));
  async function request(url, source, { conditional: allowConditional = true, paginationRunId = null } = {}) {
    const old = docs[url];
    const isLegacyUnverifiedRss = Array.isArray(old?.items) && (!Array.isArray(old?.raw_entries) || old?.well_formed !== true);
    const isLegacyNarListing = narSource(source) && old?.links && !Array.isArray(old.link_errors);
    const conditional = allowConditional && old?.final_url && !isLegacyUnverifiedRss && !isLegacyNarListing ? old : null;
    const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const fetchSource = source.http_client === 'https' ? nativeFetchImpl : fetchImpl;
      const res = await fetchSource(url, { signal: ctrl.signal, headers: { 'User-Agent': source.ua_style === 'sec' && /(^|\.)sec\.gov$/i.test(new URL(url).hostname) ? `US-Housing-Research ${process.env.SEC_CONTACT_EMAIL || 'research-contact-not-configured'}` : 'Mozilla/5.0 (compatible; HousingResearch/1.0)',
        Accept: 'text/html,application/rss+xml,application/atom+xml,application/xml,application/pdf;q=0.8,*/*;q=0.5',
        ...(conditional?.etag ? { 'If-None-Match': conditional.etag } : {}), ...(conditional?.last_modified ? { 'If-Modified-Since': conditional.last_modified } : {}) } });
      if (res.status === 304 && conditional) {
        const revalidatedUrl = res.url || old.final_url || url;
        if (isGoogleNews(revalidatedUrl) && !isGoogleNews(old.final_url || url)) {
          return { ...old, final_url: revalidatedUrl, cached: false, revalidated: false };
        }
        return { ...old, final_url: revalidatedUrl, cached: true, revalidated: true };
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const reader = res.body.getReader(), chunks = []; let size = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > 20 * 1024 * 1024) { await reader.cancel(); throw new Error('Source exceeds 20 MiB limit'); } chunks.push(value); }
      const bytes = Buffer.concat(chunks), type = res.headers.get('content-type') || '';
      const finalUrl = res.url || url;
      const pdf = /application\/pdf/i.test(type) || bytes.subarray(0, 5).toString() === '%PDF-';
      let document;
      if (pdf) {
        const body = await pdfText(bytes);
        document = { article: extractPdfArticle(body, url, source) };
      } else {
        const text = bytes.toString();
        const xmlFeed = isXmlFeedDocument(text);
        if (res.status === 202) {
          if (res.headers.get('x-amzn-waf-action')) {
            throw Object.assign(new Error('HTTP 202 WAF challenge'), { sourceCode: 'waf_challenge' });
          }
          if (!xmlFeed) {
            if (AWS_WAF_HTML_RE.test(text)) {
              throw Object.assign(new Error('HTTP 202 WAF challenge'), { sourceCode: 'waf_challenge' });
            }
            throw Object.assign(new Error('HTTP 202 Accepted (unverified non-content response)'), { sourceCode: 'http_202' });
          }
        }
        if (xmlFeed) {
          const parsed = parseFeedDetailed(text, source);
          const normalizeFeedLink = rawLink => {
            try { const link = new URL(rawLink, finalUrl); return /^https?:$/.test(link.protocol) ? link.href : null; } catch { return null; }
          };
          document = {
            well_formed: parsed.well_formed,
            items: parsed.items.flatMap(item => {
              const link = normalizeFeedLink(item.link);
              return link ? [{ ...item, link, extraction: 'rss', date_precision: 'timestamp' }] : [];
            }),
            raw_entries: parsed.raw_entries.map(entry => ({
              ...entry,
              link: entry.link ? normalizeFeedLink(entry.link) : null
            }))
          };
        }
        else {
          const linkErrors = [];
          document = { article: extractArticle(text, finalUrl, source), links: discoverLinks(text, finalUrl, source, linkErrors), ...(narSource(source) ? { link_errors: linkErrors } : {}), embedded_pdfs: [...text.matchAll(/<(?:iframe|embed|object)\b[^>]*(?:src|data)=["']([^"']+\.pdf(?:\?[^"']*)?)["']/gi)].map(m => new URL(m[1], finalUrl).href) };
        }
      }
      const value = { ...document, final_url: finalUrl, first_seen_at: old?.first_seen_at || now, etag: res.headers.get('etag'), last_modified: res.headers.get('last-modified'), checked_at: now, ...(paginationRunId ? { pagination_run_id: paginationRunId } : {}) };
      docs[url] = value; return value;
    } finally { clearTimeout(timer); }
  }
  async function collectSource(source) {
    sourceById.set(source.id, source);
    const sourceLower = lowerBySource[source.id] ?? lower;
    const prior = sourcesState[source.id], mode = source.mode || 'active';
    const health = { id: source.id, name: source.name, family: source.family || source.id, research: !!source.is_research, required: !!source.required, required_for_section: source.required_for_section, checked_at: now,
      mode, attempted_urls: [], attempt_errors: [], selected_url: null, used_alternate: false, primary_error: null, route_kind: null,
      latest_published_at: null, recent_in_issue: 0, coverage: null, status: 'error', discovered: 0, articles: 0 };
    if (mode === 'disabled') { health.status = 'disabled'; sourcesState[source.id] = health; return { items: [], health }; }
    const paginationRunId = `${source.id}:${now}:${Math.random().toString(36).slice(2, 10)}`;
    let document, selectedUrl, singlePage = false;
    for (const url of [source.url, ...(source.alternates || [])]) {
      health.attempted_urls.push(url);
      try {
        const value = await request(url, source, { paginationRunId });
        const page = source.type === 'page' && (url === source.url || !source.include);
        if ((Array.isArray(value.items) && !value.items.length) || (!value.items && !page && !['html', 'page'].includes(source.type) && !source.is_research)) throw Object.assign(new Error('Feed contained no parsed items'), { sourceCode: 'empty_feed' });
        if (!value.items && !page && !value.links?.length && value.link_errors?.length) {
          (health.article_errors ||= []).push(...value.link_errors);
          throw Object.assign(new Error(value.link_errors[0].error), { sourceCode: 'malformed_article_link' });
        }
        if (!value.items && !page && !value.links?.length) throw Object.assign(new Error('Directory contained no matching links'), { sourceCode: 'no_matching_links' });
        document = value; selectedUrl = url; singlePage = page;
        break;
      } catch (e) {
        const failure = attemptError(url, e);
        health.attempt_errors.push(failure);
        if (url === source.url) health.primary_error = failure;
      }
    }
    if (!document) {
      health.error = health.attempt_errors.at(-1)?.error;
      sourcesState[source.id] = { ...health, versions: prior?.versions, last_success: prior?.last_success || null };
      return { items: [], health };
    }
    health.selected_url = selectedUrl;
    if (document.final_url !== selectedUrl) health.resolved_url = document.final_url;
    health.used_alternate = selectedUrl !== source.url;
    health.route_kind = isGoogleNews(selectedUrl) || isGoogleNews(document.final_url) ? 'aggregator' : health.used_alternate ? 'official_alternate' : 'publisher';
    let items = [];
    let rssCoverageProven = false;
    if (document.items) {
      const itemsByLink = new Map();
      const mergePageItems = pageRows => {
        let added = 0, upgraded = 0;
        const freshRows = [];
        for (const it of pageRows) {
          const key = canonicalUrl(it.link);
          if (!itemsByLink.has(key)) {
            itemsByLink.set(key, it);
            added++;
            freshRows.push(it);
          } else {
            const existing = itemsByLink.get(key);
            const better = preferBetterFeedItem(existing, it);
            if (better.description !== existing.description || better.published_at !== existing.published_at || better.title !== existing.title) {
              itemsByLink.set(key, better);
              upgraded++;
            }
          }
        }
        return { added, upgraded, freshRows };
      };
      const page1Items = document.items;
      const page1Raw = Array.isArray(document.raw_entries) ? document.raw_entries : page1Items;
      const page1StructuralOk = Array.isArray(document.raw_entries) && document.well_formed === true;
      const page1Merge = mergePageItems(page1Items);
      const page1LinkCheck = hasValidUniqueLinks(page1Raw);
      const page1Ordered = page1StructuralOk && page1LinkCheck.valid && isDescendingDated(page1Raw);
      const page1Earliest = page1Raw.reduce((m, it) => it.published_at > 0 ? Math.min(m, it.published_at) : m, Infinity);
      const page1Latest = page1Raw.reduce((m, it) => it.published_at > 0 ? Math.max(m, it.published_at) : m, 0);
      const seenRawLinks = new Set(page1Raw.filter(it => typeof it?.link === 'string' && it.link.trim()).map(it => canonicalUrl(it.link)));
      let prevPageRaw = page1Raw;
      let prevPageRevalidated = Boolean(document.revalidated);
      let prevPaginationRunId = document.pagination_run_id || null;
      let prevPageTail = page1Ordered && page1Raw.length ? page1Raw.at(-1).published_at : null;
      let allPagesOrdered = page1Ordered;
      let crossPageConsistent = true;
      let reachedOrderedHorizon = page1Ordered && page1Raw.length > 0 && page1Raw.at(-1).published_at < sourceLower;
      let stopReason = !page1StructuralOk ? (document.well_formed === false ? 'truncated_feed' : 'legacy_cache_unverified')
        : !page1LinkCheck.valid ? page1LinkCheck.reason
        : !page1Ordered ? (page1Raw.some(it => !it.published_at) ? 'undated_items' : 'out_of_order')
        : reachedOrderedHorizon ? 'date_horizon' : null;
      health.page_trace = [{
        page: 1,
        url: selectedUrl,
        status: 'ok',
        cached: !!document.cached,
        revalidated: !!document.revalidated,
        raw_entries: page1Raw.length,
        total_items: page1Items.length,
        new_items: page1Merge.added,
        upgraded_items: page1Merge.upgraded,
        ordered: page1Ordered,
        earliest_published_at: Number.isFinite(page1Earliest) ? page1Earliest : null,
        latest_published_at: page1Latest || null
      }];
      health.pages_fetched = 1;

      const maxPages = mode !== 'discovery_only' && health.route_kind !== 'aggregator' && Number(source.rss_max_pages) > 1
        ? Math.min(MAX_RSS_PAGES, Math.floor(Number(source.rss_max_pages)))
        : 1;
      if (maxPages > 1) {
        health.page_limit = maxPages;
        health.requested_coverage_lower = sourceLower;
      }
      if (maxPages > 1 && !reachedOrderedHorizon) {
        for (let page = 2; page <= maxPages; page++) {
          let nextUrl;
          try { const u = new URL(selectedUrl); u.searchParams.set('paged', String(page)); nextUrl = u.href; } catch { stopReason ||= 'invalid_page_url'; break; }
          const priorNextDoc = docs[nextUrl];
          // Only allow conditional 304 on page >= 2 when page p-1 itself returned 304 and
          // both cached pages originated from the exact same collection run.
          const sameSnapshotCache = prevPageRevalidated && Boolean(prevPaginationRunId) && priorNextDoc?.pagination_run_id === prevPaginationRunId;
          let nextDoc;
          try {
            nextDoc = await request(nextUrl, source, { conditional: sameSnapshotCache, paginationRunId });
          } catch (e) {
            const failure = { ...attemptError(nextUrl, e), page };
            health.attempt_errors.push(failure);
            (health.pagination_errors ||= []).push(failure);
            health.page_trace.push({ page, url: nextUrl, status: 'error', cached: false, code: failure.code, error: failure.error });
            stopReason = 'pagination_error';
            reachedOrderedHorizon = false;
            break;
          }
          const nextRaw = Array.isArray(nextDoc.raw_entries) ? nextDoc.raw_entries : (Array.isArray(nextDoc.items) ? nextDoc.items : []);
          const nextItems = Array.isArray(nextDoc.items) ? nextDoc.items : [];
          if (isGoogleNews(nextDoc.final_url || nextUrl)) {
            health.route_kind = 'aggregator';
            health.pages_fetched = page;
            health.page_trace.push({ page, url: nextUrl, resolved_url: nextDoc.final_url, status: 'aggregator_redirect', cached: !!nextDoc.cached, revalidated: !!nextDoc.revalidated, raw_entries: nextRaw.length, total_items: nextItems.length, new_items: 0, upgraded_items: 0, ordered: false });
            stopReason = 'aggregator_redirect';
            reachedOrderedHorizon = false;
            allPagesOrdered = false;
            break;
          }
          if (!nextRaw.length) {
            health.pages_fetched = page;
            health.page_trace.push({ page, url: nextUrl, status: 'empty', cached: !!nextDoc.cached, revalidated: !!nextDoc.revalidated, raw_entries: 0, total_items: 0, new_items: 0, upgraded_items: 0, ordered: false });
            stopReason = 'empty_page';
            reachedOrderedHorizon = false;
            break;
          }
          const priorSeenRawLinks = new Set(seenRawLinks);
          const overlapCheck = checkContinuousSuffixOverlap(prevPageRaw, nextRaw, priorSeenRawLinks);
          const overlapValid = overlapCheck.valid;
          const nextFreshRawRows = nextRaw.filter(it => !it?.link || !priorSeenRawLinks.has(canonicalUrl(it.link)));
          for (const it of nextRaw) if (typeof it?.link === 'string' && it.link.trim()) seenRawLinks.add(canonicalUrl(it.link));
          const nextStructuralOk = Array.isArray(nextDoc.raw_entries) && nextDoc.well_formed === true;
          const nextMerge = mergePageItems(Array.isArray(nextDoc.items) ? nextDoc.items : []);
          const nextOrdered = nextStructuralOk && isDescendingDated(nextRaw);
          const nextFreshOrdered = nextOrdered && overlapValid && prevPageTail !== null
            && nextFreshRawRows.every(it => it.published_at > 0 && it.published_at < prevPageTail);
          const nextEarliest = nextRaw.reduce((m, it) => it.published_at > 0 ? Math.min(m, it.published_at) : m, Infinity);
          const nextLatest = nextRaw.reduce((m, it) => it.published_at > 0 ? Math.max(m, it.published_at) : m, 0);
          const pageConsistent = !nextDoc.cached || sameSnapshotCache;
          if (!pageConsistent) crossPageConsistent = false;
          health.page_trace.push({
            page,
            url: nextUrl,
            status: 'ok',
            cached: !!nextDoc.cached,
            revalidated: !!nextDoc.revalidated,
            raw_entries: nextRaw.length,
            total_items: Array.isArray(nextDoc.items) ? nextDoc.items.length : 0,
            new_items: nextMerge.added,
            upgraded_items: nextMerge.upgraded,
            ordered: nextOrdered,
            overlap_valid: overlapValid,
            ...(overlapCheck.reason ? { overlap_reason: overlapCheck.reason } : {}),
            cross_page_ordered: allPagesOrdered ? nextFreshOrdered : false,
            boundary_consistent: pageConsistent,
            earliest_published_at: Number.isFinite(nextEarliest) ? nextEarliest : null,
            latest_published_at: nextLatest || null
          });
          health.pages_fetched = page;
          if (!nextFreshRawRows.length && !nextMerge.added) {
            stopReason ||= 'duplicate_page';
            reachedOrderedHorizon = false;
            break;
          }
          if (!nextOrdered || !nextFreshOrdered) {
            allPagesOrdered = false;
            stopReason ||= !nextStructuralOk ? (nextDoc.well_formed === false ? 'truncated_feed' : 'legacy_cache_unverified')
              : !overlapValid ? (overlapCheck.reason || 'overlap_mismatch')
              : nextRaw.some(it => !it.published_at) ? 'undated_items'
              : (nextOrdered && prevPageTail !== null && nextFreshRawRows.some(it => it.published_at === prevPageTail)) ? 'timestamp_tie_boundary'
              : 'out_of_order';
          }
          prevPageRaw = nextRaw;
          prevPageRevalidated = Boolean(nextDoc.revalidated);
          prevPaginationRunId = nextDoc.pagination_run_id || null;
          prevPageTail = nextOrdered && nextRaw.length ? nextRaw.at(-1).published_at : null;
          if (allPagesOrdered && crossPageConsistent && prevPageTail !== null && prevPageTail < sourceLower) {
            reachedOrderedHorizon = true;
            stopReason = 'date_horizon';
            break;
          }
          if (page === maxPages && !reachedOrderedHorizon) stopReason ||= 'page_cap_exhausted';
        }
      } else if (maxPages === 1 && !reachedOrderedHorizon && !stopReason) {
        stopReason = 'date_horizon_not_reached';
      }
      if (stopReason) health.stop_reason = stopReason;
      items = [...itemsByLink.values()];
      rssCoverageProven = reachedOrderedHorizon && allPagesOrdered && crossPageConsistent && !health.pagination_errors?.length;
    }
    const requirePublisherBody = source.id === 'harconnect-mls';
    if (document.items && mode !== 'discovery_only' && health.route_kind !== 'aggregator') {
      const eligible = items.filter(it => (!it.published_at || it.published_at >= sourceLower)
        && (requirePublisherBody ? it.published_at < upper && !hasPublicationEvidence(it) : it.description.length < 160 || !it.published_at));
      const needing = eligible.slice(0, source.max_articles || 4);
      const hydrated = new Map((await mapLimit(needing, 2, async it => { const result = await enrich({ ...it, ...{ mutable: !!source.mutable } }); return [it.link, result]; })));
      items = items.map(it => hydrated.get(it.link) || it);
      if (requirePublisherBody) {
        health.article_budget_skipped = eligible.length - needing.length;
        for (const item of hydrated.values()) {
          if (hasPublicationEvidence(item)) continue;
          const failure = item.enrichment_error
            ? attemptError(item.link, new Error(item.enrichment_error))
            : { url: item.link, code: 'insufficient_evidence', error: 'Article body unavailable or too short' };
          (health.article_errors ||= []).push(failure);
        }
      }
    }
    let discoveredLinks = document.links || [];
    if (document.link_errors?.length) (health.article_errors ||= []).push(...document.link_errors);
    if (mode !== 'discovery_only' && source.follow_directories && discoveredLinks.length) {
      const follow = new RegExp(source.follow_directories, 'i');
      const nested = await mapLimit(discoveredLinks.filter(x => follow.test(x.link)).slice(0, 3), 2, async link => {
        try {
          const nestedDocument = await request(link.link, source);
          if (nestedDocument.link_errors?.length) (health.article_errors ||= []).push(...nestedDocument.link_errors);
          return nestedDocument.links || [];
        } catch (e) {
          (health.article_errors ||= []).push(attemptError(link.link, e));
          return [];
        }
      });
      discoveredLinks = [...new Map([...discoveredLinks, ...nested.flat()].filter(x => !follow.test(x.link)).map(x => [x.link, x])).values()];
    }
    const links = singlePage ? [{ link: selectedUrl, title: document.article?.title }] : discoveredLinks.slice(0, source.max_articles || (source.is_research ? 18 : 5));
    health.discovered = singlePage ? 1 : document.items ? items.length : discoveredLinks.length || links.length;
    health.article_budget = mode === 'discovery_only' ? 0 : links.length;
    if (!document.items) {
      items = [];
      health.live_articles = 0;
      health.revalidated_articles = 0;
      health.cached_articles = 0;
      health.canary_error = null;
      let processedArticles = 0;
      let networkArticleAttempts = 0;
      let consecutiveBlocked = 0;
      if (mode === 'discovery_only') {
        items = links.map(link => makeItem(source, link.title, link.link, '', ''));
        processedArticles = links.length;
      } else {
        const reusableCachedArticle = url => {
          if (source.mutable || health.canary_error) return null;
          const cached = docs[url];
          if (!cached?.article || !Number.isFinite(cached.checked_at) || now - cached.checked_at >= 7 * 86400000) return null;
          if (!Number.isFinite(cached.article.published_at) || cached.article.published_at <= 0 || cached.article.published_at >= sourceLower - 86400000) return null;
          if (cached.article.description?.length < 160 || !hasPublicationEvidence({ ...cached.article, final_url: cached.final_url || url })) return null;
          return { ...cached, cached: true, revalidated: false, reused_cache: true };
        };
        for (let offset = 0; offset < links.length; ) {
          // Run index 0 alone as a liveness canary when subsequent links could reuse cache,
          // and reduce batch size to 1 at consecutiveBlocked === 2 so the 3rd consecutive
          // block trips the circuit breaker without issuing extra requests.
          const step = (offset === 0 && !singlePage && links.length > 1 && reusableCachedArticle(links[1].link))
            || consecutiveBlocked >= 2 ? 1 : 2;
          const slice = links.slice(offset, offset + step);
          const batchResults = await mapLimit(slice, step, async (link, batchIdx) => {
            const index = offset + batchIdx;
            const cachedDoc = index > 0 ? reusableCachedArticle(link.link) : null;
            const isReusedCache = Boolean(cachedDoc);
            try {
              let doc = link.link === selectedUrl ? document : (cachedDoc || await request(link.link, source));
              if ((!doc.article || doc.article.description.length < 160) && doc.embedded_pdfs?.length) doc = await request(doc.embedded_pdfs[0], source);
              if (!doc.article) throw new Error('Article body unavailable');
              if (link.recovered && (!(doc.article.published_at > 0) || canonicalUrl(doc.final_url) !== canonicalUrl(link.link)
                  || doc.article.canonical !== canonicalUrl(link.link))) {
                throw Object.assign(new Error('Recovered link did not resolve to the dated canonical article'), { sourceCode: 'unverified_recovered_link' });
              }
              const title = source.prefer_link_title && link.title?.length > 20 ? link.title : doc.article.title || link.title;
              let description = doc.article.description;
              if (source.prefer_link_title) { const at = description.toLowerCase().indexOf(title.toLowerCase()); if (at >= 0) description = description.slice(at); }
              const item = { ...makeItem(source, title, link.link, description, ''), ...doc.article, title, description, content_hash: hash(description), link: doc.article.canonical || link.link, final_url: doc.final_url };
              const built = { ...item, evidence_status: description.length >= 160 && hasPublicationEvidence(item) ? item.access === 'preview' ? 'preview' : 'article' : 'insufficient' };
              const evidenceProblem = built.evidence_status === 'insufficient' || built.description.length < 160 || !hasPublicationEvidence(built)
                ? { url: link.link, code: 'insufficient_evidence', error: 'Article body unavailable or too short' } : null;
              const fetchKind = isReusedCache ? 'cached' : doc.revalidated ? 'revalidated' : 'live';
              return { index, link, ok: true, item: built, fetchKind, evidenceProblem };
            } catch (e) {
              return { index, link, ok: false, error: attemptError(link.link, e), fetchKind: isReusedCache ? 'cached' : 'live' };
            }
          });
          let circuitBroken = false;
          for (const result of batchResults) {
            processedArticles++;
            if (result.fetchKind !== 'cached' && result.link.link !== selectedUrl) networkArticleAttempts++;
            if (result.ok) {
              if (result.evidenceProblem) {
                (health.article_errors ||= []).push(result.evidenceProblem);
                if (result.index === 0) health.canary_error = result.evidenceProblem;
              } else if (result.fetchKind === 'cached') health.cached_articles++;
              else if (result.fetchKind === 'revalidated') health.revalidated_articles++;
              else health.live_articles++;
              items.push(result.item);
              consecutiveBlocked = 0;
            } else {
              (health.article_errors ||= []).push(result.error);
              if (result.index === 0) health.canary_error = result.error;
              if (['http_403', 'http_429', 'waf_challenge'].includes(result.error.code)) consecutiveBlocked++;
              else consecutiveBlocked = 0;
              const readableSuccesses = health.live_articles + health.revalidated_articles + health.cached_articles;
              if (readableSuccesses === 0 && consecutiveBlocked >= 3) {
                health.stop_reason = 'access_blocked';
                circuitBroken = true;
                break;
              }
            }
          }
          offset += step;
          health.processed_articles = processedArticles;
          health.fetched_articles = networkArticleAttempts;
          if (circuitBroken) break;
          const dates = items.map(it => it.published_at);
          if (source.discovery_order === 'newest_first' && !health.article_errors?.length && dates.length > 1 && dates.at(-1) <= sourceLower && dates.every((date, i) => date && (!i || date <= dates[i - 1]))) { health.stop_reason = 'date_horizon'; break; }
        }
      }
      health.discovery_truncated = health.discovered > processedArticles;
    }
    items = items.map(it => {
      const enriched = { ...it, mode, source_family: source.family || source.id, is_research: !!source.is_research, required_source: !!source.required, ...(source.rate_benchmark ? { rate_benchmark: true } : {}), mutable: !!source.mutable, first_seen_at: docs[it.link]?.first_seen_at || now };
      enriched.id = itemId(enriched);
      if (enriched.mutable && it.published_at && it.published_at < sourceLower && prior?.versions?.[it.link] && prior.versions[it.link] !== it.content_hash) enriched.changed_without_new_date = true;
      return enriched;
    });
    health.articles = items.length;
    health.fallback_bodies = items.filter(it => it.extraction === 'body_fallback').length;
    health.status = health.discovered === 0 ? 'empty_listing' : items.length === 0 ? 'unreadable' : 'ok';
    health.undated = items.filter(it => !it.published_at).length;
    health.latest_published_at = items.reduce((latest, item) => Math.max(latest, item.published_at || 0), 0) || null;
    health.recent = items.filter(it => it.published_at >= sourceLower && it.published_at < upper).length;
    const inIssue = items.filter(it => it.published_at > 0 && it.published_at >= lower && it.published_at < upper);
    health.recent_in_issue = inIssue.length;
    const unreadable = it => requirePublisherBody ? !hasPublicationEvidence(it) : it.description.length < 80 || it.evidence_status === 'insufficient';
    health.recent_insufficient = mode === 'discovery_only' ? 0 : inIssue.filter(it => unreadable(it) || it.access === 'paywalled').length;
    health.unreadable_recent = items.filter(it => it.published_at >= sourceLower && it.published_at < upper && unreadable(it)).length;
    health.access_limited = items.filter(it => ['preview', 'paywalled'].includes(it.access)).length;
    if (mode !== 'discovery_only' && ((health.recent && health.unreadable_recent === health.recent) || (!document.items && items.every(it => !hasPublicationEvidence(it))) || (!document.items && health.canary_error && health.live_articles === 0 && health.revalidated_articles === 0))) health.status = 'unreadable';
    health.earliest_dated = Math.min(...items.filter(it => it.published_at).map(it => it.published_at), Infinity);
    if (!Number.isFinite(health.earliest_dated)) health.earliest_dated = null;
    if (document.items) {
      const canCertifyRss = rssCoverageProven && health.status === 'ok' && mode !== 'discovery_only' && health.route_kind !== 'aggregator' && !health.article_errors?.length && !health.article_budget_skipped && !health.undated && health.earliest_dated !== null && health.earliest_dated < sourceLower;
      health.coverage_basis = canCertifyRss ? 'ordered_date_horizon' : 'unverified';
      if (canCertifyRss) health.coverage = { lower: sourceLower, upper };
    } else {
      const dates = items.map(it => it.published_at);
      const orderedHorizon = source.discovery_order === 'newest_first' && dates.length > 1 && dates.every((date, i) => date && (!i || date <= dates[i - 1]));
      const partialListing = Boolean(source.listing_content_start || source.id === 'har-weekly-activity');
      if (partialListing) health.stop_reason ||= 'partial_listing';
      health.coverage_basis = partialListing ? 'unverified' : orderedHorizon ? 'ordered_date_horizon' : !health.discovery_truncated ? 'full_listing' : 'unverified';
      if (!partialListing && health.status === 'ok' && mode !== 'discovery_only' && health.route_kind !== 'aggregator' && (!health.discovery_truncated || orderedHorizon) && !health.article_errors?.length && !health.canary_error && health.earliest_dated !== null && health.earliest_dated <= sourceLower) health.coverage = { lower: sourceLower, upper };
    }
    health.changed_without_new_date = items.filter(it => it.changed_without_new_date).map(it => it.link);
    health.versions = Object.fromEntries(items.filter(it => it.mutable).map(it => [it.link, it.content_hash]));
    health.last_success = health.status === 'ok' ? now : prior?.last_success || null;
    sourcesState[source.id] = health;
    return { items, health };
  }
  async function enrich(item) {
    const source = sourceById.get(item.source_id) || item;
    const insufficient = (details = {}) => ({ ...item, ...details, evidence_status: 'insufficient' });
    const feedEvidence = () => item.description?.length >= 160 && hasPublicationEvidence(item) && !scopedPublisher(item.link) ? 'feed_excerpt' : 'insufficient';
    if (item.mode === 'discovery_only' || source.mode === 'discovery_only' || item.access === 'paywalled') return insufficient();
    if (minutesCandidate(item)) {
      // Never let a cached length-qualified notice bypass the official report
      // hydration, and never degrade a failed report fetch to a press teaser.
      if (hasCurrentPublicationEvidence(item)) return { ...item, evidence_status: 'article' };
      const noticeUrl = fedMinutesUrl(item.link);
      const isNotice = minutesNoticePath.test(noticeUrl.pathname);
      let target = item.link;
      try {
        if (isNotice) {
          const notice = await request(item.link, source, { conditional: !!docs[item.link]?.article?.minutes_document_url });
          const day = minutesTitleDay(item.title);
          const expected = day ? 'https://www.federalreserve.gov/monetarypolicy/fomcminutes' + day.replaceAll('-', '') + '.htm' : '';
          target = notice.article?.minutes_document_url;
          if (!expected || target !== expected || canonicalUrl(notice.final_url) !== canonicalUrl(item.link))
            return insufficient({ enrichment_error: 'minutes_document_unverified' });
        }
        const document = await request(target, source, { conditional: docs[target]?.article?.extraction === 'fomc_minutes_body' });
        if (canonicalUrl(document.final_url) !== canonicalUrl(target))
          return insufficient({ enrichment_error: 'minutes_document_redirect' });
        const full = { ...item, ...document.article, title: item.title,
          published_at: item.published_at, date_precision: item.date_precision || 'timestamp',
          published_date: item.published_date, link: target, final_url: document.final_url || target,
          id: item.id, evidence_status: 'article', ...(isNotice ? { minutes_notice_url: item.link } : {}) };
        if (!hasCurrentPublicationEvidence(full)) return insufficient({ enrichment_error: 'minutes_discussion_unavailable' });
        return full;
      } catch (error) { return insufficient({ enrichment_error: errorMessage(error) }); }
    }
    const fullEvidenceLength = source.rate_benchmark || item.rate_benchmark ? 1800 : 1200;
    if (item.description?.length >= fullEvidenceLength && hasPublicationEvidence(item)) return { ...item, evidence_status: item.access === 'preview' ? 'preview' : 'article' };
    try {
      const document = await request(item.link, source);
      const article = document.article;
      const final_url = document.final_url || item.link;
      const dated = item.published_at ? { published_at: item.published_at, date_precision: item.date_precision || 'timestamp', published_date: item.published_date } : {};
      if (isGoogleNews(final_url) || article?.google_news_shell) return insufficient({ final_url, description: '', google_news_shell: true });
      if (article?.access === 'paywalled') return insufficient({ ...article, ...dated, final_url, title: item.title || article.title });
      if (!article || article.description.length < 160 || !hasPublicationEvidence({ ...article, final_url })) return { ...item, final_url, evidence_status: feedEvidence() };
      return { ...item, ...article, ...dated, title: item.title || article.title,
        final_url, link: isGoogleNews(item.link) ? final_url : item.link,
        evidence_status: article.access === 'preview' ? 'preview' : 'article', id: item.id };
    } catch (e) { return { ...item, evidence_status: feedEvidence(), enrichment_error: errorMessage(e) }; }
  }
  return { cache, collect: sources => mapLimit(sources, 8, collectSource), enrich: items => mapLimit(items, 5, enrich) };
}
