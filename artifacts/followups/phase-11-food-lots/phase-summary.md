# Fase 11 — complemento de perecibilidade por lotes

## Veredito da auditoria inicial

**Parcialmente confirmado.** A validade agregada do armazenamento físico foi refutada no baseline `c2f753a`. A agregação indevida era da decisão de compra. A cotação aplicava a primeira validade a toda a quantidade e a previsão atribuía cobertura a todas as porções válidas naquele instante, mesmo quando parte só poderia ser consumida depois do prazo. As cotações de frete podiam incluir stock expirado ainda pendente de limpeza. O débito físico do frete já o rejeitava. [Cadeia anterior](chain-audit.md) · [Reprodução da cotação](coverage-baseline.json)

## Modelo e cadeia alimentar

A representação persistente continua a ser uma lista compacta ordenada por alimento e por proprietário ou reserva física. Cada lote tem prazo, quantidade, valor contabilístico e estratégia de aquisição quando conhecida. O instante de origem é o prazo subtraído da validade fixa do produto. A resolução de origem por hora preserva o agrupamento existente de até 60 minutos. Uma compra ou transferência conserva esse prazo. O débito FEFO retira primeiro os lotes válidos mais próximos de expirar e divide quantidade e valor quando necessário. As reservas associadas a transporte e refeições conservam os dados das porções até liquidação. Lotes equivalentes na mesma localização e proprietário podem coalescer. Dois lotes com prazos distintos continuam distintos. [Formato e regras](../../../docs/HOUSEHOLD_FOOD11.md) · [Testes de cadeia](core-chain-audit.md)

A sequência validada saiu da produção económica, passou por frete regional com demora de dois dias, venda, depósito e refeição. A validade atravessou exportação e reimportação e o frete que chegou depois da validade foi registado como desperdício. Uma nova retirada FEFO da despensa requer presença e acesso do próprio cidadão e conserva o lote ao mover para o inventário pessoal. As cotações de frete distinguem quantidade física e válida. O resolvedor continua a validar a transferência atómica. [Cobertura de produção, frete, venda e retirada](../../../tests/phase11-lot-integrity.test.ts)

| Controlo de quantidade | Antes | Depois |
| --- | --- | --- |
| Compra de 100 pães, depois compra de 50 | Dois prazos distintos | Dois prazos distintos |
| Primeira expiração, segundo lote ainda válido | 100 expirados, 50 restantes | 100 expirados, 50 restantes |
| Compra de uma e de 100 unidades do mesmo lote | Lotes representam quantidades | Uma entrada por fragmento equivalente |
| Venda de cinco atravessando dois lotes | Validade física preservada | Dois pães do lote anterior e três do posterior |
| Cotação de stock expirado antes de ser limpa | Podia propor carga inválida | Exclui o stock sem validade |

O caso exato do enunciado usa um catálogo de teste isolado com validade de cinco dias e compras nos dias 0 e 4. No dia 6, o lote do dia 5 só contribui para desperdício e o do dia 9 mantém 50 unidades. O ensaio com a configuração operacional de três dias também separou os dois lotes. As compras grandes ocorreram no inventário pessoal para preservar a capacidade doméstica de quatro porções. [Exemplo antes](core-baseline-example.log) · [Exemplo depois](core-corrected-example.log) · [Configuração isolada](core-example-catalogue.patch)

## Cobertura e estratégias

O PNS estima quais porções de casa ou transportadas chegam ainda válidas ao término das refeições previstas. Admite o tempo de acesso à despensa, que permanece inacessível para consumo remoto. No balcão, a estratégia lê um prefixo FEFO que cabe no orçamento e na capacidade. A quantidade proposta é limitada por quantas porções serão aproveitáveis nos instantes previstos. Um lote velho pode limitar fisicamente a venda quando é obrigatório vendê-lo primeiro. Se as primeiras porções ainda forem utilizáveis, a compra também pode incluir porções mais novas. O orçamento, o horário, a nutrição, as taxas de fome, a validade nominal, a capacidade e as prioridades do ARP conservam os valores existentes. [Método e exemplos](coverage.md)

