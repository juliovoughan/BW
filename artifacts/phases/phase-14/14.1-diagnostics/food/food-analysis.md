# Alimentação — diagnóstico confirmado da Etapa14.1

**Dois braços completos,3.000residentes iniciais,5dias/120horas armazenadas após a origem em cada braço.**

O relatório lê apenas segmentos confirmados por sidecars selecionados pelo manifesto. A origem é preservada, mas fica fora dos denominadores de fome e dos totais dos dias. O dia4 corresponde a(4740,6180]. Não foram executadas decisões, previsões ou transações pela ferramenta.

| Workload | Dia | Endpoints≥90 / pessoa-hora | Fração | Compras aceites | Unidades compradas | Unidades/compra | Unidades consumidas | Produção |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| phase12 | 1 | 0/72000 | 0.0000% | 291 | 293 | 1.006872852233677 | 4212 | 1916 |
| phase12 | 2 | 0/72000 | 0.0000% | 2086 | 4173 | 2.0004793863854267 | 6513 | 1892 |
| phase12 | 3 | 13317/72000 | 18.4958% | 1138 | 3082 | 2.7082601054481548 | 4250 | 3042 |
| phase12 | 4 | 29096/72000 | 40.4111% | 1080 | 3013 | 2.789814814814815 | 3225 | 3024 |
| phase12 | 5 | 21495/72000 | 29.8542% | 1849 | 5262 | 2.8458626284478097 | 5009 | 5278 |
| phase13 | 1 | 0/72000 | 0.0000% | 458 | 478 | 1.0436681222707425 | 4219 | 1912 |
| phase13 | 2 | 0/72000 | 0.0000% | 2376 | 2376 | 1.0 | 6611 | 1892 |
| phase13 | 3 | 9981/72000 | 13.8625% | 4297 | 4471 | 1.0404933674656738 | 4690 | 3054 |
| phase13 | 4 | 16077/72000 | 22.3292% | 2897 | 3042 | 1.05005177770107 | 3509 | 3052 |
| phase13 | 5 | 18813/72000 | 26.1292% | 4642 | 5310 | 1.1439034898750537 | 5390 | 5100 |

## Dia4 e referência histórica

O controlo histórico Phase11, no runtime da Fase12, registou18.862/72.000endpoints críticos no dia4; a Phase12 histórica registou29.096/72.000. O controlo mais antigo com lotes tinha19.071 e é outra trajetória. A referência usada aqui termina no dia4 e não fornece dia5. A tabela atual é uma comparação descritiva com runtime diferente, não uma intervenção que isola apenas o checkout.

## Compras, cotações, consumo e posse

food-comparison.json separa quantidades aceites, distribuição porcompra, cotações reais, suspensões e recibos únicos. food-operation-cases.json liga contexto→HBP→cotação→comando aceite pelo par attemptId+operationId. Cada caso conserva IDs de ator/intenção/recibo e referências ao segmento bruto. Nullnão é cotaçãozero. Uma intenção futura de compra não é posse física. As estatísticas deHBP descrevem chamadas observadas, não somas de riqueza ou cobertura da população.

food-actor-cases.json contém até8atores amostrados porbraço, escolhidos deterministicamente pela fome crítica no dia4 e pelo maior intervalo de refeição observado; traz trajetória horária e eventos de alimentação limitados com omissões explícitas. Uma cronologia do mesmo ator não identifica a unidade de lote consumida sem chave de lote.

## Stock, dinheiro, validade e conhecimento

Os contextos de checkout distinguem saldo/orçamento reais, inventário carregado/despensa, unidades físicas e frescas na loja e validade remanescente. firstExpiryAt−at é prazo restante, não idade de fabricação. knownMarket, horários conhecidos, ofertas observadas e informações recebidas permanecem campos distintos da verdade física lida pelo operador. Nenhum desses factos é injetado no conhecimento dos NPCs.

## Interpretação causal e limites

As contagens de fome com stock regional, fundos ou alimento carregado não provam elegibilidade imediata: distância, inundação, prazo da intenção, validade na hora da refeição e compromissos podem bloquear a execução. Sono/trabalho e fome simultâneos são contextos a investigar, não diagnósticos automáticos debug. Quantidades maiores e fome coexistentes são associação; atribuir a regressão exige manter a mesma fila e alterar somente uma restrição num controlo autorizado.

