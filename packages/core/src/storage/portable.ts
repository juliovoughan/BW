import type { SaveSnapshot } from '../persistence';
import { validateSave } from '../persistence';
import type { WorldState } from '../model';
import type { ColdHistoryStore } from './cold-history';
import type { WarmArchiveStore } from './warm-archive';
import { CheckpointConflict } from './types';
import { encodeJsonBounded, jsonChunks, StorageBudgetExceeded, type JsonSink, type JsonStreamOptions } from './stream';

export interface PortableSaveOptions extends JsonStreamOptions {
  history?: ColdHistoryStore;
  warm?: WarmArchiveStore;
  signal?: AbortSignal;
}
export interface PortableSaveResult { bytes: number; chunks: number }

/** A complete native-order JSON save, emitted with backpressure. It substitutes
 * cold records and warm biography fields directly from their verified pages.
 * No full snapshot clone, complete ledger array, or save-sized JSON string is
 * allocated. The live world must remain paused at a persistence boundary.
 */
export async function writePortableSave(snapshot: SaveSnapshot, sink: JsonSink, options: PortableSaveOptions = {}): Promise<PortableSaveResult> {
  let bytes = 0, chunks = 0;
  try {
    validateSave(snapshot);
    const world = snapshot.world, chunkBytes = options.chunkBytes ?? 16384;
    if (!Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > 16 * 1024 * 1024) throw new RangeError('Invalid JSON chunk budget');
    if (world.coldHistory && !options.history) throw new Error('Cold history storage is required for portable streaming');
    if (world.warmArchive && !options.warm) throw new Error('Warm archive storage is required for portable streaming');
    const epoch = { time: world.time, revision: world.revision, nextId: world.nextId, cold: world.coldHistory, warm: world.warmArchive };
    const check = () => {
      if (options.signal?.aborted) throw options.signal.reason ?? new Error('Portable save export aborted');
      if (world.time !== epoch.time || world.revision !== epoch.revision || world.nextId !== epoch.nextId || world.coldHistory !== epoch.cold || world.warmArchive !== epoch.warm)
        throw new CheckpointConflict('World changed during portable save export');
    };
    const encoder = new TextEncoder();
    const punctuation = (value: string) => encoder.encode(value);
    const field = (value: unknown) => jsonChunks(value, { chunkBytes, maxDepth: options.maxDepth });
    async function* biography(archiveId: string): AsyncGenerator<Uint8Array> {
      for await (const chunk of options.warm!.streamBiography(world, archiveId, options.signal)) {
        check();
        for (let offset = 0; offset < chunk.byteLength; offset += chunkBytes) yield chunk.slice(offset, offset + chunkBytes);
      }
    }
    const archivedIds = new Set(world.warmArchive?.entries.map(entry => entry.entityId) ?? []);
    async function* archives(): AsyncGenerator<Uint8Array> {
      yield punctuation('{'); let first = true;
      for (const id of Object.keys(world.archives)) {
        check(); if (!first) yield punctuation(','); first = false;
        yield* field(id); yield punctuation(':');
        const archive = world.archives[id]!;
        if (!archivedIds.has(id)) { yield* field(archive); continue; }
        yield punctuation('{'); let firstField = true;
        for (const key of Object.keys(archive)) {
          const value = archive[key as keyof typeof archive]; if (value === undefined) continue;
          if (!firstField) yield punctuation(','); firstField = false;
          yield* field(key); yield punctuation(':');
          if (key === 'biography') yield* biography(id); else yield* field(value);
        }
        yield punctuation('}');
      }
      yield punctuation('}');
    }
    async function* transactions(): AsyncGenerator<Uint8Array> {
      yield punctuation('['); let first = true;
      for await (const transaction of options.history!.streamTransactions(world, { signal: options.signal })) {
        check(); if (!first) yield punctuation(','); first = false;
        // Ordinary detached transaction DTOs fit in one bounded buffer. Avoid
        // allocating a chunkBytes scratch buffer for every small ledger entry.
        try { yield encodeJsonBounded(transaction, chunkBytes); }
        catch (error) {
          if (!(error instanceof StorageBudgetExceeded)) throw error;
          yield* field(transaction);
        }
      }
      yield punctuation(']');
    }
    async function* worldFields(): AsyncGenerator<Uint8Array> {
      yield punctuation('{'); let first = true;
      for (const key of Object.keys(world)) {
        if (key === 'coldHistory' || key === 'warmArchive') continue;
        const value = world[key as keyof WorldState]; if (value === undefined) continue;
        check(); if (!first) yield punctuation(','); first = false;
        yield* field(key); yield punctuation(':');
        if (key === 'transactions' && world.coldHistory) yield* transactions();
        else if (key === 'archives' && world.warmArchive) yield* archives();
        else yield* field(value);
      }
      yield punctuation('}');
    }
    async function* portable(): AsyncGenerator<Uint8Array> {
      yield punctuation('{'); let first = true;
      for (const key of Object.keys(snapshot)) {
        const value = snapshot[key as keyof SaveSnapshot]; if (value === undefined) continue;
        check(); if (!first) yield punctuation(','); first = false;
        yield* field(key); yield punctuation(':');
        if (key === 'world') yield* worldFields(); else yield* field(value);
      }
      yield punctuation('}');
    }
    check();
    for await (const chunk of portable()) {
      check(); await sink.write(chunk); bytes += chunk.byteLength; chunks++; check();
    }
    await sink.close?.(); return { bytes, chunks };
  } catch (error) { await sink.abort?.(error); throw error; }
}
