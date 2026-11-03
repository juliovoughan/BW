import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir, mkdir } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';

export interface TestTotals { tests: number; passed: number; failed: number; pending: number; files?: number }
export interface ArchivedReport { path: string; bytes: number; sha256: string; source?: { commit: string; path: string } }
export interface PhaseManifest {
  version: 1; phase: number; title: string; kind: 'historical' | 'current';
  implementationCommit: string; implementationAt: string; evidenceCommit?: string; evidenceAt?: string;
  recordedAt: string; timezone: 'Europe/Lisbon'; changelog: string[];
  tests: TestTotals; limitations: string[]; reports: ArchivedReport[];
}
export const digest = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');
function demand(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
const whole = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
export const phaseName = (phase: number): string => `phase-${String(phase).padStart(2, '0')}`;

function safePath(root: string, path: string): string {
  demand(path.length > 0 && !path.includes('\\'), `Invalid report path: ${path}`);
  const candidate = resolve(root, path), rel = relative(resolve(root), candidate);
  demand(rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !rel.startsWith(sep), `Report escapes archive: ${path}`);
  return candidate;
}

export function parseLogTotals(text: string): TestTotals | undefined {
  const clean = text.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = clean.split('\n');
  const testLine = lines.filter(line => /^\s*Tests\s+/.test(line)).at(-1);
  if (!testLine) return undefined;
  const total = /\((\d+)\)/.exec(testLine);
  demand(total, 'Test log has no total.');
  const count = (status: string) => Number(new RegExp(`(\\d+)\\s+${status}`).exec(testLine)?.[1] ?? 0);
  const passed = count('passed'), failed = count('failed'), pending = count('skipped') + count('todo') + count('pending');
  demand(passed + failed + pending === Number(total[1]), 'Inconsistent test log totals.');
  const filesLine = lines.filter(line => /^\s*Test Files\s+/.test(line)).at(-1);
  const files = filesLine ? /\((\d+)\)/.exec(filesLine) : undefined;
  return { tests: Number(total[1]), passed, failed, pending, ...(files ? { files: Number(files[1]) } : {}) };
}

interface Assertion { fullName?: string; title?: string; status: string; duration?: number | null; failureMessages?: string[] }
interface VitestReport { numTotalTests: number; numPassedTests: number; numFailedTests: number; numPendingTests?: number; numTodoTests?: number; testResults: { name: string; assertionResults: Assertion[] }[] }
export function parseVitest(text: string): { totals: TestTotals; cases: { file: string; assertion: Assertion }[] } {
  const value = JSON.parse(text) as VitestReport;
  demand(value && Array.isArray(value.testResults), 'Vitest JSON lacks testResults.');
  for (const key of ['numTotalTests', 'numPassedTests', 'numFailedTests'] as const) demand(whole(value[key]), `Invalid Vitest ${key}.`);
  const cases = value.testResults.flatMap(file => {
    demand(typeof file.name === 'string' && Array.isArray(file.assertionResults), 'Invalid Vitest file result.');
    return file.assertionResults.map(assertion => {
      demand(['passed', 'failed', 'pending', 'todo', 'skipped', 'disabled'].includes(assertion.status), 'Invalid Vitest assertion status.');
      demand(typeof assertion.fullName === 'string' || typeof assertion.title === 'string', 'Vitest assertion has no name.');
      demand(assertion.duration == null || typeof assertion.duration === 'number' && Number.isFinite(assertion.duration) && assertion.duration >= 0, 'Invalid Vitest duration.');
      return { file: file.name, assertion };
    });
  });
  const passed = cases.filter(c => c.assertion.status === 'passed').length;
  const failed = cases.filter(c => c.assertion.status === 'failed').length;
  const pending = cases.length - passed - failed;
  demand(cases.length === value.numTotalTests && passed === value.numPassedTests && failed === value.numFailedTests, 'Vitest totals disagree with individual cases.');
  return { totals: { tests: cases.length, passed, failed, pending, files: value.testResults.length }, cases };
}

export async function textReports(root: string): Promise<string[]> {
  const paths: string[] = [];
  async function visit(folder: string): Promise<void> {
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      demand(!entry.isSymbolicLink(), 'Report archives cannot contain symlinks.');
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && entry.name !== 'manifest.json' && /\.(json|log|txt|csv)$/i.test(entry.name)) paths.push(relative(root, path).split(sep).join('/'));
    }
  }
  await visit(root);
  return paths.sort();
}