O teste histórico de três pães versus um confirma um mecanismo local de horizonte revalidado. Esta leitura de séries não determina sozinha qual fração do pico ele explica. Dupla subtração ficaNOTVERIFIED até um rastreio demonstrar que a mesma unidade física foi descontada duas vezes. Os locais internos doFPS/forecast não expostos pelos hooks continuam não medidos; não foram reconstruídos como se fossem observações.

Não há afirmação de correção definitiva ou autorização para14.2. Os factos medidos, ambiguidades de atribuição, divergências de recibos/cotações e hipóteses devem ser lidos com as evidências brutas e os controlos dirigidos.

## Leituras-chave do replay oficial

No quarto dia, `phase12` reproduziu **29.096 de 72.000** observações de fome armazenada ≥90. `phase13` teve **16.077**, de 40,41% para 22,33%. A produção medida foi de 3.024 e 3.052 unidades e o volume comprado de 3.013 e 3.042. Na Fase 12, 887 das 1.080 compras tinham três porções. Na Fase 13, 2.752 das 2.897 compras tinham uma porção. O consumo registado cresceu de 3.225 para 3.509 unidades. As compras foram ligadas a 6.444 e 14.670 recibos únicos nos cinco dias, com quantidade cotada e adquirida concordantes. [Tabela diária](food-daily-comparison.csv) · [Reconciliação](food-comparison.json)

O indicador objetivo de falta de alimento no retalho regional acompanhou 26.726 observações críticas da Fase 12 e 2.303 da Fase 13 no dia 4. É uma medida regional. O acesso de cada cidadão depende também do seu conhecimento e deslocação, da abertura, do lote necessário e das obrigações do HBP. Uma leitura horária pode repetir o mesmo cidadão. O dia 5 teve menos observações críticas na Fase 13 (18.813 contra 21.495), mas terminou com mais residentes em fome crítica (1.211 contra 1.038). [Série horária](food-hourly-comparison.csv) · [Contextos por operação](food-operation-cases.json)

O JSON de trajetórias dos atores está preservado sem perda em [food-actor-cases.json.gz](food-actor-cases.json.gz). O ficheiro descompactado permanece no diretório de resultados da cloud. O diário bruto inclui as operações não selecionadas para os exemplos.

Os CSV arquivados usam fins de linha LF. As colunas e valores são os mesmos da saída gerada.

## Duas cadeias observadas no quarto dia

| Workload | Ator | Intenção PNS | Admissão da perna | Chegada | Compra confirmada | Consumo seguinte do mesmo produto |
| --- | --- | ---: | ---: | ---: | --- | --- |
| phase12 | npc-00007 | 3.978 | 4.741 | 4.744 | 3 pães por 1.911 cents, minuto 4.830 | minuto 4.852, fome armazenada 78,605 → 40,565 |
| phase13 | npc-00022 | 4.740 | 4.741 | 4.749 | 1 pão por 530 cents, minuto 4.820 | minuto 4.841, fome armazenada 74,515 → 36,755 |

Ambos tinham zero porções acessíveis no inventário e na despensa à hora do checkout observado. Os casos foram selecionados da amostra por terem previsão PNS, intenção, perna com movimento, oferta observada, orçamento, quantidade paga e refeição real. Os preços e atores divergem, pelo que estas cronologias demonstram alcance e não isolam o efeito quantitativo. O consumo posterior identifica o mesmo ator e produto, com quantidade e alteração de fome confirmadas. A unidade exata do lote consumido permanece desconhecida. [Cadeias com IDs e referências](food-linked-examples.json)

Em Wetland, que teve as mesmas 18 observações de inundação ≥0,6 no quarto dia, a fome crítica foi de 13.518 para 13.422 observações. Fora de Wetland caiu de 15.578 para 2.655. Isso localiza a maior diferença entre braços fora da região inundada. A inundação continua relevante para o nível residual de fome em Wetland. [Regiões no dia 4](regions-day4.json) · [Curva horária](hunger-hourly.svg)
