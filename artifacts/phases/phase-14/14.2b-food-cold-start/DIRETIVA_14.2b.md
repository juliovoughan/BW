# Goal 14.2b — Auditoria do arranque a frio da economia alimentar (só diagnóstico)

Destino sugerido: `artifacts/phases/phase-14/14.2b-food-cold-start/DIRETIVA_14.2b.md`

> **Executar exclusivamente a Etapa 14.2b, após autorização explícita do utilizador. Não alterar comportamento, parâmetros nem dados do mundo.** O `EXECUTION_PROTOCOL.md` prevalece. Não iniciar a 14.4.

## 0. Posição no plano

Esta etapa é uma **adição** ao plano mestre, não uma fusão ou remoção. Registar em `DECISIONS.md` e criar `BW14-FOOD-003` (descrição abaixo, obrigatória, estado inicial `NOT_RUN`).

Baseline: revisão `f3ef873` da 14.3, profundidade comportamental 1. Referência de equivalência: save do dia 7 a 3.000 habitantes com SHA-256 `c3c5eb72203e8050b01f0d60fdc5f91c2682321683d9960fff75be44797b9bd2`.

## 1. Pergunta

A fome crítica dos dias 3 a 7 a 3.000 habitantes (prevalência de 26% no dia 5 e 12,9% no dia 7 na seed histórica, sem recuperação alcançada) é um **transitório de arranque da economia**? E, se for, que restrição de produção o governa?

`BW14-FOOD-003`: explicar com evidência a onda de fome do arranque e, para cada hipótese, classificar `VERIFIED`, `REFUTED` ou `NOT_VERIFIED`. Sem alterar nada.

## 2. Hipóteses de partida (leitura externa, a confirmar ou refutar)

1. **Colchão doméstico fixo.** `initializeEconomy` dá a cada cidadão 3 pães (`bread: 3`) e às lojas regionais `max(12, empregados × 6)` de pão. Nas contas do Claude, na seed histórica (`phase13`, dias 1 a 5), o consumo não comprado soma 8.742 unidades contra 9.000 de colchão (3 × 3.000). Em `phase12` soma 7.386. O consumo não comprado nunca pode passar o colchão, e aproxima-se dele.
2. **Produção abaixo da procura nos primeiros dias.** Produção diária de 1.912, 1.892, 3.054, 3.052 e 5.100 (dias 1 a 5), contra um consumo de 6.611 no dia 2, quando a cidade ainda tem comida. Ou seja, 29%, 46% e 77% da procura com comida disponível.
3. **A causa do aumento da produção é de capacidade** (trabalhadores presentes, fornos, farinha, armazenamento, expansões e contratações), não de decisão individual dos NPCs.
4. **Wetland adianta a crise** (inundação com o stock doméstico esgotado), mas a fome do dia 5 está maioritariamente fora de Wetland (15.479 de 18.813 horas-residente críticas).

## 3. Trabalho

**A. Balanço de stock e fluxo, dias 1 a 10, 3.000 habitantes, seed histórica**, por dia e por região: stock doméstico inicial e final, stock do retalho, produção por instalação e produto, entradas (grão e farinha), compras, consumo, desperdício e validade expirada. Verificar o fecho: `inicial + produção − consumo − desperdício = final`, com resíduo abaixo de 1%. Se não fechar, localizar onde falta.

**B. Atribuição da produção.** Para cada instalação (grão, farinha, padarias): horas por estado de estrangulamento (`closed`, `equipment`, `labor`, `inputs`, `storage`, `none`), trabalhadores produtivos presentes contra empregos, fornos, stock de farinha e calendário das expansões, contratações e projetos de abertura. Identificar que restrição explica cada degrau de produção (1.900 → 3.050 → 5.100 por dia) e quando a capacidade alcança a procura.

**C. Procura e capacidade.** Procura com comida disponível (refeições por habitante por dia sem escassez) contra `potentialFoodPerDay`, `desiredFoodPerDay` e `effectiveDemand` de cada negócio, por dia. Verificar se os negócios veem a procura com atraso.

**D. Recuperação.** Fração crítica por dia e região até ao dia 10. Se ainda estiver a descer no dia 10, estender até ao dia 12. Se descer abaixo de 5%, registar o dia.

**E. Repetição noutra seed.** `phase13-wetland` até pelo menos ao dia 7, para ver se a forma da onda se repete.

