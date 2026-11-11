# Relatório 6 — Bugs e anomalias

Estado: **PASSED**. Dias completos confirmados: **60/60**; duração lógica confirmada: 60.0000dias. Fonte: `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`.

As ocorrências abaixo distinguem resultado negativo de defeito técnico. São padrões que podem sobrepor-se, não uma contagem de bugs distintos. Erros e tentativas originais permanecem preservados; hipóteses não são correções.

## AUD08-HUNGER — ALTO / confirmado

Foram observados residentes com fome>=90.

Subsistema: resultado comportamental/económico. Janela lógica observada: 420→86820 minutos, dias decorridos 0.0000→60.0000. Entidades: "Agregado do ensaio; ver evidência específica.".

Contexto: Confirma um resultado negativo; não confirma, por si, defeito técnico ou duração exata entre observações.

Frequência/contadores: {"criticalHourlyResidentEndpoints":254598,"withOwnedFood":194,"withAffordableOpenRetail":76870,"withClosedRetail":104370,"withoutRetailStock":38023}

Evidência: {"criticalHourlyResidentEndpoints":254598,"withOwnedFood":194,"withAffordableOpenRetail":76870,"withClosedRetail":104370,"withoutRetailStock":38023}

Hipótese: Oferta, acesso, horário e preservação de ações podem coexistir. Os endpoints não demonstram uma causa única.

Interpretação: Confirma um resultado negativo; não confirma, por si, defeito técnico ou duração exata entre observações.

Reprodutibilidade: Reexecutar o coletor sobre a mesma cadeia confirmada. Replays de checkpoints só certificam os intervalos identificados nos respetivos relatórios.

Evidências estruturadas: anomalies.json.

## AUD08-BEH-01 — MÉDIO / confirmado

Adiamento noturno de refeições apesar de alimento próprio disponível; depois observa-se consumo e redução de fome.

Subsistema: mecanismo comportamental observado. Janela lógica observada: 1800→1860 minutos, dias decorridos 0.9583→1.0000. Entidades: "Aggregate; the affected70 are not individually identifiable in the40-person sample.".

Contexto: This is an observed routine/sleep delay despite owned food. That particular endpoint cannot be explained solely by absent goods or inability to pay. It does not establish that every nighttime delay is a bug, or that all1113 consumptions belong to the70 affected people.

Frequência/contadores: {"selectedTimelinePoints":2,"finalObservedCounters":null,"sampleIsProbabilityEstimate":false}

Evidência: {"reference":"behavior-cases.json","caseId":"BEH-01","actors":"Aggregate; the affected70 are not individually identifiable in the40-person sample.","originalFinding":"At logical minute1800 (06:00),70 citizens have stored hunger>=90. All70 are sleeping and all70 own edible food. At1860 (07:00), the critical count is0 after1113 confirmed edible-unit consumptions, with0 food purchases during that interval.","timelineSources":[{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/hourly.jsonl","line":24},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/hourly.jsonl","line":25}],"rules":[{"path":"packages/simulation/src/population/brains.ts","lines":[74,75,79,90,95,96,97,109,114,115,116],"scope":"Individual scoring and collective night/hazard/production precedence."}]}

Hipótese: A conclusão e os limites causais deste caso estão em behavior-analysis.json; não se infere prevalência populacional da amostra.

Interpretação: Confirma o padrão descrito, não um bug técnico nem uma justificação para recursos gratuitos.

Reprodutibilidade: Recalcular a partir dos JSONL e referências ficheiro/linha de behavior-cases.json; as regras relevantes estão citadas no caso. Uma observação não equivale a intervenção causal.

Evidências estruturadas: anomalies.json.

## AUD08-BEH-02 — ALTO / confirmado

Inundação, abrigo e ausência de reservas domésticas coexistem com fome extrema; stock regional financiável não torna a compra fisicamente elegível.

Subsistema: mecanismo comportamental observado. Janela lógica observada: 2460→6240 minutos, dias decorridos 1.4167→4.0417. Entidades: ["npc-00028"].

