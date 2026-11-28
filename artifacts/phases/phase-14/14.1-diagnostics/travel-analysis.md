# Fase 14.1 — Viagens

## A diferença anterior foi reproduzida

Os dez casos de 300 residentes × 3 dias reproduziram o hash portátil original e o contador antigo de primeiro movimento em todas as horas. A instrumentação ligou o primeiro progresso à finalidade e origem da intenção. O aumento histórico de 1.231 pernas veio de **800 pernas de compras PNS** e **480 regressos de rotina a casa**, com sete pernas adicionais de formação e 56 a menos para trabalho. [Reprodução de cinco seeds](travel-historical.json) · [Saída por caso](travel-historical.log)

| Finalidade | Fase 12 histórica | Fase 13 histórica | Diferença |
| --- | ---: | ---: | ---: |
| Compras, PNS | 1.927 | 2.727 | +800 |
| Casa, rotina | 2.965 | 3.445 | +480 |
| Trabalho, rotina | 1.948 | 1.892 | −56 |
| Formação, objetivo pessoal | 77 | 84 | +7 |
| **Total físico** | **6.917** | **8.148** | **+1.231** |

## Replay oficial de 3.000 residentes

A mudança de escala e janela conservou o aumento total e mudou o contributo de regressos a casa. Considerar cada linha uma diferença entre execuções, com o mesmo cenário e estado inicial normalizado. [Decomposição e rastreios individuais](travel-official.json) · [Proveniência](official-manifest.json)

| Finalidade | phase12 | phase13 | Diferença |
| --- | ---: | ---: | ---: |
| Compras, PNS | 16.411 | 18.512 | +2.101 |
| Casa, rotina | 13.136 | 12.911 | −225 |
| Trabalho, rotina | 13.725 | 13.127 | −598 |
| Formação, objetivo pessoal | 295 | 302 | +7 |
| **Total físico** | **43.567** | **44.852** | **+1.285** |

Estes braços não observaram pernas sociais ou de origem ARP direta. Retomas observadas na fila continuam a explicar parte das pernas PNS. A ligação conservadora à mesma intenção após uma retoma contou 4.463 e 1.674 pernas. Chegadas de compras ligadas à compra efetiva passaram de 5.550 para 10.661. Chegadas com suspensão de checkout ligada passaram de 10.792 para 7.288. No total, todos os primeiros movimentos observados chegaram, com zero cancelamentos canónicos e uma admissão de `phase12` ainda sem progresso no limite. [Desfechos e reconciliação](travel-official.json) · [Retomas ARP](arp-analysis.json)

Um ID de viagem representa uma perna canónica. A reconstrução de um itinerário completo por paragem deliberada liga a chegada à loja ao destino de continuação declarado. Das 14 paragens observadas em `phase12`, 14 tinham continuação concluída. Em `phase13`, 42 paragens foram identificadas e 41 continuações foram concluídas até ao prazo. A classificação de compra ligada usa a mesma intenção ou destino, do momento da chegada até à perna seguinte e com máximo de 120 minutos. Uma chegada sem efeito ligado permanece ambígua. As 598 pernas a menos para trabalho coexistiram com 514 chegadas a menos ligadas à folha de pagamento, usando o mesmo critério temporal. [Definições e ligação por intenção](travel-official.json)

O efeito de cada diferença de código sobre os totais exige estado inicial idêntico e alteração isolada. O teste da regra PNS no balcão está registado como intervenção distinta.
