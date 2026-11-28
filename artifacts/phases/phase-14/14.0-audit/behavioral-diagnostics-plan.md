# Plano de diagnóstico comportamental — 14.0 → 14.1

Estado deste documento: **plano preparado; replays 14.1 NOT RUN**. Escopo autorizado em 14.0: ler fontes, verificar a existência de evidências e preparar diagnóstico, sem corrigir comportamento. A conclusão de 14.0 não autoriza executar 14.1. Requisitos: `BW14-DIAG-001`, `BW14-DIAG-002`, `BW14-ARP-001`, `BW14-DIAG-003`.

## Referência reproduzível

Inspeção em 2026-11-28, checkout `e84bfdf94d3ff46f2df010ca7a8cdc13e90352ef`. Código operacional final da Fase 13: `545c0c1072ca219aef3f9240a75934e485afb432`; referência histórica de implementação: `e9b564253fa35ee2a5999fc4c3cebb094687852d`.

A leitura atual de `sourceProvenance()` encontrou 214 ficheiros, `runtimeDirty:false`, SHA-256 do runtime `2509b76eed12a2fa2b18dc12119d5301bd6cf979b7a5c1284f6e40b190ffc6af`. Esta é a identidade usada na matriz final e em `matched-initial-state.json`. O registo da matriz contém commit `e9b5642` com dirty=true; não se deve ocultar isso nem atribuir-lhe a proteção final apenas pelo nome do commit. O fingerprint coincide com o runtime final limpo de `545c0c1` e com o checkout atual. As evidências anteriores à proteção estão separadas em `phase-13/pre-hardening`.

Seeds finais da Fase 13, sem substituição por sementes novas: `phase06-endurance-v1`, `phase13-coast`, `phase13-forest`, `phase13-wetland`, `phase13-island`. Matriz histórica: 300 residentes, 3 dias, avanços não interrompíveis de 60 minutos, profundidades 1/3/5; o controlo `phase12` usa 3. Não extrapolar esses resultados para 3.000 residentes ou para o dia 4.

## BW14-DIAG-001 — Deslocações

**Confirmado no histórico:** a soma de primeiros progressos físicos das cinco seeds passou de 6.917 em `phase12` a 8.148 em `phase13`/profundidade 3, aumento de 1.231 (17,80%). Fonte: [resumo](../../phase-13/phase-summary.md), [dados finais](../../phase-13/planning-depth-comparison.json) e [agregação](../../phase-13/performance.json). São pernas observadas com movimento, não jornadas completas, não retornos completos casa–trabalho–casa e não uma amostra de 3.000 residentes.

O [observador da Fase 12](../../../../tools/audit/phase12-observer.ts) incrementa `movement.startedMovement` na primeira `mobility.progress`/`mobility.arrive` com progresso positivo, deduplicando por ator/`journey.sequence`. Percursos que atravessam a fronteira de uma janela podem ter admissão e primeiro movimento em períodos diferentes. O [observador da Fase 11](../../../../tools/audit/phase11-observer.ts) já decompõe admissões/chegadas/cancelamentos por `home|work|shop|training|social|other`, metros, minutos, taxas e `foodStop`.

Identificadores disponíveis:

| Camada | Campos realmente existentes | Limite da ligação histórica |
| --- | --- | --- |
| Mobilidade | `id`, `sequence`, `actorId`, `purpose`, origem/destino, `startedAt`, `eta`, progresso, `foodStop` | O mapa de jornadas por ator não é um diário integral de todas as pernas antigas. |
| Action Queue | `intent.id`, `source`, `type`, `targetId`, `parentIntentId`, `dependsOn`, timestamps, `attempts`, suspensão | `ActionIntent` não possui uma chave universal persistente de jornada ou objetivo pessoal. |
| ARP | `failure.id`, `sourceGoalId`, objetivo, `lastDecision.failureId`, rota e `retryAt` | Nem toda intenção de rotina/PNS está ligada a um objetivo ARP. |
| Recibos alimentares | Estado da família, compra/quantidades/gastos e transações confirmadas | Não existe nos dados agregados uma chave universal recibo↔intenção↔jornada. |

`ActionEngine.startJourney` confirma a fila ativa e os comandos de mobilidade na mesma resolução. Isso permite observar a correlação por ator, revisão, instante, intenção ativa e jornada nesse commit; não autoriza reconstruir todas as ligações depois de podar os resultados. Atribuições ambíguas devem ficar como `UNATTRIBUTED`.