**F. Opções, sem escolher.** Tabela de opções com custo, risco e o que medir para cada uma: (i) período de aquecimento antes de o jogador começar; (ii) colchão inicial maior; (iii) capacidade inicial já dimensionada; (iv) aceitar o arranque a frio como cenário. **Não implementar nem recomendar a escolha**: é decisão do utilizador.

## 4. Regras

- **Só diagnóstico.** A instrumentação nova não pode alterar o resultado canónico. Provar com o SHA-256 do dia 7 acima (igualdade exata) no braço instrumentado.
- Execuções sequenciais, sem sobreposição. Custo esperado: cerca de 4 a 4,5 min de CPU por dia simulado a 3.000 habitantes. Partir do save do dia 7 para estender aos dias 8 a 10.
- Três abordagens improdutivas seguidas: bloquear, registar e seguir as perguntas independentes. Um objetivo parcial fica `PARTIAL`, nunca `VERIFIED`.
- Não alterar produção, stock inicial, preços, fisiologia, inundação nem horários. Não fazer commit de saves, checkpoints nem caches.

## 5. Entrega

Em `14.2b-food-cold-start/`: o balanço por dia e região (CSV), as séries de estrangulamento, a linha do tempo de expansões, um README que responde às hipóteses 1 a 4 com estado e evidência, a tabela de opções, `review-for-claude.md` (comandos exatos para reproduzir cada número, o que ficou `NOT_VERIFIED`) e `handoff-14.4.md` atualizado se algo mudar. Atualizar `requirements.json`, `PROGRESS.md`, `DECISIONS.md` e `BLOCKERS.md`. Commit dedicado.

O revisor externo vai verificar, em particular: que o balanço fecha, que a atribuição da produção vem de dados e não de leitura de código, e que nenhuma opção foi implementada.

---

## 6. Revisão GPT — 01/12/2026 — adendos metodológicos propostos

**Estado: diretiva do Claude preservada acima, revisão GPT proposta abaixo. A publicação deste ficheiro não autoriza a execução da 14.2b, não cria um requisito oficial nem altera o plano mestre.** Após autorização explícita, registar a etapa suplementar entre a 14.3 já concluída tecnicamente e a abertura da 14.4, preservando a numeração histórica. Atualizar REQUIREMENTS.md e requirements.json de forma consistente, bem como MASTER_PLAN, TEST_MATRIX, DECISIONS, PROGRESS e BLOCKERS. Não reabrir silenciosamente os gates concluídos da 14.2/14.3.

Fontes de referência consultadas: [revisão da 14.2](../14.2-stabilization/review-for-claude.md), [análise alimentar da 14.1](../14.1-diagnostics/food/food-analysis.md), [revisão da 14.3](../14.3-action-queue/review-for-claude.md) e [handoff 14.4](../14.3-action-queue/handoff-14.4.md). Revisão documental, sem execução de código.

### 6.1 O diagnóstico é pertinente, mas as hipóteses não são conclusões

Na 14.2, a seed histórica com 3.000 habitantes teve 24.419 unidades consumidas e 15.677 compradas em cinco dias. A diferença aritmética de 8.742 coincide com a hipótese do colchão de 9.000 pães. É um indício forte, mas **consumo menos compras não identifica a origem dos lotes consumidos**. Parte das compras pode continuar em inventário, expirar ou ser transferida; pode haver outras entradas, saídas ou tipos de alimento. Nem o esgotamento exato no dia 2 nem o limite de consumo não comprado devem ser tratados como invariantes sem provar o universo de fluxos.

Ler initializeEconomy na revisão fixada, verificar os inventários reais no minuto 420, medir porções iniciais por ator/região/produto e a distribuição do stock acessível ao longo dos dias. Rastrear proveniência dos lotes quando o modelo conserva essa identidade; caso não a conserve, utilizar observação neutra e indicar o que não é identificável. Não adicionar identidade canónica aos lotes apenas para este diagnóstico.

Separar despensa de casa, inventário carregado e propriedade/acessibilidade. Reportar momento da depleção física, percentagem de pessoas sem porções úteis e cobertura até à próxima refeição; uma média global pode esconder famílias com alimento enquanto outras passam fome. A proximidade temporal da depleção e do pico não demonstra causalidade por si só.

### 6.2 Balanço correto: fronteiras, unidades e transferências

