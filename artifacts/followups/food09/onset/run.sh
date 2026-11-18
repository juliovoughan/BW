#!/usr/bin/env bash
set -euo pipefail
checkout="${1:?Pass isolated checkout}"
destination="${2:?Pass final evidence output path}"
input="${3:?Pass original run path}"
cd "$checkout"
export NODE_OPTIONS='--max-old-space-size=3072'
probe() {
  local name="$1" enabled="$2"
  node --import tsx tools/report/command.ts \
    --directory "$destination" --label "$name" --quiet true -- \
    timeout --signal=TERM --kill-after=60s 1800s node --import tsx \
    tools/benchmark/phase09-historical.ts \
    --directory "$input" --prefix-day 2 --minutes 4320 \
    --recovery "$enabled" --output "$destination/$name.json"
}
probe control true
probe disabled false
git apply "$destination/guard.patch"
probe bypass true
