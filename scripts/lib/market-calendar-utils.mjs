import { beijingDateStr } from './dates.mjs';
import { decode } from './news-core.mjs';

export const DAY_MS = 86_400_000;
export const OBSERVATION_LOOKBACK_MS = 12 * DAY_MS;
export const ET = 'America/New_York';
export const CT = 'America/Chicago';
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'];
export const MONTH_WORD = '(?:' + MONTHS.map(month => month.slice(0, 3) + '(?:' + month.slice(3) + ')?').concat('Sept').join('|') + ')';
export const EN_DATE = MONTH_WORD + '\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?[,]?\\s+\\d{4}';

export function isoDay(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const ts = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ts) && new Date(ts).toISOString().slice(0, 10) === value ? value : null;
}

const formatDay = timestamp => new Date(timestamp).toISOString().slice(0, 10);
export const shiftDay = (day, count) => formatDay(Date.parse(day + 'T00:00:00Z') + count * DAY_MS);
export { beijingDateStr };

const formatters = new Map();
function localParts(ts, zone) {
  if (!formatters.has(zone)) formatters.set(zone, new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }));
  return Object.fromEntries(formatters.get(zone).formatToParts(ts).map(x => [x.type, x.value]));
}

export function localDay(ts, zone = ET) {
  const { year, month, day } = localParts(ts, zone);
  return year + '-' + month + '-' + day;
}

export function clockValue(input) {
  const match = /^(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/i.exec(String(input).trim());
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] || 0);
  if (hour > 23 || minute > 59 || (match[3] && (hour > 12 || hour < 1))) return null;
  if (match[3]) hour = hour % 12 + (match[3].toLowerCase().startsWith('p') ? 12 : 0);
  return hour * 60 + minute;
}

export function scheduledAt(day, clock, zone = ET) {
  const minutes = clockValue(clock);
  if (!isoDay(day) || minutes == null) return NaN;
  const target = Date.parse(day + 'T00:00:00Z') + minutes * 60_000;
  let ts = target;
  for (let attempt = 0; attempt < 3; attempt++) {
    const { year, month, day: d, hour, minute } = localParts(ts, zone);
    const rendered = Date.UTC(+year, +month - 1, +d, +hour, +minute);
    if (target === rendered) return ts;
    ts += target - rendered;
  }
  return NaN;
}

function monthNumber(value) {
  return MONTHS.findIndex(month => month.slice(0, 3).toLowerCase() === value.slice(0, 3).toLowerCase()) + 1;
}
const padded = value => String(value).padStart(2, '0');

export function englishDay(input, assumedYear) {
  const match = new RegExp('(' + MONTH_WORD + ')\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?[,]?(?:\\s+(\\d{4}))?', 'i').exec(input ?? '');
  const year = match?.[3] ?? assumedYear;
  return year && match ? isoDay(year + '-' + padded(monthNumber(match[1])) + '-' + padded(match[2])) : null;
}

export function englishMonth(input, assumedYear) {
  const match = new RegExp('(' + MONTH_WORD + ')\\.?\\s*(\\d{4})?', 'i').exec(input ?? '');
  const year = match?.[2] ?? assumedYear;
  return year && match ? year + '-' + padded(monthNumber(match[1])) : null;
}

export function priorMonth(period, months = 1) {
  if (!/^\d{4}-\d{2}$/.test(period ?? '')) return null;
  const date = new Date(period + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() - months);
  return date.toISOString().slice(0, 7);
}

export function textOf(html) {
  return decode(String(html ?? '').replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')).replace(/[\u200B\uFEFF]/g, '').replace(/\s+/g, ' ').trim();
}

export const attributes = (html, name) => new RegExp('\\b' + name + '=["\']([^"\']*)["\']', 'i').exec(html ?? '')?.[1] ?? null;
export function rows(html) {
  return Array.from(String(html ?? '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi), row => ({
    html: row[1],
    cells: Array.from(row[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi), cell => textOf(cell[1]))
  }));
}

export function numberText(input) {
  if (input == null || !['number', 'string'].includes(typeof input)) return null;
  const value = String(input).trim().replace(/[,，]/g, '').replace(/−/g, '-');
  return /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) && Number.isFinite(Number(value)) ? value : null;
}

export function rounded(value, digits = 1) {
  return Number.isFinite(value) ? (Math.round((value + Number.EPSILON) * 10 ** digits) / 10 ** digits).toFixed(digits) : null;
}

export function release(code, { day, clock, period = null, source, url, zone = ET, ...fields }) {
  return { code, period, scheduled_at: scheduledAt(day, clock, zone), zone, source, source_url: url, ...fields };
}

export function calendarError(source, code, url) {
  return { source, code, url };
}

const MAX_BODY = 4_000_000;
const CACHE_TTL = DAY_MS;
export function createCalendarReader({ fetchImpl, cache, timeoutMs, errors }) {
  const requests = new Map();
  const limits = new Map();
  async function acquire(host) {
    if (!limits.has(host)) limits.set(host, { active: 0, waiters: [] });
    const limit = limits.get(host);
    if (limit.active >= 3) await new Promise(resolve => limit.waiters.push(resolve));
    else limit.active++;
    return () => {
      const next = limit.waiters.shift();
      if (next) next();
      else limit.active--;
    };
  }
  return async function read(source, url, { key = url, publicUrl = url, validate, cacheable = true } = {}) {
    if (!requests.has(key)) requests.set(key, (async () => {
      const releaseSlot = await acquire(new URL(url).hostname);
      const now = Date.now();
      let failure = 'unavailable';
      try {
        const response = await fetchImpl(url, {
          headers: { Accept: 'application/json, text/html, text/csv, text/calendar, */*;q=0.8', 'User-Agent': 'us-housing-daily/1.0 (public economic data)' },
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!response.ok) {
          failure = 'http_' + response.status;
        } else if (Number(response.headers.get('content-length')) > MAX_BODY) {
          failure = 'body_too_large';
        } else {
          const body = await response.text();
          if (body.length > MAX_BODY || !body.trim() || (validate && !validate(body))) {
            failure = 'invalid_payload';
          } else {
            if (cacheable && cache) {
              cache.delete(key);
              cache.set(key, { body, saved_at: now });
              if (cache.size > 96) cache.delete(cache.keys().next().value);
            }
            return body;
          }
        }
      } catch (error) {
        if (error.name === 'AbortError' || error.name === 'TimeoutError') failure = 'timeout';
      } finally {
        releaseSlot();
      }
      const old = cacheable ? cache?.get(key) : null;
      if (typeof old?.body === 'string' && now - old.saved_at >= 0 && now - old.saved_at <= CACHE_TTL) {
        errors.push(calendarError(source, 'cached_after_' + failure, publicUrl));
        return old.body;
      }
      errors.push(calendarError(source, failure, publicUrl));
      return '';
    })());
    return requests.get(key);
  };
}
