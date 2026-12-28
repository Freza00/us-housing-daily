import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { buildWindow, publicationDeadline } from './lib/calendar.mjs';
import { beijingDateStr, isFirstWeekdayOfMonth } from './lib/dates.mjs';
import { digest, periodKey } from './lib/issue-contract.mjs';
import { dailySelectionHealth } from './lib/editorial-coverage.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DAY = 86_400_000;
const KINDS = ['daily', 'weekly', 'monthly'];
const LABELS = { daily: '日报', weekly: '周报', monthly: '月报' };
const PRODUCTION = 'https://news-agent-mu.vercel.app';
const REPOSITORY = 'Freza00/us-housing-daily';
const FAILED = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);
const REVIEW_STATES = ['pass', 'revise', 'fallback', 'skipped'];
const LATE_DISCOVERY_WARNING_PERCENT = 15;
const exec = promisify(execFile);
const zhNumber = new Intl.NumberFormat('zh-CN');
const zhPercent = new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 });
const minutes = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

const iso = ms => new Date(ms).toISOString().slice(0, 10);
const dateAt = date => Date.parse(`${date}T12:00:00+08:00`);
const archiveDir = kind => kind === 'daily' ? 'data' : `data/${kind}`;
const array = value => Array.isArray(value) ? value : [];
const count = value => Number.isFinite(value) && value >= 0 ? value : null;
const withMessage = error => error?.code === 'ENOENT' ? 'not_found' : error?.name === 'SyntaxError' ? 'invalid_json' : 'read_failed';

export function parseWeeklyHealthArgs(args) {
  const options = { online: false, json: false };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--online') options.online = true;
    else if (args[i] === '--json') options.json = true;
    else if (args[i] === '--week') {
      const week = args[++i];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(week ?? '') || !Number.isFinite(dateAt(week)) || beijingDateStr(dateAt(week)) !== week) {
        throw new Error('--week 需要有效的 YYYY-MM-DD 日期');
      }
      options.week = week;
    } else throw new Error(`未知参数 ${args[i]}`);
  }
  return options;
}

function reportingWindow(now, week) {
  const day = dateAt(week ?? beijingDateStr(now));
  const monday = day - ((new Date(day).getUTCDay() + 6) % 7) * DAY - (week ? 0 : 7 * DAY);
  const from = iso(monday);
  const to = iso(monday + 6 * DAY);
  const due = [];
  for (let offset = 0; offset < 5; offset++) {
    const noon = new Date(monday + offset * DAY);
    const add = (kind, hour) => {
      const date = beijingDateStr(noon.getTime());
      const at = new Date(Date.parse(`${date}T${hour}:00:00+08:00`));
      const window = buildWindow(kind, at);
      due.push({ kind, period: periodKey(kind, window), due_date: date, deadline: publicationDeadline(kind, at) });
    };
    add('daily', '09');
    if (offset === 0) add('weekly', '15');
    if (isFirstWeekdayOfMonth(noon)) add('monthly', '16');
  }
  return { from, to, due };
}

async function readLocal(file) {
  try { return { value: JSON.parse(await fs.readFile(file, 'utf8')) }; }
  catch (error) { return { error: withMessage(error) }; }
}

async function readOnline(url, fetchImpl) {
  let failure;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetchImpl(url, { signal: AbortSignal.timeout(5_000), cache: 'no-store' });
      if (response.ok) return { value: await response.json(), checked_at: Date.now() };
      failure = `http_${response.status}`;
      if (response.status < 500) break;
    } catch (error) {
      failure = /AbortError|TimeoutError/.test(error?.name) ? 'timeout' : error?.name === 'SyntaxError' ? 'invalid_json' : 'network_error';
      if (failure === 'invalid_json') break;
    }
  }
  return { error: failure };
}

function issueMatches(issue, { kind, period }) {
  if (!issue || (issue.kind ?? 'daily') !== kind || !Array.isArray(issue.items)) return false;
  const key = kind === 'daily' ? issue.date : kind === 'weekly' ? issue.period_start : issue.period_label;
  return key === period;
}

function logIdentity(identity) {
  if (!KINDS.includes(identity?.kind) || typeof identity.period_key !== 'string') return null;
  const valid = identity.kind === 'monthly' ? /^\d{4}-(?:0[1-9]|1[0-2])$/ : /^\d{4}-\d{2}-\d{2}$/;
  if (!valid.test(identity.period_key)) return null;
  return { kind: identity.kind, period: identity.period_key };
}

function receiptMatches(receipt, due, host, issue) {
  if (receipt?.ok !== true || receipt.host !== host || receipt.identity?.kind !== due.kind
    || receipt.identity.period_key !== due.period || !/^[0-9a-f]{64}$/.test(receipt.payload_sha256 ?? '')
    || !Number.isFinite(receipt.checked_at) || receipt.checked_at < Date.parse(`${due.due_date}T00:00:00+08:00`)) return false;
  const prefix = `/${archiveDir(due.kind)}`;
  const required = [`${prefix}/${due.period}.json`, `${prefix}/latest.json`, `${prefix}/dates.json`, ...(due.kind === 'daily' ? ['/'] : [])];
  if (!required.every(route => array(receipt.files).some(file => file?.route === route && file.ok === true))) return false;
  if (issue && receipt.identity.revision === (issue.edition?.revision ?? 0)) {
    return receipt.payload_sha256 === digest(issue);
  }
  return !issue || (Number.isInteger(receipt.identity.revision) && receipt.identity.revision < (issue.edition?.revision ?? 0));
}

