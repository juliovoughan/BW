# Relatório 3 — Rotinas e fome

Estado: **PASSED**. Dias completos confirmados: **60/60**; duração lógica confirmada: 60.0000dias. Fonte: `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`.

1441 observações horárias confirmadas. A amostra de cidadãos é determinística e limitada; os dados individuais originais ficam nos JSONL. Valores canónicos armazenados diferem das projeções desde lastUpdateAt. Os quantis de fome do observador congelado usam o elemento de índice floor(N*q), limitado aN−1; não foram recalculados como medianas interpoladas. Horas consecutivas são endpoints observados, não uma prova de fome sem interrupção entre amostras.

## Resposta causal

Foram observados 254598 endpoints cidadão/hora com fome>=90; 194 com alimento próprio, 76870 com alimento regional aberto e financiável, 104370 com alimento apenas em lojas fechadas e 38023 sem stock regional de retalho. Estas categorias podem sobrepor-se, não devem ser somadas como causas exclusivas. Não é possível atribuir toda a fome a uma causa única a partir destas fotografias.

A existência de alimento/fundos em algumas observações rejeita a hipótese de que toda a fome exige ausência física de bens naquele instante; não comprova que havia uma ação imediata elegível. Oferta, distribuição, acesso monetário e rotina precisam de evidência dos fluxos e das tentativas.

## Regras relevantes, não modificadas

A noite base termina às06:30; cérebros coletivos priorizam descanso noturno antes de refeição. Uma refeição de rotina dura20minutos; compra e consumo ocorrem na conclusão e podem ser atómicos. O alvo normal é a casa e a API de compra de NPCs usa região, não a aproximação de80metros do jogador. Em abrigo de tempestade não há compras remotas; só comida própria. Um cidadão em eating e com inventáriozero não comprova falha de consumo. A rotina válida pode continuar até ao seu fim, mesmo depois de uma atualização de necessidades.

## Perfil horário

| Hora | Amostras | Fome média | Residentes>=90 médios | Dormindo médios | Trabalhando médios | Unidades consumidas | Tentativas falhadas |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 0 | 60 | 62.02 | 118.12 | 2935.60 | 0.00 | 0 | 3066 |
| 1 | 60 | 64.62 | 120.07 | 2935.82 | 0.00 | 0 | 2987 |
| 2 | 60 | 66.04 | 156.67 | 2946.00 | 0.00 | 0 | 2946 |
| 3 | 60 | 68.76 | 179.45 | 2946.00 | 0.00 | 0 | 2925 |
| 4 | 60 | 70.26 | 241.78 | 2946.00 | 0.00 | 0 | 2925 |
| 5 | 60 | 72.70 | 406.58 | 2946.00 | 0.00 | 0 | 2925 |
| 6 | 60 | 74.33 | 462.33 | 2946.02 | 0.00 | 0 | 2924 |
| 7 | 61 | 77.01 | 735.70 | 0.00 | 0.00 | 1113 | 117015 |
| 8 | 60 | 56.30 | 174.43 | 0.00 | 0.13 | 110919 | 44853 |
| 9 | 60 | 56.30 | 206.12 | 0.10 | 1665.13 | 13908 | 43208 |
| 10 | 60 | 55.88 | 178.83 | 0.07 | 1702.77 | 20111 | 34552 |
| 11 | 60 | 56.38 | 143.75 | 0.18 | 1739.98 | 16803 | 25088 |
| 12 | 60 | 55.11 | 90.05 | 1.03 | 1759.97 | 23613 | 16443 |
| 13 | 60 | 54.96 | 75.00 | 1.73 | 1777.25 | 19469 | 10899 |
| 14 | 60 | 55.58 | 75.03 | 1.98 | 1771.38 | 16131 | 8988 |
| 15 | 60 | 55.59 | 74.63 | 1.87 | 1768.73 | 18527 | 8582 |
| 16 | 60 | 55.93 | 77.58 | 1.12 | 0.00 | 21470 | 8108 |
| 17 | 60 | 54.00 | 88.87 | 1.10 | 0.00 | 25009 | 9379 |
| 18 | 60 | 53.98 | 91.15 | 0.35 | 0.00 | 18593 | 10988 |
| 19 | 60 | 54.67 | 94.62 | 0.73 | 0.00 | 15789 | 12102 |
| 20 | 60 | 55.11 | 100.55 | 0.93 | 0.00 | 15356 | 13117 |
| 21 | 60 | 54.78 | 108.75 | 1.05 | 0.00 | 20159 | 17038 |
| 22 | 60 | 59.01 | 114.02 | 1203.52 | 0.00 | 381 | 53377 |
| 23 | 60 | 60.61 | 116.95 | 2925.22 | 0.00 | 16 | 23488 |

