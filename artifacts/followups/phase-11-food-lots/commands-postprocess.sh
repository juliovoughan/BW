#!/usr/bin/env bash
set -euo pipefail
cd /workspace/blackwater-engine
root=/workspace/blackwater11-lots-runs
d=artifacts/followups/phase-11-food-lots
phase10=/workspace/blackwater10-runs/final-phase10-3000-30d
previous=/workspace/blackwater11-runs/phase11-guarded-3000-30d
candidate="$root/candidate-3000-30d"
controller="$(cat "$root/continue.pid")"
while ps -p "$controller" -o stat=,args= | awk -v path="$root/continue.sh" 'index($0,path) && substr($1,1,1)!="Z"{found=1} END { exit !found }'; do sleep 20; done
python3 -B - "$candidate/progress.json" "$d/final-3000-readback.json" <<'PY'
import json,sys
from pathlib import Path
manifest,readback=[json.loads(Path(p).read_bytes()) for p in sys.argv[1:]]
assert manifest['status']==readback['status']=='PASSED'
assert manifest['completedDays']==30 and manifest['targetTime']==manifest['boundary']['time']
assert readback['final']=={'sha256':manifest['boundary']['portableSha256'],'bytes':manifest['boundary']['portableBytes']}
assert all(readback['verification'].values())
PY
python3 -B tools/report/phase11-lot-comparison.py --phase10 "$phase10" --previous "$previous" --candidate "$candidate" --output-directory "$d/monthly"
python3 -B tools/report/phase11-lot-plot.py --daily "$d/monthly/daily-comparison.csv" --output "$d/monthly/trajectory.svg"

archives=(--directory "$phase10" --directory "$previous" --directory "$candidate"   --directory /workspace/blackwater11-runs/guarded-phase10-100 --directory /workspace/blackwater11-runs/guarded-phase11-100   --directory "$root/candidate-100-3d" --controller "$root/candidate-30d-completion.json")
for f in "$root"/candidate-30d-completion-*.log; do if test -f "$f"; then archives+=(--controller "$f"); fi; done
if test -f "$d/final-60-readback.json"; then
  archives+=(--directory "$root/candidate-3000-60d" --controller "$root/candidate-60d-completion.json")
  for f in "$root"/candidate-60d-completion-*.log; do if test -f "$f"; then archives+=(--controller "$f"); fi; done
fi
python3 -B tools/report/phase10-raw.py "${archives[@]}" --output "$d/raw-endurance.zip"
printf '%s\n' 'Structured results and raw archive verified.'