Contexto: The actual rules provide a physical/routine channel: hazards force shelter; flood makes the safe-home exception ineligible; absent private reserves prevent an owned meal; nighttime closure/rest extends the wait after the flood threshold clears. Positive regional stock and affordability do not certify physical eligibility. This observed sequence is consistent with the rules, but is not a controlled intervention isolating every factor.

Frequência/contadores: {"selectedTimelinePoints":8,"finalObservedCounters":{"hunger":62.1,"energy":87.75,"lastUpdateAt":6220,"activity":"socializing","activityStartedAt":6220,"activityUntil":6250,"criticalSinceAt":null,"endpointCriticalRun":0,"maxEndpointCriticalRun":47,"lastMealAt":6190,"routineMeals":4,"mealAttempts":5,"failedMeals":1,"interruptedMeals":0,"mealGapSumMinutes":5157,"mealGaps":3,"maximumMealGapMinutes":3762,"routineUpdates":628,"mealStoredHungerBeforeTotal":328.88,"mealStoredHungerAfterTotal":172.87,"mealStoredHungerReductionTotal":156.01000000000002,"activityTransitions":186,"sleepingEntries":3,"workEntries":16,"travelEntries":4},"sampleIsProbabilityEstimate":false}

Evidência: {"reference":"behavior-cases.json","caseId":"BEH-02","actors":["npc-00028"],"originalFinding":"At4740, all595 wetland residents have stored hunger100; flood is0.8364 and household nutrition is0. Sampled employee npc-00028 has168776 cents and affordable open regional food, but is sheltering; routine meals remain3, last meal2428. Flood falls below0.6 during the night; residents then sleep. At6180 (07:00) all595 are eating pending actions; at6240 (08:00) no resident remains critical. The sampled actor consumes at6190 and reaches hunger62.10.","timelineSources":[{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":35},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":50},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":51},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":73},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":91},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":92},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":97},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":98}],"rules":[{"path":"packages/simulation/src/population/brains.ts","lines":[74,75,79,90,95,96,97,109,114,115,116],"scope":"Individual scoring and collective night/hazard/production precedence."},{"path":"packages/simulation/src/population/engine.ts","lines":[209,210,335,341,415,454,469,472],"scope":"Hazards, timed completion, actual meal planning and short food-production work."},{"path":"packages/simulation/src/population/shelter-context.ts","lines":[17,18,19,20,21],"scope":"Safe-home condition rejects regional flood>=0.6/fire>=0.25; pantry owned food."}]}

Hipótese: A conclusão e os limites causais deste caso estão em behavior-analysis.json; não se infere prevalência populacional da amostra.

Interpretação: Confirma o padrão descrito, não um bug técnico nem uma justificação para recursos gratuitos.

Reprodutibilidade: Recalcular a partir dos JSONL e referências ficheiro/linha de behavior-cases.json; as regras relevantes estão citadas no caso. Uma observação não equivale a intervenção causal.

Evidências estruturadas: anomalies.json.

## AUD08-BEH-03 — ALTO / confirmado

Um residente desempregado e sem saldo permanece semanas sem consumo observado, enquanto renova atividades e tentativas falhadas.

Subsistema: mecanismo comportamental observado. Janela lógica observada: 420→86820 minutos, dias decorridos 0.0000→60.0000. Entidades: ["npc-00213"].

Contexto: The money prerequisite fails, and the existing routine keeps renewing eating attempts without obtaining food. This is active repeated failure, not a frozen scheduler task. Sparse goal allocation is an existing design limitation; the observations do not prove illegal loss of money or determine which adaptation must be implemented. Persistent unmet need and repeated no-progress work deserve high-priority investigation.

