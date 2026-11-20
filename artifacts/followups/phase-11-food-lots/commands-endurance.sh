#!/usr/bin/env bash
set -euo pipefail
cd /workspace/blackwater-engine
export NODE_OPTIONS='--max-old-space-size=5120'
d=artifacts/followups/phase-11-food-lots
runs=/workspace/blackwater11-lots-runs
main="$runs/candidate-3000-30d"
long="$runs/candidate-3000-60d"
small="$runs/candidate-100-3d"
base=/workspace/blackwater10-runs/final-phase10-3000-30d
old=/workspace/blackwater11-runs/phase11-guarded-3000-30d
seed=phase06-endurance-v1
record() { local label=$1; shift; node --import tsx tools/report/command.ts --directory "$d" --label "$label" --quiet true -- "$@"; }
confirm() { python3 -c 'import json,sys; m=json.load(open(sys.argv[1])); assert m["status"]=="PASSED" and m["targetTime"]==m["boundary"]["time"],m; print(m["completedDays"], m["boundary"]["portableSha256"])' "$1/progress.json"; }
supervisor=(node --import tsx tools/benchmark/phase07-endurance-supervisor.ts --worker-script phase11)
record fresh-100 "${supervisor[@]}" --directory "$small" --workload phase11 --population 100 --days 3 --seed "$seed" --sample-size 10 --max-blocks 3 --hard-timeout-ms 900000
confirm "$small"
record fresh-100-travel node --import tsx tools/audit/phase11-travel-sample.mts --directory "$small" --prefix-day 2 --days 1 --coverage false --output "$d/fresh-100-travel.json"
record final-3000-initial "${supervisor[@]}" --directory "$main" --workload phase11 --population 3000 --days 30 --seed "$seed" --sample-size 10 --max-blocks 7 --hard-timeout-ms 7200000
record final-3000-completion python3 -B tools/benchmark/phase09-complete.py --directory "$main" --output "$runs/candidate-30d-completion.json"
confirm "$main"
record final-3000-readback node --import tsx tools/audit/phase08-replay.ts --directory "$main" --prefix-day 30 --minutes 0 --output "$d/final-3000-readback.json"
report() { python3 -B tools/report/phase11.py --directory "$base" --directory "$old" --directory "$main" --directory /workspace/blackwater11-runs/guarded-phase10-100 --directory /workspace/blackwater11-runs/guarded-phase11-100 --directory "$small" "$@" --output-directory "$d/measurements"; }
report
phase11_previous="/workspace/blackwater11-runs/phase11-guarded-3000-60d"
python3 -B - "$d/extension-decision.json" "$phase11_previous" <<'PY'
import json,os,shutil,sys
from datetime import datetime,timezone
from pathlib import Path
old = Path(sys.argv[2])
previous = old.parent/'phase11-guarded-3000-30d'
used = set()
for p in previous.rglob('*'):
 if p.is_file():
  st=p.stat(); used.add((st.st_dev,st.st_ino))
new_bytes=0
for p in old.rglob('*'):
 if p.is_file():
  st=p.stat(); key=(st.st_dev,st.st_ino)
  if key not in used:
   used.add(key); new_bytes+=st.st_blocks*512
free=shutil.disk_usage(old).free
threshold=new_bytes+512*1024**2
Path(sys.argv[1]).write_text(json.dumps({'at':datetime.now(timezone.utc).isoformat(),'availableBytes':free,
 'previousMeasuredAdditionalAllocatedBytes':new_bytes,'requiredWith512MiBHeadroom':threshold,
 'status':'WILL_ATTEMPT' if free>=threshold else 'NOT_RUN',
 'reason':'Expansion is optional. The check uses allocated storage added by the previous 60-day path, excluding hardlinks to its first 30 days.'},indent=2)+'\n')
PY
if python3 -c 'import json,sys; sys.exit(json.load(open(sys.argv[1]))["status"]!="WILL_ATTEMPT")' "$d/extension-decision.json"; then
  record final-60-prepare python3 -B tools/benchmark/extend-endurance.py --directory "$main" --output-directory "$long" --days 60
  record final-60-first "${supervisor[@]}" --directory "$long" --resume true --max-blocks 3 --hard-timeout-ms 7200000
  record final-60-completion python3 -B tools/benchmark/phase09-complete.py --directory "$long" --output "$runs/candidate-60d-completion.json"
  confirm "$long"
  record final-60-readback node --import tsx tools/audit/phase08-replay.ts --directory "$long" --prefix-day 60 --minutes 0 --output "$d/final-60-readback.json"
  report --directory "$long"
fi
