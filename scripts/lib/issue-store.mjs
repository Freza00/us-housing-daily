import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { digest } from './issue-contract.mjs';
import { DAILY_BACKLOG_MAX_AGE_MS, mergeCheckpoints } from './collection-checkpoint.mjs';
import { employmentReportKey } from './editorial.mjs';
import { reportFacts } from './daily-report-facts.mjs';
import { verifiedMbaApplicationCard } from './market-snapshot.mjs';
import { beijingDateStr } from './dates.mjs';
import { SUPPORTED_EDITORIAL_PROTOCOLS } from './editor-evidence.mjs';

const PHASES = new Set(['prepared', 'editor', 'cards', 'metadata', 'reviewer', 'ready']);
const MODEL_STAGES = ['editor', 'writer', 'reviewer'];

export function settledModelMs(attempts) {
  return Object.values(attempts).flat().reduce((sum, event) => sum + (Number.isFinite(event.ms) && event.ms >= 0 ? event.ms : 0), 0);
}

export function mergeModelAttempts(local, recovered) {
  const attempts = {}, unknown = [];
  for (const label of MODEL_STAGES) {
    const byId = new Map();
    for (const rows of [local?.[label], recovered?.[label]]) {
      if (rows === undefined) continue;
      if (!Array.isArray(rows)) { unknown.push(label); continue; }
      for (const row of rows) {
        if (typeof row?.request_id !== 'string' || !row.request_id) { unknown.push(label); continue; }
        const previous = byId.get(row.request_id);
        if (!previous) { byId.set(row.request_id, row); continue; }
        if (['request_hash', 'route', 'started_at', 'result_kind'].some(key => previous[key] !== undefined && row[key] !== undefined && previous[key] !== row[key])) unknown.push(label);
        const preferred = (row.ms ?? -1) > (previous.ms ?? -1) ? row : previous;
        const retryDelay = Math.max(previous.retry_delay_ms || 0, row.retry_delay_ms || 0);
        byId.set(row.request_id, { ...row, ...previous, ...preferred, ...(retryDelay > 0 ? { retry_delay_ms: retryDelay } : {}) });
      }
    }
    if (byId.size) attempts[label] = [...byId.values()].sort((a, b) => String(a.started_at || '').localeCompare(String(b.started_at || '')));
  }
  return { attempts, unknown: [...new Set(unknown)] };
}
export async function readJson(file, fallback = null) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (e) { if (e.code === 'ENOENT') return fallback; throw e; }
}
// Only reconstructible published projections may tolerate JSON syntax damage.
export async function readDerivedJson(file, fallback = null) { try { return await readJson(file, fallback); } catch (error) { if (error instanceof SyntaxError) return fallback; throw error; } }
export async function loadRecentDailyCoverage(dataDir, window, legacyReplayCoverage = []) {
  const latest = await readDerivedJson(path.join(dataDir, 'latest.json'));
  const rows = [];
  const day = 24 * 60 * 60 * 1000;
  const hasTitle = item => typeof item?.title === 'string' && item.title.trim();
  for (let upper = window.upper - day; upper >= window.upper - DAILY_BACKLOG_MAX_AGE_MS; upper -= day) {
    const date = beijingDateStr(upper);
    const isDaily = issue => issue?.date === date && (issue.kind ?? 'daily') === 'daily'
      && (issue.window?.upper === undefined || issue.window.upper === upper)
      && (issue.publication_status === undefined || ['complete', 'degraded'].includes(issue.publication_status))
      && Array.isArray(issue.items) && issue.items.some(hasTitle);
    const archive = await readDerivedJson(path.join(dataDir, date + '.json'));
    const issue = isDaily(archive) ? archive : isDaily(latest) ? latest : null;
    const summariesById = new Map();
    const sentences = issue?.executive_summary?.sentences;
    for (const sentence of Array.isArray(sentences) ? sentences : []) {
      if (!Array.isArray(sentence?.item_ids)) continue;
      const text = typeof sentence.text === 'string' ? sentence.text : '';
      const textEn = typeof sentence.text_en === 'string' ? sentence.text_en : '';
      if (!text && !textEn) continue;
      for (const id of sentence.item_ids) {
        if (typeof id !== 'string') continue;
        if (!summariesById.has(id)) summariesById.set(id, []);
        summariesById.get(id).push({ text, text_en: textEn });
      }
    }
    for (const item of issue?.items ?? legacyReplayCoverage.filter(row => row?.date === date)) {
      if (!hasTitle(item)) continue;
      const publishedAt = Number.isFinite(item.published_at) && Math.abs(item.published_at) <= 8640000000000000 ? item.published_at : undefined;
      const reportKey = employmentReportKey({ title: item.title, published_at: publishedAt });
      const titleZh = typeof item.title_zh === 'string' ? item.title_zh : '';
      const summaryZh = typeof item.summary_zh === 'string' ? item.summary_zh : '';
      const body = issue ? item.description : item.report_evidence;
      const description = typeof body === 'string' ? body : '';
      const supportedProtocol = !item.editorial_protocol || SUPPORTED_EDITORIAL_PROTOCOLS.has(item.editorial_protocol);
      const cited = summariesById.get(item.id) || [];
      const facts = (titleZh || summaryZh || cited.length) && publishedAt !== undefined && supportedProtocol
        ? reportFacts({ ...item, description, title_zh: titleZh, summary_zh: summaryZh }, { sentences: cited }) : [];
      const verifiedMarket = issue ? verifiedMbaApplicationCard(item) : item.verified_market_observation;
      rows.push({ date, id: item.id, title: item.title, published_at: publishedAt,
        ...(verifiedMarket ? { verified_market_observation: verifiedMarket } : {}),
        summary_zh: summaryZh.slice(0, 160),
        ...(facts.length ? { report_facts: facts } : {}),
        ...(reportKey ? { report_key: reportKey, report_evidence: description.slice(0, 1800) } : {}) });
    }
  }
  return rows;
}
export async function loadWindowSnapshots(stateDir, window) {
  const snapshots = [];
  const checkpoint = mergeCheckpoints(await readJson(path.join(stateDir, 'collection-checkpoint.json'), {}), await readDerivedJson(path.join(stateDir, 'collection-cache.json'), {}));
  if (checkpoint.pending?.window?.lower < window.upper && checkpoint.pending.window.upper > window.lower) snapshots.push(checkpoint.pending);
  const snapshotDir = path.join(stateDir, 'snapshots');
  for (const name of await fs.readdir(snapshotDir).catch(e => e.code === 'ENOENT' ? [] : Promise.reject(e))) {
    if (!name.endsWith('.json')) continue;
    const saved = await readJson(path.join(snapshotDir, name), null);
    if (saved?.window?.lower < window.upper && saved.window.upper > window.lower) snapshots.push(saved);
  }
  return snapshots;
}
export function revisionSeed(env = process.env) {
  if (!env.GITHUB_RUN_ID && !env.GITHUB_RUN_ATTEMPT) return 0;
  const run = Number(env.GITHUB_RUN_ID), attempt = Number(env.GITHUB_RUN_ATTEMPT), seed = run * 1000 + attempt;
  if (!Number.isSafeInteger(run) || run < 1 || !Number.isSafeInteger(attempt) || attempt < 1 || attempt >= 1000 || !Number.isSafeInteger(seed)) throw new Error('Invalid workflow revision allocation seed');
  return seed;
}
export async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file + '.tmp', JSON.stringify(data, null, 2)); await fs.rename(file + '.tmp', file);
}
export async function ruleDigest() {
  const names = ['pipeline.mjs', 'editorial.mjs', 'editor-evidence.mjs', 'daily-edition.mjs', 'release-calendar.mjs', 'llm-client.mjs', 'model-references.mjs', 'issue-contract.mjs', 'issue-store.mjs', 'news-core.mjs', 'event-groups.mjs', 'collection-checkpoint.mjs', 'calendar.mjs', 'dates.mjs', 'editorial-coverage.mjs', 'sources.mjs', 'source-http.mjs'];
  names.push('../../public/daily-cards.mjs', 'market-snapshot.mjs', 'market-calendar.mjs', 'market-calendar-utils.mjs',
    'market-calendar-official.mjs', 'market-calendar-fred.mjs', 'fx-calendar.mjs', 'daily-report-facts.mjs', 'daily-events.mjs', 'edition-review.mjs');
  const h = createHash('sha256');
  for (const name of names) h.update(name).update(await fs.readFile(fileURLToPath(new URL(name, import.meta.url))));
  return h.digest('hex');
}

