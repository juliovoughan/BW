# Interações e aproximação

Os percursos migrados resolvem o alvo através de `interactionTarget` e verificam a região e o alcance em metros. Quando o ator está fora do alcance, o executor cria um filho `travel` com prioridade, utilidade, origem e prazo da intenção pai. O filho começa pelo serviço de mobilidade, que calcula rota, custos e tempo. O pai aguarda o filho e volta a validar o alvo quando este termina. [Regras de alcance](../../../packages/simulation/src/actions/interaction.ts) · [Serviço de mobilidade](../../../packages/simulation/src/mobility/index.ts)

| Interação | Alcance | Cenário representativo |
| --- | ---: | --- |
| Ator → estabelecimento | 4 m | Um comprador a 20 m aproxima-se, chega e paga uma vez |
| Ator → residência ou trabalho | 4 m | Uso de alvo físico de casa ou do contrato de emprego |
| Ator → objeto | 35 m | Aproximação, reserva, leitura e conclusão de um objeto existente |
| Ator → ator | Configuração social, inicialmente 80 m | Conversa temporizada e validação da posição real ao iniciar |

Uma posição social lembrada pode justificar deslocação. A execução requer a posição atual do contacto e a sua elegibilidade, incluindo ao confirmar a conversa. A viagem sugerida passa a movimento efetivo quando o motor confirma progresso ou chegada com deslocação positiva. [Regressões do runtime](../../../tests/action12-runtime.test.ts) · [Regressões do alcance](../../../tests/action12-interaction.test.ts)

Uma compra e uma deslocação para trabalho ou descanso podem partilhar uma paragem quando ambas estão elegíveis no mesmo nível. O planeador existente limita desvio, fundos e horário. A fila usa uma margem para despacho e atendimento, e o orçamento do balcão pode reservar a tarifa do troço seguinte. Ao chegar à paragem, a compra elegível tem precedência dentro do mesmo nível para permitir o atendimento. Fome crítica e condições perigosas impedem a consolidação. O registo `consolidatedCompleted` observa uma compra seguida pela aceitação do troço seguinte. A conclusão física desse troço usa o contador de chegadas. [Planeamento de paragem](../../../packages/simulation/src/food/trips.ts) · [Despacho da paragem](../../../packages/simulation/src/actions/engine.ts)

O diagnóstico mantém etapas separadas. Uma comparação de destinos mede opções. Uma chamada ao planeador mede avaliação de rota. Uma proposta de percurso viável mede viagem planeada. O resolvedor confirma viagem aceite. O observador de benchmark verifica o primeiro progresso positivo de cada percurso, incluindo viagens iniciadas fora da fila no grupo de controlo. Conclusão e cancelamento usam as transições correspondentes da mobilidade. [Observador de viagens](../../../tools/audit/phase12-observer.ts) · [Referência histórica dos contadores](../phase-11/travel-counter-map.md)

Os contadores internos do executor abrangem os percursos que passam pela fila. `optionsEvaluated` mede as opções de mercado examinadas no despacho ou na troca de alvo. `replans` mede a substituição de mercado efetuada no executor. Os três cérebros, o PNS e a mobilidade têm percursos de avaliação próprios. No replay de um checkpoint, os percursos aceites na janela e os primeiros progressos podem ser diferentes porque uma deslocação pode atravessar a fronteira. [Contadores do executor](../../../packages/simulation/src/actions/engine.ts) · [Instrumento de replay](../../../tools/audit/phase12-checkpoint-replay.ts)
