import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachPhase11Observer } from '../audit/phase11-observer';
import { phase10RunCli, runPhase10, type FoodAuditExtension, type Phase10RunOptions } from './phase10-run';

const extension: FoodAuditExtension = {
  driverFiles: ['tools/benchmark/phase11-run.ts', 'tools/audit/phase11-observer.ts'],
  attach: attachPhase11Observer,
};

export function runPhase11(options: Omit<Phase10RunOptions, 'workload' | 'extension'> & { workload?: 'phase10' | 'phase11' }) {
  return runPhase10({ ...options, extension });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await phase10RunCli(process.argv.slice(2), extension);
}