async function localReceipts(root, due) {
  const dir = path.join(root, 'state/delivery-receipts');
  const names = await fs.readdir(dir).catch(() => []);
  const prefixes = due.map(issue => `${issue.kind}-${issue.period}-r`);
  const matching = names.filter(name => name.endsWith('.json') && prefixes.some(prefix => name.startsWith(prefix)));
  const rows = await Promise.all(matching.map(name => readLocal(path.join(dir, name))));
  return rows.filter(row => row.value).map(row => ({ receipt: row.value, via: 'local_receipt' }));
}

export function readActionLog(log) {
  let skipped = null;
  let receipt = null;
  let identity = null;
  let receiptLines = [];
  const model = [];
  for (const line of log.split('\n')) {
    const [, step, output] = line.split('\t');
    if (!output) continue;
    // The structured receipt is stdout of the production verification step.
    const body = output.replace(/^\S+\s+/, '').trim();
    if (body.startsWith('LLM {')) {
      try {
        const value = JSON.parse(body.slice(4));
        if (value.event === 'request_finished') {
          const entry = modelRecord(value);
          if (entry.request_id && entry.started_at !== null) model.push(entry);
        }
      } catch { /* malformed model log */ }
      continue;
    }
    if ((step === 'Calendar and complete-issue guard' || step === 'UNKNOWN STEP') && body.startsWith('{') && body.endsWith('}')) {
      try {
        const value = JSON.parse(body);
        if (typeof value.go === 'boolean' && KINDS.includes(value.kind) && (step !== 'UNKNOWN STEP' || value.timezone === 'Asia/Shanghai')) skipped = !value.go;
      } catch { /* non-JSON log */ }
    }
    // GitHub may label every line UNKNOWN STEP when it cannot map downloaded logs to job steps.
    if (body === '{' && !receiptLines.length) receiptLines = [body];
    else if (receiptLines.length) receiptLines.push(body);
    if (receiptLines.length > 100 || body.startsWith('##[')) receiptLines = [];
    if (body !== '}' || !receiptLines.length) continue;
    try {
      const value = JSON.parse(receiptLines.join('\n'));
      const candidate = logIdentity(value.identity);
      if (candidate) {
        if (value.checkpointed === true) identity = candidate;
        if ((step === 'Publish candidate and verify production' || step === 'UNKNOWN STEP')
          && /^[0-9a-f]{64}$/.test(value.payload_sha256 ?? '') && Array.isArray(value.files) && Number.isFinite(value.checked_at)) {
          const prefix = `/${archiveDir(candidate.kind)}`;
          const routes = [`${prefix}/${candidate.period}.json`, `${prefix}/latest.json`, `${prefix}/dates.json`, '/'];
          const host = URL.parse(typeof value.host === 'string' ? value.host : '')?.origin ?? null;
          receipt = { ok: value.ok === true, host, checked_at: value.checked_at, payload_sha256: value.payload_sha256,
            identity: { kind: candidate.kind, period_key: candidate.period, revision: count(value.identity.revision) },
            files: value.files.filter(file => routes.includes(file?.route)).map(file => ({ route: file.route, ok: file.ok === true })) };
        }
      }
      receiptLines = [];
    } catch { /* nested object or incomplete line */ }
  }
  return { skipped, receipt, identity, model };
}

async function ghCommand(args) {
  const { stdout } = await exec('gh', args, { timeout: 12_000, env: { ...process.env, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }, maxBuffer: 3_000_000 });
  return stdout;
}

