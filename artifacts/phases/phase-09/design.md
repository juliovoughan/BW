# Fase 09 — desenho e fronteiras de integração

Referência inspecionada: `ef6cc74`. O baseline desta fase voltou a executar 517 testes em 73 ficheiros, typecheck, validação de conteúdo e build, com sucesso. [baseline.json](baseline.json) e os logs originais preservam o comando e as datas. Os resultados históricos da Fase 08 não são apresentados como um novo ensaio de 60 dias da Fase 09.

## Decisões

- **Filtro obrigatório de nível:** apenas ações importantes (4) e vitais (5). Ações fúteis (1), sociais opcionais (2) e sociais importantes (3) não entram, mesmo se o chamador lhes atribuir urgência crítica.
- **Recuperação após falha:** Utility AI continua a escolher o desejo. O ARP não é um motor cognitivo concorrente nem um substituto do scheduler.
- **Verdade técnica separada de perceção:** o resultado da operação pode conter ambas; a memória cognitiva retém apenas a causa percebida. O contexto recebe estado próprio, observações e crenças recebidas.
- **Pesquisa limitada e reproduzível:** limite de opções/nós/profundidade/ciclos/tempo lógico, ordem estável por ID, sem draws RNG novos. CPU é métrica, não condição canónica de abandono.
- **Dois horizontes operacionais:** necessidade imediata e causa financeira de médio prazo. O tipo de horizonte longo é extensível, mas não constitui uma política operacional de longo prazo.
- **Memória compacta:** no máximo seis falhas recentes, um objetivo raiz compacto, três subobjetivos e oito recibos por ator no default. Requisitos e árvores não são persistidos. Cohorts e perfil temporal são derivados.
- **Recursos reais:** compras, consumo, viagens, candidatura, trabalho e salário usam os serviços anteriores. Não se inventou doação, crédito, venda de bens ou roubo.
- **Compatibilidade explícita:** saves antigos sem componente continuam inativos e não são modificados por inspeção. `recovery: true` é upgrade explícito em cópia; workload `phase09` inclui o componente versionado. O envelope de save não foi substituído.
- **Desempenho e comportamento separados:** ARP on/off pode alterar ações e hashes por design. Uma otimização sem alteração de regras tem de conservar hashes/bytes completos do workload equivalente.
- **Repetição consecutiva, não vitalícia:** o sucesso real que termina os subobjetivos encerra a sequência de backoff. Uma nova falha começa em um, mantendo o histórico anterior para memória/auditoria.
- **Ausência de observação não é causa observada:** uma refeição tecnicamente recusada por loja fechada pode ter causa percebida desconhecida num cidadão distante. O factory não transforma automaticamente uma oferta não vista em bloqueio estrutural `NO_KNOWN_PROVIDER`.
- **Identidades de ator semanticamente válidas:** os destinatários derivados de contas/inventários só entram em `actorIds` quando são jogador/cidadãos. Estabelecimentos continuam entidades económicas, sem se tornarem participantes humanos da refeição.
- **Restauração preserva a fila confirmada:** instalar handlers não reagenda tarefas de recuperação já presentes. Um snapshot WEGO interrompido pode conter tarefas devidas no instante atual; `dueAt`, sequência, prioridade e payload permanecem exatos. Apenas tarefas ausentes são reconstruídas. Novos wakes continuam sujeitos ao limite temporal positivo normal.

## Revisões e ensaios separados

`da2b19c` é a revisão operacional v1, com fingerprint `987fc8aba10ce96e98c08cc02b3205bef6b1c112e1edf9221f33d9e03f16dfa4`. O ensaio v1 terminou por interrupção intencional confirmada em 4 dias completos e mais 5 horas, com checkpoint recuperável.

