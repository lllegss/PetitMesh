"""A disposable, deterministic surface for checking the editor/API boundary."""
import json
import math
import sys


def build_surface():
    # A grid in the XZ plane, in mm. The offset depression gives the first
    # sculpting test a feature that is easy to spot from multiple angles.
    columns, rows = 65, 49
    points, faces = [], []
    for row in range(rows):
        z = (row - (rows - 1) / 2) * 2.5
        for column in range(columns):
            x = (column - (columns - 1) / 2) * 2.5
            arch = 41 * math.exp(-((x + 6) / 53) ** 2 - ((z + 2) / 38) ** 2)
            dip = 16 * math.exp(-((x - 4) / 14) ** 2 - ((z - 3) / 13) ** 2)
            points.append([x, round(arch - dip, 4), z])
            if row and column:
                i = len(points) - 1
                faces.extend([[i - columns - 1, i - 1, i], [i - columns - 1, i, i - columns]])
    return {"positionsMm": points, "triangles": faces}


if __name__ == "__main__":
    json.dump(build_surface(), sys.stdout, separators=(",", ":"), allow_nan=False)