async function readActions({ from, to, due }, gh, repository) {
  const all = await Promise.all(KINDS.map(async kind => {
    try {
      const created = `${iso(dateAt(from) - DAY)}..${to}`;
      const raw = JSON.parse(await gh(['run', 'list', '-R', repository, '--workflow', `${kind}.yml`, '--branch', 'main', '--created', created,
        '--limit', '100', '--json', 'databaseId,attempt,status,conclusion,createdAt,startedAt,updatedAt,url']));
      if (!Array.isArray(raw)) throw new Error('Invalid Actions response');
      const runs = raw.filter(run => {
        const at = Date.parse(run.createdAt);
        return Number.isFinite(at) && beijingDateStr(at) >= from && beijingDateStr(at) <= to;
      });
      return { kind, status: raw.length >= 100 ? 'partial' : 'checked', runs };
    } catch (error) {
      return { kind, status: 'unconfirmed', error: withMessage(error), runs: null };
    }
  }));

  // Include late weekly/monthly recovery days. Log reads are bounded per due date.
  const queue = [...new Map(due.flatMap(issue => {
    const runs = all.find(row => row.kind === issue.kind).runs ?? [];
    const end = iso(dateAt(issue.due_date) + (issue.kind === 'daily' ? 0 : 2 * DAY));
    const eligible = runs.filter(run => {
      const started = Date.parse(run.startedAt);
      if (!Number.isInteger(run.databaseId) || run.status !== 'completed' || !Number.isFinite(started)) return false;
      const date = beijingDateStr(started);
      return date >= issue.due_date && date <= end;
    }).sort((a, b) => String(a.updatedAt).localeCompare(String(b.updatedAt)));
    const priority = new Set([eligible[0], ...eligible.filter(run => FAILED.has(run.conclusion)), ...eligible]);
    return [...priority].filter(Boolean).slice(0, issue.kind === 'daily' ? 3 : 7).map(run => ({ ...run, kind: issue.kind }));
  }).map(run => [run.databaseId, run])).values()];
  const logs = new Map();
  let index = 0;
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    while (index < queue.length) {
      const run = queue[index++];
      try {
        const result = readActionLog(await gh(['run', 'view', String(run.databaseId), '-R', repository, '--log',
          ...(Number.isInteger(run.attempt) ? ['--attempt', String(run.attempt)] : [])]));
        logs.set(run.databaseId, result);
      } catch { /* unavailable log does not imply this attempt skipped or verified */ }
    }
  }));
  return {
    workflows: Object.fromEntries(all.map(({ kind, status, runs, error }) => [kind, {
      status, ...(error && { error }),
      total: runs?.length ?? null,
      failed: runs?.filter(run => FAILED.has(run.conclusion)).length ?? null,
      cancelled: runs?.filter(run => run.conclusion === 'cancelled').length ?? null,
      success: runs?.filter(run => run.conclusion === 'success').length ?? null,
      active: runs?.filter(run => run.status !== 'completed').length ?? null,
      logged: runs?.filter(run => logs.has(run.databaseId)).length ?? null,
      prior_attempts_uninspected: runs?.reduce((total, run) => total + Math.max(0, (run.attempt ?? 1) - 1), 0) ?? null,
      skipped_generation_observed: runs?.filter(run => run.conclusion === 'success' && logs.get(run.databaseId)?.skipped === true).length ?? null,
      failures: runs?.filter(run => FAILED.has(run.conclusion)).map(run => ({ url: run.url, conclusion: run.conclusion, started_at: run.startedAt })) ?? null
    }])),
    receipts: queue.flatMap(run => logs.get(run.databaseId)?.receipt ? [{ receipt: logs.get(run.databaseId).receipt, via: 'actions_receipt', url: run.url }] : []),
    model: queue.flatMap(run => {
      const log = logs.get(run.databaseId);
      if (!log?.model.length) return [];
      const stated = log.identity ?? (log.receipt && { kind: log.receipt.identity.kind, period: log.receipt.identity.period_key });
      let period = stated?.kind === run.kind ? stated.period : null;
      if (period === null) {
        try { period = periodKey(run.kind, buildWindow(run.kind, new Date(run.startedAt))); } catch { /* no defensible issue period */ }
      }
      const started = Date.parse(run.startedAt);
      const updated = Date.parse(run.updatedAt);
      return log.model.filter(row => row.started_at >= started && (!Number.isFinite(updated) || row.started_at < updated + 1000))
        .map(row => ({ ...row, issue: period && `${run.kind}/${period}`, origin: 'actions' }));
    })
  };
}

function safeLabel(value) {
  return typeof value === 'string' && /^[\w\u3400-\u9fff .()/&-]{1,90}$/.test(value) ? value : 'unknown';
}

function llmFailure(row) {
  if (/timeout|timed out/i.test(row.error ?? '')) return 'timeout';
  if (Number.isInteger(row.http_status) && row.http_status >= 400 && row.http_status <= 599) return `http_${row.http_status}`;
  if (/network|terminated|fetch failed|socket|econn/i.test(row.error ?? '')) return 'transport';
  if (row.result_kind === 'content' || row.done === true && row.http_status === 200) return 'content_validation';
  if (row.result_kind === 'transport') return 'transport';
  if (row.status === 'budget_unknown' || row.budget_unknown) return 'budget_unknown';
  return 'other';
}

function modelRecord(row) {
  const token = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const prompt = token(row.usage?.prompt_tokens ?? row.usage?.input_tokens);
  const completion = token(row.usage?.completion_tokens ?? row.usage?.output_tokens);
  const request_id = typeof row.request_id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(row.request_id) ? row.request_id.toLowerCase() : null;
  const started = typeof row.started_at === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(row.started_at) ? Date.parse(row.started_at) : NaN;
  return {
    request_id, started_at: Number.isFinite(started) ? started : null,
    route: ['primary', 'backup'].includes(row.route) ? row.route : 'unknown', cache_hit: row.cache_hit === true,
    failed: row.failed === true, error: row.failed === true ? llmFailure(row) : null,
    prompt, completion, total: token(row.usage?.total_tokens) ?? (prompt !== null && completion !== null ? prompt + completion : null)
  };
}

