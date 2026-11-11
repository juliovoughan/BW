import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CheckpointStore, type Account, type Building, type Citizen, type DemographyState, type IndustryState, type LifeState, type MobilityState, type Player, type PropertyState, type EconomicState, type TransportState } from '@blackwater/core';
import { argumentsMap } from '../../apps/tools/src/arguments';
import { NodeCheckpointStorage, nodeSha256 } from '../storage/node';
import { mutableReportOutput } from '../report/mutable-output';
import type { EnduranceBoundary, EnduranceManifest } from '../benchmark/phase07-endurance';

interface Block { boundary: EnduranceBoundary; owner: string; file: string }
const json = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T;
const maybe = async <T>(path: string): Promise<T | undefined> => { try { return await json<T>(path); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return undefined; } };
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);
const tallies = (values: readonly string[]) => values.reduce<Record<string, number>>((record, value) => { record[value] = (record[value] ?? 0) + 1; return record; }, {});
const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
const inShift = (at: number, from: number, to: number) => from <= to ? at % 1440 >= from && at % 1440 < to : at % 1440 >= from || at % 1440 < to;

async function confirmedBlocks(directory: string, manifest: EnduranceManifest): Promise<Block[]> {
  const all: Block[] = [];
  for (const owner of await readdir(join(directory, 'attempts'))) {
    if (!/^[a-f0-9-]{36}$/.test(owner)) continue;
    for (const name of await readdir(join(directory, 'attempts', owner))) if (/^block-\d+\.json$/.test(name)) {
      const file = join(directory, 'attempts', owner, name), record = await json<{ boundary: EnduranceBoundary }>(file);
      all.push({ boundary: record.boundary, owner, file });
    }
  }
  const selected = new Map<number, Block>(), visited = new Set<string>();
  let boundary: EnduranceBoundary | undefined = manifest.boundary;
  while (boundary) {
    assert.ok(!visited.has(boundary.commitId), 'Checkpoint predecessor cycle'); visited.add(boundary.commitId);
    const expected: EnduranceBoundary = boundary;
    const matches: Block[] = all.filter(row => ['slot', 'commitId', 'time', 'index', 'revision', 'portableSha256', 'portableBytes'].every(key => row.boundary[key as keyof EnduranceBoundary] === expected[key as keyof EnduranceBoundary]));
    assert.ok(matches.length && new Set(matches.map(row => row.owner)).size === 1, 'Confirmed checkpoint owner is missing/ambiguous');
    const owner: string = matches[0]!.owner;
    const load: { boundary?: EnduranceBoundary } | undefined = await maybe<{ boundary?: EnduranceBoundary }>(join(directory, 'attempts', owner, 'load.json'));
    const from = load?.boundary?.time ?? manifest.startTime;
    for (const block of all.filter(row => row.owner === owner && row.boundary.time >= from && row.boundary.time <= expected.time && row.boundary.index <= expected.index)) {
      const day = (block.boundary.time - manifest.startTime) / 1440; if (!Number.isInteger(day)) continue;
      const old = selected.get(day); assert.ok(!old || old.boundary.portableSha256 === block.boundary.portableSha256, 'Conflicting committed daily epochs'); selected.set(day, block);
    }
    boundary = load?.boundary;
  }
  return [...selected].sort(([a], [b]) => a - b).map(([, value]) => value);
}
class CountedStorage extends NodeCheckpointStorage {
  reads = 0; bytes = 0;
  override async read(key: string, maximum?: number) { const value = await super.read(key, maximum); this.reads++; this.bytes += value?.byteLength ?? 0; return value; }
}
interface Selected {
  industry: IndustryState; property: PropertyState; economics: EconomicState;
  inventories: LifeState['inventories']; jobs: LifeState['jobs']; markets: LifeState['markets'];
  activeActions: LifeState['activeActions']; workObjects: Record<string, { buildingId?: string }>;
  citizens: Record<string, Citizen>; buildings: Record<string, Building>; accounts: Record<string, Account>;
  residency: DemographyState['residency']; journeys: MobilityState['journeys']; shipments: MobilityState['shipments']; orders: TransportState['orders']; player: Player;
}
function resident(s: Selected, id: string) { return id === s.player.id || !s.residency[id] || s.residency[id]!.status === 'resident'; }
function workers(s: Selected, building: Building, at: number) {
  const ids = [...building.employees]; if (s.jobs[s.player.id]?.workplaceId === building.id) ids.push(s.player.id);
  const physicallyPresent: string[] = [], eligible: string[] = [], inShiftIds: string[] = [];
  for (const id of ids) {
    const actor = id === s.player.id ? s.player : s.citizens[id], job = s.jobs[id];
    if (!actor || ('alive' in actor && !actor.alive) || !resident(s, id) || s.journeys[id]?.status === 'in-transit' || !job || job.workplaceId !== building.id) continue;
    if (inShift(at, job.startMinute, job.endMinute)) inShiftIds.push(id);
    if (actor.position.regionId !== building.position.regionId || distance(actor.position, building.position) > 100) continue;
    physicallyPresent.push(id);
    const citizen = s.citizens[id], routine = citizen?.activity.kind === 'working' && citizen.activity.targetId === building.id && citizen.activity.startedAt <= at && citizen.activity.until > at;
    const action = s.activeActions[id], objectWork = action?.kind === 'work' && action.startedAt <= at && action.endsAt > at && s.workObjects[action.objectId]?.buildingId === building.id;
    if (inShift(at, job.startMinute, job.endMinute) && (routine || objectWork)) eligible.push(id);
  }
  return { contractedEmployees: building.employees.length, activeResidentContractsInShift: inShiftIds.length, physicallyPresentResidentContractHolders: physicallyPresent.length, eligibleWorkingAtBoundary: eligible.length, eligibleWorkerIds: eligible };
}
export function summarizeDomains08(s: Selected, at: number) {
  const industries = Object.values(s.industry.facilities).sort((a, b) => a.id.localeCompare(b.id)).map(facility => {
    const recipe = s.industry.recipes[facility.recipeId]!, building = s.buildings[facility.buildingId]!, stock = s.inventories[facility.buildingId] ?? {};
    const installedMachines = Math.min(facility.machineryLimit, stock[recipe.equipmentGoodId] ?? 0);
    const outputQuantity = recipe.outputs[recipe.outputGoodId]!;
    return { id: facility.id, buildingId: facility.buildingId, regionId: building.position.regionId, recipeId: facility.recipeId, status: facility.status,
      cumulativeBatches: facility.totalBatches, cumulativeProduced: facility.totalProduced, recipeOutputGoodId: recipe.outputGoodId,
      inferredCumulativeInputsFromBatches: Object.fromEntries(Object.entries(recipe.inputs).map(([id, count]) => [id, count * facility.totalBatches])),
      inferredCumulativeOutputsFromBatches: Object.fromEntries(Object.entries(recipe.outputs).map(([id, count]) => [id, count * facility.totalBatches])),
      installedMachines, machineryLimit: facility.machineryLimit, machineBatchesPerHour: recipe.machineBatchesPerHour, workerMinutesPerBatch: recipe.workerMinutesPerBatch,
      machineOutputUpperBoundPerClockHour: installedMachines * recipe.machineBatchesPerHour * outputQuantity,
      physicalStock: { ...stock }, storageCapacity: facility.storageCapacity, cashCents: s.accounts[building.accountId]?.balanceCents ?? null,
      observedDemandAtLastReview: facility.observedDemand, currentExpectedPriceCents: facility.expectedPriceCents, bottleneckAtLastPreparation: facility.bottleneck,
      lastProductionAt: facility.lastProductionAt, rateValidUntil: facility.rateValidUntil, preparedMilliBatchesPerMinute: facility.rateMilliBatches,
      preparedWorkerIds: [...facility.productionWorkerIds], inputBudget: facility.inputBudget, completedExpansionCount: Object.keys(facility.completedExpansions).length,
      snapshotWorkers: workers(s, building, at), recentReviewHistory: facility.history.map(value => ({ ...value })),
    };
  });
  const checkGoodCounts = (key: 'inferredCumulativeInputsFromBatches' | 'inferredCumulativeOutputsFromBatches', actual: Record<string, number>) => {
    const inferred: Record<string, number> = {};
    for (const facility of industries) for (const [id, count] of Object.entries(facility[key])) inferred[id] = (inferred[id] ?? 0) + count;
    return { matches: [...new Set([...Object.keys(actual), ...Object.keys(inferred)])].every(id => (actual[id] ?? 0) === (inferred[id] ?? 0)), inferred, actual: { ...actual } };
  };
  const jobIssues: string[] = [], occupancyIssues: string[] = [], leaseIssues: string[] = [];
  for (const [id, contract] of Object.entries(s.jobs)) {
    if (id !== s.player.id && !s.citizens[id]) jobIssues.push(`missing-actor:${id}`);
    if (!s.buildings[contract.workplaceId]) jobIssues.push(`missing-workplace:${id}:${contract.workplaceId}`);
    else if (id !== s.player.id && !s.buildings[contract.workplaceId]!.employees.includes(id)) jobIssues.push(`employee-backref:${id}`);
    if (id !== s.player.id && s.citizens[id] && (!s.citizens[id]!.alive || !resident(s, id))) jobIssues.push(`inactive-employed:${id}`);
  }
  const listed = new Map<string, string[]>();
  for (const building of Object.values(s.buildings)) {
    if (building.residents.length > building.capacity) occupancyIssues.push(`overcapacity:${building.id}`);
    if (new Set(building.residents).size !== building.residents.length) occupancyIssues.push(`duplicate-resident:${building.id}`);
    for (const id of building.residents) {
      if (id !== s.player.id && !s.citizens[id]) occupancyIssues.push(`missing-resident:${building.id}:${id}`);
      const owners = listed.get(id) ?? []; owners.push(building.id); listed.set(id, owners);
      if (id !== s.player.id && s.citizens[id]?.homeId !== building.id) occupancyIssues.push(`home-backref:${building.id}:${id}`);
    }
  }
  for (const [id, homes] of listed) if (homes.length > 1) occupancyIssues.push(`multiple-homes:${id}:${homes.join(',')}`);
  const activeLeases = Object.values(s.property.leases).filter(lease => lease.status === 'active'), leaseByActor = new Map<string, number>();
  for (const lease of activeLeases) {
    leaseByActor.set(lease.actorId, (leaseByActor.get(lease.actorId) ?? 0) + 1);
    const citizen = s.citizens[lease.actorId];
    if (lease.actorId !== s.player.id && !citizen) leaseIssues.push(`missing-lease-actor:${lease.id}`);
    if (!s.buildings[lease.buildingId]) leaseIssues.push(`missing-lease-building:${lease.id}`);
    if (citizen && (!citizen.alive || !resident(s, citizen.id) || citizen.homeId !== lease.buildingId || !s.buildings[lease.buildingId]?.residents.includes(citizen.id))) leaseIssues.push(`inactive-or-mismatched-lease:${lease.id}`);
  }
  for (const [id, count] of leaseByActor) if (count > 1) leaseIssues.push(`multiple-active-leases:${id}:${count}`);
  const residents = Object.values(s.citizens).filter(citizen => citizen.alive && resident(s, citizen.id));
  const businesses = Object.values(s.economics.businesses).sort((a, b) => a.id.localeCompare(b.id)).map(business => {
    const building = s.buildings[business.id]!, stock = s.inventories[business.id] ?? {};
    return { id: business.id, regionId: building.position.regionId, status: business.status, productId: business.productId, ovens: business.ovens, physicalStock: { ...stock },
      cashCents: s.accounts[building.accountId]?.balanceCents ?? null, currentPriceCents: s.markets[business.id]?.prices[business.productId] ?? null,
      cumulativeProduced: business.totalProduced, cumulativeSales: business.totalSales, cumulativeRevenueCents: business.totalRevenueCents,
      cumulativeInputCostCents: business.totalInputCostCents, cumulativeWageCostCents: business.totalWageCostCents, wageArrearsCents: sum(Object.values(business.wageArrears)), fixedCostArrearsCents: business.fixedCostArrearsCents,
      potentialFoodPerDayAtBoundary: business.potentialFoodPerDay, desiredFoodPerDayAtBoundary: business.desiredFoodPerDay, effectiveDemandAtBoundary: business.effectiveDemand,
      unmetDemandAtBoundary: business.unmetDemand, productionWorkerIdsAtLastPreparation: [...business.productionWorkerIds], snapshotWorkers: workers(s, building, at) };
  });
  return { industry: { facilities: industries, canonicalProducedGoods: { ...s.industry.producedGoods }, canonicalConsumedGoods: { ...s.industry.consumedGoods }, stats: { ...s.industry.stats },
      inferredInputReconciliation: checkGoodCounts('inferredCumulativeInputsFromBatches', s.industry.consumedGoods), inferredOutputReconciliation: checkGoodCounts('inferredCumulativeOutputsFromBatches', s.industry.producedGoods) },
    businesses: { facilities: businesses, stats: { ...s.economics.stats }, wageArrearsCents: sum(businesses.map(b => b.wageArrearsCents)), fixedCostArrearsCents: sum(businesses.map(b => b.fixedCostArrearsCents)) },
    property: { stats: { ...s.property.stats }, builder: { id: s.property.builderId, cashCents: s.accounts[s.buildings[s.property.builderId]!.accountId]?.balanceCents ?? null, inventory: { ...(s.inventories[s.property.builderId] ?? {}) }, employees: [...s.buildings[s.property.builderId]!.employees] }, treasuryCashCents: s.accounts.treasury?.balanceCents ?? null, buildings: Object.keys(s.buildings).length, homes: Object.values(s.buildings).filter(b => b.kind === 'home').length,
      housingCapacity: sum(Object.values(s.buildings).filter(b => b.kind === 'home').map(b => b.capacity)), listedProperties: Object.values(s.property.records).filter(p => p.listed).length,
      activeLeases: activeLeases.length, endedLeases: Object.values(s.property.leases).filter(l => l.status === 'ended').length,
      currentArrearsCentsAllLeases: sum(Object.values(s.property.leases).map(l => l.arrearsCents)), currentArrearsCentsActiveLeases: sum(activeLeases.map(l => l.arrearsCents)),
      accumulatedLeasePaidCents: sum(Object.values(s.property.leases).map(l => l.totalPaidCents)), projectStatuses: tallies(Object.values(s.property.projects).map(p => p.status)),
      projects: Object.values(s.property.projects).map(project => ({ id: project.id, kind: project.kind, status: project.status, investorId: project.investorId, builderId: project.builderId, targetBuildingId: project.targetBuildingId ?? null, expansionUnits: project.expansionUnits, startedAt: project.startedAt, lastUpdateAt: project.lastUpdateAt,
        completedAt: project.completedAt ?? null, materialConsumed: project.materialConsumed, reservedMaterial: project.reservedMaterial, laborDone: project.laborDone,
        laborRequired: project.laborRequired, paidCents: project.paidCents, budgetCents: project.budgetCents, blockedReason: project.blockedReason ?? null, workerIds: [...project.workerIds] })),
      livingResidentsWithoutListedHome: residents.filter(c => !(listed.get(c.id)?.includes(c.homeId))).map(c => c.id), residentCount: residents.length },
    logistics: { externalSupplierStock: { ...(s.inventories.world ?? {}) }, localShipments: tallies(Object.values(s.shipments).map(x => x.status)), localInTransitGoods: Object.values(s.shipments).filter(x => x.status === 'in-transit').map(x => ({ id: x.id, fromId: x.fromId, toId: x.toId, goodId: x.goodId, quantity: x.cargoQuantity, eta: x.eta, delayMinutes: x.delayMinutes })),
      externalOrders: tallies(Object.values(s.orders).map(x => x.status)), externalInTransitGoods: Object.values(s.orders).filter(x => x.status === 'in-transit').map(x => ({ id: x.id, marketId: x.marketId, goodId: x.goodId, quantity: x.cargoQuantity, eta: x.eta, delayMinutes: x.delayMinutes })) },
    references: { jobIssues, occupancyIssues, leaseIssues, checkedJobs: Object.keys(s.jobs).length, checkedBuildingOccupants: sum(Object.values(s.buildings).map(b => b.residents.length)), checkedActiveLeases: activeLeases.length } };
}

