# Fase 09 — progresso confirmado até ao dia 7

O ensaio FINAL de 3000 habitantes tem **7/30 dias completos confirmados**, estado **INCOMPLETE**. Esta fotografia não certifica os 30 dias. O ensaio FINAL de 1000 habitantes/1 dia terminou PASSED. A retoma do mesmo mundo em 16/11 está ativa; os seus custos ainda não encerrados não estão contabilizados abaixo. Nenhum código operacional foi alterado nesta análise.

Runtime congelado: commit `49f494c7653925e73d76541c1f987fc732b5c115`, SHA `be00288d9ecbd5f8369964cc1385f439b2ec503a4e817641f1f452d9bb2808cd` (184 ficheiros). Seed `phase06-endurance-v1`, workload `phase09`, recovery=true, blocos 1440 min, turnos 60 min. CTS desligado; journal e caches computacionais não instanciados. Node 24.19, quota 2 CPU, container 8 GiB, heap 5120 MiB; a identificação dos hosts/épocas está nos environment*.json.

As verificações finais registadas passaram: **610 testes/88 ficheiros**, TypeScript, conteúdo e build (`checks/final-revision-checks.*`). Não foram repetidas durante a simulação principal. Agregação exclusivamente dos metadados da cadeia confirmada: 169 pontos horários no mundo 3000,8 fronteiras diárias incluindo início; nenhum payload de checkpoint foi lido ou hidratado.

## Trajetória confirmada

Todas as fronteiras diárias ocorrem às 07 h lógicas. Fome é o valor armazenado; produção e consumo são deltas dos contadores canónicos. CPU é apenas a fase instrumentada de avanço; checkpoint e exportação estão separados nos JSON.

| Dia | Residentes | Empregos | Fome média | Fome ≥90 | Produção/dia | Consumo/dia | CPU avanço (s) | Save (MiB) | Fila pendente |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 3000 | 1835 | 26.66 | 0 | — | — | — | 12.78 | 3114 |
| 1 | 3000 | 1841 | 53.51 | 0 | 1898 | 4128 | 190.2 | 24.69 | 3114 |
| 2 | 3000 | 1816 | 71.32 | 0 | 1898 | 4929 | 173.4 | 33.65 | 3144 |
| 3 | 3000 | 1809 | 78.35 | 595 | 3018 | 4869 | 215.1 | 40.96 | 3140 |
| 4 | 3000 | 1811 | 82.87 | 644 | 3008 | 4630 | 166.1 | 49.20 | 3142 |
| 5 | 3000 | 1815 | 89.14 | 1407 | 4614 | 5203 | 439.3 | 59.98 | 3140 |
| 6 | 3000 | 1816 | 88.22 | 1175 | 5204 | 5365 | 422.2 | 68.40 | 3142 |
| 7 | 2984 | 1821 | 84.72 | 1026 | 5448 | 5345 | 547.5 | 76.28 | 3134 |

Último ponto recuperável desta fotografia: relógio 10500, revisão 1970872, hash `ec52c27cc0cc11df6b04814a0e5cfbeec27a9407406f0967679f3ac00032f5ed`. Os 16 residentes a menos correspondem às 16 saídas canónicas; os 3000 registos de identidade permanecem preservados. Não existe neste recorte evidência de falha de integridade; a ausência de erro registado não substitui a conclusão do alvo prolongado.

## Alimentação e comportamento observados

