# Revisão intermédia da fonte operacional da Fase 09

Captura: 2026-11-16T08:31:50.226350+00:00. Esta revisão é somente leitura e não constitui uma aprovação de um ensaio ainda incompleto. Não foram hidratados mundos, iniciadas simulações nem repetida a suíte em paralelo com o ensaio principal.

## Proveniência confirmada

- Commit operacional: `49f494c7653925e73d76541c1f987fc732b5c115`.
- `sourceProvenance()` executado nesta revisão: `runtimeDirty: false`, SHA `be00288d9ecbd5f8369964cc1385f439b2ec503a4e817641f1f452d9bb2808cd`, 184 ficheiros.
- A prova bruta `checks/vitest-final-revision.json` contém 610 testes aprovados, zero falhados, 88 ficheiros e `success: true`. O manifesto do comando final regista exit code 0 para tipos, suíte, conteúdo e build, em 13 de novembro de 2026. Não são resultados reexecutados em 16 de novembro.
- `git diff ef6cc74 --name-only -- apps/game artifacts/phases/phase-07 artifacts/phases/phase-08`: vazio. A fase preserva a UI e as evidências anteriores.
- Nenhuma alteração pendente em `packages`, `apps`, `package.json` ou `package-lock.json` nesta revisão.
- Progresso principal observado: **11/30 dias completos, INCOMPLETE**, instante 16260, hash `b2a82c03835e3303124efecf4eefcab354c9d515b410af1a6d3a2969401defaa`. Esta linha é uma captura; o manifesto pode avançar depois.

## Contratos e comportamento verificados por inspeção

| Requisito | Resultado e prova |
| --- | --- |
| ARP somente em níveis 4 e 5 | IMPLEMENTADO / TESTADO. `recordRecoveryFailure` recusa os níveis 1–3 antes de memória/plano, incluindo urgência crítica; testes core e integração dedicados. Níveis e urgência são eixos distintos. |
| Utility AI preservada | IMPLEMENTADO. Recuperação segue falha real e retira apenas refeição conhecida como inviável da elegibilidade; os três cérebros, scores e necessidades existentes permanecem. Trata-se de mudança de comportamento intencional, documentada. |
| Causa técnica separada da perceção | IMPLEMENTADO / TESTADO. O núcleo não recebe mundo/RNG e persiste `perceivedReason`; sem observação usa `UNKNOWN_FAILURE`, omite alvo oculto e não copia `trueReason`. |
| Conhecimento limitado | IMPLEMENTADO / TESTADO nos cenários cobertos. Contexto usa caixa/inventário/contrato próprios, crenças recebidas e observação local. Não lê `SocietyState.facts` como conhecimento; ofertas remotas retidas não são atualizadas com stock/preço global. A operação física pode legitimamente falhar. |
| Subobjetivos e urgência | IMPLEMENTADO. Alimentação imediata e rendimento de médio prazo separados; emprego não é chamado de refeição imediata. Um objetivo raiz compacto sobrevive a falhas secundárias. |
| Memória, backoff e ciclos | IMPLEMENTADO / TESTADO. Limites por ator, limites determinísticos de nós/profundidade/tempo lógico, deteção de ciclos e backoff por condição/alvo; sucesso fecha a sequência sem apagar o histórico. |
| Serviços reais e conservação | IMPLEMENTADO / TESTADO nos caminhos cobertos. Consumo finito termina na rotina real; compra, mobilidade, candidatura e salário usam serviços existentes. Não há dinheiro, alimento, vaga, auxílio, empréstimo ou roubo fictícios. |
| Cognição e persistência | IMPLEMENTADO / TESTADO. Testes reais cobrem transição dos três cérebros, manuais, morte, inspeção pura, save/load, avanço dividido, journal, checkpoint, rollback/versionamento e caches descartáveis. |
| Restauro de tarefa já devida | CORRIGIDO / TESTADO. Installer preserva tarefas existentes em vez de deslocar `dueAt` durante load; dois testes reproduziram a divergência antes da correção e constam da suíte final. |
| Scheduler e estado únicos | IMPLEMENTADO. Recovery utiliza o scheduler existente com até 32 cohorts derivados, sem timers independentes nem cópias completas de cidadãos/mundos. |
| Observabilidade | IMPLEMENTADO. Contadores limitados, telemetria horária/diária, tracing focal e métricas não canónicas; inspeção devolve cópia. Tempos inclusivos sobrepõem-se e não são CPU exclusiva. |