Uma projeção controlada de 12 porções com dois prazos creditou duas até ao primeiro dia e oito até ao quinto. A projeção anterior poderia creditar as 12 na primeira janela. A mesma oferta física de dois pães com um dia e 50 com quatro dias passou de uma previsão de compra de dois a seis num cenário controlado com capacidade suficiente. Os exemplos mostram cobertura útil distinta de stock físico ou simplesmente válido. A compra real que atravessou dois lotes foi exercitada separadamente. As quatro estratégias continuam disponíveis sob as condições dos testes. [Testes de estratégia](../../../tests/phase11-lot-coverage.test.ts)

## Ciclo casa–mercado

O teste mínimo falhou na revisão anterior com `walking` onde a Utility AI já tinha escolhido a refeição. Depois da correção, a refeição completou antes de qualquer partida. Um segundo teste confirma a ida legítima à loja quando o pão próprio não duraria até ao final da refeição. A execução normal preserva o minuto de serviço de uma paragem já confirmada. Ao iniciar uma refeição, a rotina ocupa os mesmos 20 minutos já existentes e reavalia depois da conclusão. [Reprodução antes](meal-priority-before.stderr.log) · [Regressão e caso de validade insuficiente](../../../tests/phase11-integration.test.ts)

No mesmo checkpoint do cidadão `npc-00087`, a alteração isolada da prioridade já elimina o ciclo de 52 pernas. A primeira refeição inicia-se às 17h35 e completa às 17h55. A única ida no mesmo trecho começa após o consumo, e a compra é aceite no balcão às 17h59. A revisão integrada reproduz essa sequência. Na nova execução de 100 cidadãos iniciada do zero, a amostra de um dia passa de 198 a 139 pernas aceites, de 190 a 131 primeiras deslocações observadas e de um a zero ciclos de pelo menos quatro pernas alternadas e consecutivas. A amostra não mede repetições interrompidas ou a frequência mensal do problema. [Replays e definição dos ciclos](loop-comparison.json)

Uma comparação isolou a mesma correção de prioridade em 3.000 habitantes, durante 30 horas. As pernas passaram de 13.071 para 11.967 e os residentes em fome crítica na fronteira final de 601 para 603. A versão integrada registou 12.451 pernas e 681 residentes críticos naquela fronteira. A prioridade explica uma parte da redução de viagens. O restante conjunto de alterações alterou o resultado alimentar na mesma janela. [Teste emparelhado de prioridade](priority-isolation.md)

O ledger já conservava os lotes. A previsão e a escolha de precedência foram corrigidas. O deferimento usa a ação temporizada de refeição já na engine. Um adiamento genérico de intenções e a supressão de novas viagens preventivas após toda e qualquer visita infrutífera continuam fora do modelo atual.

## Integridade, migração e testes

Saves da Fase 10 continuam a poder usar as suas regras antigas e migrar de forma explícita. Stock antigo sem data recebe uma referência determinística da hora lógica do save só na migração. Uma carga normal de um save da Fase 11 conserva a informação de origem que já existe. O caminho exterior de reserva finita originalmente sem data mantém o acordo de começar a envelhecer à saída física. O formato dos lotes é o mesmo. Os casos dirigidos validam conservação e igualdade de hashes ao avançar após load portátil ou checkpoint segmentado. O replay de 100 habitantes em modo da Fase 10 reproduziu exatamente o hash de referência do dia 3. [Suite de cadeia](core-corrected-chain.log) · [Replay legado](matched-loop-phase10.json)

Dois casos de auditoria de viagens revelaram um desvio da intenção da fixture durante a verificação geral. Uma chegada podia reativar uma rotina normal da cidade e gerar uma perna adicional no contador global. A fixture agora desliga apenas o reenfileiramento dessa rotina, mantendo as operações reais de mobilidade e as suas asserções. Os oito casos passaram de novo. [Primeira execução](verification.stderr.log) · [Reexecução dirigida](travel-isolation-verification.stdout.log)

