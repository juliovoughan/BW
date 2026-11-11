# Indústrias, empresas e propriedades — reconstrução seletiva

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
