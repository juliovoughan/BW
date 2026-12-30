/**
 * Opt-in: node --import tsx tools/diagnostics/gpu175.ts [--d3d11-probe | --d3d11-measure]
 * No flag: touches no GPU. Probe: adapter and budget only. Measure: bounded copies.
 */
import { runGpuBaseline } from './gpu-baseline';
import { startD3d11Helper } from './gpu-d3d11';

const args = process.argv.slice(2);
if (args.length > 1 || (args[0] && args[0] !== '--d3d11-probe' && args[0] !== '--d3d11-measure')) {
  throw new Error('Expected nothing, --d3d11-probe or --d3d11-measure.');
}

let helper: ReturnType<typeof startD3d11Helper> = null;
let buildFailed = false;
if (args[0]) {
  try { helper = startD3d11Helper(); }
  catch (error) { buildFailed = true; console.error((error as Error).message); }
}

const report = await runGpuBaseline(helper?.backend ?? null, helper?.processId ?? process.pid,
  { probeOnly: args[0] === '--d3d11-probe' });
if (buildFailed) Object.assign(report, { status: 'failed', reason: 'backend-error' });
console.log(JSON.stringify(report));
if (report.status === 'failed') process.exitCode = 1;