export async function collectDomains08(directory: string) {
  const start = performance.now(), cpu = process.cpuUsage(), manifest = await json<EnduranceManifest>(join(directory, 'progress.json'));
  const blocks = await confirmedBlocks(directory, manifest), storage = new CountedStorage(join(directory, 'checkpoints'));
  const store = new CheckpointStore(storage, nodeSha256, { cacheBytes: 0, maxSegmentBytes: manifest.config.segmentBytes });
  const records = [];
  for (const block of blocks) {
    assert.equal(await storage.active(block.boundary.slot), block.boundary.commitId, 'Selected slot pointer differs from committed boundary');
    const read = async <T>(...path: string[]): Promise<T> => { const result = await store.readPath(block.boundary.slot, ['world', ...path], { commitId: block.boundary.commitId }); assert.ok(result, 'Missing selected checkpoint'); assert.equal(result.epoch.time, block.boundary.time); return result.value as T; };
    const day = (block.boundary.time - manifest.startTime) / 1440, started = performance.now(), beforeBytes = storage.bytes, beforeReads = storage.reads;
    const industry = await read<IndustryState>('industry'), property = await read<PropertyState>('property'), economics = await read<EconomicState>('economics');
    assert.ok(industry && property && economics, 'Required urban domains absent');
    const inventories = await read<LifeState['inventories']>('life', 'inventories'), jobs = await read<LifeState['jobs']>('life', 'jobs'), markets = await read<LifeState['markets']>('life', 'markets');
    const activeActions = await read<LifeState['activeActions']>('life', 'activeActions'), workObjects: Selected['workObjects'] = {};
    for (const action of Object.values(activeActions)) if (action.kind === 'work') workObjects[action.objectId] = await read('life', 'objects', action.objectId);
    const selected: Selected = { industry, property, economics, inventories, jobs, markets, activeActions, workObjects,
      citizens: await read('citizens'), buildings: await read('buildings'), accounts: await read('accounts'), residency: await read('demography', 'residency'),
      journeys: await read('mobility', 'journeys'), shipments: await read('mobility', 'shipments'), orders: await read('transport', 'orders'), player: await read('player') };
    const data = summarizeDomains08(selected, block.boundary.time), raw = await readFile(block.file);
    records.push({ day, at: block.boundary.time, minuteOfDay: block.boundary.time % 1440, boundary: block.boundary, ...data,
      evidence: { metadata: relative(directory, block.file), metadataSha256: createHash('sha256').update(raw).digest('hex') },
      diagnosticIo: { wallMs: performance.now() - started, bytesRead: storage.bytes - beforeBytes, readCalls: storage.reads - beforeReads } });
    console.log(JSON.stringify({ status: 'SELECTED', day, facilities: data.industry.facilities.length, activeLeases: data.property.activeLeases }));
  }
  const used = process.cpuUsage(cpu);
  return { version: 'phase08-domains-v1', recordedAt: new Date().toISOString(), status: records.length === manifest.config.durationMinutes / 1440 + 1 ? 'PASSED' : 'INCOMPLETE',
    source: manifest.source, runId: manifest.runId, runDirectory: directory, mainStatus: manifest.status, selectedCheckpoints: records.length,
    collection: { wallMs: performance.now() - start, userMs: used.user / 1000, systemMs: used.system / 1000, cpuMs: (used.user + used.system) / 1000,
      bytesRead: storage.bytes, readCalls: storage.reads, maxRssBytes: process.resourceUsage().maxRSS * 1024, engineInstantiated: false, worldsLoaded: 0 },
    limitations: ['Read-only post-run reconstruction on the recorded collection date. Its I/O/CPU is not part of the Nov5 engine benchmark.',
      'CheckpointStore.readPath verifies selected manifest/page digests, not every unrelated page of the complete checkpoint.',
      'Daily snapshots are at07:00, outside the ordinary08:00–16:00 workshift. Zero eligible workers at this boundary does not establish idle capacity throughout the day.',
      'Prepared worker IDs/rates are snapshots of the last prepared interval. Productive labor-hours per facility over the full day are not separately stored and remain not measured.',
      'Per-facility input/output totals labeled inferred are batch-counter × stored-recipe calculations; aggregate checks compare them with canonical industry consumed/produced ledgers.',
      'Machine output per clock hour is a theoretical installed-equipment ceiling, not realized capacity utilization or forecast.',
      'Sector-specific industry revenue/profit and lost sales are not reconstructed from the growing financial ledger. Account cash is a stock, not profit.',
      'No simulation engine, RNG, scheduler, decision method or resolver was instantiated or advanced. Selected detached records are released after each daily summary.'], records };
}