A verificação final aprovou **692 testes em 104 ficheiros**, TypeScript, validação de conteúdo e build. Os casos dirigidos incluem divisão de lotes em compras, FEFO, coalescência, desperdício, retirada da despensa, cadeia de produção e frete, migração, save portátil e checkpoint segmentado. [Comando](verification-final.command.json) · [Log integral](checks.log) · [Resultado por teste](vitest.json)

## Desempenho

As comparações emparelhadas de 100, 300, 1.000 e 3.000 habitantes avançaram 30 horas a partir do mesmo checkpoint anterior para cada par. Medem CPU, RSS, save, número de lotes, distribuição por despensa e loja e custo de expiração. O custo FEFO é estimado pelas amostras inclusivas do V8. As séries históricas mensais de comportamento continuam comparáveis pela seed e pelas condições iniciais. A CPU mensal de épocas em processadores distintos tem validade descritiva. [Benchmark e distribuição](benchmark-summary.md)

## Wetland e revalidação mensal

O replay de Wetland partiu exatamente da fronteira confirmada do dia 7. A fome crítica manteve-se em 3.792 de 14.280 observações num dia, com zero novas unidades expiradas na região. Foram observadas 196 falhas no balcão com o mercado fisicamente vazio. Entre os 3.651 bloqueios de nova tentativa, 2.861 ocorreram com a loja aberta e alimento válido até à conclusão da refeição. O prazo de repetição continuava em vigor mesmo após a reposição. O diagnóstico lê a verdade física para a comparar com os mecanismos de conhecimento e espera do cidadão. [Replay, stock e tentativas](wetland-audit.md)

### Ensaio de 3.000 habitantes durante 30 dias

**PASSED em integridade e recuperação.** O ensaio partiu da mesma seed `phase06-endurance-v1`, recursos, cenário, horário comercial de 07h–21h, parâmetros de fome e nutrição. A Fase 11 anterior e o complemento partilham o mesmo hash portátil inicial. CTS desligado e ARP ativo. O runner confirmou 30 fronteiras diárias após o estado inicial e 720 observações horárias. O processo restaurou as fronteiras dos dias 7, 17 e 27 durante o ensaio. A leitura integral do dia 30 reproduziu o SHA-256 `c04ab8ce8d5bfc87fc02d63d456c364f49c70acf5e627e70e87a826a1dd28b9f` e os 252.384.632 bytes do estado portátil. [Condições iniciais](initial-controls.json) · [Restauro final](final-3000-readback.json) · [Comandos](commands-endurance.sh)

| Métrica | Fase 10 | Fase 11 anterior | Fase 11 com complemento |
| --- | ---: | ---: | ---: |
| Pernas pessoais aceites | 308.729 | 279.598 | 277.492 |
| Pernas exclusivas de abastecimento | Não medido | 98.346 | 97.429 |
| Paragens consolidadas iniciadas / concluídas | Não medido | 198 / 196 | 276 / 197 |
| Fome ≥90 nas observações horárias | 4,60% | 5,35% | 5,60% |
| Fome média nas observações horárias | 58,30 | 58,50 | 58,72 |
| Fome ≥90 entre as 21h e as 07h | 4,73% | 5,49% | 5,64% |
| Fome ≥90 às 07h do dia 30 | 25/3.000 | 37/3.000 | 38/3.000 |
| Fome p95 às 07h do dia 30 | 70,64 | 70,50 | 70,43 |
| Refeições de inventário próprio ou despensa | 177.155 | 176.242 | 175.938 |
| Refeições entre as 21h e as 07h | 45.507 | 49.652 | 50.124 |
| Porções na despensa no checkpoint final | 162 | 4.033 | 4.584 |
| Porções expiradas | Não medido | 11.495 | 12.731 |
| Valor contabilístico expirado, em cêntimos | Não medido | 1.967.046 | 2.301.193 |
| Falhas do ARP | 32.774 | 35.700 | 36.911 |
| CPU dos avanços confirmados, min | 75,07 | 73,41 | 88,47 |
| Pico RSS observado, GiB | 3,55 | 3,36 | 3,44 |
| Save portátil final, bytes | 259.751.547 | 252.487.080 | 252.384.632 |

