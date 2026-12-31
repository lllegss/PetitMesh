// Same grid, rounding and winding as sample.py. No interpreter on the Web startup path.
export function buildSurface() {
  const positionsMm = [], triangles = [];
  const columns = 65;
  for (let row = 0; row < 49; row++) {
    const z = (row - 24) * 2.5;
    for (let column = 0; column < columns; column++) {
      const x = (column - 32) * 2.5;
      const arch = 41 * Math.exp(-(((x+6)/53)**2) - ((z+2)/38)**2);
      const dip = 16 * Math.exp(-(((x-4)/14)**2) - ((z-3)/13)**2);
      const i = positionsMm.length;
      positionsMm.push([x, Number((arch-dip).toFixed(4)), z]);
      if (row && column) triangles.push([i-columns-1,i-1,i], [i-columns-1,i,i-columns]);
    }
  }
  return { positionsMm, triangles };
}