Frequência/contadores: {"selectedTimelinePoints":10,"finalObservedCounters":{"hunger":100,"energy":99.5,"lastUpdateAt":86810,"activity":"eating","activityStartedAt":86810,"activityUntil":86830,"criticalSinceAt":34222,"endpointCriticalRun":877,"maxEndpointCriticalRun":877,"lastMealAt":33782,"routineMeals":42,"mealAttempts":1822,"failedMeals":1780,"interruptedMeals":0,"mealGapSumMinutes":32757,"mealGaps":41,"maximumMealGapMinutes":3800,"routineUpdates":3858,"mealStoredHungerBeforeTotal":3434.98,"mealStoredHungerAfterTotal":1801.6,"mealStoredHungerReductionTotal":1633.3799999999994,"activityTransitions":2645,"sleepingEntries":58,"workEntries":0,"travelEntries":0},"sampleIsProbabilityEstimate":false}

Evidência: {"reference":"behavior-cases.json","caseId":"BEH-03","actors":["npc-00213"],"originalFinding":"npc-00213 is resident and alive in all1441 observations, with no job or active personal goal. Cash falls from15281 cents to0. The last observed routine meal is33782; at86820 the current meal age is53038 minutes (36.8319 days). Hunger is100, pantry empty, open regional food unaffordable. criticalSinceAt is34222 and there are877 consecutive critical hourly endpoints. Failed meal attempts rise370 at day30 to1780 at day60; routine updates rise2219 to3858 while successful meals stay42.","timelineSources":[{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":1},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":241},{"path":"audit/0ca09386-d9c5-4fed-815c-636d9a684b4c/actors.jsonl","line":120},{"path":"audit/0ca09386-d9c5-4fed-815c-636d9a684b4c/actors.jsonl","line":240},{"path":"audit/af451072-05bc-42a3-96de-cc12935203c5/actors.jsonl","line":77},{"path":"audit/af451072-05bc-42a3-96de-cc12935203c5/actors.jsonl","line":120},{"path":"audit/af451072-05bc-42a3-96de-cc12935203c5/actors.jsonl","line":240},{"path":"audit/da6bf6db-86d7-442e-b5e6-58039a34b21e/actors.jsonl","line":240},{"path":"audit/dad7269c-119a-4336-9600-695c9bb01951/actors.jsonl","line":240},{"path":"audit/2ecb0cd8-4f32-4b9d-926b-3b924db956fc/actors.jsonl","line":240}],"rules":[{"path":"packages/simulation/src/population/brains.ts","lines":[74,75,79,90,95,96,97,109,114,115,116],"scope":"Individual scoring and collective night/hazard/production precedence."},{"path":"packages/simulation/src/population/engine.ts","lines":[209,210,335,341,415,454,469,472],"scope":"Hazards, timed completion, actual meal planning and short food-production work."}]}

Hipótese: A conclusão e os limites causais deste caso estão em behavior-analysis.json; não se infere prevalência populacional da amostra.

Interpretação: Confirma o padrão descrito, não um bug técnico nem uma justificação para recursos gratuitos.

Reprodutibilidade: Recalcular a partir dos JSONL e referências ficheiro/linha de behavior-cases.json; as regras relevantes estão citadas no caso. Uma observação não equivale a intervenção causal.

Evidências estruturadas: anomalies.json.

## AUD08-BEH-04 — ALTO / confirmado

Um segundo residente, noutra região, repete privação monetária persistente e tentativas de refeição sem progresso.

Subsistema: mecanismo comportamental observado. Janela lógica observada: 420→86820 minutos, dias decorridos 0.0000→60.0000. Entidades: ["npc-00249"].

Contexto: A second actor in another region exhibits the monetary/retry mechanism. The40-person diversity sample is deterministic and non-probabilistic; it cannot estimate population prevalence. Population-wide aggregates provide the appropriate denominators.

