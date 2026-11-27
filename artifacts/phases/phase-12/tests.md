# Verificações da Fase 12

`npm run check` terminou com código 0, 736 testes aprovados em 111 ficheiros, typecheck, conteúdo e build aprovados. A entrega preserva 703 testes anteriores e acrescenta 33. O build registou avisos de dependência Zod e do tamanho do bundle. [Baseline e verificação](baseline.json) · [Log final](checks.log) · [Auditoria de referência](../../../AUDITORIA_REQUISITOS.md)

| Suíte | Verificações |
| --- | --- |
| `action12-core` | Fila limitada, pré-requisitos, prioridade, deduplicação, espera e atomicidade da validação |
| `action12-interaction` | Distância e região por contrato, herança da prioridade e ausência de posição privada de interlocutor |
| `action12-trade` | Orçamento zero, limite de alcance, falha transacional por stock e intervenção isolada no défice previsto |
| `knowledge12` | Oferta distante, conhecimento preservado ao sair do raio e decisão produtiva |
| `action12-runtime` | 18 cenários reais, incluindo objetivo pessoal, alternativa conhecida, compras, deslocações, interrupção, migração e continuidade |

[Núcleo](../../../tests/action12-core.test.ts) · [Alcance](../../../tests/action12-interaction.test.ts) · [Compra](../../../tests/action12-trade.test.ts) · [Conhecimento](../../../tests/knowledge12.test.ts) · [Runtime](../../../tests/action12-runtime.test.ts)

A primeira suíte preservada no arquivo de 21 de novembro foi executada enquanto uma fixture era editada. O build dessa tentativa identificou tipos opcionais usados em argumentos obrigatórios. A correção da fixture foi incluída antes da verificação final. [Execução preliminar](checks-nov21-preliminary.log)
