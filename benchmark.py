"""Reproducible in-process synthetic smoke benchmark. Run python benchmark.py."""
from collections import Counter
from random import Random
from time import perf_counter

from engine import detect, forest, rank
from simulator import checkout, FAULTS


def evaluate(repeats=20):
    rng = Random(42)
    counts = Counter()
    forest()
    start = perf_counter()
    for case in ["healthy", *FAULTS]:
        for _ in range(repeats):
            rows = checkout(case, rng)
            matches = detect(rows, {}, 10)
            counts["traces"] += 1
            counts["events"] += len(rows)
            if case == "healthy":
                counts["false_alarms"] += bool(matches)
            else:
                counts["faults"] += 1
                counts["detected"] += bool(matches)
                if len(matches) == 1:
                    match = matches[0]
                    top = rank(match["service"], [match["sample"]["message"]])[0]
                    counts["correct_top_cause"] += (match["service"] == FAULTS[case].service
                                                     and top["runbook"] == case)
    return dict(**counts, seconds=round(perf_counter() - start, 4))


if __name__ == "__main__":
    print(evaluate())
