import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { appendFile } from 'node:fs/promises';
import { buildWindow, shouldRun, publicationDeadline } from './lib/calendar.mjs';
import { checkPublication } from './check-publication.mjs';

const REPO = 'Freza00/us-housing-daily';
const exec = promisify(execFile);
const ghCli = async args => (await exec('gh', args, {timeout: 30_000, maxBuffer: 6_000_000})).stdout;

async function dailyRuns(upper, gh) {
  const since = encodeURIComponent('>=' + new Date(upper).toISOString());
  const listing = JSON.parse(await gh(['api', 'repos/' + REPO + '/actions/workflows/daily.yml/runs?branch=main&per_page=100&created=' + since]));
  if (!Array.isArray(listing.workflow_runs) || listing.total_count !== listing.workflow_runs.length) throw new Error('Incomplete daily execution state');
  if (listing.workflow_runs.some(r => !r || !Number.isFinite(Date.parse(r.created_at)) || !r.event || !r.status || !r.head_branch)) {
    throw new Error('Invalid daily execution state');
  }
  return listing.workflow_runs.filter(r => Date.parse(r.created_at) >= upper && r.head_branch === 'main');
}

// Serialize every automatic entry point in the same news-build concurrency group.
// A manual dispatch or two completed attempts close automatic generation for this date.
function closed(runs) {
  return runs.some(r => r.event === 'workflow_dispatch')
    || runs.filter(r => r.status === 'completed' && r.conclusion !== 'skipped').length >= 2;
}

export async function automaticDailyGate({upper, runId, gh = ghCli}) {
  if (!/^[1-9]\d*$/.test(String(runId))) throw new Error('Invalid run identity');
  const runs = await dailyRuns(upper, gh);
  if (!runs.some(r => String(r.id) === String(runId))) throw new Error('Current run not visible in daily execution state');
  const previous = runs.filter(r => String(r.id) !== String(runId) && r.status === 'completed');
  return !closed(previous);
}

// No dispatch without --resume. All four production paths must match the same edition.
export async function watchDaily({now = new Date(), gh = ghCli, fetchImpl = fetch, resume = false} = {}) {
  if (!shouldRun('daily', now)) return {state: 'outside_window'};
  const {date, upper} = buildWindow('daily', now);
  const deadline = publicationDeadline('daily', now);
  const current = now.getTime();
  if (current > deadline + 210 * 60_000) return {state: 'outside_window'};
  const runs = await dailyRuns(upper, gh);
  const check = await checkPublication({now, runs, fetchImpl});
  const result = {period: date, state: check.state, action: check.action, deadline_compliance: check.deadline_compliance,
    missed: check.missed_deadline || check.deadline_compliance === 'late', dispatched: false};
  if (check.state === 'online_verified' || check.action === 'observe') return result;
  if (!['stale','current'].includes(check.latest_state)) return {...result, action:'verify_production'};
  if (runs.some(r => r.status !== 'completed')) return {...result, action: 'check_execution_state'};
  // Never turn a late check into a generation loop or interfere with a manual recovery.
  if (closed(runs)) {
    return {...result, action: 'manual_check'};
  }
  if (current < upper + 50 * 60_000 && !runs.some(r => r.conclusion === 'failure')) return {...result, action:'observe'};
  if (current > deadline - 35 * 60_000 && current < deadline + 60 * 60_000) return {...result, action:'verify_only'};
  if (!resume) return result;
  // Downstream can-run and restoration recheck the calendar, immutable edition, budget and valid archive.
  await gh(['workflow','run','daily.yml','--repo',REPO,'--ref','main','-f','period=' + date,'-f','cutoff=' + upper,'-f','force=false','-f','use_backup=false','-f','monitor_resume=true']);
  return {...result, dispatched:true};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = await watchDaily({resume:process.argv.includes('--resume')});
    const note = JSON.stringify(result);
    console.log(note);
    if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, '## 日报交付检查\n\n' + note + '\n');
    if (result.missed || ['manual_check','verify_production','check_execution_state'].includes(result.action)) process.exitCode = 1;
  } catch {
    console.error('无法确认工作流状态，未重复派发。请检查 Actions 与生产期号。');
    process.exitCode = 1;
  }
}
