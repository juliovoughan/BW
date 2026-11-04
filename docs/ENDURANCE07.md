# Ensaios de resistência retomáveis — Fase 07

O runner executa um mundo operacional por processo. Cada bloco termina com validação de integridade, conservação de recursos, hash SHA-256 de todo o save portátil e um checkpoint segmentado. O ficheiro `progress.json` só passa a referir o novo checkpoint depois de os dados terem sido escritos. Um checkpoint órfão deixado antes dessa confirmação não substitui o ponto de recuperação.

Os ensaios longos devem usar uma revisão congelada. O manifesto guarda a impressão digital do runtime, seed, população inicial, workload, duração, tamanho dos blocos e configuração de segmentos. A retoma recusa fonte ou configuração diferente; não converte silenciosamente uma medição antiga num ensaio de regras novas.

## Iniciar e retomar

Na raiz do repositório, depois de instalar as dependências:

```sh
node --import tsx tools/benchmark/phase07-endurance.ts \
  --directory /workspace/blackwater07-runs/300-30d \
  --population 300 --days 30 --workload phase06 \
  --seed phase06-endurance-v1 \
  --block-minutes 1440 --turn-minutes 60 --max-blocks 1
```

Esta invocação confirma o estado inicial e até um dia simulado. Para continuar em outro processo ou noutra sessão:

```sh
node --import tsx tools/benchmark/phase07-endurance.ts \
  --directory /workspace/blackwater07-runs/300-30d --resume true --max-blocks 1
```

Sem `--max-blocks`, a retoma tenta concluir a duração restante. `--budget-ms 600000` limita cooperativamente uma invocação; a criação do estado inicial, um turno em execução e a gravação do checkpoint podem ultrapassar esse orçamento. O relógio lógico e a configuração total do ensaio mantêm-se no manifesto. `--minutes` permite durações menores; não se combina com `--days`.

Consultar progresso sem carregar nem avançar o mundo:

```sh
node --import tsx tools/benchmark/phase07-endurance.ts \
  --directory /workspace/blackwater07-runs/300-30d --inspect true
```

Para os outros alvos, usar diretórios próprios e trocar apenas os parâmetros iniciais:

| População | Duração | Diretório sugerido |
|---:|---:|---|
| 3.000 | 15 dias | `/workspace/blackwater07-runs/3000-15d` |
| 3.000 | 30 dias | `/workspace/blackwater07-runs/3000-30d` |
| 3.000 | 90 dias | `/workspace/blackwater07-runs/3000-90d` |
| 10.000 | 1 dia | `/workspace/blackwater07-runs/10000-1d` |

Estes são comandos de execução; a tabela não declara que os alvos foram concluídos. O estado e as evidências de cada tentativa devem ser consultados nos respetivos relatórios.

## Supervisor e causas de interrupção

O supervisor mantém logs independentes do worker e pode impor um prazo rígido:

```sh
node --import tsx tools/benchmark/phase07-endurance-supervisor.ts \
  --directory /workspace/blackwater07-runs/300-30d --resume true \
  --hard-timeout-ms 600000 --kill-grace-ms 30000
```

Ao atingir o prazo, envia `SIGTERM`. Se o worker não terminar durante a tolerância, envia `SIGKILL`. O checkpoint confirmado anteriormente permanece selecionado; trabalho ainda não confirmado pode ter de ser repetido. O supervisor não carrega outro mundo.

| Estado | Evidência necessária |
|---|---|
| `PASSED` | Toda a duração lógica configurada foi confirmada e verificada. |
| `FAILED_INTEGRITY` | Violação de invariantes, conservação ou integridade do checkpoint/save. |
| `FAILED_RUNTIME` | Exceção ou saída de erro que não prova outra categoria. Fonte/configuração incompatível é registada nesta categoria de tentativa, sem alterar o manifesto confirmado. |
| `FAILED_OOM` | Diagnóstico fatal de alocação capturado pelo supervisor ou erro de memória explícito do runtime. |
| `TIMED_OUT` | Orçamento cooperativo atingido ou prazo rígido efetivamente disparado pelo supervisor. |
| `EXTERNALLY_INTERRUPTED` | Receção comprovada de sinal externo. |
| `INCOMPLETE` | Limite de blocos, cancelamento sem causa comprovada ou tentativa sem relatório final. Um `SIGKILL` isolado não prova OOM. |
| `NOT_RUN` | Nenhuma execução iniciada foi encontrada. |

