import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export class LlmError extends Error {
  constructor(message, retryable = false) { super(message); this.retryable = retryable; }
}
export const ISSUE_MODEL_BUDGET_MS = 1_500_000;
export const ISSUE_MODEL_REQUEST_LIMIT = 12;
export const STAGE_MODEL_REQUEST_LIMIT = 5;
const CONTENT_REQUEST_LIMIT = 3;
const TRANSPORT_RETRY_LIMIT = 2;
const STAGE_SOFT_BUDGET_MS = { editor: 540_000, writer: 480_000, reviewer: 420_000 };
const STAGE_SHARED_HEADROOM_MS = 60_000;
const REVIEW_RESERVE_MS = 300_000;
const RETRY_WINDOW_MS = 60_000;
export const modelRequestTimeout = label => label === 'reviewer' ? 360_000 : 300_000;

const nonnegativeMs = value => Number.isFinite(value) && value >= 0;
const chargedMs = (event, label) => (nonnegativeMs(event.ms) ? event.ms
  : nonnegativeMs(event.reserved_ms) && event.reserved_ms > 0 ? event.reserved_ms : modelRequestTimeout(label))
  + (nonnegativeMs(event.retry_delay_ms) ? event.retry_delay_ms : 0);

export function modelBudgetState(attempts = {}, label) {
  const rows = attempts[label] || [];
  const content = rows.filter(event => !['transport', 'permanent'].includes(event.result_kind)).length;
  // An unfinished reservation could have ended in either class of failure.
  const transport = rows.filter(event => ['transport', 'permanent'].includes(event.result_kind)
    || (event.result_kind === undefined && event.request_id && event.reserved_ms && !nonnegativeMs(event.ms))).length;
  const byStage = Object.entries(attempts).map(([stage, events]) => [stage, events.reduce((sum, event) => sum + chargedMs(event, stage), 0), events.length]);
  const issueCount = byStage.reduce((sum, [, , count]) => sum + count, 0);
  return {
    spentMs: byStage.reduce((sum, [, ms]) => sum + ms, 0),
    extraMs: byStage.reduce((sum, [stage, ms]) => sum + Math.max(0, ms - (STAGE_SOFT_BUDGET_MS[stage] ?? ms)), 0),
    stageCount: rows.length,
    content,
    transport,
    issueExhausted: issueCount >= ISSUE_MODEL_REQUEST_LIMIT,
    stageExhausted: rows.length >= STAGE_MODEL_REQUEST_LIMIT || content >= CONTENT_REQUEST_LIMIT || transport > TRANSPORT_RETRY_LIMIT
  };
}

export function exhaustedEditorialContent(rows) {
  return rows.length > 0 && rows.every(row => row.failed === true)
    && (rows.at(-1).content_limit_reached === true
      || rows.filter(row => row.result_kind === 'content').length >= CONTENT_REQUEST_LIMIT);
}

function provenBackupAfterFirstContentTimeout(rows, model) {
  const previous = rows.filter(row => row.model === model);
  const primary = previous.findLastIndex(row => row.route === 'primary');
  const backup = previous.findLastIndex(row => row.route === 'backup');
  const first = previous[primary], next = previous[backup];
  return primary >= 0 && backup > primary && first.result_kind === 'transport' && first.failed === true
    && first.error === 'LLM first content timeout' && first.first_content_ms === null
    && next.result_kind === 'content' && next.done === true && next.finish_reason === 'stop'
    && next.http_status >= 200 && next.http_status < 300 && nonnegativeMs(next.first_content_ms);
}

const PERMANENT_PROVIDER_ERROR = /model_not_found|get_channel_failed|insufficient_quota|billing[ _-]?(?:hard[ _-]?limit|not[ _-]?active)|credit[ _-]balance[ _-](?:exhausted|too[ _-]low)|invalid_api_key|no available channel|无可用|無可用|可用渠道不存在|额度不足|余额不足/i;
function providerError(message, detail, status) {
  const permanent = PERMANENT_PROVIDER_ERROR.test(detail)
    || (status && status >= 400 && status < 500 && status !== 408 && status !== 429);
  const error = new LlmError(message + ': ' + detail, !permanent);
  error.permanent = Boolean(permanent);
  return error;
}