function lateDiscovery(issue, diagnostics) {
  if ((issue.kind ?? 'daily') !== 'daily') return null;
  if (issue.editorial_schema !== 2 && !issue.items.some(item => typeof item?.late_discovery === 'boolean')) return null;
  const archivedRates = new Set(array(diagnostics.rate_fallback_audit?.admitted)
    .filter(row => row?.id && row.origin === 'archive').map(row => row.id));
  const sources = new Map();
  const ids = new Set();
  let count = 0;
  for (const item of issue.items) {
    if (typeof item?.id === 'string') {
      if (ids.has(item.id)) return null;
      ids.add(item.id);
    }
    if (item?.late_discovery !== true || item.rate_fallback_origin === 'archive' || archivedRates.has(item.id)) continue;
    count++;
    const sourceName = safeLabel(item.source_name);
    const name = sourceName === 'unknown' ? safeLabel(item.source_id) : sourceName;
    sources.set(name, (sources.get(name) ?? 0) + 1);
  }
  return { count, total: issue.items.length, sources: [...sources].map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)) };
}

function issueMetrics(issue) {
  if (!issue) return null;
  const d = issue._diagnostics ?? {};
  const health = Array.isArray(d.source_health) ? d.source_health : Array.isArray(issue.errors)
    ? issue.errors.map(row => ({ id: row?.source, name: row?.source, status: 'error', error: row?.error })) : null;
  const sources = health?.filter(row => row && typeof row.id === 'string' && row.status !== 'disabled').map(row => ({
    id: safeLabel(row.id), name: safeLabel(row.name ?? row.id), required: row.required === true,
    failed: ['error', 'empty_listing', 'unreadable'].includes(row.status) || row.effective_status === 'error'
      || array(row.health_reasons).some(code => code === 'stale' || code === 'undated_all'),
    codes: [...new Set([...array(row.attempt_errors).map(attempt => attempt?.code), ...array(row.health_reasons),
      typeof row.error === 'string' ? row.error.match(/HTTP (\d{3})/i)?.[1]?.replace(/^/, 'http_') : null])]
      .filter(code => typeof code === 'string' && /^[a-z0-9_]+$/i.test(code))
  })) ?? null;
  const sections = Array.isArray(issue.sections) ? issue.sections.filter(row => row?.id).map(section => ({
    id: safeLabel(section.id), label: safeLabel(section.label ?? section.id),
    selected: count(d.editorial_coverage?.sections?.[section.id]?.selected) ?? issue.items.filter(item => item?.section === section.id).length,
    quota: (issue.kind ?? 'daily') === 'daily' ? count(section.quota) : null
  })) : null;
  const lead = issue.items[0];
  const fallback = array(d.rate_fallback_audit?.admitted).find(row => row?.id && row.id === lead?.id);
  const marketFields = ['hard_data', 'data_pending', 'data_quality'];
  const unintegrated = marketFields.every(key => !Object.hasOwn(issue, key));
  const absent = marketFields.filter(key => key === 'data_quality' ? !issue[key]?.status : !Array.isArray(issue[key]));
  return {
    articles: issue.items.length,
    selection_health: dailySelectionHealth(issue),
    late_discovery: lateDiscovery(issue, d),
    publication_status: safeLabel(issue.publication_status), coverage_status: safeLabel(issue.coverage_status),
    coverage_reasons: array(issue.coverage_reasons).map(safeLabel), revision: count(issue.edition?.revision),
    recovered_from_revision: count(issue.recovered_from_revision),
    snapshot_gaps: Array.isArray(d.coverage_gaps) ? d.coverage_gaps.filter(row => Number.isFinite(row?.lower) && Number.isFinite(row?.upper)) : null,
    sources, sections,
    rate_fallback: (issue.kind ?? 'daily') !== 'daily' ? null : fallback || lead?.rate_fallback_origin ? {
      used: true, source: safeLabel(lead?.source_name ?? lead?.source_id), origin: safeLabel(fallback?.origin ?? lead?.rate_fallback_origin)
    } : Array.isArray(d.rate_fallback_audit?.admitted) ? { used: false } : null,
    market: {
      status: unintegrated ? 'not_integrated' : absent.length ? 'missing_fields' : safeLabel(issue.data_quality.status),
      missing_fields: unintegrated ? [] : absent,
      confirmed: Array.isArray(issue.hard_data) ? issue.hard_data.length : null,
      pending: Array.isArray(issue.data_pending) ? issue.data_pending.length : null,
      source_errors: typeof issue.data_quality?.errors === 'number' ? issue.data_quality.errors : Array.isArray(issue.data_quality?.errors) ? issue.data_quality.errors.length : null
    },
    model: Array.isArray(d.llm) ? d.llm.filter(row => row && typeof row === 'object').map(row => {
      const { request_id, started_at, ...record } = modelRecord(row);
      return record;
    }) : null,
    review: d.review?.status === 'pass' && d.review.fallback_reason ? 'fallback'
      : REVIEW_STATES.includes(d.review?.status) ? d.review.status : 'unknown'
  };
}

