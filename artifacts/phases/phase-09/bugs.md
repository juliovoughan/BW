# Fase 09 — bugs, regressões e limites

Este ficheiro separa correções da implementação do ARP, comportamentos económicos legítimos e cobertura pendente. Os testes e medições finais são indexados em [phase-summary.md](phase-summary.md).

## Regressões detetadas durante a integração

| ID | Sintoma / causa | Correção | Prova disponível |
| --- | --- | --- | --- |
| ARP09-001 | Bloqueio por falta de dinheiro também impedia uma refeição após receber comida própria | A condição de comida realmente possuída permite tentar consumir sem exigir caixa | Teste dedicado em `tests/recovery09-core.test.ts` |
| ARP09-002 | Fallback genérico de descanso podia mandar um cidadão faminto, sem dinheiro e com energia elevada dormir repetidamente | Descanso restringido a falha de descanso/abrigo ou exaustão; pagamento pendente conserva horizonte próprio | Teste «does not replace an unresolved vital meal with unnecessary sleep or hide known payday» |
| ARP09-003 | Reativar e atualizar a fingerprint podia manter o retry bloqueado até ao timer antigo, mesmo com fundos conhecidos suficientes | A pré-condição financeira satisfeita permite a tentativa; backoff não autoriza compra impossível | Testes de reativação/fundos do núcleo |
| ARP09-004 | Classificação apenas por urgência permitiria recovery de conversas socialmente importantes | `ActionFailure.level` obrigatório; filtro estrito 4/5 antes de memória e tarefas | Testes de níveis 1–3 com urgência `CRITICAL` no núcleo e runtime |
| ARP09-005 | Reabrir configuração desativada com tarefa antiga podia deixar tipo de tarefa sem handler | Handler convencional de recovery mantém fallback inativo quando configuração existe desativada | Edge test «can restore with recovery disabled while pending recovery tasks safely drain» |
| ARP09-006 | Recusa de emprego/subação podia substituir a necessidade alimentar raiz; a poda de seis falhas também podia apagá-la | Um único `objective` compacto conserva o objetivo raiz; falhas secundárias ficam separadas e limitadas | Edge tests de recusa de candidatura, poda de histórico e reativação com rendimento próprio |
| ARP09-007 | Um sucesso de refeição podia terminar uma recuperação de viagem sem relação | Encerramento exige correspondência da ação raiz: comer, descansar, viajar ou receber rendimento | Edge test «does not let a real successful meal resolve an unrelated physically blocked travel objective» |
| ARP09-008 | Repetir o alvo recusado podia impedir tentar outro empregador/fornecedor conhecido | Backoff por alvo e condição percebida compacta; alternativa pode ser planeada em +1 minuto lógico | Edge tests de outro emprego conhecido e fornecedor recusado |
| ARP09-009 | Bloquear a intenção final de comer e substituí-la por idle podia impedir trabalho remunerado válido | Filtrar só a opção alimentar comprovadamente inviável antes de escolher entre os scores existentes, nos três cérebros | Edge test com vaga local real, contrato, salário real e refeição consumida |
| ARP09-010 | Consequências aninhadas, como comida ganha por funcionário, podiam não informar o verdadeiro destinatário; factos sociais exigiam testemunhas corretas | Metadados incluem atores realmente afetados e destinatários válidos, apenas no modo com recuperação; nenhum wake cognitivo global | Edge tests de refeição finita de funcionário e observação recebida apenas por destinatário legítimo |
| ARP09-011 | Executor podia iniciar refeição em perigo ao ar livre ou descanso sem chegar fisicamente à casa segura | Validar perigo/abrigo e exigir aproximação a quatro metros para descanso em casa | Edge tests de inundação, aproximação real e refeição durante tempestade |
| ARP09-012 | Contexto de recuperação podia usar personalidade inicial e ignorar evolução já consolidada | Consultar `getEffectivePersonality` do desenvolvimento existente | Inspeção do caminho `getEffectivePersonality`; o teste do núcleo valida escala 0–100 e seleção sensível a risco |
| ARP09-013 | Ativar recuperação isolada num workload antigo podia pressupor serviços urbanos inexistentes | Ativação exige mobilidade/economia/sociedade reais; upgrade da stack deve ser explícito `workload: phase09` | Guard no runtime e testes de compatibilidade/upgrade; saves antigos continuam inativos por padrão |
| ARP09-014 | Backoff aumentava de repetição 1 para 2 mesmo depois de contratação, salário e refeição realmente consumida terem concluído a recuperação anterior | Contar repetições apenas enquanto os subobjetivos continuam por resolver; depois do sucesso, a nova sequência começa em um, preservando memórias | `tests/recovery09-backoff.test.ts`; falha real às 540, refeição consumida às 628 e nova falha às 660 reproduziram o problema; correção coberta nos 47 testes corretivos |
| ARP09-015 | Refeição recusada por loja tecnicamente fechada, fora do alcance de observação, era classificada como `NO_KNOWN_PROVIDER` estrutural | Usar `UNKNOWN_FAILURE` transitória quando a causa não foi observada; ausência de oferta visível não prova a causa do resultado físico | Caso financiado e distante após fecho em `tests/recovery09-backoff.test.ts`; `trueReason` conserva a causa técnica sem a divulgar ao cidadão |
| ARP09-016 | Metadados derivados incluíam estabelecimento em `actorIds`; o observer antigo exigia um só ator e classificava uma refeição paga real como falhada/ambígua | Filtrar destinatários derivados para jogador/cidadãos válidos, mantendo os verdadeiros destinatários de bens, pagamentos e informação | `tests/recovery09-observer.test.ts`; antes: consumo canónico 1, atribuído 0, falha 1; depois: consumo canónico/atribuído 1, falhas/ambiguidades 0; [prova](checks/observer-attribution-resolution.json) |
| ARP09-017 | Load de snapshot WEGO interrompido reagendava recuperação já devida às 541 para 542, alterando sequência da fila e hash da continuação | Durante a instalação, preservar tarefas existentes exatamente e criar apenas as ausentes; o clamp positivo dos wakes novos continua | `tests/recovery09-interruption.test.ts`; dois testes falharam antes, 15 selecionados passaram após a correção; [diagnóstico](checks/interruption-load-diagnosis.json), [prova após correção](checks/vitest-interrupted-restore-fixed.json) |

