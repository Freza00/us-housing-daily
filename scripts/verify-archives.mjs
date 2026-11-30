import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateIssue } from './lib/issue-contract.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export function parseVerifyArchivesArgs(args = []) {
  const options = { baselinePath: null, writePath: null, root: ROOT, allowNewPassing: false };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--allow-new-passing') {
      options.allowNewPassing = true;
      continue;
    }
    if (arg === '--baseline' || arg === '--write' || arg === '--root') {
      const next = args[i + 1];
      if (!next || next.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      if (arg === '--baseline') options.baselinePath = next;
      else if (arg === '--write') options.writePath = next;
      else options.root = path.resolve(next);
      i++;
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

export async function verifyArchives({ root = ROOT, baseline = null, allowNewPassing = false } = {}) {
  const dirs = [
    ['daily', path.join(root, 'data'), /^\d{4}-\d{2}-\d{2}\.json$/],
    ['weekly', path.join(root, 'data/weekly'), /^\d{4}-\d{2}-\d{2}\.json$/],
    ['monthly', path.join(root, 'data/monthly'), /^\d{4}-\d{2}\.json$/]
  ];
  const results = {};
  let total = 0, passed = 0, v2Passed = 0, v2Failed = 0, jsonErrors = 0;
  for (const [kind, dir, pattern] of dirs) {
    const names = (await fs.readdir(dir).catch(e => e.code === 'ENOENT' ? [] : Promise.reject(e)))
      .filter(name => pattern.test(name))
      .sort();
    for (const name of names) {
      total++;
      const rel = path.relative(root, path.join(dir, name)).split(path.sep).join('/');
      const period = name.slice(0, -5);
      let issue;
      try {
        issue = JSON.parse(await fs.readFile(path.join(dir, name), 'utf8'));
      } catch (error) {
        results[rel] = `Invalid JSON: ${error.message}`;
        jsonErrors++;
        continue;
      }
      try {
        validateIssue(issue, { kind, period });
        results[rel] = 'OK';
        passed++;
        if (issue.editorial_schema === 2) v2Passed++;
      } catch (error) {
        results[rel] = error.message;
        if (issue?.editorial_schema === 2) v2Failed++;
      }
    }
  }
  const diffs = [];
  if (baseline) {
    const keys = new Set([...Object.keys(baseline), ...Object.keys(results)]);
    for (const key of [...keys].sort()) {
      const before = Object.hasOwn(baseline, key) ? baseline[key] : null;
      const after = Object.hasOwn(results, key) ? results[key] : null;
      if (allowNewPassing && before === null && after === 'OK') continue;
      if (before !== after) diffs.push({ file: key, before, after });
    }
  }
  return { total, passed, failed: total - passed, json_errors: jsonErrors, v2_passed: v2Passed, v2_failed: v2Failed, diffs, results };
}

export async function runVerifyArchivesCli(args = process.argv.slice(2)) {
  const { baselinePath, writePath, root, allowNewPassing } = parseVerifyArchivesArgs(args);
  const baseline = baselinePath ? JSON.parse(await fs.readFile(baselinePath, 'utf8')) : null;
  const summary = await verifyArchives({ root, baseline, allowNewPassing });
  if (writePath) {
    await fs.mkdir(path.dirname(writePath), { recursive: true });
    await fs.writeFile(writePath, JSON.stringify(summary.results, null, 2));
  }
  const { results, ...report } = summary;
  console.log(JSON.stringify(report, null, 2));
  if (summary.total === 0) throw new Error('No archive files scanned under ' + root);
  if (summary.json_errors > 0 || summary.v2_failed > 0 || summary.diffs.length > 0) return 1;
  return 0;
}

function isMainEntry(argvPath, moduleUrl) {
  if (!argvPath) return false;
  try {
    return fsSync.realpathSync(argvPath) === fsSync.realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return path.resolve(argvPath) === fileURLToPath(moduleUrl);
  }
}

if (isMainEntry(process.argv[1], import.meta.url)) {
  runVerifyArchivesCli().then(code => { process.exitCode = code; }).catch(error => {
    console.error('verify-archives failed:', error.message);
    process.exitCode = 1;
  });
}