function summarizeModel({ archives, actions, from, to }) {
  const model = Object.fromEntries(['primary', 'backup', 'unknown'].map(route => [route, {
    calls: 0, failed: 0, cache_hits: 0, prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, usage_unknown: 0, failure_types: {}
  }]));
  const unique = new Map();
  const anonymous = [];
  for (const row of [...archives, ...(actions?.model ?? [])]) {
    if (row.started_at !== null) {
      const date = beijingDateStr(row.started_at);
      if (date < from || date > to) continue;
    }
    if (!row.request_id) { anonymous.push(row); continue; }
    const previous = unique.get(row.request_id);
    if (!previous) { unique.set(row.request_id, row); continue; }
    unique.set(row.request_id, {
      ...row, issue: row.origin === 'actions' ? row.issue ?? previous.issue : previous.issue ?? row.issue,
      origin: previous.origin === row.origin ? row.origin : 'both',
      route: row.route === 'unknown' ? previous.route : row.route,
      failed: row.failed || previous.failed, error: row.error ?? previous.error,
      prompt: row.prompt ?? previous.prompt, completion: row.completion ?? previous.completion,
      total: row.total ?? previous.total
    });
  }
  const coverage = {
    supported_by_archives: 0, supported_by_actions: 0, deduplicated_across_sources: 0,
    unidentified_requests: 0, time_unconfirmed: 0, issues: {}, unassigned_requests: 0, billing: 'unavailable', logs: 'not_requested'
  };
  if (actions) {
    const states = Object.values(actions.workflows);
    const logged = states.reduce((sum, state) => sum + (state.logged ?? 0), 0);
    const partial = states.some(state => state.status !== 'checked' || (state.total ?? 0) - (state.active ?? 0) > (state.logged ?? 0)
      || state.prior_attempts_uninspected);
    coverage.logs = partial ? logged ? 'partial' : 'unavailable' : 'available';
  }
  for (const row of [...unique.values(), ...anonymous]) {
    const group = model[row.route];
    if (row.cache_hit) { group.cache_hits++; continue; }
    group.calls++;
    if (row.origin !== 'actions') coverage.supported_by_archives++;
    if (row.origin !== 'archives') coverage.supported_by_actions++;
    if (row.origin === 'both') coverage.deduplicated_across_sources++;
    if (!row.request_id) coverage.unidentified_requests++;
    if (row.started_at === null) coverage.time_unconfirmed++;
    if (row.issue) coverage.issues[row.issue] = (coverage.issues[row.issue] ?? 0) + 1;
    else coverage.unassigned_requests++;
    if (row.failed) {
      group.failed++;
      group.failure_types[row.error] = (group.failure_types[row.error] ?? 0) + 1;
    }
    group.prompt_tokens += row.prompt ?? 0;
    group.completion_tokens += row.completion ?? 0;
    group.total_tokens += row.total ?? 0;
    if (row.total === null) group.usage_unknown++;
  }
  return { model, model_coverage: coverage };
}

function summarize(issues, modelInputs) {
  const counts = { expected: 0, online_verified: 0, on_time_verified: 0, late_verified: 0, verified_timing_unknown: 0,
    generated_after_deadline: 0, missing_archive: 0, local_missing: 0, unconfirmed: 0, not_due: 0 };
  const review = Object.fromEntries([...REVIEW_STATES, 'unknown'].map(status => [status, 0]));
  const sources = new Map();
  const sections = new Map();
  const warnings = [];
  const lateDaily = issues.filter(issue => issue.kind === 'daily').map(issue => {
    const row = { date: issue.period, ...(issue.metrics?.late_discovery ?? { count: null, total: issue.metrics?.articles ?? null, sources: [] }) };
    const { count, total } = row;
    if (issue.production_archive !== 'missing' && count !== null && total > 0 && count * 100 >= total * LATE_DISCOVERY_WARNING_PERCENT) {
      warnings.push({ ...row, ratio: count / total, diagnostics_from: issue.diagnostics_from });
    }
    return row;
  });
  const peak = lateDaily.filter(issue => issue.count > 0).sort((a, b) => b.count - a.count || b.count / b.total - a.count / a.total)[0] ?? null;
  const market = { not_integrated: 0, missing_fields: 0, unavailable: 0, partial: 0, complete: 0, unknown: 0, confirmed: 0, pending: 0, source_errors: 0 };
  const known = { model: 0, sources: 0, sections: 0, rate_fallback: 0, snapshot_gaps: 0 };
  let fallback = 0;
  for (const issue of issues) {
    counts.expected++;
    counts[issue.delivery]++;
    if (issue.online_verified_at !== null) counts.online_verified++;
    if (issue.generated_late === true) counts.generated_after_deadline++;
    if (issue.local_archive === 'not_found') counts.local_missing++;
    const metrics = issue.metrics;
    if (issue.kind === 'daily') {
      const failed = new Set(metrics?.sources?.filter(source => source.failed).map(source => source.id));
      for (const source of sources.values()) if (!failed.has(source.id)) source.current_streak = 0;
    }
    if (!metrics) continue;
    for (const field of Object.keys(known)) if (metrics[field] !== null) known[field]++;
    review[metrics.review]++;
    if (metrics.rate_fallback?.used) fallback++;
    if (issue.kind === 'daily' || metrics.market.status !== 'not_integrated') {
      const status = Object.hasOwn(market, metrics.market.status) ? metrics.market.status : 'unknown';
      market[status]++;
      market.confirmed += metrics.market.confirmed ?? 0;
      market.pending += metrics.market.pending ?? 0;
      market.source_errors += metrics.market.source_errors ?? 0;
    }
    for (const source of metrics.sources ?? []) {
      if (!source.failed && !source.codes.length) continue;
      const entry = sources.get(source.id) ?? { id: source.id, name: source.name, failed_issues: 0, required_failures: 0, codes: {}, streak: 0, current_streak: 0 };
      if (source.failed) {
        entry.failed_issues++;
        if (source.required) entry.required_failures++;
        if (issue.kind === 'daily') {
          entry.current_streak++;
          entry.streak = Math.max(entry.streak, entry.current_streak);
        }
      }
      for (const code of source.codes) entry.codes[code] = (entry.codes[code] ?? 0) + 1;
      sources.set(source.id, entry);
    }
    for (const section of metrics.sections ?? []) {
      const entry = sections.get(section.id) ?? { id: section.id, label: section.label, issues: 0, empty_issues: 0, daily_below_quota: 0, daily_missing_articles: 0 };
      entry.issues++;
      if (section.selected === 0) entry.empty_issues++;
      if (section.quota !== null && section.selected < section.quota) {
        entry.daily_below_quota++;
        entry.daily_missing_articles += section.quota - section.selected;
      }
      sections.set(section.id, entry);
    }
  }
  return { counts, ...summarizeModel(modelInputs), review, known, market, rate_fallback_issues: fallback,
    late_discovery: { daily: lateDaily, peak, warning_threshold: LATE_DISCOVERY_WARNING_PERCENT / 100, warnings },
    sources: [...sources.values()].map(({ current_streak, ...row }) => row).sort((a, b) => b.streak - a.streak || b.failed_issues - a.failed_issues || a.id.localeCompare(b.id)),
    sections: [...sections.values()].sort((a, b) => b.empty_issues - a.empty_issues || b.daily_missing_articles - a.daily_missing_articles) };
}

