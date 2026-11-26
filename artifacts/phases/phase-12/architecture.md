# Arquitetura da Fase 12

O modo `phase12` instala a Action Foundation sobre o mesmo relógio lógico, scheduler, Event Bus e resolvedor das fases anteriores. A opção pertence ao workload do mundo. O CTS continua optativo e independente. Nenhum novo fluxo depende do renderizador.

| Camada | Responsabilidade |
| --- | --- |
| Rotina, Utility AI, objetivos, PNS e ARP | Escolher o que pedir e indicar origem, prioridade e contexto |
| `ActionRequest` e `ActionQueue` | Admitir, deduplicar e ordenar pedidos que podem sobreviver a mais de uma avaliação |
| `ActionEngine` | Revalidar a ação escolhida e coordenar execução, suspensão e término das ações migradas |
| `KnowledgeView` | Consultar horários publicados, observações locais e informação recebida pelo ator |
| Interação e domínio | Aplicar alcance e capacidade, preparar movimento e operações específicas |
| `StateResolver` | Validar recursos e confirmar as operações do domínio juntamente com a alteração da fila |

O scheduler agrupa o despacho em 64 coortes estáveis. O trabalho é reagendado para a primeira fronteira pertinente entre atividade em curso, disponibilidade, retoma e prazo. O Event Bus atualiza as coortes e os índices derivados de esperas por estabelecimento. O estado persistente é a fila do cidadão e a operação física já existente, como uma viagem ou utilização de objeto, conforme o respetivo contrato. [Declarações no núcleo](../../../packages/core/src/actions/model.ts) · [Despacho no runtime](../../../packages/simulation/src/actions/engine.ts)

A prioridade segue a mesma escala em qualquer dos três cérebros. A rotina pode publicar mais de um pedido por avaliação e antecipar uma atividade de trabalho perto do início do turno. O limite configurável de pedidos por avaliação é de 1 a 4, com valor inicial de 3. A fila persistente admite até 8 intenções. A representação geométrica e o serviço de movimento são partilhados entre cérebros. Planos abstratos específicos por distância e promoção para geometria detalhada permanecem pendentes. [Integração da população](../../../packages/simulation/src/population/engine.ts)

A fila pode conservar ações futuras, mas os cérebros continuam a executar as suas avaliações normais. A hipótese de redução de planeamento depende da comparação entre limites diferentes de preparação. O relatório de desempenho deve distinguir avaliações dos cérebros, candidatos observados, tentativas de rota e viagens aceites. [Controlador de comparação](../../../tools/benchmark/phase12.ts)

O mapa de migração identifica os produtores que usam a fundação e a auditoria reversa enumera as chamadas de domínio ainda diretas. [Migração](migration-report.md) · [Caminhos legados](legacy-bypasses.md)
