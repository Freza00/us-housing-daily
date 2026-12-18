import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import vm from 'node:vm';
import locale from '../../api/locale.js';

const app = await fs.readFile(new URL('../../public/app.js', import.meta.url), 'utf8');
const html = await fs.readFile(new URL('../../public/index.html', import.meta.url), 'utf8');
const initialDocument = html.slice(0, html.indexOf('<script id="initial-data"'));
const selection = app.slice(app.indexOf('const I18N ='), app.indexOf('const STORAGE_KEY'));
const startup = app.slice(app.indexOf('function applyLanguage()'), app.indexOf('function renderThemes(data)'));
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

function localeResponse(language) {
  return { ok: true, json: async () => ({ language }) };
}

function page({
  saved = null, system = ['en-US'], readFails = false, writeFails = false,
  regional = async () => localeResponse('en'), defer = setTimeout, cancel = clearTimeout,
} = {}) {
  const nodes = new Map();
  const writes = [];
  const requests = [];
  const issueLoads = [];
  let click;
  const node = id => {
    if (!nodes.has(id)) nodes.set(id, { setAttribute(name, value) { this[name] = value; } });
    return nodes.get(id);
  };
  const languageButtons = ['en', 'zh'].map(lang => Object.assign(node(lang), {
    dataset: { lang },
    classList: { toggle(_name, active) { node(lang).active = active; } }
  }));
  const langSeg = Object.assign(node('langSeg'), {
    querySelectorAll: () => languageButtons,
    addEventListener(_event, handler) { click = handler; }
  });
  const titles = [...initialDocument.matchAll(/<title>([^<]+)<\/title>/g)];
  const digestTabs = Object.assign(node('digestTabs'), { querySelectorAll: () => [] });
  const context = vm.createContext({
    $: node,
    AbortController,
    setTimeout: defer,
    clearTimeout: cancel,
    currentMode: 'daily',
    currentData: null,
    document: { documentElement: { lang: 'en-US' }, title: titles[0][1] },
    localStorage: {
      getItem(key) {
        assert.equal(key, 'us-housing-lang');
        if (readFails) throw Error('Storage blocked');
        return saved;
      },
      setItem(key, value) {
        assert.equal(key, 'us-housing-lang');
        if (writeFails) throw Error('Storage blocked');
        writes.push(value);
      }
    },
    navigator: { languages: system, language: 'en-US' },
    fetch(url, options) {
      requests.push(url);
      assert.equal(options.cache, 'no-store');
      assert.equal(options.credentials, 'omit');
      return regional(options.signal);
    },
    langSeg,
    digestTabs,
    datestrip: node('datestrip'),
    refreshBtn: node('refreshBtn'),
    calPrev: node('calPrev'),
    calNext: node('calNext'),
    calendarMonth: null,
    renderContactLink() {},
    renderSourceCheck() {},
    renderLoadStatus() {},
    renderPeriodStrip() {},
    watchSourceLists() {},
    initialMode: () => 'daily',
    setDigestMode(mode) {
      issueLoads.push(mode);
      return new Promise(() => {});
    }
  });
  vm.runInContext(selection, context);
  vm.runInContext(startup, context);
  return {
    node, writes, requests, issueLoads,
    click: lang => click({ target: { closest: () => node(lang) } }),
    language: () => context.document.documentElement.lang,
    pageTitle: () => context.document.title,
  };
}

test('the static first paint, accessibility controls and share metadata are in English', () => {
  assert.match(initialDocument, /<html lang="en-US">/);
  assert.doesNotMatch(initialDocument, /\p{Script=Han}|Top 20|Beijing/u);
  assert.match(initialDocument, /data-lang="en"[^>]*aria-pressed="true">EN<\/button>\s*<button data-lang="zh"[^>]*aria-pressed="false">ZH<\/button>/);
  assert.match(initialDocument, /id="tagline">Housing news, data and research</);
  assert.match(initialDocument, /id="contactLink" href="mailto:casa@lasca\.ai\?subject=US%20Housing%20Daily">Contact us<\/a>/);
  for (const field of ['description', 'og:locale', 'og:title', 'og:description', 'twitter:card', 'twitter:title', 'twitter:description']) {
    assert.ok(initialDocument.includes(`="${field}" content="`), field);
  }
});

test('a saved manual language takes priority, followed by the preferred system language', () => {
  for (const [saved, system, expected] of [
    ['en', ['zh-CN'], 'en-US'], ['zh', ['en-US'], 'zh-CN'],
    ['invalid', ['zh-Hant-TW'], 'zh-CN'], [null, ['zh'], 'zh-CN'],
  ]) {
    const site = page({ saved, system });
    assert.equal(site.language(), expected);
    assert.deepEqual(site.requests, []);
    assert.deepEqual(site.writes, []);
    assert.deepEqual(site.issueLoads, ['daily']);
  }
});

