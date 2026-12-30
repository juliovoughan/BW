import { spawn } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { buildD3d11Helper, findCompiler } from '../tools/diagnostics/gpu-d3d11';

// REAL compiled helper, no GPU: every request here is answered before a device is needed.
function run(exe: string, cwd: string, input: string): Promise<{ replies: string[]; code: number | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, ['30000'], { cwd, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stdin.on('error', () => { /* the helper stops reading an oversized line */ });
    child.on('error', reject);
    child.on('close', code => resolve({ replies: output.trim().split('\n'), code }));
    child.stdin.end(input);
  });
}

describe.skipIf(!findCompiler())('17.5 review: D3D11 helper input bounds', () => {
  it('refuses oversized payloads and ends on an oversized line', async () => {
    const built = buildD3d11Helper()!;
    try {
      const refused = await run(built.executable, built.directory,
        `boxcount ${'A'.repeat(200_000)}\ntransfer ${'A'.repeat(6_000_000)}\ncclear\n`);
      expect(refused).toEqual({ replies: ['{"error":true}', '{"error":true}', '{"cleared":true}'], code: 0 });
      const closed = await run(built.executable, built.directory, `${'x'.repeat(11_300_000)}\ncclear\n`);
      expect(closed).toEqual({ replies: ['{"error":true}'], code: 2 });
    } finally { built.remove(); }
  });

  it('ends itself at the idle or the absolute limit, and at once when its input closes', async () => {
    const built = buildD3d11Helper()!;
    const ends = (absoluteMs: number, idleMs: number, busyEveryMs = 0, input?: string) => new Promise<number | null>((resolve, reject) => {
      const child = spawn(built.executable, [String(absoluteMs), String(idleMs)], { cwd: built.directory, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
      const beat = busyEveryMs ? setInterval(() => child.stdin.write('cclear\n'), busyEveryMs) : undefined;
      child.stdout.resume(); child.stdin.on('error', () => { /* it has just ended */ }); child.on('error', reject);
      child.on('close', code => { clearInterval(beat); resolve(code); });
      if (input !== undefined) child.stdin.end(input);
    });
    try {
      expect(await ends(60_000, 1000)).toBe(40);
      expect(await ends(3000, 2000, 300)).toBe(41); // never idle for long, so only the total time ends it
      expect(await ends(60_000, 60_000, 0, 'cclear\n')).toBe(0); // what the OS does when the parent dies
    } finally { built.remove(); }
  });
});
