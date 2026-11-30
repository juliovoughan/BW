# 14.2 — Revisão técnica externa

**Validação técnica COMPLETE.** Aprovação externa pendente. O controlo é `4e41e247307bcb4fbff88925186d237998bc1c6c`, a primeira candidata é `ab59562bd0cfdd34e0582e80a0c44eaf17a10ea4` e a candidata que inclui a correção de continuidade é `c9aae2639fbb61797444c1e4bbf59358d93d3158`. As diretivas e o histórico de revisão GPT/Claude permanecem na raiz. [Desenho](experiment-design.md) · [Diretivas](../../../../Diretivas%20de%20revis%C3%A3o%20externa%20%28Claude%29)

## Correção demonstrada

Uma observação à hora 4.779 confirmava stock cuja primeira unidade FEFO vencia em 4.800. O prazo original de tentativa era 4.808. A observação antiga exigia apenas 20 minutos úteis e removia a suspensão, apesar de a mesma unidade falhar o contrato mínimo de checkout e refeição. Com a correção, a observação local para uma suspensão por stock no workload `phase13` incorpora o minuto de checkout já exigido pelo balcão. O teste insere ainda uma unidade mais fresca por trás da unidade a expirar. A fila espera enquanto a unidade à frente permanece e retoma ao observar a oferta útil. O saldo muda uma única vez, a validade é preservada e o registo ARP anterior continua presente. [Teste em falha](fefo-before.log) · [Teste corrigido](fefo-after.log)

As informações recebidas à distância continuam a ser crenças do ator. Uma aproximação, atraso ou concorrência posterior continua sujeita a validação física. O orçamento, a cotação explícita, o horizonte PNS, a produção, a fisiologia, os horários e os workloads históricos conservam os contratos exercitados. A prova dirigida confirma os prazos 451/661 no modo histórico e 661/661 com coordenação, sem nova implementação desses prazos.

## Continuidade portátil e Wetland

Dois restauros do controlo histórico chegaram ao dia 5 com o mesmo tamanho, RNG, scheduler e valores, mas hash diferente. Reordenar a propriedade `targetId` em 11 objetivos reconstruiu exatamente o hash divergente. Antes da correção, uma procura por local de trabalho sem resultado podia criar a chave com valor `undefined`, que o formato portátil omitia. A candidata só introduz `targetId` em `phase13` quando há um alvo real. A regressão com o motor de objetivos demonstra igualdade dos bytes após retoma e aquisição do mesmo alvo. [Prova urbana](wetland/autonomy-order-proof.json) · [Teste antes](portable-order-before.log) · [Teste depois](portable-order-after.log)

Em Wetland, a inundação bloqueou diretamente o acesso a despensas com alimento válido e a deslocação a retalho abastecido. Após a reabertura, 233 compradores receberam um pão cada na primeira hora. Dois retries focais falharam depois de compras concorrentes esgotarem as reposições entre a retoma e o checkout. Esses casos seguem as regras de conservação e não demonstram o defeito FEFO da regressão dirigida. Mantivemos os modelos de inundação e abastecimento. [Diagnóstico](wetland/README.md) · [Compras confirmadas](wetland/confirmed-retail.json)

## Evidência dirigida

| Requisito | Estado para o escopo 14.2 | Prova |
| --- | --- | --- |
| BW14-FOOD-001 | VERIFIED | Diagnóstico focal Wetland, caso FEFO antes/depois, matriz comparável com metas aprovadas. A incidência populacional do caso limite continua por demonstrar. |
| BW14-FOOD-002 | VERIFIED | Quantidades 1/2/3 explícitas, comparação qualitativa 3→1, reduções por stock/capacidade/orçamento, conservação, FEFO, compra e consumo singular, continuidade portátil. |
| BW14-ARP-002 | VERIFIED | Prazos, retoma causal, alternativa conhecida com movimento físico, prioridade 3 sem ARP, persistência, compra singular e não regressão populacional. |
| BW14-QUEUE-004 | Falha de retenção reproduzida | Na sonda, a meta de abastecimento completou após perder a referência porque já possuía o alimento adquirido. O reparo geral continua reservado à 14.3. |

