# Defeitos tratados na Fase 12

| Caso | Correção | Prova |
| --- | --- | --- |
| Uma meta executava a compra durante uma espera | A elegibilidade do objetivo e da intenção respeita a suspensão. Outra intenção elegível pode executar | Teste do minuto 420 com espera até 780 |
| Um objetivo de abastecimento podia gastar saldo comprometido | O orçamento é verificado no contrato de balcão. A aproximação é diferida quando não há saldo doméstico disponível | Testes de objetivo real e origem remota, sem transferência de stock nem débito |
| Deslocação de compra só começava além do alcance real | A compra fora do raio de 4 m cria uma aproximação com a prioridade da intenção pai | Teste de 20 m com movimento físico antes de um único pagamento |
| Stock distante podia influenciar uma decisão de trabalho | A oportunidade produtiva usa ofertas observadas e exige presença no local de trabalho | Teste pareado com a mesma informação do ator e duas quantidades reais distantes |
| Facto social irrelevante antecipava nova tentativa | Esperas usam dependência de mercado, produto, idade da evidência e destinatário. Um stockout observado pode gerar memória local | Teste com facto irrelevante, reposição distante e observação local |
| Despedimento podia fechar uma refeição já iniciada | A revisão de emprego só interrompe a atividade afetada. Ao concluir, a fila verifica a correspondência entre intenção, atividade e início | Teste com `economic.dismiss` durante a refeição e uma unidade efetivamente consumida no fim |
| Conversa podia começar ou terminar com um interlocutor ausente | A posição lembrada pode orientar aproximação. A presença atual é verificada no começo e na conclusão | Testes com alvo ausente em ambas as fronteiras |
| Dependente podia ficar pendente após falha do pré-requisito | O scheduler da fila consulta a mesma condição de expiração usada no resolvedor de intenções | Teste de ação dependente sem prazo após falha irreversível |

[Testes do runtime](../../../tests/action12-runtime.test.ts) · [Testes de conhecimento](../../../tests/knowledge12.test.ts) · [Validação económica](../../../tests/action12-trade.test.ts)
