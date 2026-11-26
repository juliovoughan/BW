# Blackwater Engine — Fase 12

O núcleo de ações está disponível no workload opt-in `phase12`. A compra de comida de NPC usa a mesma fila e o mesmo contrato quando vem do objetivo pessoal, da rotina preventiva ou da recuperação. O contrato combina conhecimento do destino, aproximação física, orçamento doméstico, horário, stock, validade e capacidade. A transferência de lote, o débito e a conclusão da intenção são confirmados juntos. [Contrato](action-contract.md) · [Arquitetura](architecture.md)

Refeições, deslocação, trabalho, descanso, abrigo e interações representativas com pessoas e objetos também passam pela fila. O scheduler existente continua responsável pelo tempo lógico. Os testes cobrem deduplicação, prioridade, interrupção de conversa por abrigo vital, conclusão de refeição já iniciada, desvio para compra durante a ida ao trabalho e restauração de uma viagem pendente. [Ciclo de vida](intent-lifecycle.md) · [Interações](interaction-foundation.md) · [Regressões](bugs-fixed.md)

## Comparação de um dia

Foram executadas as duas variantes para 10, 100, 300, 1.000 e 3.000 habitantes. Os controlos iniciais partilhados coincidem por população. Cada valor vem de uma única execução por variante. O CPU abaixo cobre os avanços horários observados. RSS é o máximo do processo. [Dados brutos e metodologia](pilot-provenance.json) · [Série por população](pilot-comparison.csv)

| 3.000 habitantes durante um dia | Fase 11 | Fase 12 |
| --- | ---: | ---: |
| Pernas aceites | 4.159 | 4.254 |
| Pernas com primeiro movimento físico | 4.126 | 4.233 |
| Refeições de inventário ou despensa | 4.136 | 4.212 |
| Observações horárias com fome ≥90 | 0/72.000 | 0/72.000 |
| Fome média na última observação | 53,54 | 52,96 |
| CPU dos avanços | 110,31 s | 123,37 s |
| p95 dos avanços de uma hora | 17,46 s | 19,70 s |
| RSS máximo | 767 MiB | 868 MiB |
| Save portátil | 26.426.529 B | 30.303.744 B |

A Fase 12 usou mais 11,8% de CPU e iniciou mais 2,6% de pernas com movimento neste ensaio. Cada residente tinha 0,73 intenções vivas em média no fim, com p95 de 2. O máximo observado ao longo do dia foi 4. O save também guarda estados terminais recentes e pré-requisitos referenciados. [Dados de filas e amostras horárias](pilot-3000.json)

## Validação do código

`npm run check` confirmou **735 testes em 111 ficheiros**, TypeScript, validação do conteúdo e build. Os 32 testes da fase cobrem o contrato financeiro, observação de stock, alternativa conhecida no runtime, fila e consequências reais, além de migração e continuidade de intenção em viagem através de save portátil e checkpoint. [Log final](checks.log) · [Testes novos](tests.md)

## Replays e planeamento

O replay de Wetland começa no mesmo checkpoint histórico nas duas variantes. As observações críticas passam de 1.106 para 737 em 14.280. O alívio inicial chega duas horas mais cedo e voltam a aparecer 18 casos críticos às 07h do dia seguinte. O replay encontrou também uma sequência trabalho–mercado criada pela retoma curta. No replay do antigo ciclo casa–mercado, a série focal de 52 pernas não se repetiu em nenhuma das variantes atuais. [Replays e rastreios](replays.md)

Em 300 habitantes por um dia, passar do limite de uma ação preparada para três reduziu as avaliações completas de 8.703 para 8.493 e os primeiros movimentos físicos de 337 para 300. O CPU dos avanços passou de 9,27 s para 7,23 s e a fome crítica horária ficou em zero nos dois casos. As variantes executaram trabalho diferente e cada valor provém de uma execução paralela ao ensaio principal. [Dados do teste de preparação](pilot-planning-1-vs-3-300.json)

## Limites da integração

A migração mantém os workloads antigos disponíveis e converte estados pendentes quando se pede `phase12`. Contratação, conselho, encontros sociais autónomos, arrumação doméstica e ordens do jogador ainda possuem entradas diretas. As variantes 1 e 3 de preparação podem ser medidas por separado. A economia de planeamento e os formatos de fila por distância carecem de validação própria. [Migração](migration-report.md) · [Auditoria de caminhos legados](legacy-bypasses.md) · [Lacunas](bugs-open.md) · [Fase 13](recommendations-phase13.md)
