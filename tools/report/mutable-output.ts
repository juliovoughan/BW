import { readFile, realpath } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/** Official phase evidence becomes immutable when its manifest is registered.
 * Repeated experiments belong in artifacts/runs; an explicit destination may
 * still target a phase while it is being assembled, before registration.
 */
export async function mutableReportOutput(destination: string): Promise<string> {
  const output = resolve(destination), seen = new Set<string>();
  async function inspectAncestors(directory: string): Promise<void> {
    for (let current = directory;; current = dirname(current)) {
      if (!seen.has(current)) {
        seen.add(current);
        let text: string | undefined;
        try { text = await readFile(join(current, 'manifest.json'), 'utf8'); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
        if (text !== undefined) {
          let manifest: unknown;
          try { manifest = JSON.parse(text); }
          catch { throw new Error(`Cannot inspect existing manifest; refusing to overwrite report evidence in ${current}`); }
          if (manifest && typeof manifest === 'object' && 'phase' in manifest && 'implementationCommit' in manifest && 'reports' in manifest) {
            throw new Error(`Phase evidence is immutable: ${current}. Choose a destination under artifacts/runs instead.`);
          }
        }
      }
      if (dirname(current) === current) break;
    }
  }
  // Check both the requested location and real parents, including symlinked
  // output files/directories. Missing new run directories are allowed.
  await inspectAncestors(dirname(output));
  for (let current = output;; current = dirname(current)) {
    try { const actual = await realpath(current); await inspectAncestors(current === output ? dirname(actual) : actual); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    if (dirname(current) === current) break;
  }
  return output;
}