export async function buildWeeklyHealth({ root = ROOT, now = Date.now(), week, online = false, host = PRODUCTION, repository = REPOSITORY, fetchImpl = fetch, gh = ghCommand } = {}) {
  const window = reportingWindow(now, week);
  const { from, to, due } = window;
  host = new URL(host).origin;
  const [local, receipts, indexes, published, actions] = await Promise.all([
    Promise.all(due.map(issue => readLocal(path.join(root, archiveDir(issue.kind), `${issue.period}.json`)))),
    localReceipts(root, due),
    online && Promise.all([...new Set(due.map(issue => issue.kind))].map(async kind => [kind, await readOnline(`${host}/${archiveDir(kind)}/dates.json`, fetchImpl)])),
    online && Promise.all(due.map(issue => readOnline(`${host}/${archiveDir(issue.kind)}/${issue.period}.json`, fetchImpl))),
    online && readActions(window, gh, repository)
  ]);
  const productionIndexes = new Map(indexes || []);
  const archives = [];
  const issues = due.map((dueIssue, i) => {
    const onlineIssue = issueMatches(published?.[i]?.value, dueIssue) ? published[i].value : null;
    const localIssue = issueMatches(local[i].value, dueIssue) ? local[i].value : null;
    const issue = onlineIssue ?? localIssue;
    for (const evidence of [issue, localIssue !== issue ? localIssue : null]) {
      for (const row of array(evidence?._diagnostics?.llm).filter(value => value && typeof value === 'object')) {
        const entry = modelRecord(row);
        if (evidence === issue || entry.request_id) {
          archives.push({ ...entry, origin: 'archives', issue: `${dueIssue.kind}/${dueIssue.period}` });
        }
      }
    }
    const dates = productionIndexes.get(dueIssue.kind)?.value;
    const onlineNow = onlineIssue && Array.isArray(dates) && dates.includes(dueIssue.period);
    const observed = [...receipts, ...(actions?.receipts ?? [])]
      .filter(row => receiptMatches(row.receipt, dueIssue, host, issue) && row.receipt.checked_at <= now)
      .sort((a, b) => a.receipt.checked_at - b.receipt.checked_at)[0];
    const verifiedAt = observed?.receipt.checked_at ?? (onlineNow ? Math.max(published[i].checked_at, productionIndexes.get(dueIssue.kind).checked_at) : null);
    const generatedAt = count(issue?.generated_at) ?? count(issue?._diagnostics?.timings?.generation_finished_at);
    const generatedLate = generatedAt === null ? null : generatedAt > dueIssue.deadline;
    const initialGeneratedLate = generatedLate && issue?.edition?.revision === 1
      && (!observed || observed.receipt.identity.revision === 1);
    const absentOnline = published?.[i]?.error === 'http_404' && Array.isArray(dates) && !dates.includes(dueIssue.period);
    const delivery = verifiedAt !== null ? (verifiedAt <= dueIssue.deadline ? 'on_time_verified'
      : initialGeneratedLate ? 'late_verified' : 'verified_timing_unknown')
      : now < dueIssue.deadline ? 'not_due' : absentOnline ? 'missing_archive' : 'unconfirmed';
    return { ...dueIssue, delivery,
      local_archive: localIssue ? 'found' : local[i].error ?? 'identity_mismatch',
      production_archive: !online ? 'not_checked' : onlineNow ? 'verified' : onlineIssue ? 'archive_only' : absentOnline ? 'missing' : published[i].error ?? 'identity_mismatch',
      verified_via: observed?.via ?? (onlineNow ? 'production_archive_and_index' : null),
      online_verified_at: verifiedAt, historical_receipt: observed?.via ?? null, verification_url: observed?.url ?? null,
      archive_url: online ? `${host}/${archiveDir(dueIssue.kind)}/${dueIssue.period}.json` : null,
      generated_at: generatedAt, generated_late: generatedLate, diagnostics_from: onlineIssue ? 'production_archive' : localIssue ? 'local_archive' : null,
      metrics: issueMetrics(issue)
    };
  });
  return { from, to, timezone: 'Asia/Shanghai', checked_at: now, online_requested: online,
    issues, actions: actions?.workflows ?? null, ...summarize(issues, { archives, actions, from, to }) };
}

