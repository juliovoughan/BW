# Handoff — 14.1 Behavioral Regression Diagnostics

**Estado: preparado, execução 14.1 não autorizada nem iniciada por 14.0.** A próxima sessão deve ler o protocolo e o registo de requisitos da Fase 14, confirmar autorização explícita e só depois executar o plano. Não implementar correções de 14.2 durante o diagnóstico. Plano e semântica das métricas: [behavioral-diagnostics-plan.md](behavioral-diagnostics-plan.md).

## Referência e configurações

- Checkout auditado: `e84bfdf94d3ff46f2df010ca7a8cdc13e90352ef` (evidências finais); implementação operacional protegida: `545c0c1072ca219aef3f9240a75934e485afb432`.
- Runtime SHA-256 verificado por leitura de 214 ficheiros: `2509b76eed12a2fa2b18dc12119d5301bd6cf979b7a5c1284f6e40b190ffc6af`; `runtimeDirty:false` na auditoria. Fixar também o hash de cada instrumento usado na próxima etapa.
- Seed central: `phase06-endurance-v1`. Seeds complementares existentes: `phase13-coast`, `phase13-forest`, `phase13-wetland`, `phase13-island`.
- Ensaio diagnóstico a preparar: 3.000 residentes iniciais, origem lógica 420, avanços de 60 minutos, pelo menos 7.200 minutos até o fim do dia 5. Sem comandos externos diferentes. Controlo `phase12`, candidata `phase13`, profundidade 3, sem CTS experimental; conservar as configurações económicas, RNG e LOD existentes. `phase13` é opt-in; o padrão continua `phase04`.
- Não chamar os dados de 300/3 dias da Fase 13 de prova de 3.000/5 dias. Os hashes iguais entre profundidades 1/3/5 validam aquela comparação específica e não igualdade canónica entre workloads diferentes.

## Requisitos e estado da evidência

| ID | Verificado nesta preparação | Diagnóstico ainda necessário |
| --- | --- | --- |
| `BW14-DIAG-001` | Origem de 6.917→8.148 pernas; definição do contador; finalidades e identificadores disponíveis; dois rastreios focais históricos | Decomposição populacional por finalidade/ator/intenção e efeito útil; causa dos 17,80% adicionais |
| `BW14-DIAG-002` | Seed, configurações, fontes do pico do dia 4; teste local três pães versus um; percurso PNS→orçamento/FPS→contrato→resolver | Reproduzir pelo menos cinco dias, medir quantidades e distribuição; atribuição causal da fome; hipótese de dupla subtração **NOT VERIFIED** |
| `BW14-ARP-001` | Agregados de repetição, memória disponível e instrumentação opcional; cobertura histórica de motivos de apenas 64,656% | Diário completo por motivo e ligação falha↔intenção↔prazo↔evidência↔retoma; validação populacional em vez de zero falhas em amostra pequena |
| `BW14-DIAG-003` | Plano pareado e inventário de CLIs, dados e checkpoints | Instrumentação/runner diagnóstico de `phase13` para 3.000/5 dias, armazenamento suficiente, replay executado e relatório causal |

## Pontos de recuperação localizados

A preparação leu os manifestos, verificou seus digests, os ponteiros de slot e a existência/tamanho das páginas referenciadas. **Não hidratou mundos nem verificou os hashes do conteúdo de todos os blobs.** Restauro integral e continuação destes pontos no runtime de 14.1 permanecem **NOT VERIFIED**.

Todos usam `phase06-endurance-v1`, origem 420, turnos 60 e páginas de 524.288 bytes. Usar esse orçamento explicitamente na API `CheckpointStore`; o leitor headless padrão não expõe orçamento de segmentos e não deve ser usado cegamente nos históricos de 512 KiB.

