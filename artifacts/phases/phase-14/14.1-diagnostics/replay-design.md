# 14.1 — Desenho do replay e dos controlos

## Comparação principal

| Campo | Controlo | Candidata |
| --- | --- | --- |
| Workload | phase12 | phase13 |
| Seed e população inicial | phase06-endurance-v1, 3.000 | Igual |
| Janela e relógio | 420–7.620, 120 horas, avanço de 60 minutos | Igual |
| Recuperação | Ligada | Ligada |
| CTS | Desligado | Desligado |
| Profundidade | Padrão 3 | Padrão 3, cache local quente de janelas de trabalho |
| Origem | Mundo novo | Mundo novo |
| Checkpoint | Inicial e a cada dia completo. Uma interrupção cooperativa pode acrescentar uma fronteira. | Igual |
| Condições | Horários e regras do runtime de referência. Nenhuma ordem externa. Um braço de cada vez. | Igual |

O hash inicial normalizado exclui só os campos que identificam a política da comparação. Os hashes finais entre workloads são métricas de proveniência; a equivalência de cache/observação é avaliada dentro do mesmo workload. Séries horárias usam a fome armazenada e o relógio lógico. A hora zero fica no JSON e é excluída dos denominadores diários.

## Piloto

Executar primeiro um cenário reduzido neutro em cada workload, um dos quais atravessa a retoma entre processos. Exigir hash igual com observação desligada para a mesma política. Acrescentar uma cena controlada com deslocação, compra no resolvedor, suspensão por falta de stock, evento conhecido de retoma e conclusão. Só a cena controlada altera estado como entrada de teste; os observadores não remetem efeitos à engine. Critério de passagem inclui cobertura dos campos observáveis e reconciliação de contagens. A amostra do piloto fica separada do replay oficial.

## Evidência necessária

- Viagem admitida, primeira mudança física, chegada ou cancelamento ligadas a uma perna canónica. Relacionar aproximação, alvo, origem, finalidade e resultado pelo ID de viagem e intenção quando existirem. Consolidar apenas se houver evidência de paragem/itinerário. Viagem útil exige atividade ou efeito posterior observado, e a janela de cada atribuição fica registada.
- Alimento aprovado liga cotação e propriedade por IDs, ator e revisão. Recolher versões canónicas de stock, lote, inventário e refeição. O detalhe de contexto/planeamento de cada chamada pode ser amostrado deterministicamente. Campo não exposto fica não observado ou marcado como reconstrução. Separar a estimativa do ator, a evidência que o ator recebeu e a verdade verificada pelo resolvedor.
- Falhas e retomas ARP são eventos com relógio, razão, condição, tentativa e origem. Distinguir explicitamente repetição atual da associação histórica e de eventos que não constituem falha confirmada.
- Cada braço mantém um progresso confirmado, hashes da runtime e dos instrumentos, log por tentativa, séries horárias e diário. Eventos depois do último checkpoint confirmado permanecem preservados como tentativa. A regressão de observação só é considerada excluída nos cenários cujo hash foi comparado.
