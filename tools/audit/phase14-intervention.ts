import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cp, mkdir, mkdtemp, open, readFile, readdir, realpath, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { argumentsMap, integerArgument } from '../../apps/tools/src/arguments';
import { sourceProvenance } from '../benchmark/phase05-common';
import { mutableReportOutput } from '../report/mutable-output';
import {
  assertOfficialPairPassed, availableBytes, CHECKOUT_MODULE, CHECKPOINT_PIN, INTERVENTION_VERSION,
  loadPrepared, PATCH_FROM, PATCH_TO, readJson, REFERENCE_RUNTIME, sha256, singleCheckoutPatch,
  type InterventionArm, type PreparedIntervention,
} from './phase14-intervention-common';

async function fingerprints(root: string): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  async function visit(path: string): Promise<void> {
    for (const entry of (await readdir(join(root, path), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) await visit(child);
      else if (entry.isFile()) result[child] = sha256(await readFile(join(root, child)));
      else throw Error(`Unexpected source symlink or special file: ${child}`);
    }
  }
  for (const dir of ['packages', 'apps/tools', 'tools']) await visit(dir);
  for (const file of ['package.json', 'package-lock.json', 'tsconfig.json']) result[file] = sha256(await readFile(join(root, file)));
  return result;
}

async function prepare(directory: string, args: Map<string, string>) {
  const sourceRoot = process.cwd(), reference = await sourceProvenance();
  assert.equal(reference.runtimeSha256, REFERENCE_RUNTIME, 'This diagnostic pins the audited runtime');
  assert.equal(reference.runtimeDirty, false, 'Do not prepare against a changed operational runtime');
  const validationPath = resolve(args.get('validation') ?? 'artifacts/phases/phase-14/14.1-diagnostics/checkpoint-validation.json');
  const validationText = await readFile(validationPath, 'utf8');
  const validation = JSON.parse(validationText) as { status: string; cases: {
    id: string; status: string; sourceBoundary: { slot: string; commitId: string; time: number; portableSha256: string; portableBytes: number };
    nativeHashMatches: boolean;
  }[] };
  assert.equal(validation.status, 'PASSED');
  const validated = validation.cases.find(row => row.id === 'phase12-day2-native');
  assert(validated && validated.status === 'PASSED' && validated.nativeHashMatches);
  const boundary = validated.sourceBoundary;
  assert.equal(boundary.time, CHECKPOINT_PIN.time); assert.equal(boundary.portableSha256, CHECKPOINT_PIN.sha256);
  assert.equal(boundary.portableBytes, CHECKPOINT_PIN.bytes);
  const targetAt = integerArgument(args, 'until', 6180);
  assert(targetAt === 6180 || targetAt === 7620, 'Use day4(6180) or day5(7620), fixed before either arm');
  await mkdir(directory, { recursive: true });
  assert(await availableBytes(directory) >= 384 * 1024 ** 2, 'Reserve persistent space before preparing the experiment');
  const reservation = await open(join(directory, 'prepared.json'), 'wx');
  try {
    const copyRoot = await mkdtemp(join(tmpdir(), 'blackwater-phase14-checkout-'));
    const copiedFiles = await fingerprints(sourceRoot);
    const variants = {} as PreparedIntervention['variants'];
    for (const arm of ['control', 'forecast'] as const) {
      const root = join(copyRoot, arm); await mkdir(root);
      for (const dir of ['packages', 'apps/tools', 'tools']) await cp(join(sourceRoot, dir), join(root, dir), { recursive: true, errorOnExist: true, force: false });
      for (const file of ['package.json', 'package-lock.json', 'tsconfig.json']) await cp(join(sourceRoot, file), join(root, file), { errorOnExist: true, force: false });
      await symlink(await realpath(join(sourceRoot, 'node_modules')), join(root, 'node_modules'), 'dir');
      assert.deepEqual(await fingerprints(root), copiedFiles, 'Copied source differs from the pinned working source');
      const modulePath = join(root, CHECKOUT_MODULE), before = await readFile(modulePath, 'utf8');
      if (arm === 'forecast') await writeFile(modulePath, singleCheckoutPatch(before));
      const after = await fingerprints(root);
      const changed = Object.keys(copiedFiles).filter(path => after[path] !== copiedFiles[path]);
      assert.deepEqual(changed, arm === 'forecast' ? [CHECKOUT_MODULE] : []);
      variants[arm] = { root, runtimeSha256: (await sourceProvenance(root)).runtimeSha256, moduleSha256: after[CHECKOUT_MODULE]! };
    }
    assert.equal(variants.control.runtimeSha256, reference.runtimeSha256);
    assert.notEqual(variants.forecast.runtimeSha256, reference.runtimeSha256);
    assert.deepEqual(await fingerprints(sourceRoot), copiedFiles, 'Sources changed while preparing the diagnostic copies');
    const prepared: PreparedIntervention = {
      version: INTERVENTION_VERSION, status: 'PREPARED', createdAt: new Date().toISOString(), sourceRoot, directory, copyRoot, reference,
      official: { control: resolve(args.get('official-control') ?? '/workspace/phase14-runs/14.1/phase12'),
        candidate: resolve(args.get('official-candidate') ?? '/workspace/phase14-runs/14.1/phase13') },
      checkpoint: { ...CHECKPOINT_PIN, slot: boundary.slot, commitId: boundary.commitId, validationSha256: sha256(validationText) },
      targetAt, patch: { module: CHECKOUT_MODULE, before: PATCH_FROM, after: PATCH_TO, matches: 1 }, copiedFiles, variants,
    };
    await reservation.writeFile(JSON.stringify(prepared, null, 2) + '\n'); await reservation.sync();
    console.log(JSON.stringify({ status: 'PREPARED_NOT_RUN', directory, copyRoot, targetAt, variants }));
  } finally { await reservation.close(); }
}

