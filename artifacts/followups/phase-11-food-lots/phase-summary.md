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

O problema físico da validade, a escolha da ação e o deferimento têm evidências separadas. O ledger já conservava os lotes. A previsão e a escolha de precedência foram corrigidas. O deferimento usa a ação temporizada de refeição já na engine. Um adiamento genérico de intenções e a supressão de novas viagens preventivas após toda e qualquer visita infrutífera continuam fora do modelo atual.

## Integridade, migração e testes

Saves da Fase 10 continuam a poder usar as suas regras antigas e migrar de forma explícita. Stock antigo sem data recebe uma referência determinística da hora lógica do save só na migração. Uma carga normal de um save da Fase 11 conserva a informação de origem que já existe. O caminho exterior de reserva finita originalmente sem data mantém o acordo de começar a envelhecer à saída física. O formato dos lotes é o mesmo. Os casos dirigidos validam conservação e igualdade de hashes ao avançar após load portátil ou checkpoint segmentado. O replay de 100 habitantes em modo da Fase 10 reproduziu exatamente o hash de referência do dia 3. [Suite de cadeia](core-corrected-chain.log) · [Replay legado](matched-loop-phase10.json)

Dois casos de auditoria de viagens revelaram um desvio da intenção da fixture durante a verificação geral. Uma chegada podia reativar uma rotina normal da cidade e gerar uma perna adicional no contador global. A fixture agora desliga apenas o reenfileiramento dessa rotina, mantendo as operações reais de mobilidade e as suas asserções. Os oito casos passaram de novo. [Primeira execução](verification.stderr.log) · [Reexecução dirigida](travel-isolation-verification.stdout.log)

## Desempenho

As comparações emparelhadas de 100, 300, 1.000 e 3.000 habitantes avançaram 30 horas a partir do mesmo checkpoint anterior para cada par. Medem CPU, RSS, save, número de lotes, distribuição por despensa e loja e custo de expiração. O custo FEFO é estimado pelas amostras inclusivas do V8. As séries históricas mensais de comportamento continuam comparáveis pela seed e pelas condições iniciais. A CPU mensal de épocas em processadores distintos tem validade descritiva. [Benchmark e distribuição](benchmark-summary.md)

## Wetland e revalidação mensal

O replay de Wetland partiu exatamente da fronteira confirmada do dia 7. A fome crítica manteve-se em 3.792 de 14.280 observações num dia, com zero novas unidades expiradas na região. Foram observadas 196 falhas no balcão com o mercado fisicamente vazio. Entre os 3.651 bloqueios de nova tentativa, 2.861 ocorreram com a loja aberta e alimento válido até à conclusão da refeição. O prazo de repetição continuava em vigor mesmo após a reposição. O diagnóstico lê a verdade física para a comparar com os mecanismos de conhecimento e espera do cidadão. [Replay, stock e tentativas](wetland-audit.md)

O ensaio mensal recomeça com a mesma população, seed, cenário, horário e parâmetros de necessidade. O hash portátil do estado inicial das duas revisões da Fase 11 é idêntico. As três versões começam às 07h com os mesmos recursos, seed e parâmetros do cenário. Os resultados anteriores de fome, desperdício e viagens descrevem apenas a revisão anterior. [Prova das condições iniciais](initial-controls.json) [Série histórica da janela](wetland-historical.json) · [Comandos do ensaio](commands-endurance.sh)