Os 40 testes dirigidos de recuperação e alimentação passaram com a primeira candidata. Os nove testes dirigidos de continuidade, objetivos e recuperação passaram com a revisão seguinte. Os pilotos compararam processos com observação compactada, paragem no dia 1 e retoma frente ao avanço contínuo sem observação. Os hashes, bytes e commits de checkpoint coincidiram nos pilotos de 20 residentes. [Piloto controlo](runner-pilot.json) · [Piloto da primeira candidata](candidate-pilot.json) · [Piloto da candidata final](candidate-final-pilot.json) · [Matriz](matrix.json) · [Fila](queue-retention.json)

Os cinco pares de 300 habitantes por seis dias da primeira candidata igualaram os hashes finais do controlo. A seed histórica apresentou 2.507 observações de fome crítica em 43.200. As outras quatro apresentaram zero em ambos os braços, pelo que a sua sensibilidade ao problema de fome ficou por demonstrar. Estes ensaios são medições da primeira candidata. A matriz final conserva os controlos e repete braços da candidata com a última revisão. [Amostra da primeira candidata](fefo-only-small.json.gz)

## Matriz final, escala de 300 habitantes

Todos os indicadores das colunas coincidiram no controlo e na candidata final. Cada par observou 43.200 horas-residente por braço. Os gates numéricos passaram em todos os pares. A mediana da diferença de prevalência foi zero, com diferença zero nas cinco seeds. [Resultados estruturados desta fronteira](final-small-summary.json.gz)

| Seed | Fome ≥90 | ARP total | ARP repetido | Pernas físicas de compras PNS |
| --- | ---: | ---: | ---: | ---: |
| `phase06-endurance-v1` | 2.507 | 259 | 161 | 1.252 |
| `phase13-coast` | 0 | 97 | 0 | 1.339 |
| `phase13-forest` | 0 | 104 | 0 | 1.356 |
| `phase13-wetland` | 0 | 88 | 0 | 1.365 |
| `phase13-island` | 0 | 62 | 1 | 1.335 |

Na candidata final da seed histórica, um processo separado restaurou o dia 5 e avançou sem observação até ao dia 6. Ambos os hashes coincidiram com a execução contínua observada. Os hashes entre revisões podem diferir pela correção de ordem de propriedades. Não há uma inferência de ganho de desempenho a partir da primeira amostra, cuja execução sobrepôs verificações de desenvolvimento. [Restauro e avanço](final-small-restart.jsonl) · [Metodologia](metrics-method.md)

Uma revisão independente do avaliador encontrou o rótulo de recuperação `eat` nos recibos de checkouts falhados. O primeiro relatório não os associava à operação. O avaliador corrigido cruzou 259 falhas com 1.738 chamadas de checkout em cada braço da seed histórica, ou 14,90%. A ligação exige concordância única de ator, intenção, minuto, mercado e motivo. Os totais canónicos e os gates dos pares permaneceram iguais. [Antes](arp-link-before.json) · [Depois](arp-link-after.json)

`npm run check` terminou com código 0 na árvore publicada com runtime `c9aae26`. Passaram TypeScript, 775 testes em 121 ficheiros, validação de conteúdo e build. O Vite registou o aviso de tamanho de chunk. As tentativas anteriores de build que coincidiram com alterações não integradas a ferramentas de diagnóstico foram conservadas fora do Git. A execução final usou apenas as ferramentas integradas. [Verificação completa](checks.log)

## Par histórico de 3.000 residentes, sete dias

O controlo e a candidata concluíram 168 horas confirmadas cada. As contagens diárias e terminais da tabela coincidiram nos dois braços. As metas exatas na cidade e fora de Wetland passaram. [Fidelidade do controlo histórico](control-historical-equivalence.json) · [Fronteira intermédia emparelhada](historical-day5-interim.json)