Há rastreios focais de 24 horas para `npc-00087` (Forest) e `npc-00723` (Wetland) em [replays da Fase 12](../../phase-12/replays.md). São suficientes para reproduzir aqueles casos, não para decompor retrospectivamente as 8.148 pernas da cidade inteira. O caso de 52 pernas casa–mercado pertencia a uma revisão anterior ao complemento de lotes; não o apresentar como defeito confirmado do runtime atual.

**Hipóteses abertas:** mais turnos concretizados; antecipação de trabalho; mais refeições/visitas necessárias; compras menores mais frequentes; repetição trabalho–mercado perto de `retryAt`; falha de consolidação; diferença de contagem em fronteiras. Nenhuma foi estabelecida como explicação única do aumento.

**14.1 deverá medir:** por seed/dia/região/ator/cérebro, jornadas admitidas, pernas com primeiro progresso, chegadas, cancelamentos, distância, custo, destino/finalidade, intenções causadoras e retomadas; sequências alternadas com tolerâncias de 0/1/5 minutos; tempo até trabalho efetivo ou refeição após a chegada. Separar percursos úteis, falhas físicas, substituições legítimas e repetição sem progresso. Não chamar desperdício a todo aumento.

## BW14-DIAG-002 — Alimentação e pico do dia 4

Fontes disponíveis: [early-hunger](../../phase-12/early-hunger.md), `phase-12/endurance-daily-observations.csv`, `phase-12/matched-first-four-days.csv`, `phase-12/control-phase11-3000-4d.json`, [investigação PNS da Fase 13](../../phase-13/pns-coverage-investigation.md) e os testes `tests/action12-trade.test.ts`/`tests/action13-food.test.ts`.

Seed do pico: **`phase06-endurance-v1`**, população 3.000. Origem lógica 420 (07:00); dias 3 e 4 terminam em 4.740 e 6.180. Fase 12: 29.096/72.000 observações horárias críticas no dia 4 (40,41%), contra 18.862/72.000 no controlo posterior `phase11` no mesmo runtime. Não confundir este controlo com as 19.071 observações do histórico de lotes mais antigo. O controlo de quatro dias acaba antes do quinto e não valida a Fase 13. Comparar primeiro a fome armazenada, tal como era amostrada no censo horário. Qualquer projeção da fome no instante preciso deve aparecer em série própria, com o método e a diferença de cobertura documentados.

No dia 4 histórico de lotes versus Fase 12: unidades produzidas 3.018/3.024, compradas 3.002/3.013, recibos 2.867/1.080, unidades por recibo 1,05/2,79, despensa final 145/1.116. A inundação observada de Wetland era igual nos quatro percursos; 9.791 das 10.025 observações críticas adicionais da comparação histórica ficaram fora de Wetland. Isto justifica investigar distribuição, horários e quantidade; não prova, sozinho, causalidade da compra maior.

Percurso a observar, sem o alterar:

1. PNS em `food/provisioning.ts`: horizonte, fome, acesso temporal a despensa, lotes físicos e consumo proposto na mesma transação.
2. HBP em `food/budget.ts` e FPS em `food/household-provision.ts`: compromissos, dinheiro disponível, preço, capacidade e proposta.
3. Pedido/Action Queue em `population/engine.ts` e `actions/engine.ts`: origem, alvo, quantidade explícita ou qualitativa, abordagem e suspensão.
4. Contrato `actions/buy-food.ts`: nova leitura de stock/horário/FEFO e orçamento; `phase13` + origem PNS + quantidade não explícita revalida o horizonte no checkout.
5. Resolvedor: valida e confirma transferência, débito e recibos; só alimento possuído pode cobrir uma refeição futura.

**Mecanismo local demonstrado no histórico:** com fome, saldo, stock, preço de escassez e validade iguais, a necessidade diária por omissão cotava três pães; o défice curto revalidado cotava um. O teste real de despacho PNS confirma uma transferência e um débito. Outro teste mantém cotação de três apesar de uma compra futura de dois em fila; após adquirir fisicamente um, passa a dois.

**Não demonstrado:** fração do pico populacional causada por esse mecanismo; suficiência para recuperar cinco dias; dupla subtração em produção. O pré-planeamento desconta o consumo ainda proposto no mesmo conjunto de comandos; o checkout usa lotes que já refletem efeitos confirmados e não passa esse desconto adicional. Uma leitura superficial dos dois percursos não demonstra que a mesma unidade foi descontada duas vezes.