Frequência/contadores: {"selectedTimelinePoints":8,"finalObservedCounters":{"hunger":100,"energy":99.5,"lastUpdateAt":86810,"activity":"eating","activityStartedAt":86810,"activityUntil":86830,"criticalSinceAt":36490,"endpointCriticalRun":839,"maxEndpointCriticalRun":839,"lastMealAt":35492,"routineMeals":45,"mealAttempts":1784,"failedMeals":1739,"interruptedMeals":0,"mealGapSumMinutes":34242,"mealGaps":44,"maximumMealGapMinutes":2620,"routineUpdates":3659,"mealStoredHungerBeforeTotal":3665.745000000001,"mealStoredHungerAfterTotal":1914.675,"mealStoredHungerReductionTotal":1751.069999999999,"activityTransitions":2579,"sleepingEntries":59,"workEntries":0,"travelEntries":0},"sampleIsProbabilityEstimate":false}

Evidência: {"reference":"behavior-cases.json","caseId":"BEH-04","actors":["npc-00249"],"originalFinding":"npc-00249 is likewise resident and alive throughout, with no job or active personal goal. At day60 cash is0, pantry empty, hunger100, and open stock is unaffordable. Last routine meal35492; current gap51328 minutes (35.6444 days),839 consecutive critical hourly endpoints,1739 failed meal attempts. Successful meals remain45 from day25 onward.","timelineSources":[{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":1},{"path":"audit/0ca09386-d9c5-4fed-815c-636d9a684b4c/actors.jsonl","line":120},{"path":"audit/0ca09386-d9c5-4fed-815c-636d9a684b4c/actors.jsonl","line":240},{"path":"audit/af451072-05bc-42a3-96de-cc12935203c5/actors.jsonl","line":120},{"path":"audit/af451072-05bc-42a3-96de-cc12935203c5/actors.jsonl","line":240},{"path":"audit/da6bf6db-86d7-442e-b5e6-58039a34b21e/actors.jsonl","line":240},{"path":"audit/dad7269c-119a-4336-9600-695c9bb01951/actors.jsonl","line":240},{"path":"audit/2ecb0cd8-4f32-4b9d-926b-3b924db956fc/actors.jsonl","line":240}],"rules":[{"path":"packages/simulation/src/population/brains.ts","lines":[74,75,79,90,95,96,97,109,114,115,116],"scope":"Individual scoring and collective night/hazard/production precedence."},{"path":"packages/simulation/src/population/engine.ts","lines":[209,210,335,341,415,454,469,472],"scope":"Hazards, timed completion, actual meal planning and short food-production work."}]}

Hipótese: A conclusão e os limites causais deste caso estão em behavior-analysis.json; não se infere prevalência populacional da amostra.

Interpretação: Confirma o padrão descrito, não um bug técnico nem uma justificação para recursos gratuitos.

Reprodutibilidade: Recalcular a partir dos JSONL e referências ficheiro/linha de behavior-cases.json; as regras relevantes estão citadas no caso. Uma observação não equivale a intervenção causal.

Evidências estruturadas: anomalies.json.

## AUD08-BEH-05 — MÉDIO / confirmado

Há uma ação breve de produção essencial antes da refeição do próprio trabalhador; o consumo seguinte ocorre, e o padrão não domina a fome da cidade.

Subsistema: mecanismo comportamental observado. Janela lógica observada: 9060→9300 minutos, dias decorridos 6.0000→6.1667. Entidades: ["npc-00002"].

Contexto: A transient work/meal tradeoff is observed and the production rule can outrank hunger. This episode is followed by an actual meal. It does not support ordinary work as the dominant citywide explanation or justify changing the priority blindly. The exact routine intention reason was not persisted.

Frequência/contadores: {"selectedTimelinePoints":5,"finalObservedCounters":{"hunger":64.175,"energy":89.11,"lastUpdateAt":9291,"activity":"working","activityStartedAt":9271,"activityUntil":9331,"criticalSinceAt":null,"endpointCriticalRun":0,"maxEndpointCriticalRun":7,"lastMealAt":9208,"routineMeals":12,"mealAttempts":78,"failedMeals":66,"interruptedMeals":0,"mealGapSumMinutes":8225,"mealGaps":11,"maximumMealGapMinutes":1210,"routineUpdates":515,"mealStoredHungerBeforeTotal":938.455,"mealStoredHungerAfterTotal":471.33500000000004,"mealStoredHungerReductionTotal":467.1200000000001,"activityTransitions":234,"sleepingEntries":7,"workEntries":52,"travelEntries":27},"sampleIsProbabilityEstimate":false}

Evidência: {"reference":"behavior-cases.json","caseId":"BEH-05","actors":["npc-00002"],"originalFinding":"At9180 (09:00), npc-00002 has hunger96.055 and40 units of owned nutrition while working9175–9185 at its food employer. The10-minute duration is consistent with the existing food-production exception, rather than a09:00 shift end. At9240, successful routine meals increase11 to12, pantry nutrition becomes0, and hunger is59.975. Only6 population endpoints combine critical hunger and working in the entire60-day run.","timelineSources":[{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":145},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":146},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":147},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":148},{"path":"audit/898a7960-beba-42fe-9ac9-c9e5ebb93d6e/actors.jsonl","line":149}],"rules":[{"path":"packages/simulation/src/population/brains.ts","lines":[74,75,79,90,95,96,97,109,114,115,116],"scope":"Individual scoring and collective night/hazard/production precedence."},{"path":"packages/simulation/src/population/engine.ts","lines":[209,210,335,341,415,454,469,472],"scope":"Hazards, timed completion, actual meal planning and short food-production work."}]}

Hipótese: A conclusão e os limites causais deste caso estão em behavior-analysis.json; não se infere prevalência populacional da amostra.

Interpretação: Confirma o padrão descrito, não um bug técnico nem uma justificação para recursos gratuitos.

Reprodutibilidade: Recalcular a partir dos JSONL e referências ficheiro/linha de behavior-cases.json; as regras relevantes estão citadas no caso. Uma observação não equivale a intervenção causal.

Evidências estruturadas: anomalies.json.

## AUD08-GROWTH — ALTO / confirmado

O save portátil cresceu 27.68 vezes entre as fronteiras observadas.

Subsistema: persistência. Janela lógica observada: 420→86820 minutos, dias decorridos 0.0000→60.0000. Entidades: ["world.transactions","world.life.development.receipts"].

Contexto: Atribuir estruturas exige os testes isolados de carga e composição dos checkpoints.

Frequência/contadores: {"initialBytes":13403060,"finalBytes":370947442}

Evidência: {"initialBytes":13403060,"finalBytes":370947442,"file":"persistence-analysis.json","findings":{"finalLedgerPlusDevelopmentReceiptsPageBytes":318350291,"fractionOfFinalUniqueReferencedPageBytes":0.8581711639543447,"developmentActorCountStable":true,"developmentActorPageBytesAt60":1792639,"note":"Immutable page-byte attribution, not in-memory object sizes; small initial containers may be mixed within bounded pages and have no exclusive byte total."}}

Hipótese: A leitura seletiva atribui o crescimento sobretudo ao ledger e aos recibos de development, mantendo 3.001 atores (incluindo jogador). São dados canónicos, não caches descartáveis.

Interpretação: Atribuir estruturas exige os testes isolados de carga e composição dos checkpoints.

Reprodutibilidade: Reexecutar o coletor sobre a mesma cadeia confirmada. Replays de checkpoints só certificam os intervalos identificados nos respetivos relatórios.

Evidências estruturadas: anomalies.json.

## AUD08-PERSISTENCE-COST — ALTO / confirmado

O custo total das tentativas cresceu muito mais que o avanço lógico.

Subsistema: CPU e persistência. Janela lógica observada: 420→86820 minutos, dias decorridos 0.0000→60.0000. Entidades: "Agregado do ensaio; ver evidência específica.".

Contexto: Comparar as seis janelas com a mesma infraestrutura e separar os custos de observação/persistência dos turnos. Não atribuir todo o aumento à inteligência dos NPCs.

Frequência/contadores: {"file":"performance-analysis.json","changesPercent":{"advanceCpuMs":1.9452616033429404,"advanceWallMs":0.7240932490117258,"turnWallMedianMs":5.610723181105515,"turnWallP95Ms":19.154388701684244,"turnWallP99Ms":-3.656759304670254,"attemptWallMs":96.7507359026557,"attemptCpuPercent":101.42299012253714,"checkpointWallPercent":578.4084582470291,"hashWallPercent":682.9129995051901},"phases":{"load":{"calls":5,"wallMs":68097.079252,"userMs":61409.8,"systemMs":10926.095,"cpuMs":72335.895,"maxWallMs":23448.716608},"hashAndExportMs":{"calls":66,"wallMs":780517.773876,"userMs":788562.485,"systemMs":13015.869000000002,"cpuMs":801578.354,"maxWallMs":23043.67051899992},"engine.advance":{"calls":1440,"wallMs":4330921.118647002,"userMs":4558314.162000001,"systemMs":63707.75200000001,"cpuMs":4622021.914000003,"maxWallMs":13491.512043000024},"validation":{"calls":61,"wallMs":208467.00086000044,"userMs":208565.259,"systemMs":15027.328000000001,"cpuMs":223592.587,"maxWallMs":7465.02319600014},"sourceGuardMs":{"calls":61,"wallMs":4778.85703399922,"userMs":2419.975,"systemMs":2303.759,"cpuMs":4723.734,"maxWallMs":516.903312999988},"checkpointMs":{"calls":61,"wallMs":2181580.1232090006,"userMs":2288498.949,"systemMs":144505.198,"cpuMs":2433004.147,"maxWallMs":73310.48456300003}}}

Evidência: {"file":"performance-analysis.json","changesPercent":{"advanceCpuMs":1.9452616033429404,"advanceWallMs":0.7240932490117258,"turnWallMedianMs":5.610723181105515,"turnWallP95Ms":19.154388701684244,"turnWallP99Ms":-3.656759304670254,"attemptWallMs":96.7507359026557,"attemptCpuPercent":101.42299012253714,"checkpointWallPercent":578.4084582470291,"hashWallPercent":682.9129995051901},"phases":{"load":{"calls":5,"wallMs":68097.079252,"userMs":61409.8,"systemMs":10926.095,"cpuMs":72335.895,"maxWallMs":23448.716608},"hashAndExportMs":{"calls":66,"wallMs":780517.773876,"userMs":788562.485,"systemMs":13015.869000000002,"cpuMs":801578.354,"maxWallMs":23043.67051899992},"engine.advance":{"calls":1440,"wallMs":4330921.118647002,"userMs":4558314.162000001,"systemMs":63707.75200000001,"cpuMs":4622021.914000003,"maxWallMs":13491.512043000024},"validation":{"calls":61,"wallMs":208467.00086000044,"userMs":208565.259,"systemMs":15027.328000000001,"cpuMs":223592.587,"maxWallMs":7465.02319600014},"sourceGuardMs":{"calls":61,"wallMs":4778.85703399922,"userMs":2419.975,"systemMs":2303.759,"cpuMs":4723.734,"maxWallMs":516.903312999988},"checkpointMs":{"calls":61,"wallMs":2181580.1232090006,"userMs":2288498.949,"systemMs":144505.198,"cpuMs":2433004.147,"maxWallMs":73310.48456300003}}}

Hipótese: Mais dados canónicos são percorridos, validados e preparados durante checkpoint/hash. A atribuição por fase demonstra custo; não identifica uma função CPU exclusiva nem prova leak.

Interpretação: Comparar as seis janelas com a mesma infraestrutura e separar os custos de observação/persistência dos turnos. Não atribuir todo o aumento à inteligência dos NPCs.

Reprodutibilidade: Reexecutar o coletor sobre a mesma cadeia confirmada. Replays de checkpoints só certificam os intervalos identificados nos respetivos relatórios.

Evidências estruturadas: anomalies.json.