export async function analyzeReports(root: string, paths: readonly string[]): Promise<TestTotals> {
  let jsonTotals: TestTotals | undefined, logTotals: TestTotals | undefined;
  for (const path of paths) {
    const text = await readFile(safePath(root, path), 'utf8');
    if (path === 'vitest.json') jsonTotals = parseVitest(text).totals;
    if (path === 'checks.log') logTotals = parseLogTotals(text);
    if (path === 'commands.json') {
      const report = JSON.parse(text) as { commands: { command: string; exitCode: number | null; startedAt?: string; endedAt?: string; durationMs?: number }[] };
      demand(Array.isArray(report.commands), 'commands.json lacks commands array.');
      for (const command of report.commands) {
        demand(typeof command.command === 'string' && command.command.length > 0, 'Command name missing.');
        demand(command.exitCode === null || Number.isInteger(command.exitCode), 'Invalid command exit code.');
        if (command.durationMs !== undefined) demand(Number.isFinite(command.durationMs) && command.durationMs >= 0, 'Invalid command duration.');
      }
    }
  }
  demand(jsonTotals || logTotals, 'Phase has no usable test report (vitest.json or checks.log).');
  if (jsonTotals && logTotals) demand(JSON.stringify(jsonTotals) === JSON.stringify(logTotals), 'Reports mix different test totals/files.');
  return (jsonTotals ?? logTotals)!;
}

