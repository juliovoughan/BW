# Fase 07 — estado funcional e verificação

Esta fase desenvolve apenas a engine e ferramentas headless. Preserva o estado canónico, streams RNG, resolvedor transacional, scheduler, journal, checkpoints e formatos anteriores. O runtime corrigido é `999fc2f`; os complementos de ferramentas/testes estão em `56976c8`, `d4111c1` e `32bcb3e`, sem mudança desse runtime. A impressão digital canónica é `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`. As evidências anteriores permanecem intactas em diretórios próprios.

## Implementado e testado

- **Diagnóstico alimentar:** produção, trabalho presencial, transformação, stocks, frete, retalho, compras, refeições e capacidade de pagamento; fome armazenada distinta de projeções diagnósticas. O observador não modifica mundo, scheduler ou RNG.
- **Correções económicas:** materiais pagos podem chegar antes da criação de uma expansão; reposição exterior finita perante défice local; stock e remessas locais/exteriores contam uma única vez. Uma compra presencial sem stock pode informar o próprio comprador, sem informar toda a cidade.
- **Necessidades em abrigo:** adultos em casa segura podem descansar e comer alimento próprio durante tempestade, pelos motores e ações existentes. Perigos e viagens continuam impeditivos; não há compras remotas ou consumo sem recursos. A intenção seguinte desconta o alimento proposto para consumo na mesma transação.
- **Scheduler:** o runtime aceita rajadas grandes e finitas com teto limitado derivado da fila; o limite global, a opção estrita do chamador e a proteção contra auto-reagendamento infinito permanecem.
- **Profiling:** custos operacionais por cérebro, tipo de tarefa, evento e origem do resolver, amostragem V8, CPU/parede, GC, RSS/heap/buffers e persistência separados da ferramenta. A preparação de contexto foi adiada e as cópias de propriedade restringidas às tabelas tocadas, conservando validação integral.
- **Resistência retomável:** checkpoints confirmados, manifesto atómico, identidade/configuração/seed/hash completos, tentativas preservadas e supervisão opcional com causas de interrupção documentadas. Retoma é explícita, inclusive noutro processo.
- **BCCS:** Turn Cache e World Cache persistentes separadas; adaptadores Node, IndexedDB e memória; quotas de disco/RAM/fila, backpressure, leitura seletiva, integridade, limpeza e recuperação por recálculo. Save e journal nunca dependem destas caches.

## CTS — protótipo operacional testado

O CTS está sobre o scheduler normal e fica **desligado por padrão**. Durante uma espera com tempo lógico parado, prepara calendários, contactos e cálculos puros de intenções dos cérebros de rotina. Possui prioridades, um a três instantes futuros distintos, orçamentos, cancelamento, prova exata das entradas, reutilização e fallback convencional. Não mantém cópias completas de mundos.

As operações preparadas não consomem RNG canónico. Há um helper de stream privado por snapshot; isso não constitui protocolo genérico para confirmar efeitos aleatórios preparados. Planos completos do AutonomyEngine, transações económicas futuras e rotas gerais ainda não são preparados. O World Cache guarda os derivados realmente utilizados nesta integração, sem prometer cobertura de todos os motores.

Conhecimento e pré-condição física têm papéis distintos. Um adulto pode manter crença ou intenção desatualizada; uma compra ou viagem ainda valida recursos/rota reais no instante da execução. Invalidação da cache não comunica acontecimentos a terceiros. Os testes exercitam último recurso, informação transmitida por canal real, rota interrompida e crenças falsas. O acesso regional preexistente do retalho continua uma abstração; não foi criado um modelo completo de linhas de visão, telefonemas ou informação comercial.

A cache está associada à identidade persistida da linhagem/ramo e às versões do anfitrião, nunca apenas à seed ou ao nome do save. Apagar, corromper, reabrir ou não possuir a cache conserva resultados canónicos nos workloads testados. Encerrar normalmente exige aguardar `flush`/`close`; `Simulation.dispose()` continua síncrono.

## Verificação executada

O baseline limpo `4a80606` aprovou **398 testes em 57 ficheiros**. A validação final aprovou **504/504 em 68 ficheiros**, TypeScript, conteúdo e build, em 4 de novembro de 2026. Os testes incluem persistência, migrações, RNG, transações, economia, conhecimento, scheduler, CTS, caches, journal, checkpoint e recuperação. Tentativas anteriores e falhas encontradas permanecem no arquivo. Uma espera de teste opcional foi tornada determinística com relógio de host controlado; as assertivas de timeout e fallback foram conservadas.