async function run(directory: string, args: Map<string, string>) {
  assert.equal(args.get('go'), 'true', 'Running requires the explicit later --go true acknowledgement');
  const prepared = await loadPrepared(directory);
  const official = await assertOfficialPairPassed(prepared);
  const arm = args.get('arm') as InterventionArm;
  assert(arm === 'control' || arm === 'forecast', 'Choose one --arm control|forecast; run arms sequentially');
  const variant = prepared.variants[arm];
  const actual = await fingerprints(variant.root), expected = { ...prepared.copiedFiles, [CHECKOUT_MODULE]: variant.moduleSha256 };
  assert.deepEqual(actual, expected, 'Disposable diagnostic copy changed since preparation');
  assert.equal((await sourceProvenance(variant.root)).runtimeSha256, variant.runtimeSha256);
  assert(await availableBytes(directory) >= 384 * 1024 ** 2, 'Insufficient persistent reserve for an intervention arm');
  const armDirectory = join(directory, arm); await mkdir(armDirectory, { recursive: true });
  const log = await open(join(armDirectory, `process-${Date.now()}.log`), 'wx');
  try {
    const executable = join(variant.root, 'tools/audit/phase14-intervention-worker.ts');
    const command = [ '--import', 'tsx', executable, '--directory', directory, '--arm', arm, '--go', 'true',
      ...(args.get('resume') === 'true' ? ['--resume', 'true'] : []) ];
    const commandPath = join(armDirectory, `command-${Date.now()}.json`);
    await writeFile(commandPath, JSON.stringify({ at: new Date().toISOString(), cwd: variant.root, executable: process.execPath,
      args: command, nodeOptions: process.env.NODE_OPTIONS ?? '', official }, null, 2) + '\n', { flag: 'wx' });
    const code = await new Promise<number | null>((done, reject) => {
      const child = spawn(process.execPath, command, { cwd: variant.root, env: process.env, stdio: ['ignore', log.fd, log.fd] });
      child.once('error', reject); child.once('exit', done);
    });
    assert.equal(code, 0, `Intervention arm stopped with exit ${code}; retain logs and last confirmed checkpoint`);
    const status = await readJson<{ status: string; boundary: { time: number } }>(join(armDirectory, 'progress.json'));
    console.log(JSON.stringify({ arm, ...status }));
  } finally { await log.close(); }
}

const args = argumentsMap(), directory = resolve(args.get('directory') ?? '/workspace/phase14-runs/14.1/controlled-checkout');
switch (args.get('action')) {
  case 'prepare': await prepare(await mutableReportOutput(join(directory, 'prepared.json')).then(path => resolve(path, '..')), args); break;
  case 'run': await run(directory, args); break;
  default: throw Error('Use --action prepare|run --directory PATH [--until 6180|7620]; run needs --arm control|forecast --go true');
}
