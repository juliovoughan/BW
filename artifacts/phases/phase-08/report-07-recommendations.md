# Relatório 7 — Recomendações para a Fase09

Estado: **PASSED**. Dias completos confirmados: **60/60**; duração lógica confirmada: 60.0000dias. Fonte: `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`.

Estas ações não foram implementadas. A prioridade final exige cruzar perfis, casos individuais e provas de recuperação.

## PrioridadeP0 apenas perante nova falha crítica — Correções críticas e integridade

Problema: Não foi demonstrada corrupção ou duplicação nas invariantes verificadas. O principal risco da próxima fase é perder estas garantias ao mexer em persistência ou retries.

Causa provável: Nenhuma causa crítica foi encontrada nesta amostra; não há justificação para uma correção preventiva de regras da engine.

Benefício esperado: Preservar igualdade integral de estado, RNG, scheduler, dinheiro, bens, contratos, identidades e recibos.

Risco: Uma mudança sem estas comparações pode duplicar efeitos ou tornar saves antigos ilegíveis.

Esforço: Baixo para conservar os testes; variável se surgir falha real.

Evidência: [prefix-equivalence.json](prefix-equivalence.json), [final60-readback.json](final60-readback.json), [recovery-10-to-11.json](recovery-10-to-11.json), [recovery-50-to-51.json](recovery-50-to-51.json). Dados: {"fullDays":60,"dailyBoundaries":61,"matchedHistoricalPrefixBoundaries":31,"prefixStatus":"PASSED","finalReadback":"PASSED","intermediateReplay":"PASSED","lateReplay":"PASSED"}

Critério de validação: Todas as futuras alterações devem conservar invariantes e provas de recuperação. Uma falha crítica nova ganha prioridade P0 com estado recuperável e reprodução mínima.

## PrioridadeP1 — RAM e dados persistentes

Problema: O save passou de 13403060 a 370947442 bytes (27.68×). Foram identificados 1007214 registos financeiros e 3144528 recibos; ledger+recibos ocupam 85.82% dos bytes de páginas finais.

Causa provável: Acumulação canónica confirmada no ledger e nos recibos, com atores estáveis; picos de materialização e retenção do runtime coexistem. Não é prova de fuga de memória.

Benefício esperado: Consolidação durável segura, consulta seletiva e eventual uso controlado do arquivo existente podem reduzir armazenamento, leitura e picos sem apagar história necessária.

Risco: Apagar recibos pode reaplicar XP/personalidade ou efeitos económicos; descarregar história pode perder dependências e auditoria. Não tratar recibos como cache.

Esforço: Alto: desenho de consolidação, migração e testes de equivalência.

Evidência: [persistence-analysis.json](persistence-analysis.json), [persistence-analysis.md](persistence-analysis.md), [daily-metrics.csv](daily-metrics.csv). Dados: {"finalTransactionCount":1007214,"finalReceiptCount":3144528,"actorCountStable":true,"payload":{"finalLedgerPlusDevelopmentReceiptsPageBytes":318350291,"fractionOfFinalUniqueReferencedPageBytes":0.8581711639543447,"developmentActorCountStable":true,"developmentActorPageBytesAt60":1792639,"note":"Immutable page-byte attribution, not in-memory object sizes; small initial containers may be mixed within bounded pages and have no exclusive byte total."},"maxRssBytes":5244928000}

Critério de validação: Comparar estados compactados/não compactados sob as mesmas ações e demonstrar idempotência, save/load e futuros iguais; medir bytes, CPU e RSS sem GC forçado normal.

## PrioridadeP1 — Rotinas e necessidades

Problema: O caso npc-00213 termina com 0 cêntimos, 1780 tentativas de refeição falhadas e 36.83 dias desde o último consumo observado. Há execução repetida, não uma tarefa congelada.

Causa provável: Escolher comer por necessidade não garante recursos para concluir. A adaptação após falha e objetivos de sobrevivência/emprego não resolvem o caso observado. Regras de noite e perigo explicam outros atrasos, não toda a privação.

Benefício esperado: Distinguir uma refeição pendente de20minutos de semanas sem consumo; reconsiderar um plano quando o próprio ator observa que não tem meios, usando oportunidades reais.

