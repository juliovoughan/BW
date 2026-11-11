# Relatório 1 — Resumo executivo

Estado: **PASSED**. Dias completos confirmados: **60/60**; duração lógica confirmada: 60.0000dias. Fonte: `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`.

## Conclusão

O produto central é a execução completa de 60 dias, com 3000 habitantes iniciais e 3000 residentes finais. Foram confirmadas 61 fronteiras diárias e 1441 leituras horárias. Não foi alterada nenhuma mecânica, prioridade, preço, salário, necessidade, stream RNG ou regra de produção. CTS permaneceu desligado.

O percurso terminou sem violação das invariantes verificadas nas fronteiras. Isso não demonstra ausência de bugs silenciosos nem que todos os cidadãos vivam normalmente. O comportamento mais grave observado é privação monetária persistente acompanhada de tentativas ativas de comer sem progresso; o principal problema de escalabilidade medido é crescimento canónico e custo de persistência.

Execução original: 2026-11-05T13:34:35.781Z–2026-11-05T15:41:47.374Z, em 6 processos sequenciais. 5 tentativas selecionadas têm INCOMPLETE por limite explícito de blocos, seguidas de retoma; não são falhas ou timeouts. A interpretação vem do stopReason original, não da palavra INCOMPLETE isolada. Todos os estados originais permanecem em cada ended.json.

## Indicadores centrais

| Indicador | Resultado |
|---|---:|
| CPU user+system nas tentativas selecionadas | 137.11 min |
| Parede ativa das tentativas selecionadas | 127.09 min |
| CPU de avanço lógico instrumentado | 77.03 min |
| Parede de avanço lógico instrumentado | 72.18 min |
| RSS máximo observado pelo SO | 5001.95 MiB |
| Save portátil inicial → final | 13403060 → 370947442 bytes |
| Crescimento do save | 27.68 × |
| Fome >=90 no último snapshot, às07:00 | 645 / 3000 |
| Fome armazenada média no fim | 79.44 /100 |
| Fração de endpoints de residente com fome>=90 | 5.91% |

CPU pode exceder parede por threads do processo. CPU de bootstrap de módulos/controladores não foi medida pelo runner. Observadores síncronos estão incluídos no avanço; a observação não tem overhead zero. RSS é lifetime, não heap vivo. Os 5570035712 bytes de heap limit reportados resultam da configuração declarada NODE_OPTIONS=--max-old-space-size=5120, dentro do orçamento do container em environment.json. Android físico não foi medido.

## Alimentação e vida quotidiana

Combinação, com mudança ao longo do ensaio. No início há falta de stock e episódios físicos de inundação sem reserva doméstica; horários e sono adiam refeições mesmo com comida própria. O pico das07h costuma diminuir após abertura e conclusão das ações. No final, porém, há uma cauda de exclusão monetária e tentativas repetidas sem consumo durante semanas. Os dados rejeitam uma explicação única por oferta ou trabalho, mas não permitem calcular frações causais exclusivas.

A série horária contém 254598 endpoints críticos. Trabalho coexistiu com fome crítica em apenas 6 endpoints; não é a explicação dominante sustentada por estes dados. A análise pareada das manhãs, as inundações e os cidadãos npc-00213/npc-00249 estão documentados no relatório3. Inventário pessoal zero pode ser compatível com compra+consumo atómicos na conclusão da ação.

## Economia, população e continuidade social

No fim: 1820 empregados e 1180 desempregados. Ocorreram 32 partidas e 32 regressos. O contador outsideArrivals inclui essas chegadas de retorno; não deve ser somado como novos imigrantes. Há 0 mortes humanas arquivadas; mortes ecológicas são fauna.

As cinco empresas alimentares mantêm-se operacionais; os fornos passam de 5 a 23 e a produção acumulada é 356674, para 357367 consumos. Capacidade potencial final 8832.00 unidades/dia não certifica acesso individual: há stocks, restrições físicas, dinheiro e horários. Importações agregadas: 56140 unidades de vários bens; 152 encomendas exteriores entregues e 74 ocorrências de atraso. Não são todos alimentos nem necessariamente atrasos distintos.

A sociedade registou 265193 encontros, 40034 transmissões e 3211 distorções; 27 objetivos concluídos. Os contadores não certificam qualidade de todos os planos. Os atores de pobreza sem objetivo profissional refletem também o desenho esparso atual; não há prova de objetivos apagados.

## Gargalos e prioridades

A maior tarefa por parede inclusiva é population.cohort (1972.82s), seguida por movimentos pessoais/rendas segundo os dados detalhados. Tempos de motores e resolvedor sobrepõem-se. No principal, checkpoint consumiu 40.55 min CPU; hash/exportação 13.36 min CPU. O avanço CPU da última janela varia 1.95% face à primeira, enquanto o custo total das tentativas cresce muito mais.

A leitura seletiva atribui 85.82% dos bytes de páginas finais ao ledger+recibos. Atores development mantêm-se constantes; essa atribuição não é prova de leak. Journal e arquivo frio não estavam ativos; BCCS não foi instanciada. Não se inferem ganhos de custo zero de operações não executadas.

Prioridade para a Fase09: (1) manter provas integrais de integridade/recuperação; (2) consolidar história/recibos com idempotência demonstrada e reduzir trabalho de checkpoint/exportação; (3) investigar retries sem meios e acesso sob perigo; (4) localizar CPU em população, mobilidade e rendas antes de acrescentar sistemas. Nenhuma recomendação foi implementada.

## Provas complementares e leitura

| Prova | Estado | Âmbito |
|---|---|---|
| [prefix-equivalence.json](prefix-equivalence.json) | PASSED | 31 fronteiras históricas0–30, incluindo RNG e scheduler |
| [final60-readback.json](final60-readback.json) | PASSED | Restauração integral do fim60, sem avanço |
| [recovery-10-to-11.json](recovery-10-to-11.json) | PASSED | Checkpoint10 +24avanços de60min, comparação integral com11 |
| [recovery-50-to-51.json](recovery-50-to-51.json) | PASSED | Checkpoint50 +24avanços de60min, amostragem CPU separada |

Uma prova ainda não medida não é aprovada pelo alvo configurado. Replays e CTS curtos pertencem às suas datas/hardware/instrumentação e não são misturados nos totais Nov5 acima. [Relatório2](report-02-timeline.md) contém a linha temporal; relatórios3–6, os mecanismos e limites; [relatório7](report-07-recommendations.md), recomendações priorizadas. Baseline e validações estão em baseline.json e logs capturados, sem substituir resultados históricos.
