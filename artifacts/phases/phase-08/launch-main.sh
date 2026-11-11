#!/usr/bin/env bash
set -euo pipefail
cd /workspace/blackwater-phase08-run
export NODE_OPTIONS='--max-old-space-size=5120'
for audit_block in 1 2 3 4 5 6; do
  printf -v audit_label 'main-block-%02d' "$audit_block"
  audit_options=(--directory /workspace/blackwater08-runs/main-3000-60d --max-blocks 10 --sample-size 40 --memory-interval-ms 1000)
  if [[ "$audit_block" == 1 ]]; then
    audit_options+=(--population 3000 --days 60 --workload phase06 --seed phase06-endurance-v1)
  else
    audit_options+=(--resume true)
  fi
  node --import tsx /workspace/blackwater-engine/tools/report/command.ts --directory /workspace/blackwater-engine/artifacts/phases/phase-08 --label "$audit_label" --quiet true -- node --import tsx tools/benchmark/phase07-endurance-supervisor.ts --worker-script phase08 --hard-timeout-ms 10800000 --kill-grace-ms 60000 "${audit_options[@]}"
  audit_status=$(node --input-type=module -e 'import fs from "node:fs";console.log(JSON.parse(fs.readFileSync("/workspace/blackwater08-runs/main-3000-60d/progress.json","utf8")).status)')
  if [[ "$audit_status" == 'PASSED' ]]; then break; fi
  if [[ "$audit_status" != 'INCOMPLETE' ]]; then exit 1; fi
done
