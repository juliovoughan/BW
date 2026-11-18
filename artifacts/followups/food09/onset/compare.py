#!/usr/bin/env python3
"""Summarize the completed phase09 probes without hydrating any checkpoint."""
import json
from pathlib import Path

EVIDENCE = Path(__file__).resolve().parent
REPOSITORY = EVIDENCE.parents[3]
MODES = ("control", "disabled", "bypass")
FIRST = 3300
LAST = 7620
STEP = 60

def read(path):
    return json.loads(path.read_text(encoding="utf-8"))

def hourly(frame):
    m = frame["city"]
    return {
        "time": frame["at"],
        "residents": m["residents"],
        "hungry90": m["needs"]["hungerAtLeast90"],
        "hungerMean": m["needs"]["meanHunger"],
        "consumed": m["life"]["consumed"],
        "produced": m["life"]["produced"],
        "breadRetail": sum(int(market["bread"]) for market in m["markets"]),
    }

def window(rows):
    total = sum(r["residents"] for r in rows)
    return {
        "samples": len(rows),
        "residentHours": total,
        "criticalResidentHours": sum(r["hungry90"] for r in rows),
        "criticalPercent": 100 * sum(r["hungry90"] for r in rows) / total,
        "meanHunger": sum(r["hungerMean"] * r["residents"] for r in rows) / total,
    }

def main():
    sealed_path = REPOSITORY / "artifacts/phases/phase-09/run-data-final/daily-metrics.json"
    baseline = {row["day"]: row for row in read(sealed_path)["rows"]
                if row["population"] == 3000 and row["day"] in (2, 5)}
    probes = {mode: read(EVIDENCE / f"{mode}.json") for mode in MODES}

    def archived_hash(day):
        return {"sha256": baseline[day]["sha256"], "bytes": baseline[day]["portableBytes"]}

    expected_times = list(range(FIRST, LAST + 1, STEP))
    assert baseline[2]["at"] == FIRST and baseline[5]["at"] == LAST
    assert probes["control"]["finalHash"] == archived_hash(5)
    assert probes["control"]["initialHash"] == probes["bypass"]["initialHash"] == archived_hash(2)
    assert probes["control"]["source"] == probes["disabled"]["source"]
    assert probes["control"]["source"]["runtimeSha256"] == baseline[2]["runtimeSha256"]
    assert probes["bypass"]["source"]["runtimeSha256"] != baseline[2]["runtimeSha256"]
    assert probes["disabled"]["initialHash"]["sha256"] != archived_hash(2)["sha256"]
    assert probes["disabled"]["initialHash"]["bytes"] == archived_hash(2)["bytes"] + 1
    assert len({data["driverSha256"] for data in probes.values()}) == 1
    out = {
        "window": [FIRST, LAST],
        "initialCanonicalSha256": archived_hash(2)["sha256"],
        "initialCanonicalBytes": archived_hash(2)["bytes"],
        "commonDriverSha256": probes["control"]["driverSha256"],
        "controlMatchesSealedDay5": True,
        "runs": {},
        "method": "Three independent processes from one verified Phase 09 day-2 snapshot. 72 paired hourly endpoints, initial point excluded from hourly aggregate. Observed resident-hours are endpoint counts rather than durations between ticks. CPU timings contended by the ongoing endurance trajectory.",
    }
    hours = {}
    for mode, data in probes.items():
        command = read(EVIDENCE / f"{mode}.command.json")
        assert command["exitCode"] == 0 and command["signal"] is None
        assert data["status"] == "PASSED" and data["stage"] == "complete" and data["operationalWorldReleased"]
        assert data["requestedMinutes"] == data["completedMinutes"] == LAST - FIRST
        assert data["recovery"] is (mode != "disabled")
        assert data["initial"]["original"] == archived_hash(2)
        assert data["references"] == probes["control"]["references"]
        assert data["references"]["boundary"]["portableSha256"] == archived_hash(2)["sha256"]
        assert data["references"]["boundary"]["portableBytes"] == archived_hash(2)["bytes"]
        assert [turn["at"] for turn in data["turns"]] == expected_times[1:]
        assert all(turn["minutes"] == STEP for turn in data["turns"])
        assert all(check in data["measurements"] for check in ("initialIntegrity", "finalIntegrity", "finalExport"))
        initial = hourly(data["initial"])
        assert data["initial"]["city"] == probes["control"]["initial"]["city"]
        rows = [initial, *map(hourly, data["samples"])]
        assert [row["time"] for row in rows] == expected_times
        assert rows[-1] == hourly(data["final"])
        assert all(row["residents"] == 3000 and 0 <= row["hungry90"] <= row["residents"] for row in rows)
        assert all(right["consumed"] >= left["consumed"] for left, right in zip(rows, rows[1:]))
        food = data["final"]["food"]
        assert food["observedConsumedUnits"] == rows[-1]["consumed"] - initial["consumed"]
        assert food["completedRoutineMealAttempts"] == food["routineMealsWithHungerReduction"] + food["routineMealFailures"]
        hours[mode] = rows
        out["runs"][mode] = {
            "mode": mode,
            "source": data["source"],
            "initialActivatedHash": data["initialHash"],
            "finalHash": data["finalHash"],
            "hourly": window(rows[1:]),
            "endpoints": [{**r, "consumedSinceStart": r["consumed"] - initial["consumed"]} for r in rows[24::24]],
            "food": food,
        }
    out["pairwise"] = {}
    for mode in MODES[1:]:
        diffs = [candidate["hungry90"] * control["residents"] - control["hungry90"] * candidate["residents"]
                 for candidate, control in zip(hours[mode][1:], hours["control"][1:])]
        comparison = out["pairwise"][mode] = {
            "hoursHigherThanControl": sum(v > 0 for v in diffs),
            "hoursLowerThanControl": sum(v < 0 for v in diffs),
            "hoursEqual": sum(v == 0 for v in diffs),
        }
        assert sum(comparison.values()) == len(expected_times) - 1
    print(json.dumps(out, indent=2))

if __name__ == "__main__":
    main()