A equação da secção A é a forma simplificada de uma fronteira fechada. Usar por produto, por localização e por janela:

`final = inicial + produção/entradas de transformação + importações/transferências recebidas − consumo/saídas de transformação − desperdício/expiração − exportações/transferências expedidas ± ajustes explicitamente identificados`.

Incluir, conforme o modelo real, produtores, armazéns, retalho, carga em trânsito, despensas e inventários carregados. Contabilizar compras como transferência entre proprietários; não como criação ou consumo de alimento. Não somar pão, farinha e grão como se fossem unidades equivalentes. Auditar transformações com coeficientes reais e, se existir métrica de equivalentes alimentares, documentar a unidade e reconciliá-la separadamente. Distinguir expiração de outras perdas e não contar a mesma unidade duas vezes.

Definir região de inventário e de evento; a região instantânea do ator não equivale à origem do produto. Uma transferência entre regiões é saída de uma e entrada de outra; uma carga em trânsito precisa de compartimento próprio para evitar falsa perda.

O resíduo inferior a 1% é tolerância de cobertura proposta para observação agregada, não autorização para criar/destruir 1% do stock. Para os contadores discretos completos, exigir fecho exato. Publicar resíduo absoluto, relativo, denominador, cobertura e causa identificada, inclusive quando inicial/fluxo for zero. Um resíduo inexplicado deve deixar a atribuição afetada NOT_VERIFIED/PARTIAL conforme o protocolo, sem relaxar os invariantes existentes.

### 6.3 Produção nominal, efetiva e procura reprimida

Os 6.611 alimentos consumidos no dia 2 constituem uma referência empírica de consumo em cenário com oferta, não uma medida exata de necessidade fisiológica futura. Separar consumo realizado, necessidade prevista, procura solvente, pedidos frustrados, pedidos duplicados, compras de reserva, stock existente e capacidade instalada/utilizada. Comparar por habitante e por hora, considerando produto/validade, horários e mudanças de população.

Nos negócios, documentar a semântica real de potentialFoodPerDay, desiredFoodPerDay e effectiveDemand, sem presumir que os campos representam procura social total. Medir a diferença temporal entre necessidades, sinais observados pelos negócios, decisões de contratação/expansão, conclusão de projetos e produção disponível.

Uma instalação pode ter simultaneamente falta de mão de obra, insumos e armazenamento. Guardar a razão efetiva que impediu cada oportunidade produtiva, flags concorrentes, duração e denominador das oportunidades; distinguir calendário fechado de restrição técnica. Atribuir degraus de produção com eventos reais e capacidade marginal documentada. Não inferir causalidade apenas de duas curvas correlacionadas.

A hipótese 3 não deve excluir previamente decisões dos NPCs: presença de trabalhadores, deslocações, fome, repouso, contratação e comparecimento podem mediar a capacidade efetiva. Mapear também o possível ciclo fome → menor comparecimento/produção → menor oferta → fome, sem afirmar que existe antes dos dados. Separar capacidade instalada de utilização e gargalos de insumos/logística.

### 6.4 Wetland e recuperação

A 14.2 já comprovou casos em que a inundação bloqueou acesso a despensas com alimento válido e a retalho abastecido, além de reposições esgotadas por concorrência após reabertura. Não repetir a hipótese de que toda a fome decorre de falta física de produção. Investigar separadamente a onda urbana fora de Wetland e os mecanismos regionais; confirmar o número do dia 5 com as séries de origem.

Preservar a métrica de recuperação aprovada na 14.2: primeira janela pós-pico de 24 horas com prevalência média de fome crítica inferior a 10%, por cidade e região. Acrescentar o marco de prevalência diária inferior a 5% proposto pelo Claude, sem o confundir com estado terminal ou recuperação sustentada. Usar população/horas-residente reais: a seed histórica termina o dia 7 com 2.984 residentes, não 3.000. Reportar mudanças populacionais, inclusive mortes se ocorrerem, sem atribuir causas sem evidência; uma redução de prevalência por perda de habitantes não equivale a melhora de acesso.

Extender até ao dia 12 se a condição da secção D se verificar. Se não houver recuperação, reportar NOT_REACHED e o horizonte censurado; não prolongar indefinidamente até encontrar um resultado favorável.

### 6.5 Reutilização, neutralidade e comparabilidade

