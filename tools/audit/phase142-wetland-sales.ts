import assert from 'node:assert/strict';
import type { EnduranceManifest } from '../benchmark/phase07-endurance';
import { confirmedPhase14Evidence } from './phase14-read';

interface Sale {
  channel: 'food-purchase'; at: number; eventSequence: number; actorId: string; marketId: string; goodId: string;
  quantity: number; receipts: { id: string; cents: number }[]; receiptMatchStatus: string;
}

interface FocalFailure {
  channel: 'arp-outcome' | 'arp-wake'; at: number; eventSequence: number; actorId: string; kind: string; intentId: string;
  reason?: string; action?: string; targetId?: string; prevAttempts?: number; attempts?: number; retryAt?: number;
  beforeRetryAt?: boolean; trigger?: unknown;
}

interface FocalCheckout {
  channel: 'food-checkout'; at: number; actorId: string; eventSequence: number; stage: string; intentId: string;
  evidence?: unknown;
}

interface WakeCheckout {
  wake: FocalFailure; purchasesBeforeCheckout: number; unitsBeforeCheckout: number; checkout?: FocalCheckout;
}

type Window = { first: number; last: number; sales: number; units: number; cents: number; withoutUniqueReceipt: number;
  goods: Record<string, number>; actors: Map<string, number>; receipts: Set<string>; sample: Sale[] };
const supply = (first: number, last: number): Window => ({ first, last, sales: 0, units: 0, cents: 0, withoutUniqueReceipt: 0,
  goods: {}, actors: new Map(), receipts: new Set(), sample: [] });

const [directory] = process.argv.slice(2);
assert(directory, 'Usage: phase142-wetland-sales.ts OFFICIAL_PHASE13_DIRECTORY');
const { manifest, rows, boundaries } = await confirmedPhase14Evidence(directory);
assert.equal(manifest.status, 'PASSED');
assert.equal(manifest.config.workload, 'phase13');
assert.equal(manifest.config.population, 3000);
assert.equal(manifest.config.seed, 'phase06-endurance-v1');
assert.equal(boundaries.at(-1)?.time, manifest.startTime + 5 * 1440);
const start = manifest.startTime;
const windows = [supply(start + 2 * 1440, start + 3 * 1440), supply(start + 3 * 1440, start + 4 * 1440),
  supply(start + 4 * 1440, start + 4 * 1440 + 60), supply(start + 4 * 1440, start + 5 * 1440)];
const focalFailures: FocalFailure[] = [];
const focalWakes = new Map<number, WakeCheckout>();
for await (const row of rows<Sale | FocalFailure | FocalCheckout>('events')) {
  if (row.actorId === 'npc-00028' && row.at > windows[2]!.first && row.at <= windows[2]!.last + 60
    && (row.channel === 'arp-outcome' || row.channel === 'arp-wake') && (row.kind === 'intent-suspended' || row.kind === 'intent-resumed' || row.kind === 'intent-terminal')
    && row.action === 'buy-food') {
    focalFailures.push(row);
    if (row.kind === 'intent-resumed' && row.beforeRetryAt) focalWakes.set(row.at, { wake: row, purchasesBeforeCheckout: 0, unitsBeforeCheckout: 0 });
  }
  const wake = focalWakes.get(row.at);
  if (row.channel === 'food-checkout' && row.stage === 'before' && row.actorId === 'npc-00028'
    && wake && wake.wake.intentId === row.intentId && !wake.checkout) wake.checkout = row;
  if (row.channel !== 'food-purchase' || row.marketId !== 'work-wetland-0001') continue;
  if (wake && !wake.checkout) { wake.purchasesBeforeCheckout++; wake.unitsBeforeCheckout += row.quantity; }
  for (const window of windows) {
    if (row.at <= window.first || row.at > window.last) continue;
    window.sales++;
    window.units += row.quantity;
    window.goods[row.goodId] = (window.goods[row.goodId] ?? 0) + row.quantity;
    window.actors.set(row.actorId, (window.actors.get(row.actorId) ?? 0) + row.quantity);
    if (row.receiptMatchStatus === 'UNIQUE' && row.receipts.length === 1) {
      const receipt = row.receipts[0]!;
      assert(!window.receipts.has(receipt.id), 'Duplicate food purchase receipt in window');
      window.receipts.add(receipt.id);
      window.cents += receipt.cents;
    } else window.withoutUniqueReceipt++;
    if (window.sample.length < 5) window.sample.push(row);
  }
}
const provenance = ({ runId, source, config }: EnduranceManifest) => ({ runId, source, config });
const report = { status: 'PASSED', directory, source: provenance(manifest), boundary: boundaries.at(-1), market: 'work-wetland-0001',
  focalFailures, focalWakes: [...focalWakes.values()].filter(row => row.checkout), scope: 'All accepted purchase commands of the official Phase 14.1 replay, for the named Wetland market only. Receipt ID uniqueness verified per window. Buyer concentration universe is distinct buyers within that window.',
  windows: windows.map(({ actors, receipts, ...window }) => {
    const ranked = [...actors.entries()].sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0));
    const buyersTopDecile = Math.ceil(ranked.length / 10);
    const unitsToTopDecile = ranked.slice(0, buyersTopDecile).reduce((n, [, units]) => n + units, 0);
    return { ...window, buyers: ranked.length, uniqueReceiptIds: receipts.size, buyersTopDecile, unitsToTopDecile,
      shareTopDecile: window.units ? unitsToTopDecile / window.units : null };
  }) };
console.log(JSON.stringify(report, null, 2));