export async function archiveManifest(root: string, metadata: Omit<PhaseManifest, 'version' | 'reports' | 'tests' | 'timezone'>, sources: Record<string, ArchivedReport['source']> = {}): Promise<PhaseManifest> {
  const paths = await textReports(root), tests = await analyzeReports(root, paths);
  const reports = await Promise.all(paths.map(async path => {
    const data = await readFile(safePath(root, path));
    return { path, bytes: data.length, sha256: digest(data), ...(sources[path] ? { source: sources[path] } : {}) };
  }));
  const manifest: PhaseManifest = { version: 1, ...metadata, timezone: 'Europe/Lisbon', tests, reports };
  const target = join(root, 'manifest.json');
  let old: string | undefined;
  try { old = await readFile(target, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  const rendered = JSON.stringify(manifest, null, 2) + '\n';
  if (old !== undefined) demand(old === rendered, `Archived manifest is immutable: ${target}`);
  else await writeFile(target, rendered, { flag: 'wx' });
  return manifest;
}

export async function verifyManifest(root: string): Promise<PhaseManifest> {
  const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')) as PhaseManifest;
  demand(manifest.version === 1 && whole(manifest.phase) && manifest.phase > 0 && manifest.timezone === 'Europe/Lisbon', 'Invalid phase manifest.');
  demand(typeof manifest.title === 'string' && Array.isArray(manifest.reports) && Array.isArray(manifest.changelog) && Array.isArray(manifest.limitations), 'Incomplete phase manifest.');
  demand(/^[0-9a-f]{40}$/.test(manifest.implementationCommit), 'Implementation commit must be a full Git SHA.');
  demand(Number.isFinite(Date.parse(manifest.recordedAt)), 'Invalid report date.');
  const actual = await textReports(root), listed = manifest.reports.map(r => r.path).sort();
  demand(JSON.stringify(actual) === JSON.stringify(listed), `Missing, additional or duplicate reports in ${root}.`);
  for (const report of manifest.reports) {
    const content = await readFile(safePath(root, report.path));
    demand(content.length === report.bytes && digest(content) === report.sha256, `Archived report changed: ${root}/${report.path}`);
  }
  demand(JSON.stringify(await analyzeReports(root, actual)) === JSON.stringify(manifest.tests), `Manifest/test totals mismatch in ${root}.`);
  return manifest;
}

function dateLabel(iso: string): string {
  return `${iso} [Portugal: ${new Intl.DateTimeFormat('pt-PT', { dateStyle: 'short', timeStyle: 'medium', timeZone: 'Europe/Lisbon' }).format(new Date(iso))}]`;
}

export async function renderConsolidated(archives: string): Promise<string> {
  const folders = (await readdir(archives, { withFileTypes: true })).filter(e => e.isDirectory() && /^phase-\d+$/.test(e.name)).map(e => e.name).sort((a, b) => Number(a.slice(6)) - Number(b.slice(6)));
  demand(folders.length > 0, 'No phases archived.');
  const output = [
    'BLACKWATER ENGINE — CHANGELOG E DADOS DOS TESTES',
    'Formato: texto UTF-8, fases em ordem crescente e complementos históricos em secção própria no final; datas originais preservadas.',
    'Fuso de apresentação: Europe/Lisbon. Timestamps originais UTC mantêm o sufixo Z.',
    'Resultados ausentes são indicados como não registado. Reexecuções não substituem resultados históricos.',
    'Os relatórios de texto abaixo são incorporados integralmente; hashes referem-se aos ficheiros originais.',
    '',
  ];
  for (let index = 0; index < folders.length; index++) {
    const folder = folders[index]!, root = join(archives, folder), phase = await verifyManifest(root);
    demand(phase.phase === index + 1 && folder === phaseName(phase.phase), `Missing or misnumbered phase before ${folder}.`);
    output.push('='.repeat(80), `FASE ${String(phase.phase).padStart(2, '0')} — ${phase.title}`, '='.repeat(80),
      `Tipo: ${phase.kind === 'historical' ? 'Reconstrução das evidências históricas preservadas' : 'Execução atual'}`,
      `Commit de implementação: ${phase.implementationCommit}`, `Data da implementação: ${dateLabel(phase.implementationAt)}`,
      `Commit de evidências originais: ${phase.evidenceCommit ?? 'não registado (relatórios desta execução)'}`,
      ...(phase.evidenceAt ? [`Data das evidências originais: ${dateLabel(phase.evidenceAt)}`] : []),
      `Data de referência do registo: ${dateLabel(phase.recordedAt)}`,
      `Testes: ${phase.tests.tests}; aprovados: ${phase.tests.passed}; falhados: ${phase.tests.failed}; pendentes/ignorados: ${phase.tests.pending}; ficheiros: ${phase.tests.files ?? 'não registado'}.`, '', 'CHANGELOG',
      ...phase.changelog.map(line => `- ${line}`), '', 'LIMITES DOS REGISTOS', ...phase.limitations.map(line => `- ${line}`), '');
    const vitest = phase.reports.find(report => report.path === 'vitest.json');
    if (vitest) {
      const report = parseVitest(await readFile(join(root, vitest.path), 'utf8'));
      output.push('RESULTADOS INDIVIDUAIS DOS TESTES');
      for (const { file, assertion } of report.cases) output.push(`${assertion.status.toUpperCase()} | ${assertion.duration ?? 'não registado'} ms | ${file} | ${assertion.fullName ?? assertion.title}`);
      output.push('');
    } else output.push('Resultados nominais e durações individuais de todos os testes: não registado nos relatórios históricos.', '');
    for (const report of phase.reports) {
      const original = await readFile(join(root, report.path), 'utf8');
      output.push('-'.repeat(80), `RELATÓRIO INTEGRAL: ${folder}/${report.path}`, `Bytes: ${report.bytes}; SHA256: ${report.sha256}`,
        ...(report.source ? [`Fonte original: git show ${report.source.commit}:${report.source.path}`] : ['Fonte: captura da execução identificada nesta fase.']),
        'INÍCIO DO CONTEÚDO ORIGINAL', original.replace(/\r\n?/g, '\n'), 'FIM DO CONTEÚDO ORIGINAL', '');
    }
  }
  // Supplements preserve the numbered phase archives rather than rewriting them.
  const supplements = join(archives, '..', 'followups');
  let additions: string[] = [];
  try { additions = (await readdir(supplements, {withFileTypes:true})).filter(entry=>entry.isDirectory()).map(entry=>entry.name).sort(); }
  catch(error) { if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error; }
  for (const folder of additions) {
    const root=join(supplements,folder);
    try { await readFile(join(root,'manifest.json')); } catch(error) { if((error as NodeJS.ErrnoException).code==='ENOENT')continue;throw error; }
    const supplement=await verifyManifest(root);
    demand(supplement.phase<=folders.length,'Supplement refers to an unregistered phase');
    output.push('='.repeat(80),`COMPLEMENTO DA FASE ${supplement.phase}: ${supplement.title}`,`Fonte: ${supplement.implementationCommit}`,`Registo: ${dateLabel(supplement.recordedAt)}`,`Testes: ${supplement.tests.tests}; aprovados: ${supplement.tests.passed}; falhados: ${supplement.tests.failed}`, ...supplement.changelog, ...supplement.limitations, '');
    for(const report of supplement.reports){
      const original=await readFile(join(root,report.path),'utf8');
      output.push('-'.repeat(80),`RELATÓRIO INTEGRAL: followups/${folder}/${report.path}`,`Bytes: ${report.bytes}; SHA256: ${report.sha256}`,'INÍCIO DO CONTEÚDO ORIGINAL',original.replace(/\r\n?/g,'\n'),'FIM DO CONTEÚDO ORIGINAL','');
    }
  }
  return output.join('\n').replace(/\r\n?/g, '\n') + '\n';
}

export async function writeConsolidated(archives: string, destination: string): Promise<void> {
  const content = await renderConsolidated(archives);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content, 'utf8');
}
