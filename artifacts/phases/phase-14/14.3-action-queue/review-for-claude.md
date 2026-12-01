# Revisão externa da Etapa 14.3

**14.3 COMPLETE tecnicamente em 30 de novembro de 2026.** A referência da 14.2 é `c9aae2639fbb61797444c1e4bbf59358d93d3158`. O primeiro commit isolado é `722f08529dfa2dd493bc5f74abc8acd6e5b18ba6` e a candidata experimental é `f3ef873d62b53a4abad587304451ba65291a0326`. Os 33 braços foram verificados, incluindo os três pilotos. Os 35 recibos de processo mostram execução sequencial. A seleção de uma nova profundidade padrão aguarda decisão do utilizador. [Instruções](reproduce.md) · [Diretiva](../../../../Diretiva%20Claude%202) · [Estado e proveniência](matrix-status.json)

## Resultados dirigidos

| Requisito | Estado | Evidência |
| --- | --- | --- |
| BW14-QUEUE-001 | VERIFIED | A política existente gera um percurso autónomo de refeição, deslocação e trabalho. Há preparação e reutilização entre decisões do mesmo ator. |
| BW14-QUEUE-002 | VERIFIED | As variantes de cache e as retomas coincidiram sob política fixa. A matriz comprova a equivalência à 14.2 em cinco seeds de 300 habitantes e no braço urbano de profundidade 1. |
| BW14-QUEUE-003 | VERIFIED em prova dirigida | Alterar a oferta PNS preserva ID, ordem e decisão dos passos de trabalho independentes. Os testes cobrem elegibilidade, prioridade, deduplicação, aquisição, suspensão e as ligações entre intenções pai e filha. |
| BW14-QUEUE-004 | VERIFIED | Sob pressão de oito ações vivas, os dois restauros nas fronteiras de reconhecimento preservam o resultado da compra efetiva, com um débito e uma transferência. A poda restitui o hash de controlo. |

Em 30 habitantes por dois dias, 105 de 2.037 decisões reaproveitaram pelo menos um pedido condicional anterior. Nove decisões reaproveitaram pedidos PNS. O despacho reaproveitou 117 pedidos de aproximação preparados. A última contagem inclui aproximações preparadas na própria decisão e tem denominador separado. Os acertos da cache de janelas da 14.2 são apurados à parte. [Rastreio](sequence-trace.json)

À decisão 1.830, `npc-00028` preparou a refeição `:14`, o turno `:15` e a aproximação ao turno. Reutilizou os passos em decisões posteriores e o dispatcher usou a aproximação preparada ao admitir `:16`, filha de `:15`. A viagem iniciou no minuto 1.921 e concluiu no 1.925. O turno concluiu no 1.986. Os IDs completos e os estados estão no diário. O teste com duas dependências alterou a oferta e reavaliou um passo, preservando os passos do turno, a sua ordem e o RNG. [Rastreio](sequence-trace.json) · [Testes dirigidos](sequence-directed.log)

| População | Fronteira | Continuação | Efeito verificado | Bytes finais |
| ---: | --- | --- | --- | ---: |
| 30 | Minuto 496, `npc-00010`, `journey:4`, 1.195,05 m percorridos | Minuto 616 | Uma chegada no minuto 502 e uma tarifa de 5 cêntimos | 268.060 |
| 300 | Minuto 481, `npc-00217`, `journey:26`, estado de trânsito já confirmado | Minuto 601 | Uma chegada no minuto 486 e continuação do mesmo turno admitido | 1.959.498 |

Cada par reproduziu os SHA-256 portáteis, do RNG e do scheduler na fronteira e no fim. A cache estava vazia no restauro. Os registos conservam IDs, progresso, estado do turno e tarifa. [30 contínuo](sequence-30-prepare.json) · [30 restauro](sequence-30-replay.json) · [300 contínuo](sequence-300-prepare.json) · [300 restauro](sequence-300-replay.json)

Com 30 habitantes por três dias, o teste de cache sob política 3 confirmou admissões futuras reais de compra e trabalho em cada variante. As variantes produziram os mesmos bytes portáteis, RNG e scheduler nas três fronteiras diárias. A alteração controlada de horário confirmou que a profundidade experimental revalida o mesmo empregador antes de partir. Um pedido PNS futuro de nível 5 preservou a capacidade das ações já elegíveis. [Testes dirigidos](sequence-directed.log) · [Regressão antes](shift-before.log) · [Regressão depois](shift-after.log)