- O dia 7 termina com 1026/2984 residentes (34,38%) com fome ≥90, média 84,724. O contador canónico confirma 34469 consumos acumulados, 25088 unidades produzidas e 25336 compras. A produção do dia 7 (5448) superou o consumo (5345), após défice nos seis dias anteriores. Esta comparação isolada não demonstra conservação nem disponibilidade individual: existem inventários iniciais, ingredientes, importações e distribuição regional.
- Há forte oscilação intradia: no sétimo intervalo, às 09 h a fome média era 89,03 com 1977 críticos; às 17 h era 53,68 com 273 críticos; às 07 h seguinte voltou a 84,72 com 1026 críticos. O maior número de críticos do último dia coincide com a manhã, antes do principal fluxo de refeições. Portanto, o endpoint diário não representa a fome durante todo o dia.
- A desigualdade regional é mensurável às 07 h finais: town 371/595 críticos e wetland 507/595, ambas com pão no retalho igual a 0; coast 15/604 críticos e 28 pães; forest 66/595 e 148 pães; island 67/595 e 140 pães. Todas as lojas têm farinha (1175–1274 unidades). Isto sustenta investigar capacidade e distribuição locais, sem provar isoladamente a causa de cada falha. O indicador económico declara necessidade física 4741,422/dia, procura financiável 8056,422/dia e potencial 7296/dia; não são refeições confirmadas.
- Entre os 1026 críticos finais, o observador classifica 878 sem comida no retalho regional e 148 com capacidade de pagar comida num estabelecimento aberto; 11 têm refeição própria. Estes atributos podem sobrepor-se e são instantâneos. Não provam que 148 atores tenham ignorado uma refeição executável. Existem 976 críticos a trabalhar às 09 h e 792 a dormir às 06 h, mas a concorrência de atividades não basta para classificar uma decisão como bug.
- Os 20 cidadãos da amostra determinística registam 9–14 refeições de rotina ao longo dos 7 dias. Os exemplos de wetland exibem intervalos máximos entre refeições 3690–3830 minutos; `npc-00213` tem 9 refeições, fome 94 final e máximo 47 endpoints horários críticos consecutivos. A seleção é estratificada, não uma amostra aleatória; não extrapolar estas durações a toda a população. O maior período observado em toda a população é 72 endpoints críticos consecutivos no ponto final. Os endpoints são amostras, não medição fisiológica contínua.
- `npc-00026` está a comer no ponto final, mas começou a ação apenas em 10498 e termina em 10518; não é evidência de tarefa presa. O último consumo observado foi 8182. As 11 pessoas críticas com comida própria e os pequenos grupos com atividade eating durante a noite são casos a acompanhar; não há evidência suficiente, neste conjunto de metadados, para identificar a mesma pessoa presa durante várias horas.

## ARP e limites das contagens

Há 40631 falhas estruturadas acumuladas, 44241 planeamentos, 114442 nós pesquisados, 81929 avaliações de repetição evitadas, 26278 reativações e 11551 conclusões registadas. São contadores de operações/episódios, não quantidades de cidadãos atuais. `actorCount=3000` significa todos os registos persistentes de recuperação, incluindo os já concluídos; não significa 3000 atores ativos ou presos. `blocked=39115` e `ready=5126` também não são grupos atuais disjuntos. Ciclos detetados=0 e paragens por orçamento=0 não demonstram que toda recuperação tenha sucesso económico.

O observador apresenta 40675 notificações de rotina falhadas e 34425 consumos atribuídos, contra 34469 consumos canónicos (44 notificações ambíguas). As notificações não são transações únicas certificadas nem sinónimo do contador ARP. A alimentação real é aferida pelo contador canónico. O defeito histórico v1 de cardinalidade de actorIds não é classificado como ativo neste runtime; `diagnosticAnomalies=[]`.

## CPU, RAM e persistência

Os dois processos encerrados do mundo 3000, ambos de 13/11, somam 2362,809 s de CPU e 2308,338 s de parede (38,47 min); incluem inicialização, restauro, persistência e observação. O processo ativo de 16/11 não entra nessa soma. O primeiro dia decorreu parcialmente em concorrência com verificações; estes valores descrevem o custo da execução, não uma comparação de velocidade entre versões ou hosts. No mundo 1000/1 dia foram 57,740 s de CPU/65,790 s de parede e RSS máximo 379,29 MiB.

O avanço do dia 7 custou 547,507 s de CPU/534,901 s de parede, contra 166,069 s de CPU no dia 4. Nesse mesmo período aumentaram falhas e deslocações: não atribuir toda a subida a leak ou ao ARP sem controlar a carga. No dia 7, o scheduler atribui 264,382 s de parede a mobility.person (18750 tarefas), 189,365 s a population.cohort (24136 tarefas), 36,535 s a recovery.cohort (12355 tarefas) e 16,996 s a property.rent (3000 tarefas). São tempos inclusivos sobrepostos; não somar com os tempos do resolver. Dentro do resolver, property tem 129,059 s inclusivos; mobility tem 262,381 s, incluindo 113,270 s de chamadas aninhadas. A instrumentação por subsistema mede parede, não CPU exclusiva.