| Fonte | Dia/instante | Slot | SHA-256 portátil esperado | Bytes | Verificação de disponibilidade |
| --- | --- | --- | --- | ---: | --- |
| `/workspace/phase12-runs/3000-30d` | 0 / 420 | `b0-a16a942c-47c4-4db0-913f-032a74a4142c` | `f4872b89a22e0b3e08f318913ced73390f6d3a069b02683d332bb371f358f330` | 13.515.189 | 105 refs, nenhum ficheiro ausente ou de tamanho diferente |
| mesma fonte | 2 / 3.300 | `b1-a16a942c-47c4-4db0-913f-032a74a4142c` | `ca043d458de69d74262185975ace05bd7553022dc081f14a752a6433def8687a` | 42.930.694 | 734 refs, nenhuma ausente ou com tamanho diferente |
| mesma fonte | 4 / 6.180 | `b2-7ff11966-33a1-4bec-8fa4-7b1908d9d102` | `feba244dfa6c33f00e49f402de43cbab5f38793f848c54a08c762169afbc4b30` | 103.358.165 | 1.388 refs, nenhuma ausente ou com tamanho diferente |
| `/workspace/blackwater11-lots-runs/candidate-3000-30d` | 2 / 3.300 | `b2-668205a1-4628-4b11-8b24-43be7e2659b2` | `db0441d2cd0bbacc1dac88e38229918b0b5adf7fb1abf0f392d22b813cbaff93` | 35.801.861 | 723 refs, nenhuma ausente ou com tamanho diferente |
| mesma fonte | 4 / 6.180 | `b4-668205a1-4628-4b11-8b24-43be7e2659b2` | `7884b524158c689aaa5fb71c84e240fdfda428089bf88e4a2281fd905a56768c` | 55.583.941 | 1.227 refs, nenhuma ausente ou com tamanho diferente |
| `/workspace/blackwater11-runs/guarded-phase11-100` | 2 / 3.300 | `b2-1dead40c-e8a3-4517-aee8-829a12f30d04` | `4facb30c957a2e813eccb4ec91ba580005f796d8ac251cba6fda8322534edcf2` | 1.026.427 | 5 refs, nenhuma ausente ou com tamanho diferente |
| `/workspace/blackwater11-runs/phase11-guarded-3000-60d` | 7 / 10.500 | `b7-e269c7ac-fedf-4c46-baee-8da166a1dc35` | `e21a3f5aa39cabcca639a36a0e8329665d892b07560221af268dda1e0105822b` | 86.280.914 | 2.144 refs, nenhuma ausente ou com tamanho diferente |

Pinos de proveniência dos manifestos:

| Diretório | Run ID | SHA-256 de `progress.json` lido em 14.0 | Runtime histórico |
| --- | --- | --- | --- |
| `phase12-runs/3000-30d` | `b9a72e63-ef75-4109-8a6a-88eacf836ebc` | `c073147afa3c9d4264002820eb17fb6cb89921cebb5dfc069909f3234541f63c` | `f0c90bfd17649ac1ae4973b6149942b09db19f6b1e21e20e66bd9f6bb74f687a` |
| `blackwater11-lots-runs/candidate-3000-30d` | `ae55f709-4b60-4e92-926d-6d389a147f7f` | `cd8e7b7de318d2b21840c9883b2a3e4b4c54cf5ec8d5a6198b9842cc2ffcce0b` | `a5196a83b7ba826e739bdd5853ce76bb300a403f496672dbe7747e51efe0e8c4` |
| `blackwater11-runs/guarded-phase11-100` | `50ffc7ff-1d6d-4650-a260-2bd18e488cf9` | `cb178a6b875e7589fa7d491d387958a8871711eb0aa323e51c23676da09e1e73` | `268c841aae6edb884a8ccbde6eb09ab8794fab2442e3aa63cb45fc73357a8f58` |
| `blackwater11-runs/phase11-guarded-3000-60d` | `ce442d44-13cd-4cd3-821c-262c4c0d9a82` | `0b408df619d6ca47dfe0d1080d95703cea87c418c56a35fd9f3f9b0f707d6a92` | `268c841aae6edb884a8ccbde6eb09ab8794fab2442e3aa63cb45fc73357a8f58` |