## Matriz populacional

`npm run check` passou na candidata congelada, com 788 testes em 126 ficheiros, TypeScript, validação de conteúdo e build. Numa tentativa durante a integração, dois casos de capacidade ainda usavam a implementação anterior e o runner de dia parcial atravessou uma mudança da árvore. A verificação dirigida do runner passou em árvore estável e o fluxo completo foi repetido antes do piloto. [Verificação completa](checks.log) · [Retoma de dia parcial](audit08-runner-recheck.log)

Os três braços do piloto, com 20 habitantes durante dois dias, confirmaram as mesmas três fronteiras portáteis. Cada braço terminou com 323.239 bytes e SHA-256 `05839caa4062d45ee04e99314d3644327d360b01a1a32f0b2b946a7c6b7634df`. No braço de limpeza, o minuto 1.860 reduziu de 19.970 para zero os bytes estimados da cache de sequência e o processo seguinte retomou do checkpoint. [Piloto](pilot-evaluation.json) · [Comandos do piloto](pilot-controller.log)

O preflight ligou os cinco controlos pequenos e o controlo urbano aos manifestos SHA-256 publicados pela 14.2. Os 25 braços de 300 habitantes concluíram os seis dias. Os três braços urbanos completaram sete dias com a mesma seed, estado inicial e profundidade computacional 3. [Preflight](archive-preflight.json) · [Reprodução](reproduce.md) · [Matriz de 300 e retoma](matrix-small-and-restart.json.gz)

| Seed | Variantes iguais à 14.2 | Fronteiras comparadas | SHA-256 final partilhado | Bytes finais |
| --- | ---: | ---: | --- | ---: |
| `phase06-endurance-v1` | 5/5 | 35 | `d72f4c77a78f5e93b376040e3bbeba252ecdd52cd3bc95c2165fe11fe82ca04e` | 6.359.022 |
| `phase13-coast` | 5/5 | 35 | `26b4ca46534d082f2c3949d796586beb0bc67d190a61c1803deb87d9cad7c8c3` | 5.998.443 |
| `phase13-forest` | 5/5 | 35 | `b35f13b93ecdbf5fb388a057a478c323d36af1a0f70872559b942e207846cb10` | 6.212.875 |
| `phase13-wetland` | 5/5 | 35 | `dba523323a46ed9487eb82b962b7d9b1c3cfc44ff763245b387cd5f97459685f` | 6.043.945 |
| `phase13-island` | 5/5 | 35 | `a2b917744ac81ebc8f50729b0eb59003b19c581bbe1699af9211fb2b2a5ecc03` | 5.983.351 |

As 175 comparações incluem relógio, revisão, tamanho e SHA-256 do save completo, que contém RNG e scheduler. Os 25 braços registaram zero admissões que acionassem a retenção de QUEUE-004. A retoma da política 3 entre os dias 3 e 6 reproduziu as sete fronteiras do controlo contínuo e os 6.453.854 bytes finais com SHA-256 `53f5082591618d5121b332939f058b95625988231cb7b51b1556f456d5b3f13b`. O checkpoint intermédio registou oito atores com ação ativa, turno pendente e aproximação ainda derivada. [Matriz de 300 e retoma](matrix-small-and-restart.json.gz)

As medianas descritivas entre seeds para CPU de avanço foram 41,18 s na cache computacional 1, 41,83 s na 3 e 39,88 s na 5. A cache desligada marcou 41,08 s e a variante com limpeza marcou 43,96 s. Cada par seed e variante teve uma execução. Estes valores não estabelecem uma vantagem de CPU estável. [Medições da matriz](matrix-small-and-restart.json.gz)

A execução de 3.000 habitantes com profundidade comportamental 1 completou sete dias. As oito fronteiras, do minuto 420 ao 10.500, coincidiram com a 14.2 em relógio, revisão, tamanho e SHA-256 portátil. O save final tem 181.833.162 bytes e SHA-256 `c3c5eb72203e8050b01f0d60fdc5f91c2682321683d9960fff75be44797b9bd2`. O processo levou 31,49 minutos de parede, 34,45 minutos de CPU e registou máximo de RSS de 3.149.803.520 bytes. [Equivalência urbana](urban-b1-equivalence.json)

