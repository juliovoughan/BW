# Ciclo de vida das intenções

O estado inicial é `planned`. Uma intenção torna-se elegível quando chega a primeira janela possível, o prazo continua válido e os pré-requisitos terminaram com sucesso. Uma intenção com filho em curso aguarda. A seleção compara primeiro o nível, depois a utilidade, a criação e a sequência. Suspender mantém o lugar lógico e a prioridade. Intenções elegíveis podem executar enquanto outra espera. [Seleção e transições](../../../packages/core/src/actions/queue.ts)

| Estado | Condição |
| --- | --- |
| `planned` | Pedido admitido, possivelmente com data futura ou dependências |
| `active` | Execução iniciou e está associada à atividade ou viagem do ator |
| `suspended` | Motivo e instante de retoma permanecem na fila, com evidência exigida quando aplicável |
| `completed` | Efeito confirmado ou objetivo imediato já satisfeito |
| `failed` | Execução terminou sem satisfazer o contrato |
| `cancelled` | Prazo expirou, dependência falhou ou ocorreu interrupção elegível |
| `superseded` | A intenção deu lugar a outra, como numa troca para mercado conhecido |

Uma compra pode passar diretamente de `planned` a `completed` quando o ator já está no balcão. Viagens e refeições possuem execução temporizada. Se a compra falhar por stock, permanece suspensa ou pode dar lugar a uma alternativa conhecida e sustentada por evidência. A suspensão preserva a data de retoma entre avaliações. A política de interrupção distingue interrupção imediata, ponto seguro e secção não interrompível. Refeições e trabalho de rotina protegem a respetiva secção em curso. A alteração do vínculo de emprego preserva uma refeição já iniciada. Uma conversa revalida o contacto também no fim. [Executor](../../../packages/simulation/src/actions/engine.ts) · [Mudança de emprego](../../../packages/core/src/economics/resolver.ts) · [Fecho da rotina](../../../packages/simulation/src/population/engine.ts)

A deduplicação usa ator, tipo, alvo, ação de objeto, finalidade, vínculo parental, destino e produto quando especificado em ambos os pedidos. Pode aumentar a prioridade conservando o ID e a suspensão. O núcleo limita o tamanho da fila, a quantidade de dependências e a profundidade parental e rejeita ciclos. Estados terminais podem ocupar espaço até a fila precisar de o recuperar. Ao sair da cidade ou morrer, os pedidos ativos deixam de ser despachados. [Validação do núcleo](../../../packages/core/src/actions/validation.ts) · [Transações](../../../packages/core/src/resolver.ts) · [Demografia](../../../packages/core/src/demography/resolver.ts)

As regressões cobrem concorrência de três origens, filho de deslocação, espera de minuto 420 a 780, validação de prioridades, orçamento, conhecimento localizado e continuidade após restauro. [Testes de núcleo](../../../tests/action12-core.test.ts) · [Testes de runtime](../../../tests/action12-runtime.test.ts)
