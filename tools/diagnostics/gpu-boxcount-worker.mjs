// Worker thread for gpu-boxcount.ts: owns the D3D11 helper process so the main thread can wait synchronously
// (Atomics.wait) while this thread's event loop talks to the helper over its stdin/stdout pipes.
// Plain JavaScript on purpose: it runs without a TypeScript loader. It never touches the simulation.
//
// Shared control block (Int32Array): [0] state, [1] helper pid (0 once it has exited), [2] reply byte length.
//   state 0 = waiting, 1 = reply in the data block, 2 = failure, 3 = closed (helper exited; owner may remove its own directory).
import { parentPort, workerData } from 'node:worker_threads';
import { spawn } from 'node:child_process';

const { executable, args, directory, ctrl: ctrlBuffer, data: dataBuffer, lifetimeMs, requestTimeoutMs, readyTimeoutMs } = workerData;
const ctrl = new Int32Array(ctrlBuffer);
const data = new Uint8Array(dataBuffer);
const maxReplyChars = data.length;
let closing = false;

function finish(state, text = '') {
  // While closing, only "closed" may be published: a late reply must not look like the answer to the close.
  if (closing && state !== 3) return;
  if (state === 1) {
    const bytes = Buffer.from(text, 'ascii');
    if (bytes.length > data.length) state = 2;
    else { data.set(bytes); Atomics.store(ctrl, 2, bytes.length); }
  }
  Atomics.store(ctrl, 0, state);
  Atomics.notify(ctrl, 0);
}

const child = spawn(executable, [...args, String(lifetimeMs)], { cwd: directory, stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
// Published at once, so that a helper that never becomes ready can still be killed.
Atomics.store(ctrl, 1, child.pid ?? 0);
let current = null;
let dead = false;
let exited = false;
let chunks = [];
let length = 0;

function kill() {
  dead = true;
  try { child.kill(); } catch { /* already gone */ }
}

function failCurrent(message) {
  const waiting = current;
  current = null;
  waiting?.reject(new Error(message));
}

child.on('error', error => { dead = true; failCurrent(error.message); });
child.on('exit', () => { Atomics.store(ctrl, 1, 0); });
child.on('close', () => {
  dead = true;
  exited = true;
  Atomics.store(ctrl, 1, 0);
  failCurrent('helper exited');
  if (closing) finish(3);
});
child.stdin.on('error', error => { kill(); failCurrent(error.message); });
child.stdout.setEncoding('ascii');
child.stdout.on('data', chunk => {
  chunks.push(chunk);
  length += chunk.length;
  if (length > maxReplyChars) { kill(); failCurrent('reply too large'); return; }
  if (!chunk.includes('\n')) return;
  const line = chunks.join('').trim();
  chunks = [];
  length = 0;
  const waiting = current;
  current = null;
  waiting?.resolve(line);
});

function ask(line, timeoutMs) {
  return new Promise((resolve, reject) => {
    if (dead) { reject(new Error('helper not running')); return; }
    const timer = setTimeout(() => { kill(); failCurrent('helper timed out'); }, timeoutMs);
    current = {
      resolve: value => { clearTimeout(timer); resolve(value); },
      reject: error => { clearTimeout(timer); reject(error); },
    };
    child.stdin.write(`${line}\n`);
  });
}

// Ready only for a hardware, discrete adapter whose process-local budget answers for this very helper process.
(async () => {
  try {
    const adapter = JSON.parse(await ask('describe', readyTimeoutMs));
    if (!adapter || adapter.api !== 'd3d11' || adapter.kind !== 'discrete' || adapter.completion !== true) throw new Error('adapter');
    const budget = JSON.parse(await ask('budget', readyTimeoutMs));
    if (!budget || budget.processId !== child.pid || budget.segment !== 'local' || budget.adapterId !== adapter.adapterId) throw new Error('budget');
    finish(1, JSON.stringify({ kind: adapter.kind }));
  } catch {
    kill();
    finish(2);
  }
})();

parentPort.on('message', async message => {
  if (message.type === 'close') {
    closing = true;
    // `exited`, not exitCode: a killed process has a signal and no exit code.
    if (exited) finish(3);
    else kill();
    return;
  }
  if (message.type !== 'request') return;
  try { finish(1, await ask(message.line, requestTimeoutMs)); }
  catch { finish(2); }
});
