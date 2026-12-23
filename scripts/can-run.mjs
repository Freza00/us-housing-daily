import fs from 'node:fs';
import path from 'node:path';
import { shouldRun, buildWindow, publicationDeadline, canAttemptRecoverySchedule, recoverableRevision } from './lib/calendar.mjs';
import { validArchive, assertExpectedIssue, periodKey } from './lib/issue-contract.mjs';
import { loadWindowSnapshots } from './lib/issue-store.mjs';
const kind = process.argv[2], now = new Date(), force = process.env.FORCE_RUN === '1';
const scheduled = shouldRun(kind, now, { force });
let go = scheduled, verify = scheduled, recoveryRevision = null, gateReason;
const canEvaluate = scheduled || (!force && canAttemptRecoverySchedule(kind, now));
if (canEvaluate) {
  const window = buildWindow(kind, now), label = periodKey(kind, window);
  assertExpectedIssue(kind, window, process.env);
  const dataDir = process.env.NEWS_DATA_DIR || 'data', stateDir = process.env.NEWS_STATE_DIR || 'state';
  const dir = kind === 'daily' ? dataDir : path.join(dataDir, kind);
  let saved = null;
  try { saved = JSON.parse(fs.readFileSync(path.join(dir, `${label}.json`), 'utf8')); } catch {}
  const validSaved = validArchive(saved, { kind, upper: window.upper, period: label });
  const recoverable = !force && validSaved ? recoverableRevision({ kind, saved, snapshots: await loadWindowSnapshots(stateDir, window), window, now }) : null;
  if (scheduled) {
    if (!force && validSaved) {
      if (process.env.ISSUE_REVISION) go = Number(process.env.ISSUE_REVISION) > (saved?.edition?.revision || 0);
      else if (recoverable) { go = true; recoveryRevision = recoverable; }
      else go = false;
    }
  } else if (recoverable && (!process.env.ISSUE_REVISION || Number(process.env.ISSUE_REVISION) === recoverable)) {
    go = true; verify = true; recoveryRevision = recoverable;
  }
  if (go && kind === 'daily' && process.env.DAILY_AUTOMATIC === '1') {
    const { automaticDailyGate, EDITOR_EXHAUSTED_MESSAGE } = await import('./watch-daily.mjs');
    if (!await automaticDailyGate({ upper: window.upper, runId: process.env.GITHUB_RUN_ID, onBlocked: reason => { gateReason = reason; } })) {
      go = false;
      verify = validSaved;
      gateReason ||= 'automatic_recovery_limit';
      const message = gateReason === 'editor_content_exhausted' ? EDITOR_EXHAUSTED_MESSAGE
        : 'Daily automatic recovery limit reached. Check the edition before manual recovery.';
      if (!validSaved) {
        console.error('::error::' + message);
        process.exitCode = 1;
        if (process.env.GITHUB_STEP_SUMMARY) {
          try { fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '## 日报自动恢复\n\n' + message + '\n'); }
          catch { /* The annotation and gate decision still report the block. */ }
        }
      } else console.warn('::warning::' + message);
    }
  }
}
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `verify=${verify}\n`);
if (process.env.GITHUB_ENV && verify) fs.appendFileSync(process.env.GITHUB_ENV, `PUBLICATION_DEADLINE_MS=${publicationDeadline(kind, now)}\n`);
if (process.env.GITHUB_ENV && recoveryRevision && !process.env.ISSUE_REVISION) fs.appendFileSync(process.env.GITHUB_ENV, `ISSUE_AUTO_REVISION=${recoveryRevision}\n`);
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `go=${go}\n`);
console.log(JSON.stringify({ kind, go, ...(gateReason ? { reason: gateReason } : {}), ...(recoveryRevision ? { revision: recoveryRevision } : {}), timezone: 'Asia/Shanghai' }));
