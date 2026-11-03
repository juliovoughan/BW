import { readFile } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { archiveManifest, phaseName, verifyManifest, writeConsolidated } from './library';
import { bootstrapHistory, commitMetadata, git } from './history';

const args = new Map<string, string>();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i], value = process.argv[i + 1];
  if (!key?.startsWith('--') || !value || value.startsWith('--')) throw new Error('Expected --option value.');
  if (args.has(key)) throw new Error(`Duplicate option ${key}.`);
  args.set(key, value);
}
for (const key of args.keys()) if (!['--phase', '--source-commit', '--reports', '--title', '--recorded-at', '--output', '--archives', '--repository', '--base-commit'].includes(key)) throw new Error(`Unknown option ${key}.`);
const repository = resolve(args.get('--repository') ?? '.'), archives = resolve(args.get('--archives') ?? join(repository, 'artifacts/phases'));
await bootstrapHistory(repository, archives);
if (args.has('--phase')) {
  const phase = Number(args.get('--phase'));
  if (!Number.isSafeInteger(phase) || phase < 3) throw new Error('New phases start at 03. Historical phases are extracted from Git.');
  if (!args.has('--source-commit') || !args.has('--reports')) throw new Error('--phase requires --source-commit and --reports.');
  const directory = resolve(args.get('--reports')!);
  if (directory !== join(archives, phaseName(phase))) throw new Error(`Reports must be captured in ${join(archives, phaseName(phase))}.`);
  for (let previous = 1; previous < phase; previous++) await verifyManifest(join(archives, phaseName(previous)));
  const source = commitMetadata(repository, args.get('--source-commit')!);
  let old = false;
  try { await readFile(join(directory, 'manifest.json')); old = true; } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  if (old) {
    const manifest = await verifyManifest(directory);
    if (manifest.phase !== phase || manifest.implementationCommit !== source.hash) throw new Error('Phase ID/source differs from immutable manifest.');
  } else {
    let recordedAt = args.get('--recorded-at');
    if (!recordedAt) {
      try { const capture = JSON.parse(await readFile(join(directory, 'commands.json'), 'utf8')) as { recordedAt?: string; commands?: { endedAt?: string }[] }; recordedAt = capture.recordedAt ?? capture.commands?.at(-1)?.endedAt; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    }
    if (!recordedAt || !Number.isFinite(Date.parse(recordedAt))) throw new Error('Supply --recorded-at ISO timestamp, or commands.json recordedAt/final endedAt.');
    const last = await verifyManifest(join(archives, phaseName(phase - 1)));
    let comparisonBase = last.evidenceCommit ?? last.implementationCommit;
    if (!last.evidenceCommit) {
      // The previous evidence commit cannot contain its own SHA; resolve its first manifest registration from Git.
      const previousManifest = relative(repository, join(archives, phaseName(phase - 1), 'manifest.json'));
      if (!previousManifest.startsWith('..')) {
        const registered = git(repository, ['log', '-1', '--diff-filter=A', '--format=%H', source.hash, '--', previousManifest]).trim();
        if (/^[a-f0-9]{40}$/.test(registered)) comparisonBase = registered;
      }
    }
    if (args.has('--base-commit')) {
      const explicitBase = commitMetadata(repository, args.get('--base-commit')!);
      git(repository, ['merge-base', '--is-ancestor', explicitBase.hash, source.hash]);
      comparisonBase = explicitBase.hash;
    }
    const summary = git(repository, ['log', '--reverse', '--format=%h %s', `${comparisonBase}..${source.hash}`]).trim().split('\n').filter(Boolean);
    await archiveManifest(directory, {
      phase, title: args.get('--title') ?? `Desenvolvimento fase ${phase}`, kind: 'current', implementationCommit: source.hash, implementationAt: source.at,
      recordedAt, changelog: summary,
      limitations: [
        'Os resultados abaixo pertencem aos comandos capturados nesta fase e ao commit identificado; não são reexecuções apresentadas como resultados históricos.',
        'Campos ausentes nos relatórios originais significam não registado; os conteúdos integrais preservam os dados efetivamente capturados.',
      ],
    });
  }
}
const destination = resolve(args.get('--output') ?? join(repository, 'CHANGELOG_E_TESTES.txt'));
await writeConsolidated(archives, destination);
console.log(`Consolidated phase changelog and full test reports: ${destination}`);
