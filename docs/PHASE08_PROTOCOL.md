# Fase 08 — protocolo de auditoria sem alteração das regras

Esta fase observa o runtime da Fase 07. Alterações autorizadas limitam-se a ferramentas, instrumentação, testes da instrumentação e relatórios. Não se corrigem os comportamentos observados nem se ajustam recursos, preços, necessidades ou prioridades para obter uma cidade estável.

## Referência e configuração

O ponto de entrada encontrado foi `ceb1264`, que contém o runtime corrigido `999fc2f` e as ferramentas posteriores a `56976c8`. O runtime deve conservar a impressão digital `aa2463bf340b72ca6eafda65518c57669ac2ee54d0573c29be776589dccd2abe`; alterações em ferramentas não representam outra versão das regras.

| Parâmetro | Valor previsto |
| --- | --- |
| População inicial | 3.000 adultos |
| Seed | `phase06-endurance-v1` |
| Workload | `phase06`, com os motores urbanos existentes |
| Duração | 86.400 minutos lógicos, 60 dias completos |
| Avanço externo | Blocos de 60 minutos, não interruptíveis |
| Fronteira diária | A partir do instante inicial 420, portanto às 07:00 |
| CTS | Desligado; nenhuma opção `causal` fornecida |
| Turn/World Cache BCCS | Não instanciadas no percurso padrão |
| Journal/arquivo frio | Não ativados automaticamente pelo runner padrão |
| Checkpoints | Armazenamento segmentado existente, páginas de 512 KiB |

A duração só estará concluída se o manifesto confirmar `startTime + 86400`. Um alvo configurado de 60 dias não certifica os prefixos incompletos. O ambiente, os limites de CPU/RAM/disco, as dependências e a configuração efetiva da instrumentação pertencem ao manifesto e ao baseline capturados, não a este protocolo previsto.

O baseline histórico de 504 testes/68 ficheiros é uma referência. A nova execução de typecheck, Vitest, conteúdo e build deve ficar separada e não pode ser substituída pelos resultados da Fase 07.

## Instrumentação e proteção do ensaio

O runner retomável da Fase 07 conserva a autoridade sobre relógio, resolução, hashes e seleção do checkpoint. Hooks de auditoria leem o mundo já confirmado; não chamam RNG, resolvedor, ações do jogador ou agendamentos. O estado operacional dos observadores é distinto do save e deve ser persistido separadamente para retomar contagens sem reiniciar silenciosamente a série.

Uma observação horária não guarda uma cópia do mundo. Guarda quantis de necessidades, contagens de atividades/emprego/região, eventos e uma amostra determinística limitada. As observações devem distinguir valores canónicos armazenados de projeções de necessidades desde `lastUpdateAt`. A projeção não se torna estado nem decisão.

O custo da instrumentação deve ser medido separadamente do avanço, da validação, do hash e do checkpoint. A sua pureza deve ser demonstrada num cenário pequeno, comparando o save portátil completo com e sem hooks. Tempos dos subsistemas podem ser inclusivos e sobrepor-se; não se somam como parcelas independentes de CPU.

Preservam-se a primeira fronteira, as fronteiras usadas em provas intermédias e o último checkpoint confirmado. O armazenamento é monitorizado antes de qualquer retenção seletiva. Não se apagam blobs por suposta obsolescência sem demonstrar que os manifestos selecionados não os referenciam. Não se usa a compactação da história canónica para tornar o ensaio artificialmente leve.

## Regras observadas na leitura do código

Estas são hipóteses de mecanismos, não conclusões sobre a frequência dos problemas nos 60 dias.

### Relógio, alimentação e repouso

- O contexto regional base considera noite entre 22:00 e 06:30 e trabalho entre 08:00 e 16:00. O contrato individual substitui a janela de trabalho; quando o ator está no seu turno, a classificação noturna é ajustada.
- Os cérebros coletivo completo e simples verificam descanso noturno ou energia baixa **antes** da condição de fome. Os limiares de energia são 28 e 25, respetivamente; os de fome para escolher uma refeição são estritamente maiores que 72 e 75.
- O cérebro individual compara utilidades: fome acima de 55 recebe `hunger * 1.5`, descanso inclui bónus noturno 90, e trabalho regular inclui personalidade. Uma oportunidade efetiva de produção alimentar pode receber prioridade 185. Não se presume que a escolha mais urgente coincide sempre com a necessidade numericamente maior.
- A exceção produtiva requer emprego e turno reais, energia suficiente, ausência de tempestade/noite, empresa operacional, forno e farinha. Só é elegível quando o ator não possui refeição e não encontra alimento regional financiável. Portanto, observar trabalho com fome não prova, por si, que o NPC ignorou uma refeição fisicamente disponível.
- Uma ação de alimentação dura 20 minutos. A compra e o consumo são propostos quando a ação termina. `activity.kind === 'eating'` não comprova consumo anterior, nem redução imediata de fome.
- A rotina de alimentação dirige-se normalmente à casa. Para NPCs, a compra preexistente exige a mesma região; a regra de aproximação de 80 metros pertence ao jogador. Compra e consumo podem ocorrer atomicamente, sem stock positivo intermédio no inventário pessoal. Esta abstração não deve ser confundida com um sistema implementado de deslocação obrigatória até à loja.
- Durante abrigo doméstico seguro em tempestade, refeições só podem usar inventário próprio. Sem alimento próprio, manter abrigo é uma consequência prevista das regras, mesmo se a loja distante possui stock.
- Fome aumenta a 0,07 por minuto acordado e 0,035 a dormir, limitada à escala 0–100. Os valores guardados só se materializam nas atualizações do ator. Energia aumenta a dormir e diminui conforme atividade. A auditoria não modifica estas taxas.
- Uma ação válida ainda em curso é preservada na próxima atualização; a avaliação de necessidades não implica que a ação seja interrompida. Ao terminar, o efeito anterior é processado antes da nova intenção.