test('regional detection runs after the English first paint and never saves its outcome', async () => {
  const site = page({ system: ['en-US', 'zh-CN'], regional: async () => localeResponse('zh') });
  assert.equal(site.language(), 'en-US');
  assert.deepEqual(site.issueLoads, ['daily']);
  assert.deepEqual(site.requests, ['/api/locale']);
  await nextTurn();
  assert.equal(site.language(), 'zh-CN');
  assert.equal(site.node('zh').textContent, '中');
  assert.equal(site.node('zh')['aria-pressed'], 'true');
  assert.equal(site.node('briefTitle').textContent, '速读摘要');
  assert.equal(site.node('hardDataTitle').textContent, '硬数据');
  assert.equal(site.node('tagline').textContent, 'Housing news, data and research');
  assert.match(site.pageTitle(), /^US Housing Daily \| Housing News/);
  assert.deepEqual(site.writes, []);
  site.click('en');
  assert.equal(site.language(), 'en-US');
  assert.equal(site.node('zh').textContent, 'ZH');
  assert.equal(site.node('en')['aria-pressed'], 'true');
  assert.equal(site.node('briefTitle').textContent, 'Executive summary');
  assert.equal(site.node('hardDataTitle').textContent, 'Hard data');
  assert.doesNotMatch(site.node('cronInfo').textContent, /Beijing|\d{2}:\d{2}/);
  assert.deepEqual(site.writes, ['en']);
});

test('missing, malformed or unavailable regional results leave the English page usable', async () => {
  for (const regional of [
    async () => localeResponse('en'),
    async () => localeResponse('fr'),
    async () => ({ ok: false }),
    async () => ({ ok: true, json: async () => { throw Error('Invalid JSON'); } }),
    async () => { throw Error('Offline'); },
  ]) {
    const site = page({ system: ['fr-FR'], regional });
    await nextTurn();
    assert.equal(site.language(), 'en-US');
    assert.deepEqual(site.writes, []);
    assert.deepEqual(site.issueLoads, ['daily']);
  }
  const blocked = page({ readFails: true, writeFails: true });
  assert.equal(blocked.language(), 'en-US');
  assert.deepEqual(blocked.requests, ['/api/locale']);
  assert.deepEqual(blocked.issueLoads, ['daily']);
  blocked.click('zh');
  assert.equal(blocked.language(), 'zh-CN');
  assert.deepEqual(blocked.writes, []);
  const blockedWithChineseSystem = page({ readFails: true, system: ['zh-CN'] });
  assert.equal(blockedWithChineseSystem.language(), 'zh-CN');
  assert.deepEqual(blockedWithChineseSystem.requests, []);
  await nextTurn();
});

test('a language button wins against a late regional result, including a click on the already active EN', async () => {
  for (const [clicked, expected, writeFails] of [['en', 'en-US', false], ['en', 'en-US', true], ['zh', 'zh-CN', false]]) {
    let returnLocale;
    const regional = () => new Promise(resolve => { returnLocale = resolve; });
    const site = page({ regional, writeFails });
    site.click(clicked);
    returnLocale(localeResponse('zh'));
    await nextTurn();
    assert.equal(site.language(), expected);
    assert.equal(site.node(clicked)['aria-pressed'], 'true');
    assert.deepEqual(site.writes, writeFails ? [] : [clicked]);
  }
});

test('a regional result received after the short timeout cannot change the language', async () => {
  let expire;
  let signal;
  let respond;
  const site = page({
    defer(callback, delay) {
      assert.equal(delay, 2500);
      expire = callback;
      return 1;
    },
    cancel() {},
    regional(value) {
      signal = value;
      return new Promise(resolve => { respond = resolve; });
    },
  });
  assert.equal(signal.aborted, false);
  expire();
  assert.equal(signal.aborted, true);
  respond(localeResponse('zh'));
  await nextTurn();
  assert.equal(site.language(), 'en-US');
});

test('the Vercel endpoint returns a private and uncached language choice from the country code', () => {
  for (const [country, language] of [['CN', 'zh'], ['US', 'en'], ['TW', 'en'], ['HK', 'en'], [undefined, 'en'], [['CN', 'US'], 'en']]) {
    let payload;
    let status;
    const headers = {};
    locale({ headers: Object.assign(Object.create(null), { 'x-vercel-ip-country': country, 'x-forwarded-for': '192.0.2.10' }) }, {
      setHeader(name, value) { headers[name] = value; },
      status(code) { status = code; return this; },
      json(data) { payload = data; }
    });
    assert.equal(status, 200);
    assert.deepEqual(payload, { language });
    assert.equal(headers['Cache-Control'], 'private, no-store');
  }
});
