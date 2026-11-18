# Observação das deslocações no início do dia 5

Os checkpoints confirmados mostram que 181 cidadãos da Fase 09 iniciaram mais de oito atividades de caminhada entre as 07h do dia 4 e as 07h do dia 5. Esse grupo registou 6.587 entradas em caminhada. Na Fase 08, o máximo observado no mesmo intervalo foi oito entradas por pessoa. Na Fase 09, vários cidadãos do centro urbano chegaram a 150 entradas. Entre esses 181 cidadãos, 43 ainda tinham fome ≥90 na fronteira do dia 5.

Esta observação acompanha cinco cidadãos escolhidos a partir das contagens. A janela de 300 minutos começa no checkpoint original do dia 4 às 07h, no minuto 6.180. A captura inclui os resultados da guarda de refeições, as intenções calculadas pelo cérebro e as deslocações, compras e consumos confirmados pelo resolvedor. Cada decisão e commit segue pelo método original. A ferramenta verifica o hash portátil inicial, a integridade e conservação do mundo no início e fim e a identidade da fonte.

A captura de caminhada conta entradas na atividade, ao passo que o percurso da engine confirma viagens iniciadas e chegadas através dos comandos de mobilidade. A contagem por si só não atribui a diferença de fome da cidade às viagens. O diagnóstico testa se os casos extremos repetiam a sequência casa–trabalho sem concluir trabalho ou refeição durante o ciclo.

## Reproduzir

Executar no checkout `278bb66`, cuja assinatura de runtime coincide com a do ensaio original. Usar um destino novo fora do diretório original de checkpoints.

```sh
NODE_OPTIONS=--max-old-space-size=5120 node --import tsx \
  /workspace/blackwater-engine/artifacts/followups/food09/travel-trace/trace.mjs \
  /workspace/blackwater09-runs/main-3000-final-30d \
  /tmp/blackwater-day4-trip-trace.json \
  4 300 npc-01051,npc-01041,npc-00961,npc-00956,npc-01047
```

## Resultado do percurso original

Entre as 07h e as 12h, quatro cidadãos do centro urbano iniciaram **91 viagens cada**. Cada um partiu 46 vezes para o trabalho e 45 para casa com intenção de comer. A captura registou 45 retornos para casa no próprio minuto ou no minuto seguinte à chegada ao trabalho e 42 idas imediatas ao trabalho após chegar a casa. Cada um terminou a janela sem um consumo ou um pagamento de trabalho confirmado. O quinto cidadão, da floresta, iniciou quatro viagens e não apresentou a sequência de retornos imediatos.

Em `npc-01051`, a sequência começou às 08h. O cidadão tinha dinheiro e uma memória de falha alimentar `UNKNOWN_FAILURE`. Em casa, a guarda excluiu a refeição e a rotina enviou-o para `work-town-0007`. Chegou às 08h02 e passou a observar o mercado. As duas opções visíveis, pão e bolacha, estavam sem stock. Mesmo assim, os dados visíveis mudaram a assinatura da condição e a guarda voltou a permitir a refeição. O cérebro escolheu comer, o que o mandou de volta a `home-town-0052`. Em casa, a assinatura voltou a coincidir com a antiga falha e a refeição tornou a ser excluída. As viagens seguintes repetiram a sequência. Nenhum dos serviços económicos introduziu uma nova oferta entre as duas decisões do primeiro par.

O comportamento decorre de a guarda interpretar **mudança na observação** como razão para repetir a ação e de a rotina escolher de novo ao chegar. A observação da loja vazia não confirma que tenha passado a haver comida. A correção estreita permite ao residente com dinheiro iniciar a refeição normal após uma falha de causa desconhecida. A decisão deixa de oscilar com a proximidade do mercado nesse caso e o consumo continua dependente dos controlos reais da compra e do inventário. O efeito total de longo prazo exige a comparação separada da execução corrigida.

O cenário original preservou o hash portátil inicial e passou a verificação de integridade e conservação. [Resumo estruturado](summary.json) · [Eventos do percurso original](day4-07-to-12.json)

Para regenerar o resumo num destino novo:

```sh
python3 -B artifacts/followups/food09/travel-trace/summarize.py \
  artifacts/followups/food09/travel-trace/day4-07-to-12.json \
  /tmp/blackwater-trace-summary.json
```

## Repetição com a correção

Repetimos as cinco horas a partir dos mesmos bytes canónicos do dia 4, com os mesmos cinco cidadãos. A única diferença no runtime foi a correção de `UNKNOWN_FAILURE` na guarda. Os dois percursos validaram o mesmo SHA-256 inicial e passaram a verificação de integridade e conservação após o avanço.

| Medida entre as 07h e as 12h | Original | Corrigido |
| --- | ---: | ---: |
| Viagens por cidadão nos quatro casos do centro | 91 | 1 |
| Refeições consumidas por cidadão nesses casos | 0 | 1 |
| Retornos imediatos do trabalho para casa, somados nos quatro casos | 180 | 0 |
| Viagens do quinto cidadão, na floresta | 4 | 1 |
| Refeições consumidas pelo quinto cidadão | 0 | 1 |
| Unidades de alimento consumidas na cidade | 2.730 | 2.888 |
| Residentes com fome ≥90 às 12h | 686 | 521 |
| Fome média às 12h | 64,68 | 63,00 |

A fonte corrigida tem a assinatura de runtime `db21e8b04f19df933f1f9d6f304b8a1d713e029214437fa920411508ccbe2358`. Para reproduzir, executar o comando acima a partir da fonte corrigida, com outro nome de saída e a assinatura corrigida como último argumento depois dos IDs. Os SHA-256 finais dos dois percursos diferem porque as ações foram diferentes. [Resumo corrigido](summary-corrected.json) · [Eventos com a correção](day4-07-to-12-corrected.json)