14.1 deve registar por cotação/execução os lotes carregados/despensa, disponibilidade/validade no instante de uso, consumo pendente, horizonte PNS e revalidado, necessidade descoberta, quantidade pedida/cotada/comprada/consumida, orçamento/compromissos, stock, preço, horários e IDs de efeito. Registar a transição de estado antes/depois; não apenas totais finais. Comparar distribuição por comprador e residência e fome por hora, não só 07:00.

## BW14-ARP-001 — Falhas repetidas e informação em falta

[Auditoria histórica](../../phase-13/arp-investigation.md) e [dados](../../phase-13/arp-failure-breakdown.json): falhas 36.911→55.158; repetições 24.279→42.808; falhas não repetidas 12.632→12.350. A diferença de 18.247 falhas acompanha mais 18.529 repetições, mas uma tentativa física repetida pode ser legítima.

Foram recuperados 35.663 IDs de falha da Fase 12, **64,656%** do total; 19.495 motivos permanecem desconhecidos. A Fase 11 tinha 31 fronteiras diárias e a Fase 12 16 fronteiras a cada dois dias. O histórico por ator tem capacidade limitada. `reasonLowerBounds` são mínimos observados; zero `ROUTE_BLOCKED` observado na Fase 12 não demonstra inexistência desse motivo.

Existem razão, alvo, `repetitions`, `retryAt`, `condition`, prioridade, `sourceGoalId`, objetivo ainda pendente e última decisão na memória ARP. A suspensão da intenção possui seu `retryAt`, dependências, evidência e tentativas. Em Fase 13 há observação opcional de comandos aceites e decisões por motivo em `recovery/diagnostics.ts`, com CPU fornecido pelo anfitrião. Os agregados não guardam uma sequência integral por falha ou cada evento de retoma.

14.1 deve produzir um diário limitado por motivo e amostra focal: falha realmente observada → commit da memória/suspensão → prazo ARP e prazo da intenção → evidência elegível recebida → retoma/suspensão preservada → tentativa física → resultado. Correlacionar o mesmo ator/alvo/motivo/condição e distinguir repetição da mesma falha, nova intenção e recuperação bem-sucedida. Guardar contagens completas por motivo sem depender de retenção posterior dos seis últimos registos.

**Lacuna populacional:** a matriz final 300/3 dias encontrou apenas uma falha no controlo e zero na Fase 13. Isto não valida a correção do padrão de 55.158 falhas do ensaio de 3.000/30 dias.

## BW14-DIAG-003 — Desenho da comparação futura

1. Após autorização explícita de 14.1 e preflight, reproduzir as seeds históricas sem mudanças de balanceamento.
2. Separar A/B desde a criação (3.000 residentes, até **pelo menos dia 5**, mesmos comandos e intervalos) de branches de um checkpoint comum antes do pico. A primeira mede trajetórias; a segunda limita divergências prévias.
3. Conservar `phase12` como controlo e selecionar `phase13` explicitamente, profundidade 3, cache quente padrão, CTS desligado. Não tratar profundidade de cálculo como número de ações heterogéneas executadas.
4. Revalidar as regras existentes com testes dirigidos e só então escalar. Uma intervenção varia uma restrição por vez e mantém dinheiro, bens, FEFO, horários, urgência, conhecimento e stock reais.
5. Confirmar o restauro sem migração contra todos os bytes/hash; registar separadamente migração para outro workload e o seu novo hash. Não normalizar saves finais distintos para fabricar determinismo.
6. Uma única engine operacional por processo; variantes sequenciais, saídas novas, metadados de versão e armazenamento suficientes. Reusar blobs imutáveis, nunca copiar saves completos por hora.

**Bloqueios instrumentais atuais:** `phase13.ts` fixa 300 residentes e três dias; `phase07-endurance.ts` só lista workloads até `phase12`; `phase12-run.ts` aceita apenas `phase11|phase12`; `phase12-checkpoint-replay.ts` aceita fonte `phase11`, destino `phase11|phase12`, máximo 24 horas. Não existe nesses CLIs o comando prometido de replay 3.000/5 dias em `phase13`. `headless.ts` aceita os dois workloads e população/duração, mas só fornece resumo final; não substitui a instrumentação e retoma por etapas do diagnóstico. Preparar essa adaptação de ferramentas é trabalho de 14.1, não foi executado em 14.0.

Critério de encerramento diagnóstico: série comparável até dia 5, integridade/restauro, decomposição das pernas com denominadores e IDs, atribuição alimentar por estágios, cobertura explícita de motivos ARP e hipóteses classificadas como confirmadas, rejeitadas ou inconclusivas. Não exigir melhora comportamental para aprovar o diagnóstico nem iniciar as correções de 14.2 automaticamente.