Estas ocorrências pertencem à integração nova do ARP. Não são atribuídas retroativamente à engine auditada na Fase 08.

## Revisões corretivas e estado das provas

ARP09-014, ARP09-015 e ARP09-016 foram reproduzidos na revisão v1 `da2b19c` e corrigidos na intermédia `8d6742e`. A execução corretiva de **47 testes em seis ficheiros passou** em 12 de novembro de 2026; [comando e logs](checks/v2-corrective-regressions.command.json), [resultado Vitest](checks/vitest-v2-corrective.json). A suíte intermédia passou **605/605 testes em 87 ficheiros** em 13 de novembro: [validação](validation-v2.json). Estes resultados históricos permanecem identificados pela sua fonte.

ARP09-017 foi então reproduzido nesse runtime intermédio. O load não violava a conservação ou a integridade estrutural, mas mudava o estado do scheduler e o futuro canónico: o hash aos 661 minutos divergia da continuação direta. É uma regressão de determinismo confirmada, de gravidade crítica. A fonte final `49f494c7653925e73d76541c1f987fc732b5c115` conserva as tarefas já existentes na instalação e passou **610/610 testes em 88 ficheiros**, tipos, conteúdo e build: [comando final](checks/final-revision-checks.command.json), [Vitest final](checks/vitest-final-revision.json). Os dois testes negativos e os 15 selecionados positivos não são somados novamente ao total 610. A suíte de fecho passou **615/615 em 89 ficheiros** com os testes adicionais do controlador. O ensaio principal confirmou 30 dias, o replay 7→8 e a leitura integral do dia 30. [Suíte de fecho](checks/vitest-close.json) · [Replay](final-replay-07-08.json) · [Leitura integral](final-readback-30.json).

