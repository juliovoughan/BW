# Wetland — abastecimento e acesso após a inundação

O diagnóstico usa as 120 leituras regionais do controlo `phase13` da 14.1, 3.000 habitantes, seed `phase06-endurance-v1`. Nas leituras, a região é a posição canónica do residente. A observação focal abrange os 595 residentes de Wetland em cada hora dos dias 3–5. Cada observação crítica é classificada pela primeira barreira comprovada naquele instante. As condições simultâneas ficam em contadores independentes. A proporção classificada mede cobertura do diagnóstico no instante observado. Uma causa de fome acumulada exige evidência adicional. [Série regional](regional-hourly.csv) · [Barreiras horárias](wetland-hourly-barriers.csv) · [Método e casos](wetland-diagnosis.json)

## Acesso durante o pico

| Barreira ou condição à hora do censo | Dia 3 | Dia 4 |
| --- | ---: | ---: |
| Despensa própria com alimento válido, subsistema de acesso bloqueado pela inundação | 5.918 | 3.009 |
| Alimento no retalho aberto e apto, deslocação barrada | 1.124 | 5.441 |
| Alimento apto em retalho fechado | 2.860 | 4.520 |
| Causa individual ainda não determinada | 0 | 452 |
| Total de observações críticas | 9.902/14.280 | 13.422/14.280 |
| Cobertura de barreiras/condições observadas | 100% | 96,63% |

Havia pão local válido nas 48 leituras dos dias 3–4, inclusive nas 20 em que a loja estava fechada. A atividade observada era abrigo em 9.902 de 9.902 leituras críticas do dia 3 e 10.710 de 13.422 do dia 4. A inundação ≥0,65 bloqueou as quatro ligações físicas de Wetland em 38 dessas 48 horas. Limpar apenas o campo de inundação de Wetland numa projeção descartável de leitura reabriu pelo menos uma ligação em todas as 38 horas, e estabeleceu uma rota física para uma loja externa aberta e com stock apto em todas as 21 horas em que existia essa oferta e a rota estava indisponível. Essa oferta externa é uma observação do diagnóstico. A procura normal de lojas dos NPCs é regional e usa o seu próprio conhecimento. [Seletores de rota](../../../../../packages/core/src/mobility/routes.ts) · [Conhecimento](../../../../../packages/simulation/src/actions/knowledge.ts)

Os casos `npc-00028` ao minuto 3.420 e `npc-00588` ao minuto 3.600 separam dois mecanismos. O primeiro tinha duas porções válidas na despensa da residência onde se encontrava, e zero no inventário. A consulta canónica devolveu despensa inacessível com inundação 1,0. Com apenas a inundação a zero na projeção de leitura, o mesmo acesso devolveu verdadeiro. O segundo tinha zero porções próprias, estava a 442,57 m da loja cujo horário conhecia e podia pagar 403 cêntimos. Havia 233 pães aptos, mas a rota local era fisicamente bloqueada. A mesma consulta com apenas a inundação a zero tornou a rota transitável. Neste caso o comprador estava fora do raio de observação de stock. Os casos verificam a causa da restrição de acesso e preservam a inundação e as decisões da trajetória executada. [Acesso à despensa](../../../../../packages/core/src/pantry.ts) · [Provas focais](wetland-diagnosis.json)

O modelo também impede a deslocação para compras por segurança com inundação ≥0,60, antes de o bloqueio físico atingir o limiar ≥0,65. À primeira leitura abaixo de 0,60, no minuto 5.880, ainda havia 452 residentes críticos. A primeira leitura posterior com loja aberta, lotes aptos e uma ligação física disponível foi no minuto 6.180. A fome residual nesse instante inclui 452 casos com oferta conhecida, alcançável e aparentemente pagável. O censo só confirma a coexistência para esses casos. Prioridade, rotina e progresso em tempo útil continuam `UNKNOWN_OR_MULTIPLE`. [Regras de ação](../../../../../packages/simulation/src/actions/engine.ts) · [Série horária](wetland-hourly-barriers.csv)

## Reabertura e pressão sobre stock no dia 5

A loja de Wetland teve zero compras confirmadas nos dias 3 e 4. Entre os minutos 6.180 e 6.240, o diário oficial confirmou 233 vendas a 233 compradores distintos, uma porção por comprador, com 233 recibos únicos e 122.558 cêntimos pagos. Isso corresponde aos 233 pães observados na prateleira no instante 6.180. A loja estava fisicamente vazia em 6.240. Nas duas execuções focais, o `npc-00028` chegou ao balcão e recebeu duas suspensões `ITEM_UNAVAILABLE` nos minutos 6.190 e 6.220. O mesmo minuto de censo tinha 233 residentes críticos com comida e em refeição e 219 sem comida na prateleira. [Vendas e recibos confirmados](confirmed-retail.json) · [Caso no balcão](wetland-diagnosis.json)

O mesmo pedido PNS `npc-00028:intent:157` foi reativado cedo por evidência de mercado nos minutos 6.250 e 6.281. A ordem original de eventos, dentro de cada minuto, regista 12 e 16 vendas válidas a outros compradores após a retoma e antes de o NPC chegar ao checkout. Ambos os checkouts observaram zero stock físico e suspenderam a mesma intenção por `ITEM_UNAVAILABLE`. Essas duas falhas documentam competição por stock válido entre retoma e resolução. A prateleira vazia já era observável no balcão, sem inferência remota. [Cadeias de retoma e checkout](confirmed-retail.json)