Fixar runtime completo f3ef873d62b53a4abad587304451ba65291a0326, workload phase13, profundidade comportamental 1 e configuração computacional da referência urbana (3), CTS desativado, origem 420, observação e fronteiras diárias. Conferir os manifestos e os instrumentos, incluindo a execução real do dia 7, e restaurar integralmente o checkpoint antes de o usar. O SHA esperado é o mesmo da 14.2 e da equivalência B1 da 14.3.

Reaproveitar séries históricas se contiverem os campos e a resolução exigidos. Se faltarem fluxos dos dias 1–7, reproduzir desde a origem com observadores neutros; não inventar o passado a partir do save do dia 7. O braço instrumentado que sustenta o balanço histórico deve reproduzir o hash de referência. Validar também piloto observado/desobservado e retoma em processo novo para a instrumentação acrescentada. A extensão do dia 7 ao dia 10/12 usa checkpoint íntegro da mesma política e revisão. Se o manifesto original impedir extensão em lugar, iniciar uma execução de continuação com proveniência ligada, sem editar o histórico.

Para phase13-wetland, confirmar a referência disponível de 3.000 habitantes/5 dias da 14.2 e preservar a política; prolongar até pelo menos dia 7, recolhendo também os fluxos necessários desde a origem. Não exigir igualdade ao hash da seed histórica. Dois cenários são evidência de repetição ou contraste, não generalização universal.

Usar preflight de disco/RAM, observação compacta, agregação por instalação/região e logs focais quando apropriado; manter cobertura e evidência suficiente. Não introduzir cálculos diagnósticos que alterem decisões, RNG, scheduler ou estado portátil. Estimativas de custo não são tempos garantidos.

### 6.6 Critério de conclusão e opções de design

Concordo com criar BW14-FOOD-003 após autorização, mantendo a conclusão técnica da 14.3 e a profundidade comportamental padrão de referência. VERIFIED para cada hipótese exige evidência suficiente; REFUTED exige prova contrária; ausência de dados é NOT_VERIFIED. Guardar estes estados das hipóteses no relatório sem criar estados incompatíveis com o schema de requisitos. A conclusão do Goal exige responder às perguntas obrigatórias e completar a matriz; não é necessário que todas as hipóteses iniciais sejam verdadeiras. Se a atribuição central permanecer indeterminada, assinalar a incompletude honestamente.

A tabela de opções deve comparar, sem executar cenários modificados nem escolher solução:

- aquecimento pré-jogo: economia, NPCs, famílias, histórico, calendário, eventos e estado inicial evoluem; definir condições de prontidão possíveis em vez de assumir que esperar X dias basta;
- colchão inicial: impacto sobre procura, concentração, perecibilidade, origem dos bens e coerência do cenário;
- capacidade inicial dimensionada: empregos, insumos, transporte, capital, armazenamento e utilização; não apenas multiplicar fornos;
- arranque a frio assumido: impacto na população, crise, duração e significado narrativo/sistémico.

Pode existir uma combinação de fatores; não forçar uma causa única. Nenhuma opção é implementação autorizada. Eventuais mudanças estruturais, de inicialização ou de gameplay requerem decisão futura própria e novo baseline claramente versionado.

### 6.7 Goal curto consolidado (após autorização do utilizador)

> Executar exclusivamente a 14.2b — Auditoria do arranque a frio da economia alimentar — conforme as secções 0–5 desta diretiva e os adendos metodológicos aprovados da secção 6. Ler EXECUTION_PROTOCOL, MASTER_PLAN, REQUIREMENTS, handoff 14.4 e relatórios relevantes. Registar a nova etapa e BW14-FOOD-003 nos inventários oficiais apenas após autorização. Fixar f3ef873/phase13/B1, provar neutralidade pelo hash do dia 7 e pelos pilotos, reconciliar inventários e fluxos completos por produto/fronteira, medir gargalos de produção, procura reprimida e acesso regional. Executar a seed histórica até dia 10 (12 sob a condição definida) e a segunda seed até pelo menos dia 7, com retoma e evidência rastreável. Preservar métricas anteriores e publicar opções sem escolher nem implementar. Não alterar produção, dados do mundo, parâmetros, política de decisão, defaults ou formato portátil. Não iniciar 14.4. Encerrar conforme o protocolo e entregar relatório para revisão independente.

