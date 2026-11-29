import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createGunzip } from 'node:zlib';
import type { EnduranceBoundary, EnduranceManifest } from '../benchmark/phase07-endurance';

interface EvidenceBoundary {
  sha256: string;
  rowsThrough: number;
  attemptId: string;
  boundary: EnduranceBoundary;
  previousCommitId: string | null;
  hourlyBytes: number;
  eventBytes: number;
}

async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

/** A sidecar is confirmed only if it belongs to the selected immutable chain.
 * Attempts may contain extra rows from an interrupted/uncommitted block. */
export async function confirmedPhase14Evidence(directory: string) {
  const manifest = await readJson<EnduranceManifest>(join(directory, 'progress.json'));
  const compact = manifest.config.checkpointEncoding === 'gzip-v1';
  const diagnostics = join(directory, 'diagnostics');
  const chain: EvidenceBoundary[] = [];
  let commit: string | null = manifest.boundary.commitId;
  while (commit) {
    assert(/^[a-f0-9]{64}$/.test(commit), 'Invalid Phase 14 evidence commit');
    const row: EvidenceBoundary = await readJson(join(diagnostics, `observer-${commit}.json`));
    assert.equal(row.boundary.commitId, commit);
    assert.equal(row.boundary.portableSha256, row.sha256);
    assert.equal(row.rowsThrough, row.boundary.time);
    assert.equal(row.boundary.index, manifest.boundary.index - chain.length, 'Non-contiguous evidence boundary');
    assert(/^[a-f0-9-]{36}$/.test(row.attemptId), 'Invalid attempt ID');
    assert(row.hourlyBytes >= 0 && row.eventBytes >= 0);
    chain.push(row);
    commit = row.previousCommitId;
  }
  assert.equal(chain.length, manifest.boundary.index + 1, 'Missing evidence boundary');
  assert.deepEqual(chain[0]!.boundary, manifest.boundary);
  assert.equal(chain.at(-1)!.boundary.time, manifest.startTime);
  chain.reverse();

  async function* rows<T>(stream: 'hourly' | 'events'): AsyncGenerator<T> {
    let attempt: string | undefined, written = 0, previousTime = manifest.startTime - 1;
    for (const row of chain) {
      if (row.attemptId !== attempt) {
        attempt = row.attemptId;
        written = 0;
      }
      const limit = stream === 'hourly' ? row.hourlyBytes : row.eventBytes;
      assert(Number.isSafeInteger(limit) && limit >= written);
      if (limit === written) continue;
      const path = join(diagnostics, attempt, `${stream}.jsonl${compact ? '.gz' : ''}`);
      assert((await stat(path)).size >= limit, 'Confirmed telemetry is truncated');
      const source = createReadStream(path, { start: written, end: limit - 1 });
      const decoder = compact ? createGunzip() : undefined;
      if (decoder) source.on('error', error => decoder.destroy(error));
      const input = (decoder ? source.pipe(decoder) : source).setEncoding('utf8');
      try {
        let pending = '';
        for await (const chunk of input) {
          const lines = (pending + chunk).split('\n');
          pending = lines.pop()!;
          for (const line of lines) {
            const item = JSON.parse(line) as T & { at?: number; observedAt?: number };
            const at = stream === 'hourly' ? item.at : item.observedAt;
            assert(typeof at === 'number' && at >= previousTime && at <= row.rowsThrough, 'Evidence clock outside this checkpoint boundary');
            previousTime = at;
            yield item as Awaited<T>;
          }
        }
        assert.equal(pending, '', 'Confirmed telemetry ends within a record');
      } finally {
        input.destroy();
        source.destroy();
      }
      written = limit;
    }
  }

  return { manifest, boundaries: chain.map(row => row.boundary), rows };
}