Risco: Aumentar salários, baixar preços ou forçar emprego/refeição esconderia pobreza legítima. Alterar todos os scores a partir de um caso pode prejudicar sono e trabalho.

Esforço: Médio a alto, começando por reproduções dos dois atores.

Evidência: [behavior-cases.json#BEH-03](behavior-cases.json), [behavior-cases.json#BEH-04](behavior-cases.json), [behavior-analysis.json](behavior-analysis.json), [report-03-routines.md](report-03-routines.md). Dados: {"caseId":"BEH-03","actor":"npc-00213","comparisonCase":"BEH-04","lastObservedAt":86820,"cashCents":0,"failedMeals":1780,"lastMealAt":33782,"pairedMorning":{"pairs":59,"excludesInitialStartupPoint":true,"excludesFinalUnpaired07h":true,"meanCriticalAt07":749.7118644067797,"meanCriticalAt08":177.38983050847457,"lowerAt08":52,"equalAt08":3,"higherAt08":4,"medianDeltaCritical08minus07":-573,"consumedFoodUnitsDuringThoseIntervals":110919}}

Critério de validação: Preservar o cenário sem recursos e provar ausência de comida/dinheiro gratuitos. Em cenários com alternativa real, medir adaptação e retries sem progresso, além dos pares07h→08h.

## PrioridadeP1 — CPU e persistência

Problema: Checkpoint custou 40.55 min CPU e hash/exportação 13.36 min CPU. O avanço último/primeiro período mudou 1.95%, enquanto a CPU total das tentativas mudou 101.42%.

Causa provável: Há mais dados a preparar/validar/gravar. Na sonda V8 separada50→51, propriedade/habitação/construção soma 31.95% da duração amostrada, com frames de validação; isso não é uma atribuição de CPU exclusiva dos60dias.

Benefício esperado: Reduzir passagens, cópias e regravações demonstradas; perfilar população/mobilidade/rendas sem omitir decisões. Estudar cadência de checkpoints e percursos incrementais mantendo hashes diários.

Risco: Batching ou validação seletiva incorretos podem aceitar estado inválido. Não remover validação de transações ou generalizar uma única sonda.

Esforço: Médio a alto; primeiro benchmarks equivalentes de writer/validação.

Evidência: [performance-analysis.json](performance-analysis.json), [performance-windows.json](performance-windows.json), [subsystem-costs.json](subsystem-costs.json), [recovery-50-to-51.json](recovery-50-to-51.json). Dados: {"checkpoint":{"calls":61,"wallMs":2181580.123209,"cpuMs":2433004.1469999994,"userMs":2288498.949,"systemMs":144505.198},"export":{"calls":66,"wallMs":780517.773876,"cpuMs":801578.354,"userMs":788562.4850000001,"systemMs":13015.868999999997},"windowChanges":{"advanceCpuMs":1.9452616033429404,"advanceWallMs":0.7240932490117258,"turnWallMedianMs":5.610723181105515,"turnWallP95Ms":19.154388701684244,"turnWallP99Ms":-3.656759304670254,"attemptWallMs":96.7507359026557,"attemptCpuPercent":101.42299012253714,"checkpointWallPercent":578.4084582470291,"hashWallPercent":682.9129995051901},"largestTask":["population.cohort",{"executions":1261471,"wallMs":1972819.8983309546,"maximumWallMsSinceAttachment":821.9378959999885}],"lateReplayPropertySamplePercent":31.95116114018158,"lateReplayScope":"Advance window only, including measurement hooks and cooperative setImmediate yields. Excludes checkpoint load, integrity scans and exports. Statistical wall self-time, not exact per-subsystem CPU."}

Critério de validação: Separar avanço, observação, validação, hash, checkpoint e load; comparar o mesmo payload/seed/ações, conservar resultados desfavoráveis e exigir estado futuro integralmente equivalente.

## PrioridadeP2 — Scheduler e reagendamento

Problema: 0 endpoints tinham a próxima tarefa antes do relógio confirmado. A fila diária ficou entre 3075 e 3136 tarefas. Estes dados não apontam para starvation global da fila, mas há retries ativos sem mudança de meios.

Causa provável: Um plano impossível pode ser escolhido novamente e executado corretamente pelo scheduler. A fila futura e atividades longas não são, só por si, bugs.

Benefício esperado: Acordar/reavaliar conforme mudanças realmente relevantes de recursos ou conhecimento; evitar trabalho inútil mantendo oportunidades e consequências pendentes.

Risco: Backoff indiscriminado, intervalos maiores ou reordenação temporal podem perder reações importantes e mudar causalidade.

Esforço: Médio, com testes de wakeup e fronteiras temporais.

Evidência: [behavior-cases.json#BEH-03](behavior-cases.json), [hourly-needs.csv](hourly-needs.csv), [daily-metrics.csv](daily-metrics.csv), [subsystem-costs.json](subsystem-costs.json). Dados: {"overdueNextTaskEndpoints":0,"sampledCase":"BEH-03","actorRoutineUpdatesAtEnd":3858,"finalQueue":3118}

Critério de validação: Provar que novas informações/recursos despertam o ator no momento certo, mantendo determinismo e ações em curso. Não substituir o scheduler sem evidência de defeito.

## PrioridadeP2 — Economia, distribuição e acesso físico

Problema: O casoBEH-02 observa até 595 moradores de wetland críticos durante inundação, sem reservas domésticas, apesar de alimento regional financiável. O outro extremo é falta de dinheiro com stock presente. Oferta agregada não resolve ambos.

Causa provável: Perigo/restrições físicas, ausência de reservas, horários e acesso monetário mudam a restrição dominante. Expansão física e stock não demonstram procura financiável ou lucro.

Benefício esperado: Orientar compras/reservas e decisões empresariais por informação e recursos reais; analisar barreiras de financiamento/logística antes de aumentar capacidade.

Risco: Reservas omniscientes, comida gratuita ou preços forçados mascarariam crises. Máquinas constantes não provam expansão inútil: as obras de forestry aumentaram armazenamento.

Esforço: Médio; casos controlados por restrição e desenho económico.

Evidência: [behavior-cases.json#BEH-02](behavior-cases.json), [domain-metrics.json](domain-metrics.json), [economy.json](economy.json), [domain-analysis.md](domain-analysis.md). Dados: {"caseIds":["BEH-01","BEH-02","BEH-03"],"wetlandCriticalObserved":595,"access":{"closedEndpoints":104370,"noStockEndpoints":38023,"affordableEndpoints":76870},"dailyDomains":"61 fronteiras seletivas, sem inferir presença produtiva24h a partir de07h"}

Critério de validação: Manter conservação, frete real e escassez plausível. Separar stock, procura financiável, oportunidade física e compra confirmada; não somar categorias de contexto como causas exclusivas.

## PrioridadeP3 / adiado — Funcionalidades futuras

Problema: Novos sistemas, população maior, mortalidade adicional, gráficos ou CTS generalizado aumentariam complexidade antes de tratar persistência e repetição sem progresso.

Causa provável: A complexidade adicional tornaria mais difícil atribuir crescimento, custos e resultados comportamentais; o controlo curto CTS não demonstra benefício geral.

Benefício esperado: Uma Fase09 com metas verificáveis de integridade, CPU, armazenamento e adaptação, usando estes casos como regressões.

Risco: Adia evolução de produto; não deve apagar consequências económicas emergentes nem transformar ausência de mortalidade em prova de boa nutrição.

Esforço: Decisão de prioridade, sem desenvolvimento nesta fase.

Evidência: [report-01-executive.md](report-01-executive.md), [cts-control-summary.json](cts-control-summary.json), [performance-analysis.json](performance-analysis.json), [persistence-analysis.json](persistence-analysis.json), [behavior-analysis.json](behavior-analysis.json). Dados: {"currentRunCtsEnabled":false,"optionalCtsControlStatus":"PASSED","optionalCtsControlPairs":20,"currentPriorities":["R08-02","R08-03","R08-04"]}

Critério de validação: Definir critérios das correções prioritárias e medi-los antes de autorizar expansão. Android físico, fuga de memória e benefícios gerais de CTS permanecem não certificados.
