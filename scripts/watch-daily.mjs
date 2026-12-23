import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { buildWindow, shouldRun, publicationDeadline } from './lib/calendar.mjs';
import { checkPublication } from './check-publication.mjs';
import { trustedArtifactRun, startedModelStages } from './lib/artifact-recovery.mjs';
import { exhaustedEditorialContent } from './lib/llm-client.mjs';

const REPO = 'Freza00/us-housing-daily';
const exec = promisify(execFile);
const ghCli = async args => (await exec('gh', args, {encoding: 'buffer', timeout: 20_000, maxBuffer: 6_000_000})).stdout;
const EDITOR_EXHAUSTED = 'editor_content_exhausted';
export const EDITOR_EXHAUSTED_MESSAGE = 'Daily editor content attempts exhausted. Automatic generation stopped. Verify the edition before manual recovery.';
const DIAGNOSTICS_MAX_BYTES = 2_000_000;
const validNumber = value => /^[1-9]\d*$/.test(String(value));

async function readAttemptLog(bytes) {
  if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > DIAGNOSTICS_MAX_BYTES) return null;
  const dir = await mkdtemp(join(tmpdir(), 'daily-delivery-'));
  try {
    const zip = join(dir, 'diagnostics.zip');
    await writeFile(zip, bytes);
    return (await exec('unzip', ['-p', zip, 'attempts.jsonl'],
      { encoding: 'utf8', timeout: 5_000, maxBuffer: 128_000 })).stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const trustedDaily = run => trustedArtifactRun(run, { repo: REPO, kind: 'daily' })
  && validNumber(run.id) && validNumber(run.run_attempt) && /^[a-f0-9]{40}$/.test(run.head_sha);

async function exhaustedEditorRun(runs, upper, gh) {
  const ordered = runs.filter(trustedDaily).sort((a, b) =>
    Date.parse(a.created_at) - Date.parse(b.created_at) || Number(a.id) - Number(b.id));
  const base = 'repos/' + REPO + '/actions';
  const jobCache = new Map();
  const readJobs = async run => {
    if (!jobCache.has(run.id)) {
      const result = JSON.parse(await gh(['api', base + '/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100']));
      if (!Array.isArray(result.jobs) || result.jobs.length !== result.total_count) throw new Error('Incomplete daily job state');
      jobCache.set(run.id, result.jobs);
    }
    return jobCache.get(run.id);
  };

  async function exhausted(run) {
    const jobs = await readJobs(run);
    if (startedModelStages(jobs).join() !== 'editor'
        || !jobs.some(job => job.steps?.some(step => step.name === 'Select frozen issue' && step.conclusion === 'failure'
          && Date.parse(step.started_at) >= upper))) return false;
    const name = 'news-llm-daily-' + run.id + '-' + run.run_attempt;
    const { artifacts, total_count: count } = JSON.parse(await gh(['api', base + '/runs/' + run.id + '/artifacts?name=' + name]));
    const [artifact] = artifacts;
    if (count !== 1 || artifacts.length !== 1 || artifact.name !== name || artifact.expired
        || String(artifact.workflow_run?.id) !== String(run.id) || artifact.workflow_run?.head_sha !== run.head_sha
        || !validNumber(artifact.id) || !Number.isSafeInteger(artifact.size_in_bytes)
        || artifact.size_in_bytes <= 0 || artifact.size_in_bytes > DIAGNOSTICS_MAX_BYTES) return false;
    const contents = await readAttemptLog(await gh(['api', base + '/artifacts/' + artifact.id + '/zip']));
    const events = contents?.trim().split('\n').map(line => JSON.parse(line)) || [];
    const started = events.filter(row => row.label === 'editor' && row.event === 'request_started');
    const finished = events.filter(row => row.label === 'editor' && row.event === 'request_finished');
    return started.length === finished.length && new Set(started.map(row => row.request_id)).size === started.length
      && new Set(finished.map(row => row.request_id)).size === finished.length && started.every(row => typeof row.request_id === 'string' && row.request_id && finished.some(done => done.request_id === row.request_id))
      && exhaustedEditorialContent(finished);
  }

  try {
    for (const run of ordered.filter(row => row.conclusion === 'failure').slice(-2).reverse()) {
      if (!await exhausted(run)) continue;
      const after = ordered.slice(ordered.indexOf(run) + 1).filter(row => row.conclusion !== 'skipped');
      // Automatic runs share the existing cap. A guard-only success consumes a
      // run slot without superseding the editor evidence; manual recovery can.
      const successors = [after.find(row => row.event !== 'workflow_dispatch'), after.findLast(row => row.event === 'workflow_dispatch')];
      for (const successor of successors.filter(Boolean)) {
        const jobs = await readJobs(successor);
        const stages = startedModelStages(jobs);
        if (stages.some(stage => stage !== 'editor')
            || jobs.some(job => job.steps?.some(step => step.name === 'Publish candidate and verify production' && step.conclusion === 'success'))
            || (successor.event === 'workflow_dispatch' && stages.includes('editor'))) return false;
      }
      return true;
    }
  } catch {
    // Unavailable evidence leaves the ordinary gate and restoration budgets in charge.
  }
  return false;
}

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

export async function automaticDailyGate({upper, runId, gh = ghCli, onBlocked = () => {}}) {
  if (!validNumber(runId)) throw new Error('Invalid run identity');
  const runs = await dailyRuns(upper, gh);
  if (!runs.some(r => String(r.id) === String(runId))) throw new Error('Current run not visible in daily execution state');
  const previous = runs.filter(r => String(r.id) !== String(runId) && r.status === 'completed');
  if (await exhaustedEditorRun(previous, upper, gh)) {
    onBlocked(EDITOR_EXHAUSTED);
    return false;
  }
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
  if (await exhaustedEditorRun(runs, upper, gh)) {
    return {...result, state: EDITOR_EXHAUSTED, action: 'manual_check', reason: EDITOR_EXHAUSTED};
  }
  if (closed(runs)) return {...result, action: 'manual_check'};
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
    if (process.env.GITHUB_STEP_SUMMARY) {
      try { await appendFile(process.env.GITHUB_STEP_SUMMARY, '## 日报交付检查\n\n' + note + '\n'); }
      catch { /* The console result still reports the delivery check. */ }
    }
    if (result.reason === EDITOR_EXHAUSTED) console.error('::error::' + EDITOR_EXHAUSTED_MESSAGE);
    if (result.missed || ['manual_check','verify_production','check_execution_state'].includes(result.action)) process.exitCode = 1;
  } catch {
    console.error('::error::无法确认工作流状态，未重复派发。请检查 Actions 与生产期号。');
    process.exitCode = 1;
  }
}