O manifesto mensal da Fase 12 regista commit `7590919`, dirty=true. O seu runtime é identificado pelo fingerprint `f0c90bfd…`, também encontrado nos ensaios finais limpos de `6749917` e no controlo limpo `46f41d9`. Um SHA de runtime não é um SHA de commit. A Fase 12 guardou fronteiras de dois em dois dias: não existe ali checkpoint diário de dia 3 ou 5 a assumir como disponível.

## Bloqueio de disco e preflight

Em 14.0, `df -h /workspace` mostrou **54 MiB disponíveis em 32 GiB, ocupação 100%**. Isto bloqueia prudentemente um novo replay populacional ou a criação de um worktree grande. Não foi apagado qualquer checkpoint ou relatório. A limpeza/expansão de armazenamento deve preservar as fontes acima, os pontos selecionados, os respetivos blobs e evidências históricas.

Antes de qualquer comando abaixo, já em 14.1 autorizado:

```sh
set -eu
cd /workspace/blackwater-engine
git rev-parse HEAD
node --version
df -h /workspace
python3 - <<'PY'
import os
s = os.statvfs('/workspace')
free = s.f_bavail * s.f_frsize
minimum = 2 * 1024**3
print({'freeBytes': free, 'proposedMinimumBytes': minimum})
assert free >= minimum, 'Insufficient planned audit space; preserve checkpoints and resolve storage first'
PY
```

O limiar de 2 GiB é uma margem operacional **proposta**, não uma medição do volume futuro. Antes do piloto, estimar também escrita de logs/checkpoints, ficheiros temporários e espaço para recuperar de ENOSPC. Monitorizar disco durante a execução; não apagar silenciosamente históricos para continuar.

## Comandos existentes, reservados para execução posterior

Os exemplos seguintes **não foram executados em 14.0**. Exigem o preflight acima, revisão da fonte/fingerprint, processos sequenciais e destinos novos. Os resultados medem o checkout usado, não reexecutam automaticamente o código histórico de cada fase.

### Verificações dirigidas já codificadas

```sh
set -eu
npx vitest run tests/action12-trade.test.ts tests/action13-food.test.ts \
  tests/action12-runtime.test.ts tests/action13-cache.test.ts
```

A seleção inclui o caso três→um, compra futura sem posse, aquisição real, despacho PNS, abordagem, retoma, interrupção e cache. É verificação dirigida, não replay de 3.000 residentes ou prova do pico do dia 4.

### Repetição do cenário pequeno histórico, sem inventar flags

```sh
set -eu
bw14_out=/workspace/phase14-runs/14.1
mkdir -p "$bw14_out"
for bw14_variant in phase12 depth3; do
  test ! -e "$bw14_out/300-3d-$bw14_variant.json"
  NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/benchmark/phase13.ts \
    --seed phase06-endurance-v1 --worker "$bw14_variant" \
    > "$bw14_out/300-3d-$bw14_variant.json"
done
```

O worker fixa 300/3 dias/60 min. Não aceita `--population 3000` ou `--days 5` como parametrização desse ensaio. Fixar metadados de fonte e instrumento separadamente; o JSON individual do worker não contém toda a identidade do controlador multiseed.

### Capacidade existente de execução nova 3.000/5 dias

```sh
set -eu
bw14_out=/workspace/phase14-runs/14.1
mkdir -p "$bw14_out"
for bw14_mode in phase12 phase13; do
  test ! -e "$bw14_out/fresh-$bw14_mode"
  mkdir "$bw14_out/fresh-$bw14_mode"
  NODE_OPTIONS='--max-old-space-size=5120' node --import tsx apps/tools/src/headless.ts \
    --workload "$bw14_mode" --population 3000 --seed phase06-endurance-v1 \
    --minutes 7200 --batch-minutes 60 --stream \
    --checkpoint-store "$bw14_out/fresh-$bw14_mode/checkpoints" --slot day5 \
    > "$bw14_out/fresh-$bw14_mode/headless.json"
done
```