export async function openIssueStore(stateDir, { kind, period, upper, revision, force = false, publishedRevision = 0, allocationSeed = 0, rules, model }) {
  if (!['daily','weekly','monthly'].includes(kind) || !/^\d{4}-\d{2}(?:-\d{2})?$/.test(period) || !Number.isFinite(upper)) throw new Error('Invalid issue identity');
  const base = path.join(stateDir, 'issues', kind, period);
  const dirs = await fs.readdir(base).catch(e => e.code === 'ENOENT' ? [] : Promise.reject(e));
  const revisions = dirs.filter(x => /^r[1-9]\d*$/.test(x)).map(x => Number(x.slice(1)));
  const number = revision === undefined ? force ? Math.max(publishedRevision, allocationSeed, ...revisions, 0) + 1 : Math.max(...revisions, 1) : Number(revision);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error('Invalid issue revision');
  const identity = { kind, period_key: period, cutoff_upper: upper, revision: number };
  const dir = path.join(base, 'r' + number), file = path.join(dir, 'manifest.json');
  let manifest = await readJson(file);
  if (manifest && (digest(manifest.identity) !== digest(identity) || manifest.rules !== rules || manifest.model !== model)) throw new Error('Frozen issue is incompatible; create an explicit new revision');
  manifest ||= { schema_version: 1, identity, rules, model, phases: {}, attempts: {}, created_at: Date.now() };
  let lastSave = Promise.resolve();
  const save = () => {
    const snapshot = structuredClone(manifest);
    lastSave = lastSave.then(() => writeJson(file, snapshot));
    return lastSave;
  };
  return {
    dir, identity, manifest,
    async get(phase) {
      if (!PHASES.has(phase)) throw new Error('Invalid issue phase');
      const entry = manifest.phases[phase]; if (!entry) return null;
      const value = await readJson(path.join(dir, phase + '.json'));
      if (value === null || digest(value) !== entry.sha256) throw new Error('Corrupt frozen phase: ' + phase);
      return value;
    },
    async put(phase, value) {
      if (!PHASES.has(phase)) throw new Error('Invalid issue phase');
      await writeJson(path.join(dir, phase + '.json'), value);
      manifest.phases[phase] = { sha256: digest(value), saved_at: Date.now() }; await save();
    },
    async recordAttempt(label, event) {
      (manifest.attempts[label] ||= []).push(event); await save();
    },
    async recordOutcome(label, event) {
      const request = manifest.attempts[label]?.find(it => it.request_id === event.request_id);
      if (!request) throw new Error('Cannot settle an unrecorded model request');
      Object.assign(request, event);
      manifest.model_ms = settledModelMs(manifest.attempts);
      await save();
    },
    async recordDelay(label, requestId, milliseconds) {
      const request = manifest.attempts[label]?.find(it => it.request_id === requestId);
      if (!request) throw new Error('Cannot record backoff for an unrecorded model request');
      request.retry_delay_ms = milliseconds;
      await save();
    }
  };
}