## Profundidade comportamental em 3.000 habitantes

| Profundidade | Fome ≥90 em 503.984 observações | Fome ≥90 no fim, entre 2.984 residentes | Falhas ARP | Repetições ARP | Pernas físicas totais | Pernas de compras PNS | Pernas PNS ligadas a compra |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 69.024 · 13,70% | 307 | 51.848 | 38.253 | 68.773 | 29.790 | 16.909 |
| 3 | 66.555 · 13,21% | 346 | 49.630 | 35.872 | 69.720 | 30.332 | 17.172 |
| 5 | 66.835 · 13,26% | 319 | 49.198 | 35.498 | 69.640 | 30.277 | 17.187 |

As duas experiências ficaram dentro dos limiares da revisão nos primeiros cinco dias e no período completo. Ao longo dos sete dias, as falhas ARP caíram 4,28% e 5,11% nas profundidades 3 e 5. As pernas PNS subiram 1,82% e 1,63%. Houve menos observações críticas no conjunto das 168 horas e mais casos críticos no ponto terminal nas duas variantes. Nenhuma admissão ativou a retenção corretiva nos três braços. A camada canónica e o diário reconciliaram todas as falhas ARP observadas. [Matriz completa](matrix-results.json.gz)

A leitura dos diários confirmou 5.054, 5.216 e 5.178 falhas com prazos de retoma diferentes nas profundidades 1, 3 e 5. Todas são `SHOP_CLOSED`. A intenção espera pelo prazo mais tardio entre a abertura e o ARP. Em nenhum registo o prazo da intenção ficou aquém do ARP. A profundidade 1 reproduziu também os 5.054 casos da referência 14.2. [Reconciliação por motivo](arp-deadline-reconciliation.json)

| Profundidade | Falhas ligadas por chamada de checkout | Pernas PNS por unidade comprada com ligação comprovada | Chegadas ao trabalho ligadas a folha de pagamento | Decisões que reutilizaram pedido condicional |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 0,527 | 1,573 | 83 | 0 / 1.487.170 |
| 3 | 0,525 | 1,541 | 83 | 19.668 / 1.488.808 |
| 5 | 0,529 | 1,539 | 83 | 19.632 / 1.488.781 |

A ligação comprovada a compra ou folha de pagamento é uma medida parcial de utilidade. O total de falhas baixou na profundidade 5, enquanto o rácio por chamada de checkout subiu cerca de 0,50% em termos relativos. O rácio de pernas PNS por unidade com ligação comprovada baixou cerca de 2% nas duas variantes. Os denominadores, as regiões, as séries diárias e as ligações comprovadas constam do JSON. Nenhuma exceção quantitativa foi aplicada. [Resultados e denominadores](matrix-results.json.gz)

| Profundidade | Parede total | CPU de avanço | CPU total | p95 por hora lógica | Pico de RSS | Save final |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 31,49 min | 31,72 min | 34,45 min | 31,80 s | 2,93 GiB | 181.833.162 B |
| 3 | 31,51 min | 31,78 min | 34,46 min | 33,67 s | 3,00 GiB | 180.464.816 B |
| 5 | 31,93 min | 31,89 min | 34,68 min | 32,84 s | 2,73 GiB | 180.036.562 B |

As diferenças de CPU total ficaram abaixo de 1%. A profundidade 5 registou menor pico de RSS neste ensaio, com um p95 de avanço acima do controlo. Cada profundidade teve uma execução urbana e uma única seed. Alterar a política também altera a carga executada. Uma vantagem geral de CPU ou RAM, a reprodução destes efeitos urbanos em outras seeds e a cobertura integral da utilidade das viagens permanecem `NOT_VERIFIED`. Os recibos registam Node 24.19.0 e as janelas de execução sem sobreposição. [Medições completas](matrix-results.json.gz) · [Recibos e comandos](matrix-controller.log)

Os quatro requisitos `BW14-QUEUE-001` a `004` estão verificados no inventário. A revisão externa e a autorização da 14.4 são os pontos seguintes. [Inventário](../REQUIREMENTS.md) · [Handoff](handoff-14.4.md)
