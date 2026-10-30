# Contratos de expansão (propostos, não implementados)

Os domínios abaixo ainda não possuem motores completos próprios. O protótipo já oferece mercados/produção básicos, contratos/candidaturas, objetos, contas, salários, vínculos e memórias; estas peças devem ser reutilizadas nas expansões. Ver [LIFE_ENGINE.md](LIFE_ENGINE.md) para as APIs executáveis. A tabela descreve apenas os contratos adicionais.

Todo motor deverá receber `EngineContext`, registar handlers identificáveis, ler um snapshot lógico e enviar `CommandProposal[]` ao resolvedor. O payload de uma tarefa deve ser JSON; handlers e caches derivados ficam fora do save. Cada nova espécie de estado exige validação, invariantes, comandos e migração do formato quando aplicável.

| Domínio | Estado a acrescentar | Comandos / recursos em disputa | Eventos e dependências |
| --- | --- | --- | --- |
| Economia | Ordens comerciais, novos bens, falências, impostos e investimento | Reutilizar transações de stocks/dinheiro; reservar encomendas | Logística, escassez e finanças municipais |
| Emprego/serviços | Qualificações, promoções, avaliação e contratos especializados | Reutilizar vagas/contratos/salários; reservar capacidade de serviço | Turno alterado, serviço aberto; propriedade e saúde |
| Transporte | Grafo viário, veículos, viagens, cargas | Reservar passagem/assento/carga; concluir viagem uma vez | Via bloqueada, chegada; clima e logística |
| Propriedade/construção | Títulos, arrendamentos, projetos, materiais | Transferir título/custos, consumir materiais, alterar chunk | Obra concluída, herança; economia e transporte |
| Saúde | Diagnósticos, riscos, tratamentos, contactos | Aplicar lesão/tratamento, incapacidade e morte | Exposição, emergência; ambiente e serviços |
| Crime/justiça | Incidentes, testemunhos, provas, processos | Registar factos distintos de crenças; reservar resposta | Denúncia, pedido de socorro, decisão legal |
| Relações/conhecimento | Crenças com fonte/confiança, rumores e consentimentos | Atualizar vínculo, difundir informação elegível | Interação, descoberta; memória e narrativa |
| Organizações | Membros, cargos, contas, objetivos institucionais | Eleger/substituir dirigente, gastar recursos | Sucessão, falência; economia e política |
| Magia/mistério | Regras de recurso, locais ocultos, artefactos, conhecimento | Consumir recurso/resolver fenómeno segundo conteúdo | Descoberta rara; ambiente e conhecimento |

O estado objetivo deve permanecer separado das crenças. Transferências únicas devem incluir precondição de proprietário e integrar pagamento/entrega na mesma proposta. Novas causas de morte devem usar o comando de arquivo e conservar obrigações. Interações sensíveis exigem adultos, preferências e consentimento quando aplicável; consequências de violência são não gráficas.

Antes de ativar um motor novo, testar replay com save intermédio, avanços com durações diferentes, interrupções, falhas de pré-condição e conservação de recursos. Depois medir custo por lote em 100/300/1.000/3.000 cidadãos.
