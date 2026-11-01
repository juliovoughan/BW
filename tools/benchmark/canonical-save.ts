import { createHash } from 'node:crypto';
import { archivedReceiptIds, jsonChunks, type SaveSnapshot } from '@blackwater/core';

const arrayIndex = (id: string): number => {
  if (id.length > 10 || id.charCodeAt(0) < 48 || id.charCodeAt(0) > 57) return -1;
  const n = Number(id); return Number.isInteger(n) && n >= 0 && n < 4294967295 && String(n) === id ? n : -1;
};
const propertyOrder = (a: string, b: string): number => {
  const ai = arrayIndex(a), bi = arrayIndex(b);
  if (ai >= 0 || bi >= 0) return ai >= 0 && bi >= 0 ? ai - bi : ai >= 0 ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
};

/** Exact JSON-equivalent digest without a second world clone or a full save-sized string. */
export function normalizedSaveDigest(save: SaveSnapshot): { sha256: string; bytes: number } {
  const hash = createHash('sha256'); let buffer = '', bytes = 0;
  const write = (text: string) => { bytes += Buffer.byteLength(text); buffer += text; if (buffer.length >= 65536) { hash.update(buffer); buffer = ''; } };
  const fieldJson = (value: unknown) => { if (buffer) { hash.update(buffer); buffer=''; } for (const chunk of jsonChunks(value,{chunkBytes:65536})) { hash.update(chunk); bytes+=chunk.length; } };
  const record = (value: object, special?: (key: string, value: unknown) => boolean, omit?: string) => {
    write('{'); let first = true;
    for (const [key, field] of Object.entries(value)) {
      if (field === undefined || key === omit) continue;
      if (!first) write(','); first = false; write(`${JSON.stringify(key)}:`);
      if (!special?.(key, field)) fieldJson(field);
    }
    write('}');
  };
  write(`{"formatVersion":${save.formatVersion},"world":`);
  record(save.world, (key, field) => {
    if (key !== 'life' || !save.world.life?.development) return false;
    record(field as object, (lifeKey, lifeField) => {
      if (lifeKey !== 'development') return false;
      const development = save.world.life!.development!;
      record(lifeField as object, (developmentKey) => {
        if (developmentKey === 'version') { write('1'); return true; }
        if (developmentKey !== 'receipts') return false;
        // Native JSON enumerates array-index property names numerically before ordinary string keys.
        const ids = [...archivedReceiptIds(development.receiptArchive), ...Object.keys(development.receipts)].sort(propertyOrder);
        write('{'); let first = true;
        for (const id of ids) { if (!first) write(','); first = false; write(`${JSON.stringify(id)}:true`); }
        write('}'); return true;
      }, 'receiptArchive'); return true;
    }); return true;
  });
  write(',"rng":'); fieldJson(save.rng); write(',"scheduler":'); fieldJson(save.scheduler); write('}');
  if (buffer) hash.update(buffer);
  return { sha256: hash.digest('hex'), bytes };
}