Em Chromium, a revisão corrigida passou **oito verificações de cache IndexedDB** e **sete do protótipo existente**, incluindo viewport móvel emulado. Os relatórios separados [cache IndexedDB](../artifacts/phases/phase-07/browser/corrected-cache-indexeddb.json) e [protótipo](../artifacts/phases/phase-07/browser/corrected-browser-checks.json) conservam resultados e proveniência. Esta verificação não acrescentou UI e não substitui Android real.

| Ensaio corrigido | Resultado confirmado |
| --- | --- |
| 300 habitantes / 30 dias | PASSED; 31 hashes completos iguais entre execução contínua e divisão aos 15 dias. |
| 3.000 / 15 dias | Prefixo confirmado, com auditorias diárias e comparação equivalente com a reprodução anterior. |
| 3.000 / 30 dias | PASSED após retoma explícita aos 15 dias; save completo de 227.932.365 bytes, hash `a228f0059849ac2667f9fcf7fc549df5b5cefddc72e6a2b8dad8eefaf51c7a8a`. |
| 10.000 / um dia | PASSED; checkpoint final confirmado no minuto 1.860. |
| 3.000 / 90 dias | NOT_RUN. |

O ensaio de 3.000 conserva 31 limites confirmados, incluindo o inicial, com verificações de integridade/conservação. O [readback final independente](../artifacts/phases/phase-07/endurance/corrected-3000-30d-recovery.json) reproduziu integralmente o hash e os bytes e verificou recursos contra os totais originais. Não houve uma segunda execução contínua completa de 3.000/30 dias; a igualdade contínua versus dividida de 31 hashes pertence ao ensaio de 300.

O candidato anterior de 10.000 terminou uma tentativa por orçamento e a seguinte por exceção real de limite do scheduler. O ponto confirmado permaneceu recuperável. A revisão posterior concluiu o dia; os resultados anteriores não foram apagados ou reclassificados como OOM.

## Alimentação e desempenho medidos

A reprodução original voltou a produzir **2.670/2.856 residentes com fome ≥90** no dia 15. O mundo e o RNG coincidiram com o checkpoint histórico; a diferença das 16 tarefas terminais de rendas foi explicada pela correção histórica `7559bea`. No prefixo corrigido equivalente, foram **213/2.968 (7,18%)**, fome média 69,13, contra 98,70. A produção acumulada passou de 20.648 a 81.348 e o consumo de 30.368 a 84.857. A expansão concluiu 17 projetos e passou de cinco a 22 fornos, com pagamentos, materiais, equipamento e trabalho contabilizados.

É **recuperação parcial**. As séries não são monótonas e o snapshot diário às 07:00 não descreve todo o dia. Intervenções controladas anteriores comprovaram bloqueios concretos; uma importação paga aumentou consumo mas não melhorou a fome final sozinha. Não se atribui toda a crise a uma causa única, nem se garantem solvência, emprego ou sobrevivência. O diagnóstico horário e os relatórios prolongados mantêm as suas próprias durações.

O ensaio corrigido concluiu os 30 dias em 5 de novembro de 2026, às 09:03:19 UTC, com 3.000 residentes e **530 com fome ≥90 (17,67%)**, média 76,63. Ocorreu uma recaída para **1.762/2.984 (59,05%) no dia 23**. No fim havia 23 fornos, 18 expansões concluídas, 174.552 unidades produzidas e 175.588 consumidas acumuladas, com 3.109 tarefas pendentes. Não há certificação de recuperação sustentada. O controlo anterior só simula 15 dias; não se comparam os seus 15 dias aos 30 corrigidos como workloads equivalentes.

O diagnóstico horário do dia seguinte ao prefixo corrigido observou 213 residentes com fome ≥90 às 07:00, sem comida própria e com fundos para o alimento regional aberto. Uma hora depois havia zero; o indicador voltou a subir durante a noite, com os mercados fechados e stock existente. Esse padrão mostra a limitação de interpretar uma única hora como sofrimento persistente durante todo o dia. É observação de um dia sem tempestade, sem demonstrar a causa de toda a série de 15 dias; não anula a crise histórica ou os controlos causais separados.

A execução diagnóstica desse dia e a retoma normal do runner produziram o mesmo hash portátil completo no dia 16. A prova em [hourly-observer-purity.json](../artifacts/phases/phase-07/food/hourly-observer-purity.json) verifica que o observador não alterou esse futuro; não converte os seus custos adicionais de inspeção em benchmark da engine.

Uma sonda separada avançou apenas a primeira hora após o dia30: o indicador canónico fome>=90 passou de530às07:00 a29às08:00. Esta hora não estende a certificação do runner para31dias nem substitui a série diária; reforça a sensibilidade ao horário de abertura/decisão. Relatório `../artifacts/phases/phase-07/hourly-corrected-after30-first-hour.json`, com estado inicial exato e invariantes verificadas.

