"""Smooth local edits, preserving curvature already present in the base."""
import json
import math
import sys


def smooth(snapshot):
    request = snapshot["request"]
    base, work = snapshot["basePositionsMm"], snapshot["positionsMm"]
    neighbors = [set() for _ in work]
    for a, b, c in snapshot["triangles"]:
        neighbors[a].update((b, c))
        neighbors[b].update((a, c))
        neighbors[c].update((a, b))
    movable = set(request["vertexIds"]) - set(request["protectedVertexIds"])
    offsets = [tuple(v - u for u, v in zip(p, q)) for p, q in zip(base, work)]
    current = offsets.copy()
    # Diffuse only the hand-applied displacement. Taper toward fixed neighbors
    # and keep a contribution from the initial stroke at every pass.
    weights = {i: len(neighbors[i] & movable) / len(neighbors[i])
               for i in movable if neighbors[i]}
    for _ in range(8):
        updated = current.copy()
        for i, w in weights.items():
            group = neighbors[i]
            mean = [sum(current[j][axis] for j in group) / len(group) for axis in range(3)]
            updated[i] = tuple(0.08 * original + (0.92 - 0.65 * w) * old + 0.65 * w * avg
                               for original, old, avg in zip(offsets[i], current[i], mean))
        current = updated
    deltas = []
    for i in sorted(movable):
        delta = [round(x - y, 6) for x, y in zip(current[i], offsets[i])]
        if math.hypot(*delta) >= 0.0001:
            deltas.append([i, *delta])
    return deltas


if __name__ == "__main__":
    json.dump(smooth(json.load(sys.stdin.buffer)), sys.stdout, allow_nan=False)
