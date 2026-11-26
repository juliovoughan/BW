import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, open, readFile, rename } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { mutableReportOutput } from '../report/mutable-output';
import { ENDURANCE_STATUSES, type EnduranceManifest, type EnduranceResult, type EnduranceStatus } from './phase07-endurance';

/** A separate small controller survives a fatal worker diagnostic. It does not
 * load a world or infer OOM from a signal. Its immutable report is independent
 * of progress.json, so it cannot race with an explicitly resumed worker.
 */
const args = argumentsMap(), directory = args.get('directory');
if (!directory) throw new Error('Usage: phase07-endurance-supervisor.ts --directory path [endurance options] [--hard-timeout-ms 600000 --kill-grace-ms 30000]');
const hardTimeout = args.has('hard-timeout-ms') ? integerArgument(args, 'hard-timeout-ms', 0) : undefined;
const workerScript = args.get('worker-script') ?? 'phase07';
const workerPaths = { phase07: './phase07-endurance.ts', phase08: '../audit/phase08-run.ts', phase09: './phase09-run.ts', phase10: './phase10-run.ts', phase11: './phase11-run.ts', phase12: './phase12-run.ts' } as const;
if (!Object.hasOwn(workerPaths, workerScript)) throw new Error('Unsupported endurance worker script');
const killGrace = integerArgument(args, 'kill-grace-ms', 30000), controllerId = randomUUID();
const reportPath = await mutableReportOutput(join(directory, 'controllers', `${controllerId}.json`));
await mkdir(dirname(reportPath), { recursive: true });
const startedAt = new Date().toISOString(), start = performance.now(), childArguments: string[] = [];
for (const [name, value] of args) if (name !== 'hard-timeout-ms' && name !== 'kill-grace-ms' && name !== 'worker-script') childArguments.push(`--${name}`, value);
const command = [process.execPath, '--import', fileURLToPath(new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url)),
  fileURLToPath(new URL(workerPaths[workerScript as keyof typeof workerPaths], import.meta.url)), ...childArguments];