O resultado do controlador e o estado do manifesto têm âmbitos diferentes. Por exemplo, um prazo do supervisor pode terminar como `TIMED_OUT`, enquanto o worker, que apenas recebeu `SIGTERM`, regista a receção do sinal. O relatório do controlador conserva essa causalidade e a última fronteira confirmada. Uma falha na retoma pode também deixar o manifesto anterior intacto; o resultado dessa tentativa é registado separadamente.

Após um reinício do ambiente, executar `--inspect true`, verificar o diretório e depois usar explicitamente `--resume true`. Uma tentativa com `started.json` sem `ended.json` permanece incompleta. Não se infere a causa apenas porque o processo já não existe. No Linux, o lock compara PID, identidade de arranque e instante de criação do processo quando disponíveis, para reconhecer PIDs reutilizados; noutras plataformas recorre à verificação conservadora de PID.

O runner não promete continuar automaticamente depois de o processo ou o ambiente Codex encerrar.

## Dados preservados

```text
progress.json
checkpoints/{blobs,manifests,slots}/...
attempts/<UUID>/started.json
attempts/<UUID>/initialization.json ou load.json
attempts/<UUID>/turns-<bloco>.json
attempts/<UUID>/block-<bloco>.json
attempts/<UUID>/ended.json
controllers/<UUID>.json e logs, quando usado o supervisor
```

Os relatórios de tentativa são escritos de forma exclusiva. Métricas de tentativas anteriores, resultados desfavoráveis e checkpoints órfãos não são apagados durante a retoma. O hash portátil inclui mundo, RNG e scheduler; não é apenas um subconjunto de indicadores económicos.

`--profile-population true` ativa instrumentação operacional por cérebro, operação populacional, kind de tarefa, evento e origem de comandos do resolver. O relatório separa avanço, validação, hash/exportação, checkpoint e metadados. Tempos inclusivos de subsistemas sobrepõem-se e não devem ser somados como custos independentes. Amostras de heap/RSS não constituem um pico instantâneo certificado; `maxRSS` é o máximo observado pelo processo.

## Verificação executada

O comando seguinte aprovou **9/9 testes** em 4 de novembro de 2026:

```sh
npx vitest run tests/endurance07.test.ts --reporter=json \
  --outputFile=artifacts/phases/phase-07/endurance/runner-tests-hardened-03.json
```

Os testes exercitam o runtime real, incluindo dois reinícios de processos com estado portátil final idêntico à execução contínua, checkpoint órfão ignorado, preservação de tentativa incompleta, rejeição de fonte/configuração incompatível, corrupção de checksum, cancelamento/timeout, profiling sem alterar o hash, recuperação de PID reutilizado e classificação do supervisor.

Evidências: [resultados](../artifacts/phases/phase-07/endurance/runner-tests-hardened-03.json) e [comando e duração](../artifacts/phases/phase-07/endurance/runner-tests-hardened-03.command.json). Foram preservadas as execuções anteriores: 6/6 testes inicialmente e 8/9 numa tentativa intermédia. Nesta última, o subprocesso de retoma terminou com código 1; o relatório não contém prova suficiente para atribuir a causa. A execução seguinte aprovou os nove casos. Estas provas funcionais não substituem os ensaios prolongados das populações alvo.

## Limites atuais

- A compactação e recolha automática de blobs históricos dos checkpoints não estão implementadas neste runner. O armazenamento pode crescer com os blocos retidos; medir espaço disponível antes de ensaios longos.
- Um prazo cooperativo só é observado entre turnos. Interromper durante uma escrita não declara o checkpoint incompleto como confirmado.
- Se o último checkpoint confirmado estiver corrompido ou faltar, a retoma falha explicitamente. Não escolhe silenciosamente outro estado nem repara evidências.
- O supervisor só identifica OOM a partir de evidência positiva. Não consulta automaticamente diagnósticos de OOM do kernel/cgroup.
- A impressão digital protege o runtime e os ficheiros de configuração considerados por `sourceProvenance`; os comandos e a configuração do runner são registados nas tentativas. Alterações nas ferramentas devem continuar a ser descritas no relatório da experiência.
- A ferramenta pode ser copiada para `tools/` de uma revisão congelada da Fase 06 para reproduções comparáveis. A consulta de tamanho do scheduler possui fallback para a API antiga. Esta utilização de referência mantém seed, workload e regras antigos e não representa um ensaio das correções da Fase 07.
