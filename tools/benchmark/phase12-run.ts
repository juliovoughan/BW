import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachPhase12Observer } from '../audit/phase12-observer';
import { phase10RunCli, runPhase10, type FoodAuditExtension, type Phase10RunOptions } from './phase10-run';

const extension: FoodAuditExtension = {
  defaultWorkload: 'phase12',
  driverFiles: ['tools/benchmark/phase12-run.ts', 'tools/audit/phase12-observer.ts', 'tools/audit/phase11-observer.ts'],
  attach: attachPhase12Observer,
};

export function runPhase12(options: Omit<Phase10RunOptions, 'workload' | 'extension'> & { workload?: 'phase11' | 'phase12' }) {
  return runPhase10({ ...options, extension });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await phase10RunCli(process.argv.slice(2), extension);
}