export function formatWeeklyHealth(report) {
  const { counts: c, review, model, model_coverage: modelCoverage, known, market } = report;
  const state = { on_time_verified: '准时已核验', late_verified: '确认晚到', verified_timing_unknown: '现可核验，准时性未确认', missing_archive: '生产缺期', unconfirmed: '线上未确认', not_due: '未到目标时间' };
  const number = value => zhNumber.format(value);
  const at = value => value === null ? '无记录' : minutes.format(value);
  const lines = [
    `帅主人，美宅新闻周健康报告（${report.from} 至 ${report.to}，北京时间）`,
    `应交付 ${c.expected} 期，准时已核验 ${c.on_time_verified} 期，确认晚到 ${c.late_verified} 期，生产缺期 ${c.missing_archive} 期，现可核验但准时性未确认 ${c.verified_timing_unknown} 期，线上未确认 ${c.unconfirmed} 期，未到期 ${c.not_due} 期。`,
    `读取 ${report.issues.filter(row => row.metrics).length} 期正文及诊断，本地缺档 ${c.local_missing} 期，已知晚生成 ${c.generated_after_deadline} 期。`
  ];
  const exceptions = report.issues.filter(row => row.kind !== 'daily' || row.delivery !== 'on_time_verified'
    || row.metrics?.revision > 1 || row.metrics?.snapshot_gaps?.length);
  if (exceptions.length) lines.push(exceptions.map(row => {
    const revision = row.metrics?.revision > 1 ? `，修订 ${row.metrics.revision}` : '';
    const snapshots = row.metrics?.snapshot_gaps?.length ? `，快照缺口 ${row.metrics.snapshot_gaps.length} 段` : '';
    return `${LABELS[row.kind]} ${row.period} ${state[row.delivery]}${revision}${snapshots}（生成 ${at(row.generated_at)}，核验 ${at(row.online_verified_at)}）`;
  }).join('\n'));
  if (report.actions) {
    const workflow = Object.entries(report.actions).map(([kind, row]) => row.total === null ? `${LABELS[kind]}未确认`
      : `${LABELS[kind]} ${row.total} 次、失败 ${row.failed} 次、取消 ${row.cancelled} 次、已确认跳过生成 ${row.skipped_generation_observed} 次（已读日志 ${row.logged} 次）${row.status === 'partial' ? '，列表范围有限' : ''}${row.prior_attempts_uninspected ? `，${row.prior_attempts_uninspected} 次历史重跑前记录未核验` : ''}`);
    lines.push(`Actions ${workflow.join('。')}。`);
  } else lines.push('Actions 运行与失败数量未核验。');
  if (Object.values(model).some(row => row.calls || row.cache_hits)) {
    lines.push(`模型 ${Object.entries(model).map(([route, row]) => {
      const label = { primary: '主路', backup: '备路', unknown: '路由未知' }[route];
      const causes = Object.entries(row.failure_types).map(([cause, total]) => `${cause} ${total}`).join('、');
      return `${label} ${row.calls} 次、失败 ${row.failed} 次${causes ? `（${causes}）` : ''}、${number(row.total_tokens)} Token${row.usage_unknown ? `，${row.usage_unknown} 次缺用量` : ''}`;
    }).join('。')}。归档记载 ${modelCoverage.supported_by_archives} 次，Actions 日志记载 ${modelCoverage.supported_by_actions} 次，两边重合 ${modelCoverage.deduplicated_across_sources} 次。`);
  } else lines.push('模型请求与 Token 未取得可用记录。');
  const logState = { not_requested: '未查询', partial: '部分可读', unavailable: '未取得', available: '本周列出的已完成运行均已读取' };
  lines.push(`模型 Actions 日志${logState[modelCoverage.logs]}。Token 仅统计已上报用量，未取得账单，费用无法核算。`);
  if (modelCoverage.unidentified_requests || modelCoverage.time_unconfirmed) {
    lines.push(`归档中 ${modelCoverage.unidentified_requests} 次缺请求 ID，${modelCoverage.time_unconfirmed} 次缺请求时间，后者按归档期号计入。`);
  }
  lines.push(`终审通过 ${review.pass} 期、修订 ${review.revise} 期、降级 ${review.fallback} 期、跳过 ${review.skipped} 期，已读归档中有 ${review.unknown} 期缺终审状态。`);
  const failedSources = report.sources.filter(row => row.failed_issues);
  const persistent = failedSources.filter(row => row.streak >= 2);
  const sourceErrors = Object.entries(report.sources.reduce((result, row) => {
    for (const [code, value] of Object.entries(row.codes)) {
      if (/^(?:http_|waf_|timeout|network|fetch|access_blocked)/.test(code)) result[code] = (result[code] ?? 0) + value;
    }
    return result;
  }, {})).sort((a, b) => b[1] - a[1]).slice(0, 4);
  lines.push(known.sources ? `信源 ${failedSources.length} 个出现失效，${persistent.length} 个连续失效至少两期${persistent.length ? `（${persistent.slice(0, 5).map(row => `${row.name} ${row.streak} 期`).join('、')}）` : ''}${sourceErrors.length ? `。主要报错 ${sourceErrors.map(([code, value]) => `${code} ${value} 次`).join('、')}` : ''}。`
    : '信源健康未取得可用记录。');
  // Calendar context explains expected light publishing supply, not source failures.
  // Retain actual counts, and display any coincident coverage defect separately.
  const selection = report.issues.filter(row => row.kind === 'daily' && row.metrics?.selection_health)
    .map(row => {
      const x = row.metrics.selection_health;
      const calendar = x.calendar === 'holiday' ? '假期 ' + x.holidays.map(h => h.name_zh).join('、')
        : x.calendar === 'weekend' ? '纯周末窗口' : x.calendar === 'regular' ? '普通发稿窗口' : '窗口性质未确认';
      const status = ({ target_met: '达到目标', holiday_shortfall: '假期窗口低于软目标',
        weekend_shortfall: '周末窗口低于软目标', ordinary_shortfall: '普通窗口低于目标，需查选稿漏斗',
        coverage_incomplete: '存在覆盖缺口，不能将短缺仅归因于日历',
        unverified_shortfall: '短缺原因未确认' })[x.status];
      return `${row.period.slice(5)} ${calendar} ${x.selected}/${x.target}（${status}${x.published !== x.selected ? '；最终刊出 ' + x.published + ' 条' : ''}${x.status === 'target_met' && x.coverage === 'incomplete' ? '；另有覆盖缺口' : ''}）`;
    });
  if (selection.length) lines.push('日报选稿：' + selection.join('；') + '。');
  const sectionGaps = report.sections.filter(row => row.empty_issues || row.daily_missing_articles);
  lines.push(known.sections ? (sectionGaps.length ? `栏目入选量（包含假期，低于软目标不等于采集失败）：${sectionGaps.map(row => `${row.label} 空栏 ${row.empty_issues} 期、日报距配额 ${row.daily_missing_articles} 条`).join('。')}。` : '已有栏目记录的刊物均无空栏，日报栏目达到配额。') : '栏目缺稿未取得可用记录。');
  const late = report.late_discovery;
  const localDaily = new Map(report.issues.filter(row => row.kind === 'daily' && row.diagnostics_from === 'local_archive')
    .map(row => [row.period, row.production_archive]));
  const days = late.daily.map(row => {
    const day = row.date.slice(5);
    if (row.count === null) return `${day} 未确认`;
    const status = localDaily.get(row.date);
    const evidence = status === 'missing' ? '（本地归档，线上缺期）' : status ? '（本地归档）' : '';
    return `${day} ${row.count}/${row.total}${evidence}`;
  }).join('、');
  const peak = late.peak;
  const peakSources = peak?.sources.slice(0, 3).map(row => `${row.name} ${row.count} 条`).join('、');
  const peakEvidence = localDaily.has(peak?.date) ? '，依据本地归档' : '';
  lines.push(`日报刊出补采条数／总数 ${days}。${peak ? `补采最多 ${peak.date}（${peak.count}/${peak.total}），主要来自 ${peakSources}${peakEvidence}。` : ''}`);
  if (late.warnings?.length) {
    const entries = late.warnings.map(row => {
      const sources = row.sources.slice(0, 3).map(({ name, count }) => `${name === 'unknown' ? '来源未标注' : name} ${count} 条`);
      const evidence = row.diagnostics_from === 'local_archive' ? '，依据本地归档，线上刊出未确认' : '';
      return `${row.date} ${row.count}/${row.total}（${zhPercent.format(row.ratio)}），主要来自 ${sources.join('、')}${evidence}。`;
    });
    lines.push([`日报补采占比预警（阈值 ${zhPercent.format(late.warning_threshold)}）`, ...entries].join('\n'));
  }
  lines.push(`房贷利率回退 ${known.rate_fallback ? `${report.rate_fallback_issues} 期（${known.rate_fallback} 期有判定记录）` : '未取得可用记录'}。`);
  lines.push(`硬数据 ${market.complete} 期完整、${market.partial} 期部分、${market.unavailable} 期不可用、${market.missing_fields} 期缺字段、${market.not_integrated} 期旧日报未接入。已记录 ${market.confirmed} 条实际值、${market.pending} 条待公布或待补证、${market.source_errors} 次数据采集异常。`);
  return lines.join('\n\n');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const options = parseWeeklyHealthArgs(process.argv.slice(2));
    const result = await buildWeeklyHealth({ ...options, host: process.env.PUBLICATION_URL || PRODUCTION, repository: process.env.GITHUB_REPOSITORY || REPOSITORY });
    console.log(options.json ? JSON.stringify(result, null, 2) : formatWeeklyHealth(result));
  } catch (error) {
    console.error(`周健康报告生成失败：${error.message}`);
    process.exitCode = 1;
  }
}
