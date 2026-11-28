# Fase 14.1 — Intervenção de checkout

O controlo e o tratamento restauram o checkpoint nativo `phase12` do minuto 3.300. São simulados com as mesmas regras até ao fim do quarto dia, minuto 6.180. O tratamento ativa o recálculo no balcão apenas para pedidos PNS do workload `phase12`. Mantém-se a condição existente para quantidade explícita e o mesmo contrato físico/pagamento. Nenhum ficheiro de produção do checkout principal foi alterado. [Preparação e alteração exata](intervention-prepared.json) · [Checkpoint](checkpoint-validation.md)

O teste dirige uma comparação de quantidade sob o mesmo stock, preço, orçamento, posição e prioridade. Durante os dois replays, as cotações-sombra usam um HBP separado e não fornecem efeitos ao resolvedor. Regista-se o primeiro instante em que as duas cotações podem divergir, com RNG, scheduler, revisão e um digest encadeado dos comandos que precederam o checkout. O controlo deve terminar com o SHA-256 do braço oficial `phase12` no mesmo minuto. Uma divergência anterior à primeira cotação exigiria investigação antes de atribuir efeitos à regra.

```sh
cd /workspace/blackwater-engine
export NODE_OPTIONS='--max-old-space-size=5120'
bw14_experiment=/workspace/phase14-runs/14.1/controlled-checkout
node --import tsx tools/audit/phase14-intervention.ts --action prepare --until 6180 --directory "$bw14_experiment"
node --import tsx tools/audit/phase14-intervention.ts --action run --directory "$bw14_experiment" --arm control --go true
node --import tsx tools/audit/phase14-intervention.ts --action run --directory "$bw14_experiment" --arm forecast --go true
```

O caminho acima reproduz a intenção do comando em diretório novo. Para continuar um braço que já tenha `progress.json`, acrescentar `--resume true`. O controlador valida o conteúdo das cópias antes de abrir o cenário e impede uso sem os dois replays oficiais concluídos. Os logs registam cada fronteira por braço. [Controlador](../../../../tools/audit/phase14-intervention.ts) · [Worker](../../../../tools/audit/phase14-intervention-worker.ts)

As duas árvores temporárias exatas foram arquivadas no volume persistente em `/workspace/phase14-runs/14.1/controlled-checkout/source-copies.tar.zst`, SHA-256 `8e71e242c66b77daeac594d272fc9f586b1fbdfc1815b2547bb6a607006ae74c`. Caso as árvores deixem de existir, verificar o hash e extrair o arquivo em `/tmp` sem sobrescrever outras cópias. Se sobrar um lock após interrupção abrupta, verificar primeiro que o PID proprietário já terminou. O último `progress.json` seleciona o checkpoint e os offsets confirmados para retoma.
