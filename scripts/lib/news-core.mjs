// Shared deterministic feed, scoring and section utilities.

import { createHash } from "node:crypto";

const lower = (s) => String(s ?? "").toLowerCase();
const decode = (s) =>
  String(s ?? "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;|&#8217;|&#8216;/g, "'")
    .replace(/&#8220;|&#8221;/g, '"')
    .replace(/&nbsp;/g, " ")
    .replace(/&rsquo;|&lsquo;/g, "'").replace(/&rdquo;|&ldquo;/g, '"').replace(/&mdash;|&ndash;/g, '--')
    .replace(/&#(x[0-9a-f]+|[0-9]+);/gi, (all, code) => { const n = code[0].toLowerCase() === 'x' ? parseInt(code.slice(1),16) : Number(code); return n <= 0x10ffff ? String.fromCodePoint(n) : all; })
    .replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const firstMatch = (s, re) => {
  const m = String(s).match(re);
  return m ? m[1] : "";
};

function stripXmlComments(xml) {
  return String(xml || '').replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--(?:[\s\S]*?-->|[\s\S]*$)/g, match => match.startsWith('<![CDATA[') ? match : '');
}

function parseXmlAttrs(raw) {
  const attrs = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(raw)) !== null) attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? '';
  return attrs;
}

function validateXmlStartTag(inner) {
  const m = inner.match(/^([A-Za-z_][\w:.-]*)([\s\S]*)$/);
  if (!m) return null;
  const rawTag = m[1];
  let rest = m[2];
  let selfClosing = false;
  if (/\/$/.test(rest)) {
    selfClosing = true;
    rest = rest.slice(0, -1);
  }
  let pos = 0;
  const seen = new Set();
  while (pos < rest.length) {
    const ws = rest.slice(pos).match(/^\s+/);
    if (!ws) return { rawTag, selfClosing, rest: m[2], attrsValid: false };
    pos += ws[0].length;
    if (pos >= rest.length) break;
    const attr = rest.slice(pos).match(/^([A-Za-z_][\w:.-]*)\s*=\s*(?:"[^"<]*"|'[^'<]*')/);
    if (!attr) return { rawTag, selfClosing, rest: m[2], attrsValid: false };
    if (seen.has(attr[1])) return { rawTag, selfClosing, rest: m[2], attrsValid: false };
    seen.add(attr[1]);
    pos += attr[0].length;
  }
  return { rawTag, selfClosing, rest: m[2], attrsValid: true };
}

function readXmlTagEnd(str, start) {
  let quote = '';
  for (let i = start; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
}

function detectXmlFeedType(xml) {
  const s = String(xml || '');
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) return null;
    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end < 0) return null;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i + 2);
      if (end < 0) return null;
      i = end + 2;
      continue;
    }
    if (/^<!DOCTYPE\b/i.test(s.slice(i, i + 12))) {
      let depth = 0, quote = '', j = i + 9;
      for (; j < s.length; j++) {
        const ch = s[j];
        if (quote) { if (ch === quote) quote = ''; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '[') depth++;
        else if (ch === ']' && depth > 0) depth--;
        else if (ch === '>' && depth === 0) break;
      }
      if (j >= s.length) return null;
      i = j + 1;
      continue;
    }
    if (s[i] !== '<') return null;
    const end = readXmlTagEnd(s, i + 1);
    if (end < 0) return null;
    const tagMatch = s.slice(i + 1, end).match(/^([A-Za-z_][\w:.-]*)(?=[\s/>]|$)/);
    if (!tagMatch) return null;
    const root = tagMatch[1].toLowerCase();
    if (root === 'feed') return 'atom';
    if (root === 'rss' || root === 'rdf:rdf') return 'rss';
    return null;
  }
  return null;
}