ARP09-014 é uma falha comportamental confirmada: penaliza uma nova sequência apesar do sucesso anterior. O teste não demonstra por si a frequência dessa penalização em toda a cidade nem certifica um loop diário de 24 horas. ARP09-015 é uma classificação causal/percetiva corrigida; não revela ao NPC o horário ou stock distante. ARP09-016 é uma falha de semântica de metadados e atribuição de telemetria, de gravidade média: o consumo canónico e a contabilidade permaneciam registados corretamente.

A causa de ARP09-016 **não é inversão de eventos aninhados**. A reprodução confirmou FIFO: a notificação da população precede a de recuperação. O observador focal `observeRecoveryCitizen` já contava o sucesso corretamente e não foi alterado. As heurísticas urbanas do observer da Fase 08 tornam-se ambíguas com a cardinalidade incorreta; nos dados v1, usar contadores canónicos para consumo e não inferir uma taxa global de compras/refeições falhadas a partir dessas notificações. As evidências históricas não foram reescritas.

O ensaio v1 foi interrompido intencionalmente em **4 dias e 5 horas**, com `EXTERNALLY_INTERRUPTED` confirmado pelo `SIGINT` recebido no worker e um checkpoint válido. Não se classifica a execução parcial como aprovada, nem o cancelamento como falha de integridade, OOM ou exceção da engine.

## Resultados negativos legítimos

- Caixa zero e ausência de vaga podem manter desemprego e fome. O ARP não concede dinheiro, comida ou emprego.
- Uma opção conhecida pode estar desatualizada. Falhar ao chegar e só então observar a causa é comportamento esperado.
- Trabalho já realizado pode produzir salário em atraso se o empregador não tiver fundos. Esperar pagamento não cria fundos.
- Uma viagem pode falhar fisicamente e uma região pode continuar perigosa. Nenhuma rota é desbloqueada por decisão cognitiva.

## Cobertura e riscos a acompanhar

- Um nível de ação elegível não garante que todos os serviços já emitam falhas estruturadas. A cobertura automática por ação deve ser confirmada no runtime final.
- Planeamento geral de longo prazo não foi implementado só por existir o valor `long` no modelo.
- Não há serviço real de ajuda material, crédito ou roubo para oferecer rotas desse género.
- A projeção local consulta edifícios e filtra por alcance. Mesmo sem omniscência, o custo da pesquisa pode crescer; medir antes de introduzir índices novos.
- Persistência de ledger e recibos continua a exigir preservação de idempotência. Nenhuma compactação é aceite sem prova de consequências futuras equivalentes.
- As experiências de propriedades e armazenamento foram rejeitadas para integração. O ganho localizado ou de uma população não demonstrou benefício global repetível; os dados negativos permanecem preservados.
- Os dois atalhos experimentais da guarda alimentar não foram integrados. A condição visada não era representativa no checkpoint de origem; o único par privado concluído aumentou CPU em 28,67%. O cancelamento intencional do restante ensaio não é uma falha da engine. Ver [guard-PRIVATE-decision.json](guard-PRIVATE-decision.json).

A trajetória urbana final teve uma proporção de residentes com fome ≥90 superior à da Fase 08 em 570 de 720 amostras horárias comparáveis. Em dois cidadãos acompanhados na experiência sobre o mesmo checkpoint, reduzir as tentativas falhadas preservou a falta de dinheiro e a fome. A observação urbana tem prioridade alta para investigação de acesso, abastecimento e regras de reação. A causa continua por isolar. [Séries comparadas](paired-30d-observations.md) · [Experiência histórica](historical-comparison.md).