O complemento registou **2.106 pernas aceites a menos (−0,75%)** que a Fase 11 anterior e **31.237 a menos (−10,12%)** que a Fase 10. O contador inclui pernas que entraram em trânsito, mesmo se canceladas antes da primeira atualização de posição. A atribuição por finalidade cobre as 720 horas nas duas versões da Fase 11. Nesta seed, a fome crítica subiu **0,25 pontos percentuais** em relação à Fase 11 anterior, o desperdício subiu **1.236 porções** e houve mais **1.211 falhas do ARP**. O critério comportamental de reduzir viagens com fome igual ou menor continua por cumprir nesta comparação. [Comparação](monthly/comparison.json) · [Definições de mobilidade](../../phases/phase-11/travel-counter-audit.md) · [Série diária CSV](monthly/daily-comparison.csv) · [Gráfico](monthly/trajectory.svg)

As compras `DAILY` passaram de 86.501 para 89.960 e `SHORT` de 1.228 para 1.404. A compra semanal ou prolongada foi exercitada em testes controlados e teve zero compras neste cenário. As medições registaram 67.826 avaliações de balcão sem oferta alimentar física elegível, 3.353 recusas classificadas por cobertura ou capacidade e 246 por orçamento. São avaliações do planeador, que podem repetir-se por cidadão. Entre as 276 paragens iniciadas, 197 completaram a compra e a continuação do percurso, e 79 foram abandonadas. [Orçamentos](measurements/budgets.json) · [Estratégias](measurements/strategies.json) · [Mobilidade](measurements/travel-consolidation.json) · [Planeador](measurements/planner-timings.json)

O desperdício de Wetland no mês diminuiu de 3.179 para 2.988 unidades, enquanto o total da cidade aumentou. A fome crítica da região baixou de 39,14% para 38,54% nos primeiros oito dias e de 14,68% para 14,30% no mês. A Fase 10 ficou em 28,47% e 10,90%, respetivamente. A trajetória mensal confirma que a região continua vulnerável. O replay controlado confirma que escassez física e prazo de repetição após reposição podem coexistir. O aumento global de fome e desperdício não demonstra causalidade para uma regra isolada. [Replays](wetland-audit.md) · [Totais por região](monthly/comparison.json) · [Desperdício diário](measurements/perishability.json)

O novo mês acumulou 114,58 min de CPU e 109,14 min de parede nas tentativas terminadas, incluindo restauros e persistência. Os 720 avanços tiveram mediana de 4,86 s e p95 de 22,13 s. O estágio de checkpoint do último bloco usou 175,44 s e o de hash e exportação 72,38 s. A comparação curta emparelhada de 3.000 habitantes, no mesmo tipo de CPU, registou mais 40,3% de CPU de avanço, menos 1,5% de pico RSS e mais 1,2% no save. O ensaio mensal histórico e o novo usaram processadores diferentes. As diferenças de comportamento também alteram o trabalho efetuado. [CPU e latência](measurements/performance.json) · [Memória](measurements/memory.json) · [Persistência](measurements/persistence.json) · [Comparação curta](benchmark-summary.md)

Os dados, o CSV e o gráfico foram regenerados a partir do arquivo bruto verificado. Na primeira comparação, o SVG tinha identificadores e data de geração variáveis. O script passou a gerar identificadores estáveis e a omitir a data do ficheiro gráfico. [Arquivo bruto](raw-endurance.zip) · [Reprodução](archive-reproduction.log)

O ensaio opcional de 60 dias ficou `NOT_RUN` por capacidade de armazenamento. O formato de lotes permaneceu v1 e o stress de 10.000 habitantes mantém evidência histórica da revisão anterior. A revalidação atual até 3.000 habitantes confirma as correções e a compatibilidade. A subida da fome, desperdício e CPU merece investigação dirigida antes de usar estas métricas como critério de encerramento comportamental da Fase 11. [Decisão de capacidade](extension-decision.json) · [Retoma e reprodução](continuation.md)