function parseFeedDetailed(xml, source) {
  const s = String(xml || '').replace(/^\uFEFF/, '');
  const feedType = detectXmlFeedType(s);
  if (!feedType) return { feed_type: null, well_formed: false, raw_entries: [], items: [] };
  const isAtom = feedType === 'atom';
  const entryTag = isAtom ? 'entry' : 'item';
  const fieldTags = isAtom
    ? new Set(['title', 'link', 'summary', 'content', 'published', 'updated'])
    : new Set(['title', 'link', 'description', 'content:encoded', 'pubdate', 'dc:date']);
  const raw_entries = [];
  const items = [];
  const rootStack = [];
  let rootClosed = false;
  let doctypeSeen = false;
  let well_formed = true;
  let inEntry = false;
  let entryRawTag = null;
  let entry = null;
  let currentField = null;
  let currentFieldRaw = null;
  let fieldStack = [];
  let nestedSkip = [];

  const isAtEntryParent = () => {
    const lowerStack = rootStack.map(t => t.toLowerCase());
    if (isAtom) return lowerStack.length === 1 && lowerStack[0] === 'feed';
    return (lowerStack.length === 2 && lowerStack[0] === 'rss' && lowerStack[1] === 'channel')
      || (lowerStack.length === 1 && (lowerStack[0] === 'rss' || lowerStack[0] === 'rdf:rdf'));
  };

  const finalizeEntry = () => {
    if (!entry) return;
    const title = decode(entry.fields.title || '');
    const link = isAtom
      ? (entry.atomLinks.find(x => x.rel === 'alternate' && (!x.type || x.type === 'text/html'))?.href
        || entry.atomLinks.find(x => !x.rel)?.href
        || decode(entry.fields.link || ''))
      : decode(entry.fields.link || '');
    const desc = isAtom
      ? (decode(entry.fields.summary || '') || decode(entry.fields.content || ''))
      : (decode(entry.fields.description || '') || decode(entry.fields['content:encoded'] || ''));
    const pub = isAtom
      ? (decode(entry.fields.published || '') || decode(entry.fields.updated || ''))
      : (decode(entry.fields.pubdate || '') || decode(entry.fields['dc:date'] || ''));
    const parsedTime = pub ? Date.parse(pub) : NaN;
    const published_at = Number.isNaN(parsedTime) ? 0 : parsedTime;
    const skipped_reason = !title || !link ? 'missing_title_or_link' : isMetaTitle(title) ? 'meta_title' : null;
    raw_entries.push({ title, link: link.trim(), published_at, ...(skipped_reason ? { skipped_reason } : {}) });
    if (!skipped_reason) items.push(makeItem(source, title, link, desc, pub));
    if (rootStack.at(-1) === entryRawTag) rootStack.pop();
    else if (rootStack.length && rootStack.at(-1).toLowerCase() === entryTag) { well_formed = false; rootStack.pop(); }
    inEntry = false;
    entryRawTag = null;
    entry = null;
    currentField = null;
    currentFieldRaw = null;
    fieldStack = [];
    nestedSkip = [];
  };

  let i = 0;
  while (i < s.length) {
    const lt = s.indexOf('<', i);
    const chunk = lt < 0 ? s.slice(i) : s.slice(i, lt);
    if (chunk.includes(']]>')) well_formed = false;
    if (currentField && chunk) entry.fields[currentField] += chunk;
    else if (!inEntry && (rootClosed || rootStack.length === 0) && /\S/.test(chunk)) well_formed = false;
    if (lt < 0) break;
    i = lt;
    if (s.startsWith('<!--', i)) {
      const end = s.indexOf('-->', i + 4);
      if (end < 0) { well_formed = false; break; }
      const commentBody = s.slice(i + 4, end);
      if (commentBody.includes('--') || commentBody.endsWith('-')) well_formed = false;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<![CDATA[', i)) {
      const end = s.indexOf(']]>', i + 9);
      if (end < 0) { well_formed = false; break; }
      const token = s.slice(i, end + 3);
      if (currentField) entry.fields[currentField] += token;
      else if (!inEntry && (rootClosed || rootStack.length === 0)) well_formed = false;
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', i)) {
      const end = s.indexOf('?>', i + 2);
      if (end < 0) { well_formed = false; break; }
      const piBody = s.slice(i + 2, end);
      const piMatch = piBody.match(/^([A-Za-z_][\w:.-]*)(?:$|\s([\s\S]*)$)/);
      if (!piMatch) {
        well_formed = false;
      } else if (piMatch[1].toLowerCase() === 'xml') {
        const xmlDeclRest = piMatch[2] || '';
        const xmlDeclOk = i === 0 && piMatch[1] === 'xml'
          && /^\s*version\s*=\s*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:\s+encoding\s*=\s*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?\s*$/.test(xmlDeclRest);
        if (!xmlDeclOk) well_formed = false;
      }
      i = end + 2;
      continue;
    }
    if (s.startsWith('<!', i)) {
      if (s.startsWith('<!DOCTYPE', i) && (i + 9 >= s.length || /\s/.test(s[i + 9]))) {
        let depth = 0, quote = '', j = i + 9;
        for (; j < s.length; j++) {
          const ch = s[j];
          if (quote) { if (ch === quote) quote = ''; }
          else if (ch === '"' || ch === "'") quote = ch;
          else if (ch === '[') depth++;
          else if (ch === ']' && depth > 0) depth--;
          else if (ch === '>' && depth === 0) break;
        }
        if (j >= s.length || quote || depth !== 0) { well_formed = false; break; }
        const doctypeBody = s.slice(i + 9, j);
        const doctypeHeaderOk = /^\s+[A-Za-z_][\w:.-]*(?:\s+(?:SYSTEM\s+(?:"[^"]*"|'[^']*')|PUBLIC\s+(?:"[^"]*"|'[^']*')\s+(?:"[^"]*"|'[^']*')))?\s*(?:\[[\s\S]*\]\s*)?$/.test(doctypeBody);
        if (doctypeSeen || inEntry || rootClosed || rootStack.length > 0 || !doctypeHeaderOk) {
          well_formed = false;
        }
        doctypeSeen = true;
        i = j + 1;
        continue;
      }
      const end = readXmlTagEnd(s, i + 2);
      well_formed = false;
      if (end < 0) break;
      i = end + 1;
      continue;
    }
    if (s.startsWith('</', i)) {
      const end = s.indexOf('>', i + 2);
      if (end < 0) { well_formed = false; break; }
      const closeMatch = s.slice(i + 2, end).match(/^([A-Za-z_][\w:.-]*)\s*$/);
      const rawToken = s.slice(i, end + 1);
      i = end + 1;
      if (!closeMatch) { well_formed = false; continue; }
      const closeTag = closeMatch[1];
      const closeName = closeTag.toLowerCase();
      if (!inEntry) {
        if (!rootStack.length || rootStack.at(-1) !== closeTag) {
          well_formed = false;
          const idx = rootStack.lastIndexOf(closeTag);
          if (idx >= 0) rootStack.length = idx;
          else {
            const ciIdx = rootStack.findLastIndex(t => t.toLowerCase() === closeName);
            if (ciIdx >= 0) rootStack.length = ciIdx;
          }
          if (rootStack.length === 0) rootClosed = true;
        } else {
          rootStack.pop();
          if (rootStack.length === 0) rootClosed = true;
        }
        continue;
      }
      if (currentField) {
        if (fieldStack.length) {
          if (fieldStack.at(-1) === closeTag) {
            fieldStack.pop();
            entry.fields[currentField] += rawToken;
            continue;
          }
          well_formed = false;
          const idx = fieldStack.lastIndexOf(closeTag);
          const ciIdx = idx >= 0 ? idx : fieldStack.findLastIndex(t => t.toLowerCase() === closeName);
          if (ciIdx >= 0) {
            fieldStack.length = ciIdx;
            entry.fields[currentField] += rawToken;
          } else if (closeTag === currentFieldRaw || closeName === currentField) {
            currentField = null;
            currentFieldRaw = null;
            fieldStack = [];
          } else if (closeTag === entryRawTag || closeName === entryTag) {
            finalizeEntry();
          } else {
            entry.fields[currentField] += rawToken;
          }
          continue;
        }
        if (closeTag === currentFieldRaw) { currentField = null; currentFieldRaw = null; continue; }
        well_formed = false;
        if (closeName === currentField) { currentField = null; currentFieldRaw = null; }
        else if (closeTag === entryRawTag || closeName === entryTag) finalizeEntry();
        else entry.fields[currentField] += rawToken;
        continue;
      }
      if (nestedSkip.length) {
        if (nestedSkip.at(-1) === closeTag) {
          nestedSkip.pop();
          continue;
        }
        well_formed = false;
        const idx = nestedSkip.lastIndexOf(closeTag);
        const ciIdx = idx >= 0 ? idx : nestedSkip.findLastIndex(t => t.toLowerCase() === closeName);
        if (ciIdx >= 0) nestedSkip.length = ciIdx;
        else if (closeTag === entryRawTag || closeName === entryTag) finalizeEntry();
        continue;
      }
      if (closeTag === entryRawTag) finalizeEntry();
      else {
        well_formed = false;
        if (closeName === entryTag) finalizeEntry();
      }
      continue;
    }
    const end = readXmlTagEnd(s, i + 1);
    if (end < 0) { well_formed = false; break; }
    const inner = s.slice(i + 1, end);
    const rawToken = s.slice(i, end + 1);
    i = end + 1;
    const parsedTag = validateXmlStartTag(inner);
    if (!parsedTag) { well_formed = false; if (currentField) entry.fields[currentField] += rawToken; continue; }
    if (!parsedTag.attrsValid) well_formed = false;
    const { rawTag, selfClosing, rest } = parsedTag;
    const tagName = rawTag.toLowerCase();
    if (currentField) {
      if (!selfClosing) fieldStack.push(rawTag);
      entry.fields[currentField] += rawToken;
      continue;
    }
    if (!inEntry) {
      if (tagName === entryTag && isAtEntryParent()) {
        if (selfClosing) raw_entries.push({ title: '', link: '', published_at: 0, skipped_reason: 'empty_entry' });
        else { inEntry = true; entryRawTag = rawTag; rootStack.push(rawTag); entry = { fields: Object.create(null), atomLinks: [] }; currentField = null; currentFieldRaw = null; fieldStack = []; nestedSkip = []; }
      } else if (!selfClosing) {
        if (rootClosed) well_formed = false;
        rootStack.push(rawTag);
      } else if (rootStack.length === 0) {
        if (rootClosed) well_formed = false;
        rootClosed = true;
      }
      continue;
    }
    if (nestedSkip.length) {
      if (!selfClosing) nestedSkip.push(rawTag);
      continue;
    }
    if (isAtom && tagName === 'link') {
      const attrs = parseXmlAttrs(rest);
      if (attrs.href) entry.atomLinks.push({ href: decode(attrs.href), rel: (attrs.rel || '').toLowerCase(), type: (attrs.type || '').toLowerCase() });
      if (!selfClosing) {
        if (!Object.hasOwn(entry.fields, 'link')) { entry.fields.link = ''; currentField = 'link'; currentFieldRaw = rawTag; fieldStack = []; }
        else nestedSkip.push(rawTag);
      }
    } else if (fieldTags.has(tagName)) {
      if (!selfClosing) {
        if (!Object.hasOwn(entry.fields, tagName)) { entry.fields[tagName] = ''; currentField = tagName; currentFieldRaw = rawTag; fieldStack = []; }
        else nestedSkip.push(rawTag);
      }
    } else if (!selfClosing) {
      nestedSkip.push(rawTag);
    }
  }
  if (inEntry) {
    well_formed = false;
    raw_entries.push({ title: '', link: '', published_at: 0, skipped_reason: 'truncated_entry' });
  }
  if (!rootClosed || rootStack.length !== 0) well_formed = false;
  return { feed_type: feedType, well_formed, raw_entries, items };
}

function parseFeed(xml, source) {
  return parseFeedDetailed(xml, source).items;
}

// 质量 filter：排除 RSS 偶尔抛出的 meta / 归档 / 分类索引页面（不是新闻）
const META_TITLE_RE = /^(archive|tag:|category:|categories|index|sitemap|page \d+|all posts)\b/i;
const META_TITLE_CONTAINS = /\b(archive(s)? -|page \d+ of|all categories)\b/i;
function isMetaTitle(title) {
  const t = String(title || "").trim();
  if (t.length < 15) return true; // 太短的标题大概率是 nav/meta
  if (META_TITLE_RE.test(t)) return true;
  if (META_TITLE_CONTAINS.test(t)) return true;
  return false;
}

function makeItem(source, title, link, desc, pub) {
  const t = pub ? Date.parse(pub) : NaN;
  return {
    source_id: source.id,
    source_name: source.name,
    source_tier: source.tier,
    source_weight: source.weight,
    source_tags: source.tags,
    region: source.region,
    ...(source.rate_benchmark ? { rate_benchmark: true } : {}),
    title,
    link: link.trim(),
    description: desc.slice(0, 600),
    published_at: isNaN(t) ? 0 : t,
  };
}

const HOT_CORE = ["build-to-rent", "btr", " sfr", "single-family rental", "single family rental", "invitation homes", "american homes 4 rent", "amh", "tricon", "progress residential"];
const HOT_REGIONAL = ["texas", "houston", "dallas", "fort worth", "dfw", "austin", "san antonio", "sun belt"];
const HOT_MACRO = ["fed", "fomc", "rate cut", "rate hike", "inflation", "mortgage rate", "30-year fixed", "case-shiller", "case shiller", "existing home sales", "pending home sales", "new home sales", "housing starts", "permits", "freddie mac", "fannie mae"];
const HOT_INST = ["blackrock", "blackstone", "kkr", "brookfield", "starwood", "cohen & steers", "cohen and steers", "pgim", "nuveen", "principal real estate", "btr fund"];
const HOT_TREND = ["outlook", "forecast", "trend", "trends", "annual", "year-end", " yoy", "year over year", "year-over-year", "what to expect", "state of the market", "state of the housing", "housing market", "rental market", "case-shiller", "existing-home sales", "pending home sales", "new home sales", "housing starts", "construction spending", "fhfa house price", "primary mortgage market survey", "weekly applications", "rent growth", "occupancy", "vacancy", "what's next", "outlook 2026", "2026 outlook"];
const NEG = ["celebrity", "kardashian", "kanye", "taylor swift", "luxury mansion", "haunted", "weirdest"];

const hits = (text, kws) => { const t = lower(text); return kws.filter(k => t.includes(k)); };

function scoreItem(item, now) {
  const text = `${item.title} ${item.description}`;
  const hc = hits(text, HOT_CORE);
  const hr = hits(text, HOT_REGIONAL);
  const hm = hits(text, HOT_MACRO);
  const hi = hits(text, HOT_INST);
  const ht = hits(text, HOT_TREND);
  const neg = hits(text, NEG);

  let score = item.source_weight;
  const ageH = item.published_at ? (now - item.published_at) / 3600_000 : null;
  if (ageH === null) score += 1;
  else if (ageH < 6) score += 6;
  else if (ageH < 24) score += 4;
  else if (ageH < 48) score += 2;
  else if (ageH < 72) score += 1;
  else if (ageH > 168) score -= 3;

  score += hc.length * 5 + hr.length * 1 + hm.length * 2 + hi.length * 4 + ht.length * 3 - neg.length * 4;
  if (item.title.length < 20) score -= 2;

  // 自动 tag (4 维度 canonical IDs)
  const tags = new Set(item.source_tags);
  const tlow = lower(text);
  if (/data\s+center/.test(tlow)) tags.add("data-center");
  if (/warehouse|warehousing|logistics\s+center/.test(tlow)) tags.add("industrial");
  if (/\bindustrial\b/.test(tlow)) tags.add("industrial");
  if (/\boffice\b|class\s+a\s+office|headquarters|\bhq\b/.test(tlow)) tags.add("office");
  if (/multifamily|apartment\s+(?:building|community)|\bapartments?\b/.test(tlow)) tags.add("multifamily");
  if (hc.length) tags.add("btr-sfr");
  if (/hotel|hospitality|lodging/.test(tlow)) tags.add("hotel");
  if (/retail\s+center|shopping\s+center/.test(tlow)) tags.add("retail");
  if (/self[-\s]?storage|mini\s+storage/.test(tlow)) tags.add("self-storage");
  if (/senior\s+(?:housing|living)|assisted\s+living/.test(tlow)) tags.add("senior-housing");
  if (/life[-\s]sciences?/.test(tlow)) tags.add("life-sciences");
  if (/\b(housing\s+market|new\s+home\s+sales|existing\s+home\s+sales|home\s+sales|homebuyer|home\s+price|residential\s+market|housing\s+starts|mortgage\s+rate|home\s+inventory)\b/.test(tlow)) tags.add("housing");
  if (hr.length) tags.add("texas");
  if (tlow.includes("houston")) tags.add("houston");
  if (/\bdallas\b|fort\s+worth|\bdfw\b/.test(tlow)) tags.add("dfw");
  if (tlow.includes("austin")) tags.add("austin");
  if (/sun\s*belt|sunbelt/.test(tlow)) tags.add("sun-belt");
  if (/manhattan|brooklyn|new\s+york\s+city|\bnyc\b/.test(tlow)) tags.add("nyc");
  if (/\bcalifornia\b|\b(los\s+angeles|san\s+francisco|orange\s+county|bay\s+area)\b/.test(tlow)) tags.add("california");
  if (hm.length) tags.add("macro");
  if (/mortgage\s+rate|interest\s+rate|\bfed\s+rate|rate\s+(?:cut|hike)|\bbps\b|30[-\s]year|[4-9]\.\d\d?%/.test(tlow)) tags.add("rates");
  if (/legislat|regulat|senate|house\s+(?:bill|members)|congress|hud\b|fhfa|policy/.test(tlow)) tags.add("policy");
  if (/\b(acquisition|acquires?|sells?\b|sale\b|merger|m&a|ipo|fundrais|raised\s+\$|leas(?:e|es|ing)|signs|negotiates|loan|refinanc)/.test(tlow)) tags.add("deals");
  if (ht.length) tags.add("trend");
  if (/case[-\s]shiller|existing\s+home\s+sales|pending\s+home\s+sales|new\s+home\s+sales|housing\s+starts|jolts|primary\s+mortgage\s+market\s+survey|fhfa\s+house\s+price/.test(tlow)) tags.add("data");
  if (/\bquarterly|earnings|q[1-4]\s|first\s+quarter|second\s+quarter|third\s+quarter|fourth\s+quarter/.test(tlow)) tags.add("earnings");
  if (hi.length) tags.add("institutional");
  if (/\b(lennar|d\.?r\.?\s+horton|kb\s+home|toll\s+brothers|pulte|ashton\s+woods|meritage|taylor\s+morrison|homebuilder)\b/.test(tlow)) tags.add("homebuilder");
  if (/\blandlord|property\s+owner/.test(tlow)) tags.add("landlord");
  if (/\b(broker|brokerage|realtor|mls)\b/.test(tlow)) tags.add("brokerage");
  if (/\b(federal\s+reserve|fomc|hud|fhfa|treasury\s+department|cfpb)\b/.test(tlow)) tags.add("regulator");
  // 资产维度收尾
  const SPECIFIC = ["multifamily","btr-sfr","office","industrial","data-center","hotel","retail","self-storage","senior-housing","life-sciences","housing"];
  if (SPECIFIC.some(a => tags.has(a)) && tags.has("mixed-asset")) tags.delete("mixed-asset");
  const ASSETS = [...SPECIFIC, "mixed-asset"];
  if (!ASSETS.some(a => tags.has(a))) tags.add(item.region === "texas" ? "housing" : "mixed-asset");

  return { ...item, score: Math.round(score * 100) / 100, tags: [...tags], heat_signals: [...hc, ...hr, ...hm, ...hi, ...ht] };
}

const SECTIONS = [
  { id: "national", label: "全国住宅市场", emoji: "🏠", desc: "全国住宅市场、宏观利率、政策、NAR / Realtor / Zillow / Calculated Risk", quota: 5, maxPerSource: 2, extendedWindow: false },
  { id: "sunbelt",  label: "Sunbelt 住宅", emoji: "🌵", desc: "Sun Belt 各州住宅与租赁市场", quota: 4, maxPerSource: 2, texasCityRequired: true, extendedWindow: true },
  { id: "btr",      label: "全国 BTR / SFR", emoji: "🏘", desc: "Build-to-Rent / Single-Family Rental", quota: 3, maxPerSource: 2, texasCityRequired: true, extendedWindow: true },
  { id: "cre",      label: "全国 CRE", emoji: "🏢", desc: "办公 / 工业 / 数据中心 / 仓储 / 多户 / 酒店等 CRE", quota: 5, maxPerSource: 2, texasCityRequired: true, extendedWindow: false },
  { id: "institutional", label: "全国机构资本", emoji: "💰", desc: "PE / REIT 募资、并购、IPO、机构持仓", quota: 3, maxPerSource: 2, texasCityRequired: true, extendedWindow: true },
];

const RE_BTR = /\b(btr|build[-\s]?to[-\s]?rent|build[-\s]?for[-\s]?rent|sfr|single[-\s]?family\s+rental|single[-\s]?family\s+for\s+rent|sfr\s+portfolio|rental\s+homes?|rental\s+home\s+council|nrhc|invitation\s+homes|invh\b|american\s+homes\s+4\s+rent|amh\b|tricon|pretium|progress\s+residential|home\s+partners(?:\s+of\s+america)?|firstkey\s+homes|main\s+street\s+renewal|roofstock)\b/i;
const RE_INST = /\b(blackstone|kkr|brookfield|starwood|tpg|pgim|nuveen|cohen\s*(?:&|and)\s*steers|principal\s+real\s+estate|pere|fundraising|fundraise|major\s+fundraising|capital\s+raise|lp\s+commitment|gp\s+stake|reit\s+ipo|secondary\s+sale|continuation\s+vehicle|allocator|institutional\s+investor|private\s+real\s+estate)\b/i;
const RE_SUNBELT = /\b(texas|houston|dallas|fort\s+worth|dfw|austin|san\s+antonio|phoenix|arizona|atlanta|georgia|charlotte|nashville|tennessee|tampa|miami|orlando|jacksonville|florida|raleigh|charleston|las\s+vegas|nevada|memphis|birmingham|mobile|pensacola|new\s+orleans|louisiana|sun\s*belt|sunbelt)\b/i;
const RE_RES = /\b(housing|home(?:s|owner|builder|buyer|seller|loan|equity)?|condo(?:minium)?s?|townhomes?|townhouses?|co-?op|HOA|landlord|rental|rent\s|mortgage|residential|multifamily|apartment|single[-\s]?family|new\s+home|existing\s+home)\b/i;
const RE_CRE = /\b(industrial|office|data\s+center|warehouse|warehousing|logistics\s+center|sf\s+industrial|sf\s+office|sf\s+lease|commercial\s+real\s+estate|\bcre\b|class\s+a\s+office|cap\s+rate|headquarters|\bhq\b|academic\s+project|life\s+sciences|retail\s+center|\bretail\b|hotel|hospitality|lodging|multifamily|apartment\s+(?:building|community)|rental\s+market|landlords?|rental\s+(?:property|properties|portfolio|housing|losses))\b/i;
const HOMEBUILDER_RE = /\b(homebuilder|home\s+builder|starts\s+sales|new\s+homes\s+at|townhomes?|breaks\s+ground|grand\s+opening)\b/i;
const TITLE_CRE = /\b(industrial|office|data\s+center|warehouse|warehousing|logistics|\bhq\b|headquarters|hotel|hospitality|retail\s+center|life\s+sciences)\b/i;
const CRE_LEANING_SOURCES = new Set(["bisnow","trd-national","connect-cre","rebusiness-online","multi-housing-news","multifamily-dive","yardi-matrix"]);
const RE_TX3 = /\b(dfw|dallas|fort\s+worth|houston|austin)\b/i;

// multifamily / apartment 资产类标识（用于精细化分类 — Sun Belt 的 multifamily 归 sunbelt，否则归 cre）
const RE_MULTIFAMILY_ASSET = /\b(multifamily|apartments?\s+(?:building|community|complex)?|\bmaa\b|essex\s+property|equity\s+residential|avalonbay|camden\s+property|udr\s+inc|mid-?america\s+apartment)\b/i;
// 区域研究/数据源 — title 通常不带城市但内容默认地产相关，可以兜底进 sunbelt
const TX_RESEARCH_SOURCES = new Set(["trerc"]);
// Sun Belt 区域字段值（source.region 可取此集合中任一值即视为 Sun Belt 地区源）
const SUNBELT_REGIONS = new Set(["texas", "arizona", "georgia", "florida", "north-carolina", "tennessee", "sunbelt"]);
// 业内花絮（设计趋势、人事变动、新办公室、培训）— 不算地区房市新闻，应归 national 而非 sunbelt
const RE_NON_HOUSING_MARKET = /\b(luxury\s+home|design\s+trends?|trends?\s+defining|named\s+(?:president|ceo|coo|cfo|chief|new)|opens?\s+(?:\w+\s+)?office|brokerage\s+expan|elev(?:ate|ating)\s+your|face\s+of\s+residential|REALTOR(?:S|®|\s)|coaching|webinar)\b/i;

function isBtrItem(item) {
  // 来源元数据优先：source 自带 btr-sfr tag 直接归 btr，title 不命中关键词也不漏
  // （nrhc / pretium-partners / sec-invh-8k / sec-amh-8k 在 config/sources.json 都打了此 tag）
  const srcTags = item.source_tags || [];
  if (srcTags.includes("btr-sfr")) return true;
  return RE_BTR.test(item.title);
}

function classify(item) {
  const t = item.title.toLowerCase();
  if (isBtrItem(item)) return "btr";
  if (/self[-\s]?storage|mini\s+storage|senior\s+(?:housing|living)|assisted\s+living|life[-\s]sciences?/.test(t)) return "cre";
  // 移除 source_id === "pere-news" 强制规则：PERE 偶尔发具体物业项目（如 multifamily redev），
  // 让内容关键词决定，避免污染 institutional section（典型反例 — Richmond Greyhound 改造被错归）
  if (RE_INST.test(t)) return "institutional";
  const titleHasCRE = TITLE_CRE.test(t);
  const titleHasSB = RE_SUNBELT.test(t);
  const titleHasRes = RE_RES.test(t);
  const titleHasMultifamily = RE_MULTIFAMILY_ASSET.test(t);
  // sunbelt：(a) title 含 Sun Belt 城市/州 + residential（含 multifamily），或 (b) source.region∈SUNBELT_REGIONS + residential，或 (c) trerc 区域研究源兜底。
  // 排除商业资产 title（data center/office → cre）、业内花絮（设计趋势/任命/新办公室 → national）。
  // 注意：multifamily 在 Sun Belt 范围内仍归 sunbelt（用户期望），只有非 Sun Belt 的 multifamily 才走 cre fallback。
  const sbMatch = !titleHasCRE && !RE_NON_HOUSING_MARKET.test(t) && (
    (titleHasSB && titleHasRes) ||
    (SUNBELT_REGIONS.has(item.region) && titleHasRes) ||
    TX_RESEARCH_SOURCES.has(item.source_id)
  );
  if (sbMatch) return "sunbelt";
  if (!HOMEBUILDER_RE.test(t)) {
    if (RE_CRE.test(t)) return "cre";
    if (CRE_LEANING_SOURCES.has(item.source_id)) return "cre";
    if (titleHasMultifamily) return "cre"; // 非 Sun Belt 的 multifamily 资产类 → cre
  }
  return "national";
}

export function headlineAsset(item) {
  const title = String(item.title || '');
  // A conversion headline mentions both the old and the intended use.
  if (/(?:retail|office|hotel)[-\s]+to[-\s]+residential|(?:convert|demolish|redevelop).*(?:residential|apartments?)/i.test(title)) return null;
  const patterns = [
    ['btr-sfr', /\b(?:BTR|SFR|build[-\s]to[-\s]rent|single[-\s]family\s+rental|Invitation Homes|American Homes 4 Rent|Progress Residential)\b/i],
    ['multifamily', /\b(?:multifamily|multi-family|apartments?)\b/i],
    ['office', /\boffice\b/i],
    ['industrial', /\b(?:industrial|warehous(?:es?|ing)|logistics)\b/i],
    ['data-center', /\bdata[-\s]centers?\b/i],
    ['retail', /\b(?:retail|shopping\s+centers?)\b/i],
    ['hotel', /\b(?:hotels?|hospitality|lodging)\b/i],
    ['self-storage', /\b(?:self[-\s]?storage|mini\s+storage)\b/i],
    ['senior-housing', /\b(?:senior\s+(?:housing|living)|assisted\s+living)\b/i],
    ['life-sciences', /\blife[-\s]sciences?\b/i]
  ];
  const assets = patterns.filter(([, pattern]) => pattern.test(title));
  return assets.length === 1 ? assets[0][0] : null;
}

function detectCreSubcategory(it) {
  const assetLabels = {
    "multifamily": "多户", "office": "办公", "industrial": "工业",
    "data-center": "数据中心", "hotel": "酒店", "retail": "零售",
    "senior-housing": "老年住房", "life-sciences": "生命科学", "self-storage": "自存储",
    "mixed-asset": "跨资产",
  };
  const asset = (Array.isArray(it.tags) ? it.tags : []).find(tag => Object.hasOwn(assetLabels, tag));
  if (asset) return assetLabels[asset];
  const t = String(it.title || "").toLowerCase();
  if (/self[-\s]?storage|mini\s+storage/.test(t)) return "自存储";
  if (/data\s+center/.test(t)) return "数据中心";
  if (/life\s+sciences/.test(t)) return "生命科学";
  if (/warehouse|warehousing|logistics/.test(t)) return "仓储 / 物流";
  if (/industrial/.test(t)) return "工业";
  if (/\boffice\b|class\s+a\s+office|headquarters|\bhq\b/.test(t)) return "办公";
  if (/retail\s+center|\bretail\b/.test(t)) return "零售";
  if (/hotel|hospitality/.test(t)) return "酒店";
  if (/multifamily|apartment\s+building/.test(t)) return "多户";
  return null;
}

export function canonicalUrl(value) { try { const u=new URL(value);u.hash='';u.hostname=u.hostname.toLowerCase().replace(/^www\./,'');for(const key of [...u.searchParams.keys()])if(/^(utm_|fbclid$|gclid$|mc_)/i.test(key))u.searchParams.delete(key);for (const key of new Set(u.searchParams.keys())) { const values=[...new Set(u.searchParams.getAll(key))]; u.searchParams.delete(key); for(const value of values)u.searchParams.append(key,value); }u.searchParams.sort();return u.toString().replace(/\/$/,''); }catch{return String(value||'').trim();} }
export function itemId(it) { return createHash('sha256').update(canonicalUrl(it.link)+(it.mutable ? '|'+[it.published_at || '', it.content_hash || ''].join('|') : '')).digest('hex').slice(0,16); }
export function isSameStory(a,b) { if(canonicalUrl(a.link)===canonicalUrl(b.link))return !a.mutable||!b.mutable||itemId(a)===itemId(b);if(a.rate_benchmark&&b.rate_benchmark)return false;const norm=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();return norm(a.title).length>35&&norm(a.title)===norm(b.title); }
export function dedupe(items) { const out=[];for(const it of items){const i=out.findIndex(x=>isSameStory(x,it));if(i<0)out.push(it);else{const nextScore=(it.is_research?20:0)+(it.source_weight||0),prevScore=(out[i].is_research?20:0)+(out[i].source_weight||0);if(nextScore>prevScore||(nextScore===prevScore&&(it.published_at||0)>(out[i].published_at||0)))out[i]=it;}}return out; }
export { stripXmlComments, detectXmlFeedType, parseFeedDetailed, parseFeed, makeItem, decode, scoreItem, classify, detectCreSubcategory, SECTIONS };
