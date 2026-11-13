# Recomendações para a Fase 10

Estas recomendações não são novas mecânicas implementadas. A prioridade final depende dos ensaios registados em [phase-summary.md](phase-summary.md).

| Prioridade | Ação | Evidência / problema | Benefício esperado | Risco e esforço |
| --- | --- | --- | --- | --- |
| P0 | Preservar o filtro de ação 4/5 em cada novo ponto de entrada | Urgência isolada não distingue ações sociais importantes de ações vitais | Evita ativação indevida e trabalho desnecessário | Baixo risco; esforço baixo por serviço |
| P0 | Completar cobertura de falhas reais antes de declarar ARP universal | Refeição, viagem recusada e payroll têm hooks; contratos/rotas ainda não cobrem cada serviço essencial | Recuperação consistente de deslocação, trabalho e objetos essenciais | Risco médio de interferir em ações pendentes; esforço médio |
| P0 | Exigir replay e conservação para qualquer mudança de persistência | Ledger/recibos são estado confirmado e deduplicação, não cache descartável | Reduz volume sem duplicar efeitos antigos | Risco alto; esforço alto |
| P0 | Preservar o reset de sequência após sucesso real e testar ciclos de vários dias | A v1 acumulava backoff histórico apesar de uma refeição bem-sucedida; correção v2 tem reprodução dedicada | Evita penalizar indefinidamente uma nova recuperação | Risco baixo na manutenção do contrato; esforço médio para resistência |
| P0 | Manter metadados de ator e telemetria causal verificados | Estabelecimento em `actorIds` falseava atribuição de refeições na v1, apesar do consumo canónico correto | Contadores operacionais interpretáveis e comparação honesta | Risco baixo; esforço baixo por integração, médio para operações com vários atores |
| P1 | Priorizar triggers de informação e estado próprio sobre wake global | Informação remota não pode tornar-se conhecimento instantâneo | Menos retries e custo cognitivo com causalidade preservada | Risco médio; esforço médio |
| P1 | Distinguir falta de informação de bloqueio estrutural observado | Loja fechada fora de alcance era inferida como ausência estrutural de fornecedor; v2 usa causa desconhecida | Reavaliação proporcional à evidência, sem omniscência | Risco médio de retries excessivos; esforço médio na validação de cenários |
| P1 | Medir pesquisa de contexto e validação no workload completo | Candidata de alocações de propriedades teve ganhos em 3.000 e regressões em 100/1.000; não foi integrada | Identificar scans/alocações com impacto real | Risco baixo na instrumentação; esforço médio |
| P1 | Medir elegibilidade e frequência real antes de otimizar uma guarda | Atalho sem memória alimentar não tinha atores elegíveis no checkpoint; a candidata financeira também não representava caixa zero e o par concluído foi mais lento | Evita otimizações de caminhos pouco exercitados e conclusões baseadas em ruído | Risco baixo; esforço médio para escolher workloads representativos |
| P1 | Concluir a escada de resistência e readback quando não concluída | Ensaios parciais não certificam 30/60 dias | Deteta crescimento de filas, memória e histórico | Esforço de execução elevado; sem pressupor continuidade automática |
| P1 | Avaliar custos de checkpoint, exportação e recuperação em processos isolados | Resultados iniciais de armazenamento têm ruído e regressões | Decisão segura sobre otimização, CPU e pico RSS | Risco baixo na medição; esforço médio |
| P2 | Expandir alternativas apenas com serviços económicos reais | Ajuda, crédito e alienação de bens não estão disponíveis como rotas operacionais | Mais soluções plausíveis para privação monetária | Risco de criar recursos ou contabilidade incompleta; esforço alto |
| P2 | Desenvolver políticas de longo prazo após estabilizar o imediato/médio | O modelo tem horizonte longo, sem gerador geral operacional | Continuidade de estabilidade financeira futura | Risco médio de custo e planos inviáveis; esforço alto |

Não priorizar interface gráfica, novas doenças, criminalidade, governo, educação ou magia antes da integridade e do custo dos sistemas já existentes. CTS e BCCS continuam experimentais; não os ativar por padrão com base apenas numa melhoria de latência localizada.