No dia 5, a reposição permitiu a venda de 955 porções de alimento em 851 transações a 575 compradores distintos. Os 58 compradores com maior quantidade receberam 120 de 955 unidades (12,57%). O universo é o conjunto de compradores da loja nesse dia, com desempate lexicográfico por ID. Estas vendas demonstram competição no primeiro lote disponível e continuação de abastecimento ao longo do dia. O diário de vendas preserva a proveniência do controlo oficial. A série focal distingue dados confirmados por checkpoint de observações ainda provisórias. [Recibos](confirmed-retail.json) · [Série horária](wetland-hourly-barriers.csv)

A série regional oficial chegou ao máximo de 595/595 residentes críticos no minuto 4.320. Até ao minuto 7.620, Wetland permaneceu `NOT_REACHED` para a primeira janela completa de 24 horas abaixo de 10% de fome crítica agregada por residente-hora após esse máximo. No dia 5 registou 3.334/14.280 leituras críticas e terminou com 485/595 residentes críticos. [Série regional](regional-hourly.csv) · [Recuperação](wetland-diagnosis.json)

## Decisão de estabilização

A inundação explica diretamente a perda de acesso à despensa e de mobilidade. O horário da loja e o esgotamento posterior ao restabelecimento do acesso coexistem com essa restrição em janelas distintas. O teste isolado não mede qual seria a trajetória da fome sem inundação. A regra atual de casa insegura com inundação, o alcance físico e os horários foram preservados. A possibilidade de abrigo alternativo com alimentação de emergência é uma decisão futura de design. O diagnóstico não demonstrou um defeito de preço, ofertas desconhecidas ou falha logística de reposição como causa dominante do dia 4. [Diretivas aprovadas, §§12–16](../../../../../Diretivas%20de%20revis%C3%A3o%20externa%20%28Claude%29)

## Verificação de retoma

Os hashes portáteis reproduziram a origem do dia 2 e os limites dos dias 3 e 4. Foram observadas as 72 horas planeadas. Os dois processos de replay produziram dados focais de Wetland idênticos, campo a campo, nas 24 horas sobrepostas do dia 5. Residentes e fome crítica de Wetland também coincidiram, hora a hora, com o censo oficial. A comparação estrita de bytes no dia 5 ficou **PARTIAL** devido à divergência do hash portátil global no minuto 7.620. A prova abaixo demonstra a igualdade de todos os valores serializados. [Série com estado de verificação](wetland-hourly-barriers.csv) · [Diário oficial de vendas](confirmed-retail.json)

A primeira execução avançou do dia 2 ao dia 5. A repetição independente avançou diretamente do checkpoint oficial do dia 4, num worktree fixado em `4e41e24`, com o runtime de controlo `2509b76e…`. Ambas produziram o SHA-256 `0bf44adadfe859ff4a088983fdb4b380a60b7c64214990a3d4fb560a4e37e850`. A referência do dia 5 é `8636784d5813fb7e09b813232fccd75591ec33a0c77f6f19dd6e0b0933016328`. Ambas as exportações tiveram 134.921.408 bytes. Integridade estrutural e conservação passaram antes da exportação. O diff localizou o conteúdo serializado diferente em `world.autonomy.actors`, com RNG e scheduler iguais. Uma reconstrução isolada dos bytes do checkpoint oficial mostrou a causa exata. A única mudança foi deslocar a chave `targetId` para depois de `retryAt` em 11 objetivos de carreira que adquiriram alvo depois do dia 4. Com os mesmos 74 atores, valores e bytes totais, o novo hash portátil reproduziu integralmente o hash divergente do replay.

A forma `goal.targetId ??= this.chooseWorkplace(actor)` cria a propriedade com valor `undefined` quando o NPC ainda não encontrou o local de trabalho. A serialização omite o campo. Num percurso contínuo um alvo posterior preenche a posição já reservada. Ao restaurar a partir do checkpoint o alvo posterior é inserido depois de `retryAt`. O teste mínimo de propriedades mostra a mesma alteração de ordem com valores iguais. A divergência histórica é um defeito de estabilidade do formato de bytes. A igualdade de valores é comprovada no trecho observado, e o gate de igualdade bruta continua reprovado para esse replay histórico. A matriz curta de neutralidade responde a um ensaio distinto. [Prova de reconstrução integral do SHA](autonomy-order-proof.json) · [Diff por componente e proveniência](wetland-diagnosis.json) · [Erros originais](replay-attempts.log) · [Rastreio da tentativa 2](observer-attempt2.jsonl.gz) · [Rastreio da tentativa 3](observer-attempt3.jsonl.gz)

Comando executado no worktree congelado, com o observador copiado para `tools/audit` e o checkout oficial preservado:

```sh
node --max-old-space-size=5120 --import tsx tools/audit/phase142-wetland.ts /workspace/phase14-runs/14.1/phase13 /workspace/phase14-runs/14.2/wetland/official-day5-v3.jsonl 24 4 observe
```

A opção `neutral` fornece o controlo do mesmo avanço sem a amostragem focal. O diagnóstico conserva o SHA divergente e a fonte oficial. Os dados de vendas e as séries regionais oficiais são lidos da cadeia confirmada original, com evidência independente do resultado de retoma. [Extrator de vendas](../../../../../tools/audit/phase142-wetland-sales.ts) · [Observador focal](../../../../../tools/audit/phase142-wetland.ts)

A prova de reconstrução carrega os checkpoints oficiais e usa o rastreio da tentativa 3. O programa ordena apenas as chaves no modelo carregado em memória, valida a identidade dos valores, recalcula o SHA e preserva a fonte. [Programa de verificação](../../../../../tools/audit/phase142-wetland-order.ts) · [Origem da atribuição de alvo](../../../../../packages/simulation/src/autonomy/actions.ts)

```sh
node --max-old-space-size=3072 --import tsx tools/audit/phase142-wetland-order.ts /workspace/phase14-runs/14.1/phase13 /workspace/phase14-runs/14.2/wetland/official-day5-v3.jsonl
```