## Casos individuais da amostra

A seleção é intencional por estratos/extremos, não probabilística. A tabela não estima a prevalência populacional. Estados inicial, final e de maior fome estão em actor-cases.json; as transições brutas têm limites e descartes explícitos.

| Cidadão | Observações | Endpoints >=90 | Com comida própria | Com retalho aberto financiável | Maior intervalo observado entre refeições min | Região final | Cérebro final |
|---|---:|---:|---:|---:|---:|---|---|
| npc-00213 | 1441 | 963 | 0 | 43 | 3800.00 | wetland | simple |
| npc-00249 | 1441 | 927 | 0 | 33 | 2620.00 | island | simple |
| npc-00028 | 1441 | 114 | 0 | 58 | 3762.00 | wetland | simple |
| npc-00048 | 1441 | 114 | 0 | 54 | 3660.00 | wetland | simple |
| npc-00169 | 1441 | 112 | 0 | 46 | 2620.00 | island | simple |
| npc-00243 | 1441 | 90 | 0 | 48 | 3767.00 | wetland | simple |
| npc-00034 | 1441 | 83 | 0 | 36 | 2202.00 | island | simple |
| npc-00029 | 1441 | 74 | 1 | 37 | 2202.00 | island | simple |

Os consumos por hora são fluxos entre amostras e pertencem ao intervalo terminado nessa hora. Tarefas adiadas e motivos de decisões de rotina não persistidos são “não medido”; razões das ambições são dados de outro motor. Consultar PHASE08_PROTOCOL para hipóteses e testes complementares, sem alterar prioridades.


## Análise longitudinal dos mecanismos

Fonte: [behavior-analysis.md](behavior-analysis.md). Métricas e limites originais preservados.


O percurso original confirmou **60 dias em 5 de novembro de 2026**, sem alterar as regras da engine. Foram analisados **1.441 pontos horários completos** — início mais 1.440 intervalos —, 40 cidadãos acompanhados e seis processos da cadeia confirmada. A análise não carregou mundos nem executou decisões.

## Resposta direta

**A fome tem causas combinadas, que mudam ao longo do ensaio.** Falta de stock é importante no início; inundação e ausência de reservas impedem acesso em episódios concretos. Horários de sono, fecho do retalho e conclusão temporal das refeições produzem picos matinais. Mais tarde, surge uma cauda de privação monetária persistente: cidadãos sem emprego e sem dinheiro renovam tentativas de comer, mas ficam semanas sem obter alimento.

Os dados não sustentam trabalho como causa dominante nem permitem atribuir percentagens causais exclusivas. Stock, dinheiro, clima e atividade podem coexistir no mesmo endpoint. Disponibilidade regional não certifica uma compra fisicamente elegível.

## Dimensão e distribuição

- **254.598** endpoints de residentes com fome armazenada>=90 em **4.308.096** endpoints: **5,91%**. É ocupação amostrada, não uma integral de horas contínuas de fome.
- Fim às 07:00: **645/3.000 críticos**, fome armazenada média **79,44**, energia média **99,03**. Os 645 têm ações de comer pendentes; 517 possuem algum retalho aberto financiável e 128 não conseguem pagar.
- **357.367** unidades alimentares consumidas e o mesmo número de notificações de consumo de rotina confirmadas, sem atribuições ambíguas. Foram completadas 835.290 tentativas de rotina: 357.367 com consumo e 477.923 sem consumo confirmado. Uma interrupção foi observada.
- Em **1.073/1.440** endpoints, a nutrição doméstica agregada era zero. Isso torna o acesso ao comércio relevante; não foi criada uma mecânica nova de reservas.
- Apenas **6** endpoints críticos estavam trabalhando; 84.963 dormindo, 117.681 em `eating` e 48.307 abrigando-se. `eating` é atividade temporal, não comprovação de refeição concluída.

