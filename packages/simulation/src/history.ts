import type { SaveSnapshot } from '../../core/src/persistence';
import type { WorldState } from '../../core/src/model';
import { ColdHistoryStore, type ColdArchiveOptions, type ColdArchivePlan, type ColdArchiveResult } from '../../core/src/storage/cold-history';

interface HistoryContext { world: WorldState; resolver: { archiveHistory(plan: ColdArchivePlan): ColdArchiveResult } }
/** Storage views are explicit and asynchronous; routine decisions never read historical pages. */
export class HistoryController {
  constructor(private readonly ctx: HistoryContext, readonly store: ColdHistoryStore) {}
  async validate(): Promise<void> { await this.store.validate(this.ctx.world); }
  async archive(options: ColdArchiveOptions = {}): Promise<ColdArchiveResult> {
    const plan = await this.store.prepare(this.ctx.world, options);
    return this.ctx.resolver.archiveHistory(plan);
  }
  page(options: { offset?: number; limit?: number } = {}) { return this.store.page(this.ctx.world, options); }
  snapshot(source: SaveSnapshot): Promise<SaveSnapshot> { return this.store.hydrateSnapshot(source); }
  clearCache(): void { this.store.clearCache(); }
  get cacheBytes(): number { return this.store.cacheBytes; }
}