export async function writeDomains08(directory: string, reportPath: string) {
  const output = await mutableReportOutput(reportPath); await mkdir(dirname(output), { recursive: true });
  const result = await collectDomains08(directory); await writeFile(output, JSON.stringify(result, null, 2) + '\n');
  const flat = result.records.flatMap(row => row.industry.facilities.map(f => ({ day: row.day, at: row.at, id: f.id, recipe: f.recipeId, status: f.status, cumulativeBatches: f.cumulativeBatches, cumulativeProduced: f.cumulativeProduced, stockOutput: f.physicalStock[f.recipeOutputGoodId] ?? 0, machines: f.installedMachines, priceCents: f.currentExpectedPriceCents, cashCents: f.cashCents, contractedEmployees: f.snapshotWorkers.contractedEmployees, eligibleWorkersAt07h: f.snapshotWorkers.eligibleWorkingAtBoundary, preparedBottleneck: f.bottleneckAtLastPreparation, activeLeases: row.property.activeLeases, rentArrearsCentsAllLeases: row.property.currentArrearsCentsAllLeases })));
  const columns = Object.keys(flat[0] ?? {}); await writeFile(output.replace(/\.json$/, '.csv'), [columns.join(','), ...flat.map(row => columns.map(key => JSON.stringify(row[key as keyof typeof row] ?? null)).join(','))].join('\n') + '\n');
  const first = result.records[0]!, last = result.records.at(-1)!;
  const facilityLines = last.industry.facilities.map(f => { const initial = first.industry.facilities.find(x => x.id === f.id)!; return `| ${f.id} | ${f.recipeOutputGoodId} | ${initial.cumulativeProduced} | ${f.cumulativeProduced} | ${f.physicalStock[f.recipeOutputGoodId] ?? 0} | ${f.bottleneckAtLastPreparation} | ${f.snapshotWorkers.contractedEmployees} | ${f.cashCents} |`; });
  const problems = result.records.flatMap(row => [...row.references.jobIssues, ...row.references.occupancyIssues, ...row.references.leaseIssues].map(issue => ({ day: row.day, issue })));
  const reconciliationFailures = result.records.filter(row => !row.industry.inferredInputReconciliation.matches || !row.industry.inferredOutputReconciliation.matches).map(row => row.day);
  await writeFile(join(dirname(output), 'domain-analysis.md'), `# Indústrias, empresas e propriedades — reconstrução seletiva\n\n${result.selectedCheckpoints} checkpoints confirmados, dias0–${last.day}. Leitura de subárvores canónicas, sem carregar o World completo nem executar simulação. Coleção em${result.recordedAt}; tempos desta leitura não entram na CPU do ensaio principal.\n\n## Produção industrial acumulada\n\n| Unidade | Produto | Inicial | Final acumulado | Stock final | Último gargalo preparado | Contratos | Caixa final centavos |\n|---|---|---:|---:|---:|---|---:|---:|\n${facilityLines.join('\n')}\n\nOs inputs/outputs por receita reconciliaram com os ledgers industriais em${result.records.length - reconciliationFailures.length}/${result.records.length} fronteiras; falhas:${JSON.stringify(reconciliationFailures)}. A relação é contabilística, não mede horas de trabalho.\n\n## Habitação e contratos\n\nCasas:${first.property.homes}→${last.property.homes}; capacidade:${first.property.housingCapacity}→${last.property.housingCapacity}; contratos ativos:${first.property.activeLeases}→${last.property.activeLeases}; contratos terminados:${last.property.endedLeases}. Pagamentos acumulados de rendas:${last.property.accumulatedLeasePaidCents}centavos; dívida atual de contratos ativos:${last.property.currentArrearsCentsActiveLeases}; dívida histórica/todos:${last.property.currentArrearsCentsAllLeases}. Projetos:${JSON.stringify(last.property.projectStatuses)}. Movimentos:${last.property.stats.moves}; vendas:${last.property.stats.sales}.\n\nVerificações direcionadas de referências: ${problems.length} ocorrências (${new Set(problems.map(x => x.issue)).size} mensagens distintas). Os detalhes estão em domain-metrics.json.references por dia; não se classificam automaticamente todos os avisos como bugs.\n\n## Limites de causalidade\n\nOs snapshots são às07:00; trabalhadores elegíveis zero nesse horário não demonstram falta de trabalho durante o turno08:00–16:00. Gargalos registrados são a última preparação, não uma medição de utilização de capacidade nas24horas. O número de contratos não equivale a presença produtiva. Horas de trabalho e lucro industrial por unidade não foram persistidos e não foram inventados. Dados de stocks, preços, receitas/custos das padarias, rendas, obras, cargas e referências estão nos dados estruturados. As médias diárias derivadas só usam contadores cumulativos reais ou inferência de receita explicitamente reconciliada.\n`);
  return { status: result.status, checkpoints: result.selectedCheckpoints, output, io: result.collection, referenceOccurrences: problems.length, reconciliationFailures };
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = argumentsMap(); if (!args.get('directory')) throw Error('Use --directory RUN --output FILE');
  console.log(JSON.stringify(await writeDomains08(resolve(args.get('directory')!), args.get('output') ?? 'artifacts/phases/phase-08/domain-metrics.json')));
}