A média agregada próxima de duas unidades alimentares por dia equivalente de residente esconde distribuições muito diferentes. Não comprova nutrição adequada para todos.

## O pico das07h não é toda a fome

Há **59 pares 07h → 08h comparáveis**, excluindo o início artificial e o último07h sem08h dentro do ensaio. A média de críticos passou de **749,71** para **177,39**. Em52 pares diminuiu, em 3 ficou igual e em 4 aumentou; a mediana da diferença foi −573. Nos intervalos pareados foram consumidas 110.919 unidades alimentares. A fotografia favorável às 08h, porém, não apaga quem permanece privado continuamente.

Às06:00 do primeiro dia, minuto lógico 1800, os 70 críticos estavam todos dormindo e todos possuíam comida. Às07:00, minuto 1860, havia zero críticos, após 1.113 consumos e nenhuma compra nesse intervalo. Essa ocorrência é incompatível com uma explicação exclusiva por ausência de bens ou dinheiro. As prioridades coletivas de descanso noturno antes da refeição são explícitas nas regras existentes.

## Mudança das restrições

| Dias | Endpoints de residentes | Críticos | Fração crítica | Sem retalho regional | Retalho aberto não financiável | Críticos dormindo | Críticos abrigando-se |
|---|---:|---:|---:|---:|---:|---:|---:|
| 1–10 | 718048 | 78449 | 10.93% | 37752 | 0 | 16069 | 22943 |
| 11–20 | 712320 | 27105 | 3.81% | 271 | 0 | 13633 | 7165 |
| 21–30 | 717728 | 43606 | 6.08% | 0 | 1572 | 10930 | 17804 |
| 31–40 | 720000 | 26086 | 3.62% | 0 | 6468 | 11363 | 0 |
| 41–50 | 720000 | 33643 | 4.67% | 0 | 11125 | 13705 | 0 |
| 51–60 | 720000 | 45709 | 6.35% | 0 | 16170 | 19263 | 395 |

Estas colunas são descritores de contexto, não frações causais. Depois do dia 20 não houve endpoints críticos sem algum stock regional de retalho. Isso não demonstra que a quantidade bastava para toda a população. Em paralelo, cresce a exposição a retalho aberto não financiável: zero nos primeiros 20 dias e 16.170 endpoints nos últimos 10 dias.

## Exemplos reproduzíveis

**1. Inundação, abrigo e espera — npc-00028.** Este empregado de wetland tinha, às09:00 do minuto 3420, fome 90,28, dinheiro 169.026 cêntimos, nenhuma comida própria e retalho aberto financiável. Estava abrigado numa região com inundação 1. No minuto 4740, todos os 595 moradores locais tinham fome 100. A regra de perigo mantém abrigo e inundação>=0,6 invalida a exceção de casa segura. Quando a água baixa durante a madrugada, a rotina passa a dormir. Às07:00 do minuto 6180 surgem intenções de comer e, às 08:00 do minuto 6240, a região tem zero extremos. A refeição deste ator ocorreu em 6190: intervalo de 3.762 minutos desde a anterior. A sequência é compatível com barreira física seguida de adiamento noturno, sem demonstrar fila de tarefas parada.

**2. Privação persistente e repetição ativa — npc-00213.** Este desempregado permaneceu residente em todas as leituras. O dinheiro inicial de 15.281 cêntimos esgotou-se. A última refeição confirmada foi no minuto 33782; a fome armazenada fica 100 desde 34222. No fim, tem zero cêntimos, retalho aberto não financiável, 877 endpoints críticos consecutivos e 53.038 minutos desde a refeição observada — 36,83 dias. As tentativas falhadas sobem de 370 no dia 30 para 1.780 no dia 60; atualizações de rotina sobem de 2.219 para 3.858. São ações renovadas sem resolver a necessidade, não uma tarefa congelada.

**3. Segundo caso monetário — npc-00249.** Na ilha, este residente também permanece sem emprego ou objetivo pessoal observado. A última refeição foi em 35492; no fim há 839 endpoints críticos consecutivos, 1.739 tentativas falhadas e zero cêntimos. O caso repete o mecanismo noutra região. A amostra não probabilística não permite inferir a frequência populacional desse padrão.