### Outros sistemas

O planeador de ambições é distinto dos cérebros de rotina. A população inicial recebe apenas um subconjunto esparso de objetivos profissionais; não se pode interpretar ausência de objetivo pessoal em todos os cidadãos como perda de dados. Os planos preservam ações em curso e adiam ambições perante necessidades urgentes.

Mortes, desemprego, emigração e falências são apenas as consequências já existentes. Não se acrescenta mortalidade por fome para tornar o ensaio mais dramático ou realista.

## Hipóteses e provas pretendidas

| Hipótese | Evidência necessária | O que não basta |
| --- | --- | --- |
| O snapshot das 07:00 exagera a persistência da fome | Série horária; minutos/horas consecutivos; consumo efetivo após abertura | Uma fotografia favorável às 08:00 |
| Há escassez produtiva | Fluxos e stocks de insumos/produtos, trabalhadores presenciais, capacidade e procura financiável | Contar pessoas com fome |
| Há bloqueio distributivo | Carga disponível/em trânsito, rotas, ETA e atrasos; stock no destino | Stock agregado positivo na cidade |
| Há barreira monetária | Preço/stock acessível ao ator e saldo, depois tentativa/resultado | Caixa empresarial ou riqueza média da cidade |
| Rotinas impedem alimentação viável | Ator com meios reais, intenção/atividade, ação em curso, tentativa e horário da loja | Ver trabalho ou sono e fome no mesmo snapshot |
| NPC ficou preso | Persistência da mesma ação/viagem além do prazo; tarefas e efeitos sem progresso em várias amostras | Ação longa válida ou plano suspenso com motivo |
| Há fuga de memória | Retenção viva inexplicada e reprodutível, discriminando história/índices/caches/GC | RSS maior num processo envelhecido |
| Scheduler deixou trabalho pronto | Tarefa pendente anterior ao relógio confirmado, com elegibilidade e limites observados | Fila com milhares de tarefas futuras |

Exemplos detalhados da amostra devem incluir identidades persistentes, região, cérebro, emprego, necessidades, inventário, saldo, início/fim da atividade, próxima decisão, mudanças observadas e origem dos dados. Uma amostra limitada não demonstra a frequência populacional de uma anomalia; as contagens horárias fornecem o denominador.

## CPU, memória e persistência

As janelas 1–10, 11–20, 21–30, 31–40, 41–50 e 51–60 mantêm os seus dados e o número de amostras. Tempos incompletos não entram como dias completos em medianas. Mudanças de hardware ou processo são identificadas; latência de parede inclui concorrência e pode variar sem alteração da engine.

Relatar user/system CPU, parede, quantis de turnos, eventos/decisões/transações e trabalho efetivo. Separar avanço da ferramenta, observações, validação, hash/exportação, escrita e carga. Se a atribuição por subsistema for amostragem V8 ou tempo de parede envolvente, identificá-la assim.

RSS, heap, external e ArrayBuffers são amostrados nas fronteiras documentadas. `maxRSS` é o máximo observado pelo SO durante o processo; valores pós-checkpoint não certificam picos síncronos internos. GC não é forçado como mecanismo normal. O Memory Budget limita operações/caches por bytes declarados, não todo o RSS.

O percurso padrão não cria um journal durável nem BCCS. Nessa configuração, apresentar a ausência como “não ativo”, não como melhoria medida de tamanho ou custo zero de uma operação executada. Os dados confirmados do ensaio pertencem aos checkpoints e aos manifestos do runner. Um teste isolado de journal/CTS só é realizado se não comprometer o produto central.

## Restauração, estados e conclusão

Em pelo menos uma fronteira intermédia, libertar o mundo operacional antes de carregar outro. Reexecutar um período curto e comparar hash e bytes completos com a fronteira correspondente do percurso principal. A comparação deve incluir mundo, RNG e scheduler, sem normalizar diferenças. Preservar os efeitos e recibos necessários à deduplicação.

Uma tentativa pode ser `PASSED`, `FAILED_INTEGRITY`, `FAILED_RUNTIME`, `FAILED_OOM`, `TIMED_OUT`, `EXTERNALLY_INTERRUPTED`, `INCOMPLETE` ou `NOT_RUN`. Não inferir OOM de um desaparecimento de processo. Preservar a última fronteira e as métricas anteriores em qualquer falha. Retoma exige comando explícito e fonte/configuração compatíveis; não continua automaticamente com o ambiente encerrado.

Os sete relatórios finais distinguem factos observados, interpretação por código, hipótese provável e causa demonstrada. Incluem uma linha por dia, dados horários disponíveis, casos individuais, crescimento das estruturas, anomalias com severidade e recomendações para a Fase 09. Métricas ausentes são “não medido”. Recomendações não são implementadas nesta fase.
