"""Extract independently inspectable trip pairs from the recorded engine events."""
import argparse
import collections
import hashlib
import json
from pathlib import Path


parser = argparse.ArgumentParser()
parser.add_argument("trace", type=Path)
parser.add_argument("output", type=Path)
args = parser.parse_args()
raw = args.trace.read_bytes()
trace = json.loads(raw)
if trace["status"] != "PASSED":
    raise ValueError("Trace did not finish successfully")

by_actor = {}
for actor_id in trace["actors"]:
    counts = collections.Counter()
    departures = []
    gates = {}
    decisions = {}
    arrivals = {}
    for event in trace["events"]:
        if event["id"] != actor_id:
            continue
        minute, kind = event["at"], event["kind"]
        counts[kind] += 1
        if kind == "mealGate":
            gates[minute] = event
            counts["mealAllowed" if event["allowed"] else "mealBlocked"] += 1
        elif kind == "decision":
            decisions[minute] = event
        else:
            counts.update(event["commands"])
            if "mobility.arrive" in event["commands"]:
                arrivals[event["journey"]["id"]] = minute
            if "mobility.travel" in event["commands"]:
                journey = event["journey"]
                assert journey["startedAt"] == minute
                gate = gates.get(minute) if event["source"] == "population" else None
                decision = decisions.get(minute) if event["source"] == "population" else None
                departures.append({
                    "minute": minute,
                    "source": event["source"],
                    "purpose": journey["purpose"],
                    "destination": journey.get("destinationId"),
                    "journey": journey["id"],
                    "mealGate": None if gate is None else gate["allowed"],
                    "memory": None if gate is None else (gate["memory"] or {}).get("latest"),
                    "observation": None if gate is None else gate["context"],
                    "brainIntention": None if decision is None else decision["decision"],
                    "workOpportunity": None if decision is None else decision["foodProductionOpportunity"],
                    "location": None if decision is None else decision["position"],
                })

    smallest = None
    for previous, following in zip(departures, departures[1:]):
        if (
            previous["purpose"] == "work"
            and following["purpose"] == "shop"
            and previous["mealGate"] is False
            and following["mealGate"] is True
            and arrivals.get(previous["journey"]) is not None
            and following["minute"] - arrivals[previous["journey"]] <= 1
        ):
            counts["workToMealTurnarounds"] += 1
            if smallest is None:
                smallest = {"previous": previous, "arrival": arrivals[previous["journey"]], "following": following}
        if (
            previous["purpose"] == "shop"
            and following["purpose"] == "work"
            and previous["mealGate"] is True
            and following["mealGate"] is False
            and arrivals.get(previous["journey"]) is not None
            and following["minute"] - arrivals[previous["journey"]] <= 1
        ):
            counts["mealToWorkTurnarounds"] += 1

    by_actor[actor_id] = {
        "counts": dict(counts),
        "tripDirections": dict(collections.Counter(
            f'{e["purpose"]}:{e["destination"]}' for e in departures)),
        "firstWorkToMealTurnaround": smallest,
    }

with args.output.open("x", encoding="utf-8") as stream:
    json.dump({
        "traceSha256": hashlib.sha256(raw).hexdigest(),
        "boundary": trace["boundary"],
        "minutes": trace["minutes"],
        "final": trace["final"],
        "actors": by_actor,
    }, stream, indent=2)
    stream.write("\n")