const stdoutPath = reportPath.replace(/\.json$/, '.stdout.log'), stderrPath = reportPath.replace(/\.json$/, '.stderr.log');
const stdout = createWriteStream(stdoutPath, { flags: 'wx' }), stderr = createWriteStream(stderrPath, { flags: 'wx' });
const child = spawn(command[0]!, command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
child.stdout.pipe(stdout); child.stderr.pipe(stderr);
let fatalOomDiagnostic: string | undefined, pendingDiagnostic = '', deadlineFiredAt: string | undefined, forwarded: { signal: string; at: string } | undefined;
let pendingOutput = '', attemptResult: Pick<EnduranceResult, 'status' | 'attemptId' | 'directory' | 'failure' | 'stopReason'> | undefined;
child.stdout.on('data', (data: Buffer) => {
  process.stdout.write(data); pendingOutput += data.toString('utf8');
  let end: number;
  while ((end = pendingOutput.indexOf('\n')) >= 0) {
    const line = pendingOutput.slice(0, end); pendingOutput = pendingOutput.slice(end + 1);
    try {
      const value = JSON.parse(line) as Partial<EnduranceResult>;
      if (ENDURANCE_STATUSES.includes(value.status as EnduranceStatus) && typeof value.attemptId === 'string'
        && /^[a-f0-9-]{36}$/.test(value.attemptId) && value.directory === resolve(directory)) {
        attemptResult = { status: value.status!, attemptId: value.attemptId, directory: value.directory, failure: value.failure, stopReason: value.stopReason! };
      }
    } catch { /* Human-readable output is kept in the log, not treated as evidence. */ }
  }
  // Final worker JSON includes the small manifest, not world data. Larger unknown
  // lines are still streamed to disk but cannot occupy an unbounded controller buffer.
  if (pendingOutput.length > 1024 * 1024) pendingOutput = '';
});
child.stderr.on('data', (data: Buffer) => {
  process.stderr.write(data); pendingDiagnostic = (pendingDiagnostic + data.toString('utf8')).slice(-32768);
  const match = pendingDiagnostic.match(/FATAL ERROR:[^\n]*(?:heap|Allocation failed|out of memory)[^\n]*|Allocation failed - JavaScript heap out of memory|ERR_WORKER_OUT_OF_MEMORY/i);
  if (match) fatalOomDiagnostic = match[0];
});
let escalate: ReturnType<typeof setTimeout> | undefined;
const terminate = () => { child.kill('SIGTERM'); escalate = setTimeout(() => child.kill('SIGKILL'), killGrace); };
const deadline = hardTimeout === undefined ? undefined : setTimeout(() => { deadlineFiredAt = new Date().toISOString(); terminate(); }, hardTimeout);
const relay = (signal: NodeJS.Signals) => { forwarded = { signal, at: new Date().toISOString() }; child.kill(signal); };
const sigint = () => relay('SIGINT'), sigterm = () => relay('SIGTERM');
process.on('SIGINT', sigint); process.on('SIGTERM', sigterm);
const result = await new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null; spawnError?: string }>(done => {
  child.once('error', error => done({ exitCode: null, signal: null, spawnError: String(error) }));
  child.once('close', (exitCode, signal) => done({ exitCode, signal }));
});
if (deadline) clearTimeout(deadline); if (escalate) clearTimeout(escalate);
process.off('SIGINT', sigint); process.off('SIGTERM', sigterm);
await Promise.all([finished(stdout), finished(stderr)]);
let manifest: EnduranceManifest | undefined;
try { manifest = JSON.parse(await readFile(join(resolve(directory), 'progress.json'), 'utf8')) as EnduranceManifest; }
catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.error(`Cannot read progress after worker exit: ${String(error)}`); }
let status: EnduranceStatus, basis: string;
if (fatalOomDiagnostic) { status = 'FAILED_OOM'; basis = 'Fatal runtime allocation diagnostic captured in stderr'; }
else if (deadlineFiredAt) { status = 'TIMED_OUT'; basis = 'This controller reached its configured hard deadline and sent termination'; }
else if (forwarded) { status = 'EXTERNALLY_INTERRUPTED'; basis = `This controller received and forwarded ${forwarded.signal}`; }
else if (result.signal) { status = 'INCOMPLETE'; basis = `Worker exited on ${result.signal}; source and cause of that signal are unproven`; }
else if (result.spawnError) { status = 'FAILED_RUNTIME'; basis = 'Worker could not be started'; }
else if (result.exitCode !== 0) {
  status = attemptResult?.status === 'FAILED_INTEGRITY' ? 'FAILED_INTEGRITY' : 'FAILED_RUNTIME';
  basis = attemptResult ? 'Worker returned its attempt result; confirmed recovery manifest remains separate' : 'Worker returned a nonzero exit code; no allocation diagnostic proves OOM';
} else { status = attemptResult?.status ?? manifest?.status ?? 'NOT_RUN'; basis = 'Worker exited normally; status follows its recorded attempt result or confirmed manifest'; }
const report = { controllerId, status, basis, startedAt, endedAt: new Date().toISOString(), elapsedMs: performance.now() - start,
  command, cwd: process.cwd(), hardTimeoutMs: hardTimeout, killGraceMs: killGrace, deadlineFiredAt, forwarded, fatalOomDiagnostic, ...result,
  stdoutPath, stderrPath, attemptResult, confirmedBoundary: manifest?.boundary, configuredWorkload: manifest?.config,
  note: 'This controller does not rewrite a progress manifest. Explicit resume verifies the last manifest-confirmed checkpoint. SIGKILL alone never establishes OOM. A failed controller itself may leave only worker partial evidence.' };
const temporary = `${reportPath}.tmp`, handle = await open(temporary, 'wx');
try { await handle.writeFile(`${JSON.stringify(report, null, 2)}\n`); await handle.sync(); }
finally { await handle.close(); }
await rename(temporary, reportPath);
console.log(JSON.stringify({ status, basis, reportPath, confirmedTime: manifest?.boundary.time }));
if (status.startsWith('FAILED_')) process.exitCode = 1;
