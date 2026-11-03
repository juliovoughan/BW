# Blackwater Engine — Fase 06

Código final: `7559beadb7fb4b0f455eea93c4060866d4e252ce`. Fundação: `87eda19`; invalidação seletiva: `48e4efd`; correção final: `7559bea`. O repositório anterior `610913c` foi preservado e usado como referência.

## IMPLEMENTADO e TESTADO

- Orçamento de operações de memória com fila, cancelamento, backpressure e recuperação de caches; leitura seletiva de checkpoints e exportação portátil completa em fluxo.
- Histórico financeiro frio e biografias mornas concluídas sem consequências pendentes. Não foram descarregados cidadãos ativos, conhecimento, objetivos ou recibos necessários à simulação.
- Quatro receitas em duas cadeias: cereal/trigo/farinha/pão e floresta/madeira/materiais. Produção exige inputs, equipamento, armazenamento e trabalhadores efetivos. Compras B2B pagam e transportam bens reais.
- Propriedade, ocupação, contratos, rendas, dívidas, venda/mudança de NPCs, terrenos, obras e expansão de instalações. Uma obra concluída não cria dinheiro nem máquinas físicas.
- Viagens pessoais e cargas locais com tempo, custo, capacidade, bloqueios, atrasos e chegadas persistentes. Rotinas e planos usam a mesma mobilidade.
- Invalidação industrial seletiva; compatibilidade dos saves, tarefas pendentes e efeitos idempotentes protegidos por regressões.

## Validação executada

- **398/398 testes, 57 ficheiros, zero ignorados**. TypeScript, conteúdo (incluindo quatro receitas industriais) e build aprovados.
- Chromium desktop + viewport móvel: 7 verificações; IndexedDB: 7. Apenas o harness fecha o contexto desktop antes de abrir o móvel; não foi alterada a UI do produto.
- **300 cidadãos/30 dias:** contínuo, checkpoint/retoma e arquivo frio/journal com igualdade integral do JSON portátil. Prefixos de 15 dias também coincidem. Hash final `01ad50ca25ddc9940026565f63573447b5b42767b4e832ab4a4506ff3959e795`.
- **Cidade inicial de 3.000/15 dias:** verificações diárias de integridade/conservação, checkpoint e restauração exata. No fim: **2.856 residentes** e 144 partidas, com 3.000 identidades mantidas. JSON completo 77,941,681 bytes; hash `3675a9e128b01f4c4272470ea997a97a760d21e2833afdc830e6c188a63aad95`.
- **Recuperação curta de 3.000:** três trajetórias de 14 horas lógicas, 420→1260 e 420→900→1260, por checkpoint e por journal/arquivo frio, com hashes completos iguais. Não são três dias de resistência.
- Cenários de sete dias: growth construiu três casas; expansion concluiu duas ampliações; blocked falhou três projetos por falta real de equipamento. Os resultados surgiram das regras após configurar apenas condições iniciais.

## Resultados de desempenho e limites

A serialização em fluxo da mesma fixture reduziu a mediana de 12.467,99 para 4.112,17 ms (cinco amostras), com o mesmo hash. O RSS máximo aumentou; não se declara redução geral de RAM. A consulta seletiva leu 734.390 bytes contra 2.051.034 na leitura completa, devolvendo o mesmo cidadão.

A invalidação seletiva reduziu atualizações industriais de 19.365 para 2.884 no ensaio de 3.000, preservando 5.047 lotes, mas não demonstrou melhoria de tempo global. Hardware e custo do host variaram; fontes, faixas, outliers e resultados desfavoráveis foram preservados. O legado manteve os hashes exatos da referência.

O stress de 10.000 excedeu o limite de 600 s do comando: **INCOMPLETO**, sem aprovação de um dia completo. 3.000/30 dias e 3.000/90 dias não foram executados. O argumento `days:30` do prefixo longo identifica o cenário previsto; `completedDay:15` é a duração efetivamente verificada.

## Problema económico observado — PARCIAL

No fim do ensaio maior, às 07:00, **2.670/2.856 residentes tinham fome ≥90/100**, média 98,70. A cidade não está economicamente equilibrada. A amostra não mede todas as horas do dia, mas a gravidade exige prioridade na resposta produtiva e no acesso a alimentos: capacidade, contratação, distribuição, deslocações e coordenação com importações pagas. A Fase 06 desativa a reposição exterior automática de farinha/pão para a cadeia local; compras exteriores explícitas continuam disponíveis. Não foram injetados recursos para ocultar o défice.

Paging integral, regeneração agrícola/florestal, GC de blobs, arrendamento comercial, manutenção, hipotecas, heranças, transporte público e Android real continuam pendentes. Educação, governo e saúde novos da etapa opcional 06-C não foram iniciados. SoA Float64 e cópia seletiva permanecem **PROTÓTIPOS TESTADOS / INTEGRAÇÃO REJEITADA**, porque não demonstraram vantagem no estado atual.

## Regressão encontrada e corrigida no fecho

A primeira leitura do checkpoint longo conservou mundo e RNG, mas removeu 16 tarefas de rendas encerradas. O engine cancela agora novas tarefas no momento da saída e conserva a fila de saves antigos durante a ativação. A leitura corrigida reproduziu **todos os bytes e tarefas** do checkpoint, sem normalização. Os erros anteriores permanecem nos relatórios.

O ensaio usou páginas de 512 KiB: a API foi configurada com `maxSegmentBytes:524288`. O leitor CLI padrão de 256 KiB recusou essa configuração; os seus checkpoints padrão continuam compatíveis. A tentativa recusada está preservada; o readback pela API com orçamento correspondente passou.

## Executar e continuar

```sh
npm ci
npm run headless -- --workload phase06 --population 100 --minutes 4320 --stream
npm run check
npm run dev
```

O protótipo gráfico mantém o workload anterior por omissão; a expansão desta fase é ativada explicitamente no headless/API. Para novas experiências, usar `artifacts/runs`, conservando estes arquivos. Prioridade seguinte: corrigir a resposta ao défice alimentar e perfilar cópias de tabelas/cobranças em lotes, preservando contratos, memória e determinismo.

Relatórios: `verification-summary.json`, `acceptance.json`, `benchmarks*.json`, `optimization-comparison.json`, `endurance-300-30d.json`, `endurance-3000-15d-hot-prefix.json`, `recovery-3000-short.json`, `storage-metrics.json`, `urban-scenarios.json`, `checks.log` e `vitest.json`. Dados históricos originais preservados; o TXT integral e o ZIP reúnem as fases e complementos.
