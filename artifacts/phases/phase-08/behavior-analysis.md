# Auditoria de comportamento — 60 dias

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