**4. Produção antes da própria refeição, mas transitória — npc-00002.** No minuto 9180, tem 40 de nutrição própria e fome 96,055 enquanto trabalha 9175→9185. A duração de 10 minutos é compatível com a exceção de produção alimentar existente, que pode superar a pontuação de fome. No minuto 9240 o consumo sobe de11 para12 e a fome cai para59,975. Este episódio não sustenta trabalho como explicação principal da fome da cidade. O motivo exato da intenção não foi persistido.

**5. Continuidade funcional — npc-00001.** O cidadão manual, de cérebro individual, efetuou 124 consumos de rotina, teve 62 entradas em sono e manteve emprego e saldo. A energia final é 99,5; o maior intervalo de refeições completado é 1.285 minutos. O exemplo funcional coexiste com privação prolongada de outros residentes.

As timelines com início/fim da atividade, próxima decisão, último consumo, dinheiro, emprego, acesso e referência exata ao ficheiro/linha estão em `behavior-cases.json`. As identidades individuais dos 70 dormindo com comida não estão entre os 40 casos acompanhados; esse exemplo é agregado.

## Rotinas, scheduler e classificação

A ação de comer dura 20 minutos. No final pode comprar e consumir numa única transação, deixando o inventário pessoal a zero. Assim, `eating` às 07h sem comida no bolso não basta para declarar falha. Os cérebros coletivos dão prioridade ao descanso noturno antes da fome e à produção essencial antes da refeição fora de situações de perigo. Motivos de intenções de rotina não são persistidos; razões do motor de ambições não devem ser usadas como substituto.

Os dois casos monetários renovam atividades e acumulam atualizações: não há, nesses casos, prova de ausência de execução do scheduler. A repetição sem pré-condições satisfeitas merece prioridade **ALTA** de investigação da adaptação e do custo de processamento, preservando escassez e consequências legítimas. A ausência de objetivos profissionais nesses atores corresponde ao desenho esparso existente; não prova que um objetivo foi apagado.

Não se recomenda alterar salários, preços ou prioridades para melhorar estatísticas. A Fase 09 deve separar: repetição sem progresso; acesso sob perigo; e horário real de conclusão das ações, antes de acrescentar novas funcionalidades.

## Limites importantes

A amostragem horária perde episódios breves. O máximo de 888 endpoints críticos consecutivos é uma série de endpoints, não prova de fisiologia contínua. `criticalSinceAt` descreve fome armazenada observada. A projeção desde `lastUpdateAt` usa a taxa da atividade atual e pode não reconstruir todas as mudanças intermédias.

Intervalos de refeição completados excluem a espera atual inacabada. No caso npc-00213, o máximo completado é 3.800 minutos, mas a espera atual é 53.038. Nos emigrantes, intervalos podem incluir tempo fora da cidade sem simulação alimentar detalhada; esses casos não foram usados para demonstrar privação.

Os 13 contextos de falha amostrados com alimento aberto aparentemente financiável não comprovam 13 bugs. O contexto é lido depois do evento e não contém todas as pré-condições físicas. Uma reprodução localizada ainda é necessária. As categorias de stock, dinheiro, clima e atividade sobrepõem-se e não podem ser somadas como causas exclusivas.

O ensaio não adicionou mortalidade por fome. Continuar vivo com fome 100 não demonstra vida normal ou nutrição adequada. Contadores e traces limitados também não equivalem a um log individual completo.

Metodologia, fórmulas, SHA256 dos 12 JSONL de entrada, regras e limitações completas estão em `behavior-analysis.json`. Nenhuma mecânica, prioridade, RNG ou decisão foi alterada por esta análise.


## Oferta e infraestrutura reconstruídas dos checkpoints

Fonte: [domain-analysis.md](domain-analysis.md). Métricas e limites originais preservados.


61 checkpoints confirmados, dias0–60. Leitura de subárvores canónicas, sem carregar o World completo nem executar simulação. Coleção em2026-11-10T21:17:01.117Z; tempos desta leitura não entram na CPU do ensaio principal.

## Produção industrial acumulada

