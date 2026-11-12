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

As candidatas de alocação do validador de propriedades e de codificação/exportação foram **REJEITADAS para integração**. O runtime mantém os validadores e streams de referência. Os resultados completos, inclusive regressões, estão em [performance-property-summary.md](performance-property-summary.md) e [persistence-decision.json](persistence-decision.json). Não se declara redução geral de CPU, RSS ou tamanho de save.