Nos 168 turnos confirmados até ao dia 7: mediana 5,722 s, p95 47,076 s, p99 94,429 s, máximo 104,638 s. Estas estatísticas descrevem uma única trajetória, com processos diferentes; não são medianas de benchmarks independentes. Apenas no dia 7: 24 amostras, mediana 13,069 s, p95 93,826 s; p99 não reportado por insuficiência de amostras. O GC dos processos encerrados somou 59,001 s, com pausa máxima 520,836 ms; não adicionar este tempo ao CPU como categoria exclusiva.

O RSS máximo lifetime observado foi 1425,766 MiB (1.495.023.616 bytes), pico diário amostrado 1413,0 MiB e heapUsed máximo amostrado 753,54 MiB. A amostragem pode perder picos síncronos. O save portátil cresceu de 13.403.579 para 79.988.781 bytes (+66.585.202; 5,97 ×). O endpoint do dia 7 custou 24,057 s de CPU em checkpoint e 7,567 s de CPU em exportação/hash; o checkpoint reutilizou 1624 segmentos e escreveu 425. Estes bytes portáteis não medem toda a ocupação física dos checkpoints retidos. O Memory Budget reporta pico contabilizado 20 MiB, que não é o RSS real do processo. A fila diária ficou entre 3114 e 3144 tarefas e termina 3134; o máximo intraprocesso foi 4545. Este prefixo não revela crescimento diário ilimitado da fila.

## Questões a acompanhar sem alterar a engine

1. ALTO, confirmado como comportamento: fome matinal e desigualdade regional persistem apesar da resposta produtiva. Causa individual ainda inconclusiva; distinguir stock, horários, meios privados e informação disponível.
2. ALTO, confirmado como custo: tempo diário e tamanho persistente aumentam já no primeiro bloco de 7 dias. Os dados atuais apontam sobretudo mobilidade/população e trabalho aninhado de propriedades; ainda não há medição controlada que atribua uma causa única.
3. MÉDIO, a investigar: períodos longos entre refeições nos cidadãos de wetland e críticos com alimento próprio. Não há prova de tarefa presa nem de impossibilidade estrutural a partir do snapshot isolado.
4. Limitação de medição: notificações de rotina não representam ações físicas únicas. Conservar os 44 casos ambíguos e usar consumo canónico; não reutilizar o diagnóstico v1 como bug novo.

Nenhuma correção operacional é proposta para aplicação automática nesta análise. A prioridade é concluir e verificar a retoma do mesmo mundo, atualizando as séries e observando se a resposta económica persiste.

## Evidências e reprodução

Dados: `run-data-day7/{endurance,daily-metrics,hourly-needs,performance,memory,persistence}.json`, `daily-metrics.csv`, `day7-behavior-summary.json`, `day7-sample-citizens.csv`, `trajectory-3000-e4f52a93-a3b9-4b7f-8fa1-1de29ab9f48a.svg`. O relatório usa somente a cadeia confirmada do manifesto; os registos não confirmados da tentativa ativa ficam excluídos. Os JSON incluem os hashes das fontes e limites de metodologia. A fotografia foi preservada em `run-data-day7/`, com inventário de hashes em `snapshot-manifest.json`; atualizações futuras de `run-data-final/` não alteram estes resultados. Os comandos abaixo geram uma nova agregação da cadeia atual em `run-data-refresh/`; não sobrescrevem a fotografia histórica de sete dias.

```sh
python3 -B tools/report/phase09.py --directory /workspace/blackwater09-runs/main-1000-final-1d --directory /workspace/blackwater09-runs/main-3000-final-30d --output-directory artifacts/phases/phase-09/run-data-refresh --scenarios artifacts/phases/phase-09/scenarios-10-100-300.json
python3 -B tools/report/phase09-plots.py --directory artifacts/phases/phase-09/run-data-refresh --output-directory artifacts/phases/phase-09/run-data-refresh
```

A versão v1 (`da2b19c`, SHA `987fc8…`) foi interrompida deliberadamente após 4,2083 dias; a intermédia (`8d6742e`, SHA `35ffb7…`) terminou apenas 1 dia. São tentativas separadas, não acrescentam dias a este ensaio FINAL e não devem entrar em medianas conjuntas. Os relatórios históricos das fases anteriores permanecem intactos.
