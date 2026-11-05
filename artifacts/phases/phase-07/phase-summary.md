# Blackwater Engine — Fase07

Runtime `999fc2f`; ferramentas base `56976c8` e diagnóstico v2 com guardas adicionais; impressão digital `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`. Nenhuma interface nova foi desenvolvida.

- **IMPLEMENTADO/TESTADO:** diagnóstico alimentar, correções conservativas de reposição/expansão/distribuição, refeições e descanso em abrigo seguro, proteção contra loops com lotes finitos grandes, profiler e runner retomável.
- **PROTÓTIPO OPERACIONAL/TESTADO:** CTS sobre o scheduler, preparação pura limitada, dois namespaces persistentes e descartáveis de cache, adaptadores Node/IndexedDB/memória, identidade, budgets, integridade, limpeza e fallback.
- **Validação:**504/504 testes em68ficheiros; tipos, conteúdo e build aprovados.15checks Chromium atuais. Baseline limpo398/398.
- **Resistência:**300/30dias com31hashes completos iguais contínuo/retoma;3000/30dias concluídos com auditorias diárias e readback integral;10000/1dia concluído.3000/90dias não executado.

## Economia

No mesmo estado inicial/seed/workload, o dia15 passou de2670/2856residentes com fome>=90(93,49%) para213/2968(7,18%). Produção20648→81348; consumo30368→84857;5→22fornos. Recuperação parcial, sem garantir solvência ou sobrevivência. O diagnóstico horário posterior coincidiu byte a byte com o avanço normal e mostrou variação entre abertura e fecho das lojas; não prova todas as causas da série.

No dia30: 3000residentes, 530com fome>=90, média76.6338. Os indicadores completos, incluindo deteriorações, estão em `endurance.json` e nos blocos diários. SHA final `a228f0059849ac2667f9fcf7fc549df5b5cefddc72e6a2b8dad8eefaf51c7a8a`; save portátil completo 227932365bytes. Readback final exato confirmado.

## Desempenho e limites

CTS:1404workers preservados,1084comparações tratamento/controlo exatas, zero divergências. Na matriz corrigida N5 todos84grupos aumentaram CPUtotal(+6,34%..74,89% medianas pareadas); fica **OFF por padrão**. Não se declara melhoria geral deCPU/RSS. O CTS não prepara todos os objetivos, transações, rotas ou decisões RNG arbitrárias; causalidade usa provas exatas por operação, não contadores universais do resolver.

Profiler v2:3k/1dia CPU74,40s eRSS máximo749,65MiB, amostra instrumentada com concorrência. Hotspots, regressões, p95, máximos, custos de persistência e versões antigas permanecem preservados. MemoryBudget não limita RSS total. Compaction/GC dos checkpoints, paralelismo geral e Android real permanecem pendentes.

## Consultar e executar

`npm ci`; `npm run check`; `npm run headless -- --workload phase06 --population 100 --minutes 1440 --stream` (usar espaços entre opção e valor como nos exemplos de README).

Retoma explícita: `npm run test:phase07-endurance -- --directory DIRETORIO --resume true`. Não há continuação automática quando o ambiente fecha.

Relatórios: `acceptance.json`, `acceptance-audit.json`, `benchmarks.json`, `endurance.json`, `food/corrected-economic-comparison.json`, `cts/summary-cache-results-final.json`, `commands.json`, `regressions.txt`, `checks.log` e `vitest.json`. Cada tentativa mantém fonte, configuração, comandos e limitações. Históricos anteriores não foram alterados.

Uma sonda separada avançou apenas a primeira hora após o dia30: o indicador canónico fome>=90 passou de530às07:00 a29às08:00. Esta hora não estende a certificação do runner para31dias nem substitui a série diária; reforça a sensibilidade ao horário de abertura/decisão. Relatório `food/hourly-corrected-after30-first-hour.json`, com estado inicial exato e invariantes verificadas.