As primeiras três correções pertencem à revisão intermédia `8d6742e1287bcc26cc8d8d34be49ac891097f505`, fingerprint `35ffb74d90732afeeefc0934dfa2670c01c8984b80fd9eca66ebc5c3095a3e88`, validada com 605 testes em 87 ficheiros. A correção posterior de restauro de tarefa já devida produziu a revisão final **`49f494c7653925e73d76541c1f987fc732b5c115`**, fingerprint `be00288d9ecbd5f8369964cc1385f439b2ec503a4e817641f1f452d9bb2808cd`, 184 ficheiros. Na revisão operacional passaram **610 testes em 88 ficheiros**, tipos, conteúdo e build. A verificação de fecho passou **615 em 89 ficheiros** com os testes adicionais do controlador. O formato continua `recovery.version: 1`; a retoma de um ensaio exige a fonte registada no seu manifesto, sem reinterpretar um percurso anterior com regras novas.

As medições v1 e intermédias de A/B e caches e a resistência da fonte final permanecem identificadas separadamente. Não se agregam tempos de diferentes revisões ou reinícios do executor numa única mediana. O principal final usa CTS desligado e não instancia BCCS nem journal; custos ausentes nesse percurso não são benchmarks de custo zero dessas funcionalidades.

## Defaults e limites

| Parâmetro | Default |
| --- | ---: |
| Falhas recentes por ator | 6 |
| Objetivo raiz compacto | 1 |
| Subobjetivos persistentes por ator | 3 |
| IDs recentes de falha | 8 |
| Opções avaliadas | 24 |
| Nós de pesquisa | 32 |
| Profundidade | 4 |
| Horizonte imediato | 180 minutos |
| Orçamento de tempo lógico | 10.080 minutos |
| Backoff transitório / alternativo / estrutural | 10 / 30 / 180 minutos |
| Backoff máximo | 1.440 minutos |
| Janela de memória de falha | 10.080 minutos |
| Cohorts de recuperação | Até 32 |

## Caminho de confirmação

```text
Utility AI → ação real → resultado físico
                          ├─ sucesso → rotina existente
                          └─ falha elegível → perceção → memória compacta
                                                       → pesquisa limitada
                                                       → subobjetivos
                                                       → scheduler existente
                                                       → serviço real + resolver
```

A alimentação vital, a viagem importante recusada e a observação de salário em atraso possuem hooks automáticos reais. O nível 4/5 é elegibilidade; não significa integração automática de cada objeto ou serviço. Sucessos só encerram o objetivo da ação correspondente. Falhas secundárias conservam a necessidade raiz e o backoff específico do alvo.

A guarda de refeição bloqueada filtra a opção impossível na Utility AI dos três cérebros depois da falha observada; não muda scores, necessidades, distâncias cognitivas ou valores económicos. A personalidade consultada é a efetiva/evoluída. A elegibilidade filtrada segue caminho convencional quando CTS está presente, e o CTS continua desligado por padrão.

O resolvedor valida os comandos de recuperação juntamente com os efeitos físicos quando devolvidos pelo mesmo executor. Os serviços existentes de descoberta e contratação já confirmam as próprias operações através do resolvedor; a recuperação regista depois o resultado real. Nada é confirmado numa cache especulativa.

## Verificação

Os testes de núcleo cobrem nível/urgência, causa percebida, ausência de informação secreta, limites, ciclos, backoff, comida própria, rendimento pendente e pureza. Integrações reais cobrem falha de refeição, continuidade de save, cérebros, morte, viagens, contratação e conservação. O resultado final da suíte, os ensaios e limitações são publicados em [phase-summary.md](phase-summary.md); não derivar aceitação apenas da existência dos tipos.

## Decisão sobre otimizações

As candidatas de alocação do validador de propriedades e de codificação/exportação foram **REJEITADAS para integração**. O runtime mantém os validadores e streams de referência. Os resultados completos, inclusive regressões, estão em [performance-property-summary.md](performance-property-summary.md) e [persistence-decision.json](persistence-decision.json).

Os atalhos experimentais de guarda alimentar também não foram integrados. A primeira comparação conservou resultados, mas o checkpoint não possuía atores elegíveis para o mecanismo proposto no ponto de partida. A candidata privada teve apenas um par medido concluído, mais lento, e não representava a condição financeira visada nesse checkpoint. A [decisão](guard-PRIVATE-decision.json) conserva equivalência, elegibilidade, resultado desfavorável e cancelamento intencional do restante ensaio. A revisão final conserva o caminho convencional, sem declarar redução geral de CPU, RSS ou tamanho de save.