A matriz CTS corrigida mediu cinco repetições por grupo, com 540 processos medidos e 108 aquecimentos, em 100/300/1.000 habitantes e quatro orçamentos de espera. Os hashes canónicos coincidiram nos pares equivalentes, mas todos os 84 grupos de tratamento tiveram mediana positiva das diferenças relativas de CPU total para o controlo da mesma repetição, de +6,34% a +74,89%; 78 grupos também pioraram por essa métrica a soma das latências após ação. As diferenças são pareadas antes de calcular a mediana. A maior fração mediana de intenções reutilizadas foi 1,72%. Estes resultados sustentam manter o CTS opcional; não certificam aceleração.

A série corrigida de três horizontes também piorou CPU nos quatro grupos medidos cinco vezes: +19,98% a +51,27%, e latência nos quatro; a maior fração mediana de intenções reutilizadas foi 0,49%. A matriz corrigida de 3.000 completou 18 processos, com uma medição por configuração. O [relatório final](../artifacts/phases/phase-07/cts/summary-cache-results-final.txt) conserva 1.404 workers de todas as séries e versões separadas, com 1.084 comparações exatas entre tratamento e controlo, sem divergências; os totais não são combinados numa mediana de desempenho.

O perfil instrumentado v2 de 3.000 por um dia mediu CPU 74,40 s, parede 170,71 s e RSS máximo 749,65 MiB. O checkpoint/load conservou o hash do save completo de 25.797.198 bytes. É uma amostra com concorrência, incluindo aquecimento/persistência no máximo RSS; não demonstra redução geral de memória. O profiler v1 retinha uma referência no readback: v2 corrige a ferramenta, preservando ambas as medições e a ressalva.

As comparações de otimizações equivalentes mantêm hashes completos e incluem resultados de CPU desfavoráveis. Menos contextos construídos não é uma percentagem de aceleração da engine. Hardware, versões, workload e tentativas são separados; GC e custos inclusivos não são parcelas independentes para somar. Ver [BENCHMARKS](../BENCHMARKS.md).

## Executar e retomar

```sh
npm ci
npm run check
npm run headless -- --workload phase06 --population 100 --minutes 1440 --stream
npm run diagnose:food -- --population 300 --minutes 1440 --sample-minutes 60 --output artifacts/runs/phase-07/food.json
npm run profile:phase07 -- --population 300 --minutes 1440 --output artifacts/runs/phase-07/profile.json
npm run test:phase07-endurance -- --directory /tmp/blackwater07-300 --population 300 --days 30 --max-blocks 1
npm run test:phase07-endurance -- --directory /tmp/blackwater07-300 --resume true
npm run benchmark:cts -- --populations 100 --wait-budgets 0,4,16,64 --repetitions 5 --warmups 1 --horizons 1 --output artifacts/runs/phase-07/cts.json
```

O runner exige a mesma fonte/configuração e conserva o último estado confirmado. Uma sessão encerrada não executa mais trabalho automaticamente. As caches precisam de identidades estáveis do anfitrião; os exemplos de API e políticas de limpeza estão em [CTS07](CTS07.md). Para novos resultados, usar `artifacts/runs`, preservando os relatórios de fases registadas.

## Parcial e pendente

Continuam caros a validação integral por contrato, a sincronização de propriedade, cópias de mobilidade e o crescimento do histórico. O Memory Budget limita operações e caches pelos bytes declarados; não limita RSS total. Não foram adotados SoA ou outro mundo canónico. Não há GC automático dos checkpoints históricos, população inteiramente paginada ou execução paralela geral.

Em 3.000/30 dias, o save cresceu de 13,4 para 227,9 MB, cerca de 17 vezes, e o maior RSS observado foi 2.574.516.224 bytes (2.455,25 MiB). A fila terminou com 3.109 tarefas e os limites observados ficaram entre 3.075 e 3.115; uma fila controlada não resolve o crescimento do histórico. Essa limitação permanece visível mesmo com o ensaio concluído e recuperável.

Horizonte adaptativo, preparação de operações mais caras, maior benefício medido do CTS, ensaio de 3.000/90 dias e perfil Android real permanecem pendentes. Não foram desenvolvidos gráficos, animações, arte, interface de jogo nova ou física de veículos. Os módulos existentes continuam operacionais dentro dos seus limites anteriores.

Evidências: [Fase 07](../artifacts/phases/phase-07), [diagnóstico alimentar](FOOD07.md), [correções de abrigo e scheduler](PHASE07_RESIDUAL_FIXES.md), [contratos CTS/BCCS](CTS07.md) e [runner retomável](ENDURANCE07.md).
