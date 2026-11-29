# 14.2 — Revisão técnica externa

**Estado atual: PARTIAL, validação populacional em curso.** Aprovação externa pendente. O controlo é `4e41e247307bcb4fbff88925186d237998bc1c6c` e a candidata é `ab59562bd0cfdd34e0582e80a0c44eaf17a10ea4`. Os hashes de runtime são `2509b76eed12a2fa2b18dc12119d5301bd6cf979b7a5c1284f6e40b190ffc6af` e `556e8e159bda1b2db55d73325dff5b3f1b3237075488c2d61b33db501a748e53`, respetivamente. As diretivas e a revisão GPT/Claude permanecem no caminho original. [Desenho](experiment-design.md) · [Diretivas](../../../../Diretivas%20de%20revis%C3%A3o%20externa%20%28Claude%29)

## Correção demonstrada

Uma observação à hora 4.779 confirmava stock cuja primeira unidade FEFO vencia em 4.800. O prazo original de tentativa era 4.808. A observação antiga exigia apenas 20 minutos úteis e removia a suspensão, apesar de a mesma unidade falhar o contrato mínimo de checkout e refeição. Com a correção, a observação local para uma suspensão por stock no workload `phase13` incorpora o minuto de checkout já exigido pelo balcão. O teste insere ainda uma unidade mais fresca por trás da unidade a expirar. A fila espera enquanto a unidade à frente permanece e retoma ao observar a oferta útil. O saldo muda uma única vez, a validade é preservada e o registo ARP anterior continua presente. [Teste em falha](fefo-before.log) · [Teste corrigido](fefo-after.log)

As informações recebidas à distância continuam a ser crenças do ator. Uma aproximação, atraso ou concorrência posterior continua sujeita a validação física. O orçamento, a cotação explícita, o horizonte PNS, a produção, a fisiologia, os horários e os workloads históricos conservam os contratos exercitados. A prova dirigida confirma os prazos 451/661 no modo histórico e 661/661 com coordenação, sem nova implementação desses prazos.

## Evidência dirigida

| Requisito | Estado dirigido | Prova |
| --- | --- | --- |
| BW14-FOOD-001 | Parcial | Diagnóstico focal Wetland e reprodução da retoma FEFO. Frequência da retoma indevida no ensaio urbano por verificar. |
| BW14-FOOD-002 | Verificação dirigida | Quantidades 1/2/3 explícitas, comparação qualitativa 3→1, reduções por stock/capacidade/orçamento, conservação, FEFO, compra e consumo singular, continuidade portátil. |
| BW14-ARP-002 | Verificação dirigida | Prazos, evento irrelevante, observação local, alternativa conhecida com movimento físico, prioridade 3 sem ARP, persistência e compra singular. |
| BW14-QUEUE-004 | Falha de retenção reproduzida | Na sonda, a meta de abastecimento completou após perder a referência porque já possuía o alimento adquirido. O reparo geral continua reservado à 14.3. |

Os 40 testes dirigidos passaram. Os pilotos do controlo e da candidata compararam processos com observação compactada, paragem no dia 1 e retoma frente ao avanço contínuo sem observação. Os hashes, bytes e commits de checkpoint coincidiram em ambos os pilotos de 20 residentes. A execução populacional usa a matriz integral, com estados por braço publicados à medida que são confirmados. [Piloto controlo](runner-pilot.json) · [Piloto candidata](candidate-pilot.json) · [Matriz](matrix.json) · [Fila](queue-retention.json)

## Reprodução

```sh
npm test -- tests/phase14-stage142-recovery.test.ts tests/phase14-stage142-food.test.ts tests/action12-runtime.test.ts tests/knowledge12.test.ts tests/action13-food.test.ts tests/action13-recovery.test.ts
npm test -- tests/phase14-stage142-runner.test.ts tests/phase14-stage142-report.test.ts
node --import tsx tools/audit/phase142-queue-retention.ts
npm run check
```

A matriz e os relatórios usam os comandos da secção 14.2 no progresso. Os processos urbanos históricos retomam na fronteira do dia 5. Os dois braços de cada seed usam a mesma instrumentação e as janelas aprovadas. [Progresso e comandos](../PROGRESS.md) · [Runner](runner.md)

## Pontos para revisão Claude e GPT

- Rever o recorte do predicado FEFO. A correção trata uma prova local de retoma por stock e comparte a duração já usada no checkout, com revalidação na execução.
- Conferir a análise de Wetland quanto a escassez física, inacessibilidade, horário e incidência de causas simultâneas. A intervenção de acesso mede a restrição física no instante de observação.
- Confirmar os critérios populacionais, as diferenças entre sementes, as séries regionais, a continuidade e a atribuição de viagens e ARP antes de emitir aprovação externa.