| Dia | Fome crítica por horas-residente | Residentes críticos no fim do dia |
| --- | ---: | ---: |
| 1 | 0 / 72.000 | 0 / 3.000 |
| 2 | 0 / 72.000 | 0 / 3.000 |
| 3 | 9.981 / 72.000 | 610 / 3.000 |
| 4 | 16.077 / 72.000 | 907 / 3.000 |
| 5 | 18.813 / 72.000 | 1.211 / 3.000 |
| 6 | 14.894 / 72.000 | 638 / 3.000 |
| 7 | 9.259 / 71.984 | 307 / 2.984 |

No dia 4 houve 2.655 observações críticas em 57.720 fora de Wetland. No dia 7 a prevalência diária ainda era 12,86%, com 10,29% de residentes críticos no ponto terminal. A cidade, Coast e Wetland ficaram `NOT_REACHED` na janela pós-pico de 24 horas abaixo de 10%. Town, Forest e Island atingiram-na em 44, 48 e 42 horas, respetivamente, em ambos os braços.

| Indicador confirmado | Dias 1–5, valor de cada braço | Dias 1–7, valor de cada braço |
| --- | ---: | ---: |
| Falhas ARP totais | 32.723 | 51.848 |
| Falhas ARP repetidas | 23.287 | 38.253 |
| Chamadas observadas de checkout | 51.691 | 98.438 |
| Pernas físicas PNS | 18.512 | 29.790 |
| Pernas PNS ligadas exatamente a compra | 10.621 | 16.909 |
| Unidades adquiridas nas pernas PNS ligadas | 11.510 | 18.942 |
| Unidades alimentares compradas na cidade | 15.677 | 27.583 |
| Unidades alimentares consumidas na cidade | 24.419 | 36.334 |

Os agregados de trabalho, obrigações, desperdício, horas de stock válido e concentração coincidiram. Nos sete dias, os 300 maiores compradores urbanos responderam por 3.305 de 27.583 unidades (11,98%). Em Wetland foram 555 de 3.596 (15,43%), entre os 60 maiores compradores regionais. Em Wetland, 30 amostras horárias estavam sem stock válido e a cobertura crítica agregou 37.545 de 99.960. Os números de viagens úteis usam ligação ao ID de intenção e à compra; as ligações apenas temporais estão separadas.

A cobertura das 168 horas de CPU de avanço está completa e o CPU observado foi 28,34 min no controlo e 31,88 min na candidata. Ambos terminaram com 181.833.162 bytes portáteis. O pico RSS dos processos com recibo foi 2,57 GB no controlo e 2,29 GB na candidata. O primeiro processo da candidata só preservou recibos por turno e não tem pico integral disponível. Os braços atravessaram afinidades, sobreposições e restauros diferentes. Os tempos e RSS são observações, com comparabilidade de desempenho limitada.

## Segunda seed de 3.000 residentes, cinco dias

Em `phase13-wetland`, as contagens abaixo coincidiram por braço e os gates passaram. A janela de cinco dias não alcançou a definição de recuperação nas regiões ou na cidade. A cidade atingiu o pico de 1.234 de 3.000 no minuto 6.360 e teve 21 amostras subsequentes, menos do que as 24 exigidas. [Matriz final e desagregação regional](final-matrix.json.gz)

| Dia | Fome crítica por horas-residente | Residentes críticos no fim do dia |
| --- | ---: | ---: |
| 1 | 0 / 72.000 | 0 / 3.000 |
| 2 | 0 / 72.000 | 0 / 3.000 |
| 3 | 39 / 72.000 | 23 / 3.000 |
| 4 | 3.316 / 72.000 | 570 / 3.000 |
| 5 | 19.324 / 72.000 | 864 / 3.000 |

