import { cpus, totalmem, platform, arch } from 'node:os';
import { mkdir, writeFile } from 'node:fs/promises';
import { assertWorldIntegrity, parseSave, serializeSave } from '@blackwater/core';
import { createSimulation } from '@blackwater/simulation';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';

const args = argumentsMap();
const populations = (args.get('populations') ?? '100,300,1000,3000,10000').split(',').map(Number);
if (populations.some(n => !Number.isSafeInteger(n) || n < 1 || n > 100_000)) throw new Error('Invalid --populations list.');
const duration = integerArgument(args, 'minutes', 1440);
const step = integerArgument(args, 'step', 60);
if (step < 1) throw new Error('--step must be positive.');
const hardware = { date: new Date().toISOString(), node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model, logicalCpus: cpus().length, totalMemoryGiB: totalmem() / 1024 ** 3 };
const results = [];
for (const count of populations) {
  const initStart = performance.now();
  const sim = createSimulation({ seed: 'blackwater-benchmark-v1', population: count });
  const initializationMs = performance.now() - initStart;
  const totalMoneyBefore = Object.values(sim.world.accounts).reduce((s, a) => s + a.balanceCents, 0);
  const samples: number[] = [];
  const start = performance.now();
  for (let done = 0; done < duration; done += step) {
    const turnStart = performance.now();
    sim.advance(Math.min(step, duration - done), { interruptible: false });
    samples.push(performance.now() - turnStart);
  }
  const totalMs = performance.now() - start;
  const integrityStart = performance.now();
  assertWorldIntegrity(sim.world);
  if (sim.bus.errors.length) throw new AggregateError(sim.bus.errors, `Engine subscriber failure with ${count} citizens`);
  const integrityMs = performance.now() - integrityStart;
  const totalMoneyAfter = Object.values(sim.world.accounts).reduce((s, a) => s + a.balanceCents, 0);
  if (totalMoneyBefore !== totalMoneyAfter) throw new Error(`Money conservation failed: ${count}`);
  const snapshotStart = performance.now();
  const save = sim.snapshot();
  const snapshotMs = performance.now() - snapshotStart;
  const serializeStart = performance.now();
  const text = serializeSave(save);
  const serializationMs = performance.now() - serializeStart;
  const parseStart = performance.now();
  parseSave(text);
  const parseMs = performance.now() - parseStart;
  samples.sort((a, b) => a - b);
  const result = {
    population: count, durationMinutes: duration, stepMinutes: step, initializationMs, totalMs,
    turnMeanMs: samples.reduce((a, b) => a + b, 0) / (samples.length || 1),
    turnP95Ms: samples[Math.min(samples.length - 1, Math.floor(samples.length * 0.95))] ?? 0,
    turnMaxMs: samples.at(-1) ?? 0, integrityMs, snapshotMs, serializationMs, parseMs,
    saveBytes: Buffer.byteLength(text), processHeapUsedMiB: process.memoryUsage().heapUsed / 1024 ** 2,
    brains: sim.population.brainCounts(), stats: { ...sim.world.stats },
    development: { ...sim.world.life!.development!.stats, pendingEvidence: sim.world.life!.development!.pending.length, receipts: Object.keys(sim.world.life!.development!.receipts).length },
    scheduler: structuredClone(sim.scheduler.metrics), pendingTasks: sim.scheduler.pending.length,
    moneyConserved: true, integrity: 'passed', eventBusErrors: sim.bus.errors.length,
  };
  results.push(result);
  console.log(JSON.stringify(result));
  sim.dispose();
}
const report = { hardware, notes: 'Single run per population, in one Node process, no forced GC. Heap is process-wide, not per-world allocation. No browser/GPU/rendering measured. Instrumentation included. Workload: default seeded world with life extension, funded wages, finite pantries, markets/recipes, rent, routines/weather/narrative; no player object use/movement. Initialization and validation reported separately.', results };
await mkdir('artifacts', { recursive: true });
await writeFile('artifacts/benchmarks.json', JSON.stringify(report, null, 2) + '\n');
const f = (n: number) => n.toFixed(2);
await writeFile('BENCHMARKS.md', `# Benchmarks medidos\n\nExecução: ${hardware.date}. Node ${hardware.node}, ${hardware.platform}/${hardware.arch}; CPU ${hardware.cpu}, ${hardware.logicalCpus} CPUs lógicas visíveis, ${f(hardware.totalMemoryGiB)} GiB RAM visível. O container pode ter quotas inferiores.\n\nComando: \`npm run benchmark -- --minutes ${duration} --step ${step} --populations ${populations.join(',')}\`. Seed: \`blackwater-benchmark-v1\`. Cada passo representa ${step} minutos lógicos; cada cenário avança ${duration} minutos.\n\n| NPCs | Criação ms | Simulação ms | Média/passo ms | p95 ms | Máximo ms | Save JSON ms | Carregar/validar ms | Save MiB | Heap processo MiB |\n| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n${results.map(r => `| ${r.population} | ${f(r.initializationMs)} | ${f(r.totalMs)} | ${f(r.turnMeanMs)} | ${f(r.turnP95Ms)} | ${f(r.turnMaxMs)} | ${f(r.serializationMs)} | ${f(r.parseMs)} | ${f(r.saveBytes / 1024 ** 2)} | ${f(r.processHeapUsedMiB)} |`).join('\n')}\n\nTodos os cenários passaram validação de integridade e conservação de dinheiro. Dados completos, custos por motor, cérebros, decisões e transições estão em [artifacts/benchmarks.json](artifacts/benchmarks.json).\n\nUma execução por cenário, no mesmo processo, sem GC forçado ou aquecimento estatístico. O p95 usa amostras de passos lógicos. O heap inclui alocações pendentes de coleta de cenários anteriores; não representa consumo isolado de um mundo. Tempo de snapshot é separado no JSON; Save JSON inclui validação e serialização. Custos do scheduler são medições de parede e não entram no save determinístico.\n\nEstes números são headless neste container; não medem PixiJS, GPU, IndexedDB, Android nem latência interativa. A geração usa moradias compartilhadas e fauna agregada. Não estabelecem capacidade em tempo real no telemóvel. Repetir com perfis reais em dispositivos Android é trabalho futuro.\n`);