## Limites corretamente apresentados como parciais

1. Cobertura automática real: refeições concluídas sem consumo, recusa efetiva de viagem e incremento observado de salário em atraso. A API/enum não prova integração automática em todos os objetos, higiene, saúde, abrigo ou compromissos possíveis.
2. `long` existe no schema, mas não há política geral geradora de planos de estabilidade de longo prazo.
3. As alternativas dependem dos serviços e oportunidades já disponíveis. O cidadão pode continuar pobre, sem emprego ou faminto; não foi demonstrada recuperação alimentar sustentada de toda a cidade.
4. Idempotência operacional da memória é limitada a oito IDs recentes e ao relógio monotónico; a durabilidade de efeitos confirmados pertence ao resolver/journal. Não apresentar essa janela como um arquivo ilimitado de todas as falhas.
5. Teste de caches com ARP ativo usa o protocolo segmentado num backing de memória que persiste entre instâncias; os adaptadores de sistema operativo têm testes separados. Não equivale por si a uma auditoria longa entre processos.
6. As otimizações de propriedades, persistência e guardas alimentares foram medidas e rejeitadas para integração. Não há prova de aceleração geral de CPU ou redução geral de RSS nesta fase. Os dados negativos e cancelamentos permanecem identificados.
7. CPU/RAM de épocas diferentes e de revisões v1, intermédia e final não devem formar uma mediana comum. A/B curto sem falhas ativas mede gate/ativação, não o benefício de recuperação em carga estrutural.

## Checklist prioritário para o encerramento

| Prioridade | Verificação restante | Critério de conclusão |
| --- | --- | --- |
| P0 | Concluir principal final de 3.000/30 dias | Manifesto `PASSED`, fronteira exata de 30 dias, integridade/conservação e hashes diários preservados na mesma fonte/configuração. Incompleto continua incompleto. |
| P0 | Replay de checkpoint intermédio da fonte final | Restauração e continuação reproduzem o hash portátil integral de uma fronteira confirmada posterior, incluindo RNG, fila e recovery. Os testes pequenos não substituem essa prova populacional. |
| P1 | Stress 10.000/um dia | Processo independente depois de proteger o principal, com limite explícito e resultado real: passou, timeout, incompleto ou falha com evidência. Não inferir de 1.000/um dia. |
| P1 | Caso histórico real da Fase 08 | Probe read-only com hash original verificado antes do upgrade; modos off/on com mesmos minutos e atores, sem redistribuir recursos ou ajustar necessidades iniciais. A ferramenta e os seus testes já existem. |
| P1 | Fechar relatório com métricas atuais | Atualizar docs/TXT/JSON a partir de dados confirmados; separar estado final da cidade, consumo canónico, tentativas atribuídas, filas, bytes, CPU/RSS e limitações. Não reportar `actorCount` histórico como atores ativos/bloqueados. |
| P2 | Tracing causal de hotspots | O crescimento observado de tempo diário exige profiling antes de outra otimização. Contexto ARP percorre e ordena edifícios mesmo filtrando localmente; isso é custo potencial, não omniscência demonstrada nem causa provada de todo o custo. |
| Opcional | 3.000/60 dias desta fonte | Só depois das prioridades anteriores e conforme recursos; os 60 dias da Fase 08 não certificam esta versão. |

## Parecer desta captura

A implementação inspecionada corresponde ao escopo real descrito e à restrição explícita do utilizador sobre os níveis 4/5. Não identifiquei uma nova regressão crítica demonstrada por esta revisão estática. A aceitação prolongada continua **PARCIAL**, dependente das provas acima; a fome elevada e a degradação de custo observadas não devem ser escondidas nem apresentadas como resolvidas. Os documentos com edição em sete dias identificam explicitamente essa fronteira e precisam de atualização no encerramento, sem alterar evidências antigas.

Ficheiros principais inspecionados: `packages/core/src/recovery/*`, `packages/simulation/src/recovery/*`, hooks em `population/engine.ts` e metadados do resolver; todos os testes `recovery09-*`, o prompt original, os manifestos de validação, `PHASE09.md`, `docs/recovery.md`, resumo, catálogo e bugs da fase.

## Verificação posterior

A execução final confirmou os 30 dias, a leitura integral do último checkpoint, o replay 7→8, o stress de 10.000 cidadãos e o teste histórico nos dois modos. A suíte de fecho passou 615 testes em 89 ficheiros. [Resultados finais](final-outcomes.md) · [Leitura do dia 30](final-readback-30.json)
