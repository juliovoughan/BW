# Decisões de arquitetura da Fase 10

A Fase 09 demonstrou que perder a janela de compra podia agravar a fome durante a noite, mesmo com comida no retalho. A Fase 10 permite tomar a decisão de adquirir antes da refeição, guardar sob propriedade individual e consumir depois. O cenário de 7h a 21h permite testar se essa cadeia funciona com a mesma janela comercial. [Diagnóstico da Fase 09](../../followups/food09/diagnosis.md) · [Solicitação da Fase 10](request-original.txt)

| Responsabilidade | Decisão |
| --- | --- |
| Previsão | Extrapolação limitada com as taxas existentes, horizonte conhecido, sono previsto e nutrição acessível. A função pura devolve o risco e até três porções de referência. |
| Conhecimento | Horário anunciado do mercado público original da região de residência ou de mercado observado próximo na região atual. A compra lê preço e stock correntes só na chegada. |
| Abastecimento | Visita pela mobilidade existente e compra atómica. O planeamento limita o alvo combinado, a capacidade, o stock e o orçamento, com exceção financeira para a primeira porção urgente. |
| Armazenamento | Chave de inventário por cidadão e residência. A localização, o proprietário e a capacidade de quatro porções são verificados na transação. |
| Consumo | Alimento carregado primeiro e depois a despensa apta. Uma refeição de rotina aceita apenas alimento próprio, debitado quando termina a ação. |
| Trabalho e sono | O turno restringe o horizonte de acesso a lojas. Uma compra iniciada pode terminar no balcão depois do início do turno. Fome alta pode levar a comer antes de iniciar descanso quando há comida acessível. |
| Recuperação | Um impedimento real à aquisição pode chamar o ARP no nível 5, e uma viagem recusada mantém o nível 4. O prazo de nova tentativa limita a repetição. |
| Determinismo | Sem sorteio adicional. A antecedência varia com a diligência existente e a previsão é recalculada a partir de dados canónicos no momento da decisão. |
| Persistência | O workload preserva a ativação. A atualização de um save antigo é explícita e não cria alimento. A previsão é derivada quando necessária. Atividades, viagens e falhas do ARP permanecem no save. |
| Medição | A observação distingue aquisição, depósito e fonte da refeição. São produzidas janelas horárias, benchmarks e checkpoints resumíveis. |

A propriedade continua a ser individual numa residência partilhada. Um compartimento fica na habitação onde foi preenchido e continua contabilizado se o dono deixar de poder aceder-lhe. Não há partilha doméstica automática, mudança de titular, deterioração, receitas novas ou subsídio. A rotina prevê a próxima oportunidade comercial pelas horas conhecidas e pela própria agenda. Essa oportunidade pode falhar por mudança de stock, segurança ou capacidade económica. A fase mede esses efeitos através dos dados do comércio e dos residentes.

Os comandos de execução e retoma, as regras de acesso, as prioridades e o denominador de cada métrica estão no [manual da Fase 10](../../../docs/PREDICTIVE_FOOD10.md). Os resultados medidos da fase são publicados separadamente deste desenho.
