# Fase 09 — resumo de implementação e evidências

**Estado desta edição: INCOMPLETE — runtime integrado, validação final e resistência prolongada em curso.** Este ficheiro não declara a fase concluída. Atualizar a partir dos comandos e artefactos finais, conservando as tentativas anteriores.

## Baseline confirmado

Referência `ef6cc74`: **517 testes aprovados em 73 ficheiros**, typecheck, validação de conteúdo e build aprovados. O comando executou de 11 de novembro de 2026, 18:16:42 a 18:22:23 UTC. Evidência: [baseline.json](baseline.json), [manifesto do comando](baseline/reference-checks.command.json) e logs preservados. Isso não é um resultado da suíte final modificada.

## Escopo operacional

| Área | Estado | Escopo real |
| --- | --- | --- |
| Contratos e modelo ARP | IMPLEMENTADO | Falha técnica/percebida, níveis obrigatórios, memória compacta e componente v1 |
| Filtro de categorias | IMPLEMENTADO / TESTADO por testes dedicados | Apenas níveis 4/5; níveis 1–3 excluídos mesmo com urgência crítica |
| Pesquisa causal | IMPLEMENTADO | Limites, ciclos, requisitos, backoff por alvo, objetivo raiz persistente, conhecimento próprio e rotas curtas |
| Alimentação após falha | IMPLEMENTADO | Ligação à refeição real concluída; guarda contra repetição impossível |
| Viagem e rendimento após falha | IMPLEMENTADO / TESTADO em integração | Viagem real recusada no nível 4 e salário realmente em atraso, sem inferir a caixa empresarial |
| Rotas físicas | IMPLEMENTADO | Comida própria, compra conhecida, deslocação, candidatura, espera por pagamento e descanso existentes |
| Cobertura de todas as ações elegíveis | PARCIAL | Conferir hooks reais; existência do contrato não certifica cada serviço |
| Horizonte longo | PREPARADO | Valor no schema; sem política geral geradora de planos longos |
| Saves | IMPLEMENTADO | Componente opcional versionado; upgrade explícito e puro, saves antigos inativos por padrão |
| Observabilidade e runner | IMPLEMENTADO | Métricas compactas, inspector técnico somente leitura, retoma pelo runner existente |
| Otimização de propriedades | REJEITADO para integração | Ganhos em 3.000 não foram universais; runtime conserva validação de referência |
| Otimização de persistência | REJEITADO para integração | Não demonstrou benefício repetível do save completo; runtime conserva streams de referência |
| Auxílio, crédito, roubo | NÃO IMPLEMENTADO | Nenhum serviço fictício foi acrescentado para alimentar o ARP |
| Novas mecânicas/visuais | NÃO INICIADO | Fora do escopo pedido |

## Cenários comportamentais executados

[scenarios-10-100-300.json](scenarios-10-100-300.json) contém **18 execuções PASSED nas invariantes verificadas**, durante um dia lógico: populações 10/100/300, cenários caixa zero/sem vaga/comida própria e modos convencional/recuperação. Cada combinação teve uma execução, não cinco repetições independentes.

| Caso focal / população | Falhas de refeição convencional → ARP | Refeições consumidas convencional → ARP | Estado económico final |
| --- | ---: | ---: | --- |
| Caixa zero / 10 | 71 → 1 | 0 → 0 | Caixa 0, fome 100; contratação posterior existente não garantiu rendimento |
| Caixa zero / 100 | 71 → 1 | 0 → 0 | Caixa 0, fome 100 |
| Caixa zero / 300 | 71 → 1 | 0 → 0 | Caixa 0, fome 100 |
| Sem vaga / 10 | 71 → 1 | 0 → 0 | Sem emprego, caixa 0, fome 100 |
| Sem vaga / 100 | 71 → 1 | 0 → 0 | Sem emprego, caixa 0, fome 100 |
| Sem vaga / 300 | 71 → 1 | 0 → 0 | Sem emprego, caixa 0, fome 100 |
| Comida própria / 10 | 0 → 0 | 3 → 3 | Consumiu os bens finitos realmente possuídos |
| Comida própria / 100 | 2 → 1 | 3 → 3 | Nenhuma comida ou dinheiro criado |
| Comida própria / 300 | 2 → 1 | 3 → 3 | Nenhuma comida ou dinheiro criado |

A redução de tentativas não é recuperação automática da pobreza. Os cenários sem meios continuam em necessidade, conforme as regras reais. Um teste de integração separado valida o percurso positivo com vaga local genuína e financiada, contrato após aproximação física, trabalho remunerado e consumo efetivo de alimento. Isso demonstra uma rota possível, não garante que exista na cidade inteira.

A alteração de elegibilidade da refeição bloqueada permite trabalho e descanso válidos mantendo os scores, necessidades e regras anteriores. Os hashes dos modos comportamentais podem divergir legitimamente. Os tempos das 18 execuções têm amostragem limitada e não provam uma redução geral de CPU/RAM.

## Otimizações medidas e rejeitadas

O ensaio isolado de rendas tem cinco processos independentes por população/modo e hashes completos iguais. O seu resultado é **de subsistema**; o [relatório](performance-property-rent-comparison.json) conserva resultados favoráveis e desfavoráveis, dispersão e ressalvas de concorrência.

A comparação de dias completos da `phase06`, ARP ausente, executou 20 workers em checkouts congelados. A CPU mediana da candidata aumentou **1,82% em 100 NPCs** (cinco pares) e **4,54% em 1.000** (três pares). Dois pares independentes de 3.000 mostraram reduções de 12,03% e 3,76%, com ressalvas de concorrência e amostra pequena; o RSS teve direções diferentes. Todos conservaram hashes/bytes e readback. A alteração não foi integrada. Ver [performance-property-summary.md](performance-property-summary.md).

As experiências de persistência conservaram bytes/manifestos mas tiveram resultados mistos ou desfavoráveis do save completo. Foram rejeitadas, os streams de referência foram repostos e os patches preservados em [persistence-decision.json](persistence-decision.json). Não se apagaram históricos ou recibos para produzir saves menores. Não se declara aceleração geral, redução geral de RSS ou compressão de estado canónico.

## Validação final e resistência

Testes dedicados de núcleo, contexto, execução física, compatibilidade, runner e edge cases foram executados separadamente. A suíte completa congelada está em execução; **o total final ainda não é declarado nesta edição**. Os 517/73 acima pertencem ao baseline.

Os ensaios de 1.000 e de 3.000 durante 1/7/30 dias, e 10.000 durante um dia, ficam **PENDING nesta edição** até incorporar os respetivos manifestos. Os 60 dias da Fase 08 não os substituem. **Não medido aqui** não significa falha da engine; **incompleto** não significa aprovado. Cada estado final deve corresponder a uma execução identificada e a uma fronteira canónica confirmada.

Consultar [o protocolo e os comandos](../../../PHASE09.md), [o desenho](design.md), [os bugs](bugs.md) e [as recomendações](recommendations-phase10.md). Nenhuma evidência das fases anteriores foi reescrita.
