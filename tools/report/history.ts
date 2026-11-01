import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { archiveManifest, phaseName, verifyManifest } from './library';

export function git(repository: string, args: string[]): string {
  return execFileSync('git', args, { cwd: repository, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}
export function commitMetadata(repository: string, revision: string): { hash: string; at: string; subject: string } {
  if (!/^[0-9a-f]{7,40}$/.test(revision)) throw new Error('Commit must be a hexadecimal SHA.');
  const [hash, at, subject] = git(repository, ['show', '-s', '--format=%H%n%cI%n%s', revision]).trimEnd().split('\n');
  if (!hash || !at || !subject) throw new Error(`Cannot resolve commit ${revision}.`);
  return { hash, at, subject };
}
async function exists(path: string): Promise<boolean> {
  try { await readFile(path); return true; } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}
async function originalFile(path: string, text: string): Promise<void> {
  if (await exists(path)) {
    if (await readFile(path, 'utf8') !== text) throw new Error(`Historical file already exists with different contents: ${path}`);
  } else await writeFile(path, text, { flag: 'wx' });
}
const history = [
  {
    phase: 1, title: 'Fundação determinística e protótipo costeiro', implementation: '19a9f26', evidence: 'b1084d6',
    changelog: [
      'Projeto TypeScript estrito, Vite, PixiJS e Vitest; simulação independente da renderização.',
      'Relógio lógico, RNG por streams, resolvedor atómico, event bus e scheduler adaptativo com persistência.',
      'População adulta persistente, três cérebros, rotinas, salários conservativos e arquivo de morte.',
      'Cinco regiões, calendário, clima/ambiente simplificado e narrativa JSON validada.',
      'Protótipo isométrico, teclado/ponteiro, IndexedDB, ferramentas headless e benchmarks até 10.000 cidadãos.',
      'Regressões de navegação na margem sul, preservação de memórias e validação de saves incluídas nos testes.',
    ],
  },
  {
    phase: 2, title: 'Vida, economia, objetos utilizáveis e criação por cenários', implementation: '5479f9b', evidence: 'b122acb',
    changelog: [
      'Stocks finitos, compras atómicas, produção por receita, abastecimento pago e preços por disponibilidade.',
      'Candidaturas, contratação e demissão, salários por turno e despesas recorrentes com dívida preservada.',
      'Objetos com reserva exclusiva, ações temporais, efeitos, interrupção e save/load durante utilização.',
      'Criação adulta com aparência, quatro cenários e um traço livre adicional; dois desafios económicos executáveis.',
      'Migração explícita de saves originais, preservando jogador, dinheiro, relógio e RNG.',
      'NPCs consomem comida real; desafios e traços mantêm contadores independentes da compactação do log.',
      'Bancada Vida para playtest e ensaio de oito dias com replay e conservação de dinheiro/pão/farinha.',
    ],
  },
] as const;

/** Extract immutable original evidence; no reruns are represented as historical results. */
export async function bootstrapHistory(repository: string, archives: string): Promise<void> {
  await mkdir(archives, { recursive: true });
  for (const entry of history) {
    const directory = join(archives, phaseName(entry.phase));
    if (await exists(join(directory, 'manifest.json'))) { await verifyManifest(directory); continue; }
    await mkdir(directory, { recursive: true });
    const source = commitMetadata(repository, entry.implementation), evidence = commitMetadata(repository, entry.evidence);
    const reports = ['checks.log', 'benchmarks.json', 'browser-checks.json', 'endurance.json', ...(entry.phase === 2 ? ['life-browser-checks.json'] : [])];
    const sources: Record<string, { commit: string; path: string }> = {};
    for (const name of reports) {
      const path = `artifacts/${name}`;
      await originalFile(join(directory, name), git(repository, ['show', `${evidence.hash}:${path}`]));
      sources[name] = { commit: evidence.hash, path };
    }
    const changes = entry.phase === 1
      ? git(repository, ['diff-tree', '--root', '--no-commit-id', '--stat', '-r', source.hash])
      : git(repository, ['diff', '--stat', history[0].implementation, source.hash]);
    await originalFile(join(directory, 'git-changes.txt'), changes);
    const metadata = { implementation: source, evidence, comparison: entry.phase === 1 ? 'empty tree to implementation commit' : `${history[0].implementation} to ${source.hash}`, generatedFrom: 'Git history, not a new historical test execution' };
    await originalFile(join(directory, 'git-metadata.json'), JSON.stringify(metadata, null, 2) + '\n');
    await archiveManifest(directory, {
      phase: entry.phase, title: entry.title, kind: 'historical', implementationCommit: source.hash, implementationAt: source.at,
      evidenceCommit: evidence.hash, evidenceAt: evidence.at, recordedAt: evidence.at, changelog: [...entry.changelog],
      limitations: [
        'Os logs preservam totais por ficheiro e nomes de alguns testes lentos. Resultado nominal e duração individual de todos os casos: não registado.',
        'Código de saída, stdout/stderr separados e duração de cada comando histórico: não registado; o log original preservado indica os resultados disponíveis.',
        'Contagens intermédias relatadas na conversa não têm relatórios completos versionados e não foram convertidas em resultados originais.',
        'Benchmarks têm uma execução por cenário no mesmo processo, sem GC forçado/aquecimento estatístico; heap é do processo. Workloads entre fases diferem.',
        'Playtests móveis usam emulação Chromium, não hardware Android real. Capturas visuais permanecem nos commits de evidências.',
      ],
    }, sources);
  }
}