| Unidade | Produto | Inicial | Final acumulado | Stock final | Último gargalo preparado | Contratos | Caixa final centavos |
|---|---|---:|---:|---:|---|---:|---:|
| industry:farm | wheat | 0 | 129033 | 0 | labor | 12 | 4091720 |
| industry:forestry | raw-timber | 0 | 16528 | 12600 | labor | 12 | 0 |
| industry:materials | building-material | 0 | 3928 | 3688 | labor | 12 | 0 |
| industry:mill | flour | 0 | 126736 | 0 | labor | 12 | 2041144 |

Os inputs/outputs por receita reconciliaram com os ledgers industriais em61/61 fronteiras; falhas:[]. A relação é contabilística, não mede horas de trabalho.

## Habitação e contratos

Casas:752→758; capacidade:3005→3029; contratos ativos:3001→3001; contratos terminados:32. Pagamentos acumulados de rendas:44654714centavos; dívida atual de contratos ativos:659246; dívida histórica/todos:659246. Projetos:{"completed":15,"failed":2}. Movimentos:0; vendas:0.

Verificações direcionadas de referências: 0 ocorrências (0 mensagens distintas). Os detalhes estão em domain-metrics.json.references por dia; não se classificam automaticamente todos os avisos como bugs.

## Limites de causalidade

Os snapshots são às07:00; trabalhadores elegíveis zero nesse horário não demonstram falta de trabalho durante o turno08:00–16:00. Gargalos registrados são a última preparação, não uma medição de utilização de capacidade nas24horas. O número de contratos não equivale a presença produtiva. Horas de trabalho e lucro industrial por unidade não foram persistidos e não foram inventados. Dados de stocks, preços, receitas/custos das padarias, rendas, obras, cargas e referências estão nos dados estruturados. As médias diárias derivadas só usam contadores cumulativos reais ou inferência de receita explicitamente reconciliada.


## Economia, indústria, habitação e referências

Os dados abaixo foram reconstruídos depois do ensaio, por leitura seletiva dos 61 checkpoints. Não reconstituem a presença de trabalhadores em todas as horas. Os custos dessa leitura não pertencem à CPU Nov5.

| Unidade | Produto | Produção acumulada | Stock do produto no fim | Máquinas físicas | Caixa final cêntimos |
|---|---|---:|---:|---:|---:|
| industry:farm | wheat | 129033 | 0 | 12 | 4091720 |
| industry:forestry | raw-timber | 16528 | 12600 | 12 | 0 |
| industry:materials | building-material | 3928 | 3688 | 12 | 0 |
| industry:mill | flour | 126736 | 0 | 12 | 2041144 |

As referências de inputs/outputs e receitas encontram-se reconciliadas em domain-metrics.json. Agricultura e moinho mantêm reservas/produção finitas; importação paga de farinha complementa a cadeia. O contador externo agrega vários bens; não deve ser tratado todo como comida. Forestry/materials com caixa final zero e stock positivo demonstram desequilíbrio de financiamento/fluxo, não provam por si corrupção ou falência formal.

Casas: 752→758; capacidade: 3005→3029; rendas acumuladas 44654714 cêntimos; dívida atual 659246 cêntimos. Contratos ativos 3001 incluem o jogador, além dos 3000 residentes. Obras 15 concluídas e 2 falhadas pertencem ao motor de propriedade; as 18 ampliações de fornos pertencem a outro contador e não se somam como o mesmo tipo de projeto.

As nove ampliações da forestry aumentam armazenamento; máquinas físicas constantes não significam ausência de benefício. A hipótese de resposta municipal a procura não financiável deve ser rastreada antes de classificar investimento como bug. O estudo não mudou compras, orçamento, preços ou salários.

Foram encontrados 0 problemas nas verificações direcionadas de emprego/ocupação/contratos. São checks das fronteiras selecionadas, complementares às invariantes do runner; não certificam cada instante intermédio.

Contadores sociais finais: 265193 encontros, 29 conflitos, 40034 transmissões, 3464 factos. Ambições: 92367 decisões, 27 objetivos concluídos e 0 falhados. Falta de objetivo em todos os NPCs não é perda demonstrada; casos de repetição e conhecimento precisam dos registos individuais.
