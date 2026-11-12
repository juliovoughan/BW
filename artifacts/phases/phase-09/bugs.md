# Fase 09 — bugs, regressões e limites

Este ficheiro separa correções da implementação em curso, comportamentos económicos legítimos e cobertura pendente. Os testes e medições finais são indexados em [phase-summary.md](phase-summary.md).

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

Estas ocorrências pertencem à integração nova do ARP. Não são atribuídas retroativamente à engine auditada na Fase 08.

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
