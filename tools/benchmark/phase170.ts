/** Opt-in: node --import tsx tools/benchmark/phase170.ts [--calibrate] */
import { nodeHardware } from './node-hardware';
import { calibrateHardware, calibrationPlan } from '../../packages/simulation/src/hardware/calibration';

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--calibrate')) {
  throw new Error('Expected no arguments (detect only) or --calibrate.');
}

const hardware = nodeHardware();
const calibration = args.length ? calibrateHardware(hardware) : null;
console.log(JSON.stringify({ hardware, plan: calibrationPlan, calibration }));
if (calibration?.status === 'failed') process.exitCode = 1;
