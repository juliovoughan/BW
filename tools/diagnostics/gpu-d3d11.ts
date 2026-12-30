/**
 * Technical prerequisite for 17.5: builds and drives the D3D11 helper (gpu-d3d11.cs).
 * The helper is one process: it queries its own budget and does its own copies.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterReport, BudgetEvidence, GpuBackend, TransferTimings } from './gpu-baseline';

const compileTimeoutMs = 30_000;
/** Hard external limit on the helper process, whatever it is doing. */
export const helperLifetimeMs = 45_000;
/** Larger than the base64 of the biggest profile plus its JSON envelope. */
const maxReplyChars = 8 * 1024 * 1024;

export interface HelperChannel {
  /** One request line in, one reply line out. Requests are never concurrent. */
  request(line: string): Promise<string>;
  close(): void;
}

export function helperBackend(channel: HelperChannel, evidence: GpuBackend['evidence']): GpuBackend {
  const ask = async <T>(line: string): Promise<T> => {
    const reply = JSON.parse(await channel.request(line)) as T & { error?: unknown };
    if (reply && reply.error) throw new Error('GPU helper reported an error.');
    return reply;
  };
  return {
    evidence,
    describeAdapter: () => ask<AdapterReport | null>('describe'),
    queryBudget: () => ask<BudgetEvidence | null>('budget'),
    async transfer(input) {
      const reply = await ask<{ completed: boolean; output?: string; timings?: TransferTimings }>(
        `transfer ${Buffer.from(input).toString('base64')}`);
      const completed = reply.completed === true;
      return { completed, output: new Uint8Array(Buffer.from(reply.output ?? '', 'base64')),
        timings: reply.timings ?? { uploadMs: 0, syncMs: 0, readbackMs: 0, endToEndMs: 0 } };
    },
    dispose: () => channel.close(),
  };
}

export function findCompiler(): string | null {
  const windows = process.env.WINDIR ?? process.env.SystemRoot;
  if (process.platform !== 'win32' || process.arch !== 'x64' || !windows) return null;
  const path = join(windows, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  return existsSync(path) ? path : null;
}

/**
 * Compiles the helper into a fresh temporary directory; the caller must call `remove` once the helper has exited.
 * Returns null where there is no in-box compiler; throws if the build fails.
 */
export function buildD3d11Helper(): { executable: string; directory: string; remove(): void } | null {
  const compiler = findCompiler();
  if (!compiler) return null;
  const directory = mkdtempSync(join(tmpdir(), 'blackwater-gpu-'));
  const remove = () => {
    try { rmSync(directory, { recursive: true, force: true, maxRetries: 3 }); }
    catch { console.error(`Could not remove ${directory}`); }
  };
  const executable = join(directory, 'gpu-d3d11.exe');
  try {
    execFileSync(compiler, ['/nologo', '/noconfig', '/r:System.dll', '/platform:x64', '/target:exe',
      '/optimize+', `/out:${executable}`,
      fileURLToPath(new URL('./gpu-d3d11.cs', import.meta.url))],
    { cwd: directory, timeout: compileTimeoutMs, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch (error) {
    remove();
    const output = (error as { stdout?: Buffer }).stdout?.toString() ?? '';
    throw new Error(`GPU helper build failed. ${output || (error as Error).message}`);
  }
  return { executable, directory, remove };
}

/**
 * Compiles into a fresh temporary directory, removed when the helper exits.
 * Returns null where there is no in-box compiler; throws if the build fails.
 */
export function startD3d11Helper(): { backend: GpuBackend; processId: number } | null {
  const built = buildD3d11Helper();
  if (!built) return null;
  const { executable, directory, remove } = built;

  const child = spawn(executable, [], { cwd: directory, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  let pending: { resolve(line: string): void; reject(error: Error): void } | null = null;
  let dead: Error | null = null;
  let chunks: string[] = [];
  let length = 0;
  const fail = (message: string) => {
    dead ??= new Error(message);
    pending?.reject(dead);
    pending = null;
    child.kill();
  };
  const deadline = setTimeout(() => fail('GPU helper exceeded its lifetime.'), helperLifetimeMs);
  child.on('error', error => { clearTimeout(deadline); fail(error.message); remove(); });
  child.on('close', code => { clearTimeout(deadline); fail(`GPU helper exited (${code}).`); remove(); });
  child.stdin.on('error', error => fail(error.message));
  child.stdout.setEncoding('ascii');
  child.stdout.on('data', (chunk: string) => {
    chunks.push(chunk);
    length += chunk.length;
    if (length > maxReplyChars) return fail('GPU helper reply too large.');
    if (!chunk.includes('\n')) return;
    const line = chunks.join('').trim();
    chunks = [];
    length = 0;
    pending?.resolve(line);
    pending = null;
  });

  const channel: HelperChannel = {
    request: line => new Promise((resolve, reject) => {
      if (dead) return reject(dead);
      pending = { resolve, reject };
      child.stdin.write(`${line}\n`);
    }),
    close: () => { dead ??= new Error('GPU helper closed.'); child.kill(); },
  };
  return { backend: helperBackend(channel, 'measured'), processId: child.pid ?? -1 };
}