function retryAfterMs(value) {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0;
}

function isDistinctOrigin(a, b) {
  try { return new URL(a).origin !== new URL(b).origin; } catch { return false; }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export function parseJson(text) {
  const clean = String(text).trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, '');
  try { return JSON.parse(clean); } catch { throw new LlmError('Incomplete or invalid JSON response'); }
}

export function createLlmClient({ endpoint, apiKey, fallbackEndpoint, fallbackApiKey, initialRoute = 'primary', manualBackup = false, onSwitchToBackup, model = 'gpt-6.2-sol', cacheDir, diagnosticsDir, onEvent,
  fetchImpl = fetch, totalMs, firstByteMs = 150000, idleMs = 90000, budgetMs = ISSUE_MODEL_BUDGET_MS, deadlineMs = Infinity,
  retryDelays = [15000, 45000, 45000, 45000], sleep = pause, ledger } = {}) {
  const usage = [];
  const delays = retryDelays.slice(0, STAGE_MODEL_REQUEST_LIMIT - 1);
  const attempts = ledger?.attempts || {};
  const initialSpent = Math.max(0, (ledger?.spentMs || 0) - modelBudgetState(attempts).spentMs);
  const timeLeft = (label, state = modelBudgetState(attempts, label)) => Math.min(deadlineMs - Date.now(), budgetMs - initialSpent - state.spentMs);
  const secrets = [...new Set([apiKey, fallbackApiKey].filter(Boolean))].sort((a, b) => b.length - a.length);
  const redact = value => secrets.reduce((text, secret) => text.replaceAll(secret, '[REDACTED]'), String(value));
  const hasBackupCreds = Boolean(fallbackEndpoint && fallbackApiKey);
  const hasDistinctFallback = hasBackupCreds && (fallbackEndpoint !== endpoint || fallbackApiKey !== apiKey);
  let usingBackup = initialRoute === 'backup';
  const routeUnavailable = (route, activeModel) => !(manualBackup && route === 'backup' && initialRoute === 'backup')
    && Object.values(attempts).flat().some(event => event.route === route && event.result_kind === 'permanent'
      && (!/model_not_found|get_channel_failed|no available channel|无可用|無可用/i.test(event.error || '') || !event.model || event.model === activeModel));
  const switchToBackup = async () => {
    usingBackup = true;
    try { await onSwitchToBackup?.(); } catch {
      // Requests in this process still use the new route.
    }
  };
  const safeEvent = event => JSON.parse(redact(JSON.stringify(event)));
  async function record(event) {
    const safe = safeEvent(event);
    if (diagnosticsDir) {
      await fs.mkdir(diagnosticsDir, { recursive: true });
      await fs.appendFile(path.join(diagnosticsDir, 'attempts.jsonl'), JSON.stringify(safe) + '\n');
    }
    onEvent?.(safe);
  }
  async function call(system, user, { model: activeModel = model, effort = 'high', maxTokens = 8000, label = 'llm', validate = x => x, repair,
    totalMs: callTotalMs = totalMs ?? modelRequestTimeout(label), firstByteMs: callFirstByteMs = firstByteMs, idleMs: callIdleMs = idleMs } = {}) {
    const body = { model: activeModel, messages: [{ role: 'system', content: system }, { role: 'user', content: user }], reasoning_effort: effort,
      max_completion_tokens: maxTokens, response_format: { type: 'json_object' }, stream: true, stream_options: { include_usage: true } };
    const key = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    const cacheFile = cacheDir && path.join(cacheDir, key + '.json');
    if (cacheFile) {
      try { const saved = JSON.parse(await fs.readFile(cacheFile, 'utf8')); const result = await validate(saved.result, { cacheHit: true }); const event = safeEvent({ label, model: activeModel, effort, cache_hit: true, response_model: saved.response_model || null, usage: saved.usage || null }); usage.push(event); await record({ event: 'cache_hit', ...event }); return result; }
      catch (e) { if (e.code !== 'ENOENT' && !(e instanceof SyntaxError) && !(e instanceof LlmError)) throw e; }
    }
    let repairs = 0, validateResponse = validate;
    if (ledger?.blockedStages?.length) throw new LlmError('Cross-run model budget is unknown; only validated cache or delivery recovery is allowed: ' + label);
    while (true) {
      const state = modelBudgetState(attempts, label);
      if (state.issueExhausted) throw new LlmError('Issue model request budget exhausted');
      if (state.stageExhausted || state.stageCount > delays.length) throw new LlmError('Issue stage request budget exhausted: ' + label);
      if (!usingBackup && hasDistinctFallback && !routeUnavailable('backup', activeModel)
          && (routeUnavailable('primary', activeModel) || provenBackupAfterFirstContentTimeout(attempts[label] || [], activeModel))) {
        await switchToBackup();
      }
      const activeIsBackup = usingBackup;
      if (!(activeIsBackup ? hasBackupCreds : endpoint && apiKey)) throw new LlmError('Missing LLM endpoint or API key');
      const route = activeIsBackup ? 'backup' : 'primary';
      if (routeUnavailable(route, activeModel)) {
        throw new LlmError('LLM route has a permanent provider error: ' + route);
      }
      const remaining = timeLeft(label, state);
      if (remaining <= 0) { await record({ event: 'budget_exhausted', label, model: activeModel, effort }); throw new LlmError('LLM run time budget exhausted'); }
      const limit = Math.min(callTotalMs, modelRequestTimeout(label));
      const canReserveReview = (label === 'editor' || label === 'writer') && remaining - REVIEW_RESERVE_MS >= RETRY_WINDOW_MS;
      const reservedMs = Math.min(limit, canReserveReview ? remaining - REVIEW_RESERVE_MS : remaining);
      const ctrl = new AbortController(); let first, total, idle;
      const started = Date.now(), requestId = randomUUID();
      let tokenUsage, responseModel, responseText = '', finish, done = false, parsed, upstreamRequestId, responseId, firstByteAt, firstContentAt, httpStatus;
      let outcome, transportActive = false, retryDelayMs = delays[state.stageCount], minimumDelay = 0;
      const requestHash = createHash('sha256').update(JSON.stringify(body)).digest('hex');
      const request = { label, model: activeModel, effort, route, attempt: state.stageCount + 1, request_id: requestId, request_hash: requestHash, started_at: new Date(started).toISOString(), reserved_ms: reservedMs };
      const received = () => { firstByteAt ??= Date.now(); };
      const appendContent = content => {
        if (typeof content !== 'string') return;
        responseText += content;
        if (content.trim()) {
          firstContentAt ??= Date.now();
          clearTimeout(first);
          clearTimeout(idle);
          idle = setTimeout(() => ctrl.abort(new Error('LLM stream idle timeout')), callIdleMs);
        }
        if (responseText.length > 2000000) throw new LlmError('Response exceeds size limit', true);
      };
      const readText = async response => {
        const decoder = new TextDecoder(); let text = '';
        for await (const chunk of response.body) {
          ctrl.signal.throwIfAborted();
          if (chunk.length) received(); text += decoder.decode(chunk, { stream: true });
          if (text.length > 2000000) throw new LlmError('Response exceeds size limit');
        }
        return text + decoder.decode();
      };
      try {
        await ledger?.recordAttempt?.(label, request);
        const rows = attempts[label] ||= [];
        if (!rows.some(event => event.request_id === requestId)) rows.push(request);
        await record({ event: 'request_started', ...request });
        const requestMs = Math.max(0, reservedMs - (Date.now() - started));
        total = setTimeout(() => ctrl.abort(new Error(reservedMs === remaining ? 'LLM run time budget exhausted' : 'LLM total timeout')), requestMs);
        first = setTimeout(() => ctrl.abort(new Error(firstByteAt == null
          ? 'LLM first response timeout' : 'LLM first content timeout')), Math.min(callFirstByteMs, requestMs));
        transportActive = true;
        const res = await fetchImpl(activeIsBackup ? fallbackEndpoint : endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (activeIsBackup ? fallbackApiKey : apiKey) }, body: JSON.stringify(body), signal: ctrl.signal });
        httpStatus = res.status;
        upstreamRequestId = res.headers.get('x-request-id') || res.headers.get('request-id') || null;
        if (!res.ok) {
          const detail = redact(await readText(res)).slice(0, 600);
          minimumDelay = retryAfterMs(res.headers.get('retry-after'));
          throw providerError(`LLM HTTP ${res.status}`, detail, res.status);
        }
        if (!/text\/event-stream/i.test(res.headers.get('content-type') || '')) {
          const text = await readText(res);
          let json;
          try { json = JSON.parse(text); } catch { throw new LlmError('Malformed JSON response envelope', true); }
          if (json?.error) throw providerError('LLM response error', redact(JSON.stringify(json.error)));
          appendContent(json?.choices?.[0]?.message?.content); finish = json?.choices?.[0]?.finish_reason; tokenUsage = json?.usage; responseModel = json?.model; responseId = json?.id; done = true;
        } else {
          const decoder = new TextDecoder(); let buffer = '';
          stream: for await (const chunk of res.body) {
            ctrl.signal.throwIfAborted();
            if (chunk.length) received(); buffer += decoder.decode(chunk, { stream: true });
            const lines = buffer.split('\n'); buffer = lines.pop();
            if (buffer.length > 2000000) throw new LlmError('Response exceeds size limit', true);
            for (const line of lines) {
              if (!line.startsWith('data:')) continue;
              const data = line.slice(5).trim();
              if (data === '[DONE]') { done = true; break stream; }
              if (!data) continue;
              let value; try { value = JSON.parse(data); } catch { throw new LlmError('Malformed SSE event', true); }
              if (value?.error) throw providerError('LLM stream error', redact(JSON.stringify(value.error)));
              appendContent(value?.choices?.[0]?.delta?.content);
              finish = value?.choices?.[0]?.finish_reason || finish;
              tokenUsage = value?.usage || tokenUsage; responseModel = value?.model || responseModel;
              responseId = value?.id || responseId;
            }
          }
          if (buffer.trim() === 'data: [DONE]') done = true;
        }
        ctrl.signal.throwIfAborted();
        if (!done || finish !== 'stop' || !responseText.trim()) throw new LlmError(`Incomplete response: done=${done}, finish=${finish}`, true);
        transportActive = false;
        clearTimeout(total); clearTimeout(first); clearTimeout(idle);
        let result;
        try { parsed = parseJson(responseText); } catch (error) { error.invalidJson = true; throw error; }
        try { result = await validateResponse(parsed, { cacheHit: false }); } catch (error) { if (error instanceof LlmError) error.validation = true; throw error; }
        outcome = { ...request, cache_hit: false, result_kind: 'content', repairs, response_model: responseModel || null };
        if (cacheFile) { await fs.mkdir(cacheDir, { recursive: true }); await fs.writeFile(cacheFile, JSON.stringify({ result, response_model: responseModel || null, usage: tokenUsage || null })); }
        return result;
      } catch (error) {
        if (!transportActive && !error.validation && !error.invalidJson) throw error;
        if (ctrl.signal.aborted) error = ctrl.signal.reason;
        if (transportActive) error.llmTransport = true;
        error.message = redact(error.message);
        const contentError = error.validation || error.invalidJson;
        const resultKind = contentError ? 'content' : error.permanent ? 'permanent' : 'transport';
        let retryable = (contentError ? state.content + 1 < CONTENT_REQUEST_LIMIT : state.transport < TRANSPORT_RETRY_LIMIT)
          && !state.issueExhausted && retryDelayMs !== undefined;
        const switchedToBackup = !activeIsBackup && hasDistinctFallback && transportActive && !routeUnavailable('backup', activeModel);
        if (switchedToBackup) {
          await switchToBackup();
          if (isDistinctOrigin(endpoint, fallbackEndpoint) && retryable) retryDelayMs = minimumDelay = 0;
        }
        if (!switchedToBackup && !contentError && error.retryable === false) retryable = false;
        if (contentError && retryable) {
          repairs++;
          const correction = error.validation && await repair?.(parsed, error);
          if (correction) {
            body.messages = [{ role: 'system', content: correction.system || system }, { role: 'user', content: correction.user }];
            validateResponse = correction.validate;
          } else {
            body.messages.push({ role: 'assistant', content: responseText }, { role: 'user', content: '上一答未通过契约校验：' + error.message + '。请只返回符合既定结构的完整严格 JSON，纠正该问题，勿增加事实、编号或解释。' });
          }
        }
        if (contentError && cacheDir) { await fs.mkdir(cacheDir, { recursive: true }); await fs.writeFile(path.join(cacheDir, key + '.failure.json'), redact(JSON.stringify({ error: error.message, response: responseText }))); }
        const causes = []; for (let cause = error.cause; cause && causes.length < 4; cause = cause.cause) causes.push({ name: cause.name, code: cause.code || null, message: cause.message });
        outcome = { ...request, failed: true, result_kind: resultKind, retryable,
          ...(contentError && (attempts[label] || []).filter(row => row.failed === true && row.result_kind === 'content').length
            + 1 >= CONTENT_REQUEST_LIMIT ? { content_limit_reached: true } : {}),
          error: redact(error.message), error_name: error.name, error_code: error.code || null, causes };
        if (!retryable) throw error;
      } finally {
        clearTimeout(total); clearTimeout(first); clearTimeout(idle);
        if (outcome) {
          const event = safeEvent({ ...outcome, ms: Math.max(0, Math.min(reservedMs, Date.now() - started)), first_byte_ms: firstByteAt == null ? null : firstByteAt - started,
            first_content_ms: firstContentAt == null ? null : firstContentAt - started, http_status: httpStatus || null,
            upstream_request_id: upstreamRequestId || null, response_id: responseId || null,
            finish_reason: finish || null, done, usage: tokenUsage || null, response_characters: responseText.length });
          usage.push(event);
          await ledger?.recordOutcome?.(label, event);
          Object.assign(attempts[label].find(row => row.request_id === requestId), event);
          if (event.failed && diagnosticsDir && responseText) {
            event.response_file = requestId + '.response.json';
            await fs.writeFile(path.join(diagnosticsDir, event.response_file), redact(JSON.stringify({ request_id: requestId, label, error: event.error, response: responseText.slice(0, 2000000) })));
          }
          await record({ event: 'request_finished', ...event });
        }
      }
      const after = modelBudgetState(attempts, label);
      if (after.issueExhausted) throw new LlmError('Issue model request budget exhausted');
      const retryRemaining = timeLeft(label, after);
      if (after.extraMs >= STAGE_SHARED_HEADROOM_MS
        || (retryRemaining >= RETRY_WINDOW_MS && retryRemaining - retryDelayMs < RETRY_WINDOW_MS)) retryDelayMs = 0;
      retryDelayMs = Math.max(retryDelayMs, minimumDelay);
      if (retryRemaining <= retryDelayMs) { await record({ event: 'budget_exhausted', label, model: activeModel, effort }); throw new LlmError('LLM run time budget exhausted before retry'); }
      if (retryDelayMs > 0) {
        await ledger?.recordDelay?.(label, requestId, retryDelayMs);
        attempts[label].find(row => row.request_id === requestId).retry_delay_ms = retryDelayMs;
        await sleep(retryDelayMs);
      }
    }
  }
  return { call, usage };
}