Este é um comando suportado pelo headless atual, **não o runner completo de diagnóstico**: fornece resumo/hash e checkpoint final, sem diário correlacionado por intenção, métricas horárias suficientes ou retoma intermédia automática. A profundidade padrão do `phase13` é 3. Não usar este exemplo como substituto dos critérios de 14.1. Priorizar a adaptação instrumental autorizada de um runner resumível antes do ensaio oficial; os runners resumíveis e replay especializados existentes ainda não aceitam `phase13`.

### Replays históricos já suportados (outra janela)

```sh
set -eu
for bw14_mode in phase11 phase12; do
  NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/audit/phase12-checkpoint-replay.ts \
    --directory /workspace/blackwater11-runs/guarded-phase11-100 \
    --source-day 2 --region forest --actor npc-00087 --hours 24 \
    --workload "$bw14_mode" --output "/workspace/phase14-runs/14.1/forest-$bw14_mode.json"
done
```

```sh
set -eu
for bw14_mode in phase11 phase12; do
  NODE_OPTIONS='--max-old-space-size=5120' node --import tsx tools/audit/phase12-checkpoint-replay.ts \
    --directory /workspace/blackwater11-runs/phase11-guarded-3000-60d \
    --source-day 7 --region wetland --actor npc-00723 --hours 24 \
    --workload "$bw14_mode" --output "/workspace/phase14-runs/14.1/wetland-$bw14_mode.json"
done
```

A fonte deve ser `phase11`; o script não aceita `phase13` ou mais de 24 horas. O caso Wetland é dia 7→8 e não reproduz o pico do dia 4. O restauro de controlo sem migração deve confirmar os bytes e o hash da tabela; o candidato migrado tem estado/workload diferente, pelo que não se exige igualdade artificial de hashes finais entre workloads.

### Reauditoria dos motivos ARP retidos

```sh
set -eu
node --import tsx tools/audit/phase13-arp.ts \
  --phase11 /workspace/blackwater11-lots-runs/candidate-3000-30d \
  --phase12 /workspace/phase12-runs/3000-30d \
  --output /workspace/phase14-runs/14.1/arp-retained-recheck.json
```

O auditor lê seletivamente as memórias retidas e deduplica por ator+ID de falha; não recupera as 19.495 razões já ausentes. Não repetir esta operação como se acrescentasse retrospectivamente eventos de retoma.

## Hipóteses e decisões que a 14.1 deve produzir

- **Confirmado em âmbito local:** horizonte diário do checkout pode cotar mais unidades do que a janela PNS curta; a regra revalidada altera a compra controlada sem alimentos/dinheiro gratuitos.
- **Hipóteses plausíveis:** concentração de compras e despensas, mais viagens de reposição por compras menores, coordenação de trabalho e `retryAt`, repetição de uma mesma condição pelo ARP, consolidação de itinerários e efeitos de calendários/fronteiras.
- **Questões abertas:** qual parcela do pico populacional cada mecanismo explica; se há dupla subtração num percurso real; quais pernas adicionais são improdutivas; se os novos prazos reduzem repetições em 3.000 residentes; se o dia 5 mantém o padrão.

Para cada conclusão, guardar o comando, seed, ficheiros/hash do runtime e instrumento, política de cache, relógio, observações recebidas pelo ator, filas, lotes, stock, orçamento, percurso físico, efeitos aceites e restauro. Não comunicar verdade global a NPCs por instrumentação.

Entregáveis de 14.1: série horária até pelo menos dia 5; decomposição por finalidade e IDs, rastreios focais e denominadores; correlação dos estágios alimentares; diário ARP com motivos/repetições/prazos/retomas; comparação pareada íntegra; relatório com causas confirmadas e limites. Ausência de evidência fica `NOT VERIFIED`. Depois disso, propor requisitos concretos de 14.2 sem os implementar automaticamente.