Cada braço confirmou 33.720 falhas ARP, 24.231 repetidas, em 55.133 chamadas observadas de checkout. Houve 19.994 pernas PNS, das quais 11.655 foram ligadas a compras pelo mesmo ID de intenção, num total de 12.728 unidades adquiridas nessas pernas. O conjunto da cidade comprou 17.572 unidades e consumiu 26.544. O decil superior comprou 2.106 unidades (11,98%). Em Wetland foram 422 de 3.505 (12,04%). A região teve 42 amostras sem stock válido e 4.600 de 71.400 observações críticas. Desperdício, trabalho, obrigações e indicadores de stock coincidiram por região.

O CPU de avanço foi 16,84 min no controlo e 15,87 min na candidata. Os picos RSS de processo foram 2,12 e 1,86 GB e os saves finais tiveram 140.169.057 bytes por braço. Os testes tiveram sobreposições diferentes de execução e os números de desempenho mantêm alcance descritivo.

## Aceitação quantitativa e limitações de medição

As 14 execuções confirmaram 2.016 horas pós-origem. Todos os sete pares passaram no avaliador e as 124 verificações de gates tiveram estado `PASS`. Nenhuma exceção foi aplicada. Os invariantes de conservação e integridade passaram nas fronteiras de checkpoint, com hashes e proveniência no relatório estruturado. O efeito da correção FEFO foi demonstrado na regressão dirigida. Os ensaios da matriz não mostram uma redução agregada da fome ou das falhas ARP. [Estado por braço e gate](matrix-status.json) · [Séries horárias](final-matrix-hourly.jsonl.gz)

Continuam `NOT_VERIFIED` a identidade física dos bloqueios ARP históricos sem rastreio, uma ligação individual de cada compra a uma refeição e o cumprimento de todos os segmentos de trabalho. O avaliador guarda separadamente as ligações que consegue comprovar. Os 10% de recuperação são uma métrica diagnóstica e nenhuma alteração à política foi aplicada para deslocar os resultados.

Os quatro checkpoints urbanos terminais foram lidos integralmente e coincidiram em SHA-256, relógio e tamanho. Na candidata histórica, um processo novo restaurou o checkpoint do dia 4 e avançou 24 horas sem observador. No dia 5 reproduziu os 134.921.408 bytes e o SHA-256 `b772cfea86304b3e44fc3772808c313458d88dee82d36fca70ace8b851c340f3` da execução observada. O formato inclui estado mundial, RNG e scheduler. A verificação final do avaliador e do repositório passou com 776 testes em 121 ficheiros. [Restauros](urban-final-readback.jsonl) · [Replay urbano](urban-candidate-day4-5-restart.jsonl) · [Verificação final](final-checks.log)

## Reprodução

```sh
npm test -- tests/phase14-stage142-recovery.test.ts tests/phase14-stage142-food.test.ts tests/action12-runtime.test.ts tests/knowledge12.test.ts tests/action13-food.test.ts tests/action13-recovery.test.ts
npm test -- tests/phase14-stage142-portable-order.test.ts tests/phase14-stage142-recovery.test.ts tests/autonomy.integration.test.ts
npm test -- tests/phase14-stage142-runner.test.ts tests/phase14-stage142-report.test.ts
node --import tsx tools/audit/phase142-queue-retention.ts
npm run check
```

A matriz e os relatórios usam os comandos da secção 14.2 no progresso. Os processos urbanos históricos retomam na fronteira do dia 5. Os dois braços de cada seed usam a mesma instrumentação e as janelas aprovadas. [Progresso e comandos](../PROGRESS.md) · [Runner](runner.md)

## Pontos para revisão Claude e GPT

- Rever o recorte do predicado FEFO. A correção trata uma prova local de retoma por stock e comparte a duração já usada no checkout, com revalidação na execução.
- Conferir a análise de Wetland quanto a escassez física, inacessibilidade, horário e incidência de causas simultâneas. A intervenção de acesso mede a restrição física no instante de observação.
- Confirmar os critérios populacionais, as diferenças entre sementes, as séries regionais, a continuidade e a atribuição de viagens e ARP antes de emitir aprovação externa.
