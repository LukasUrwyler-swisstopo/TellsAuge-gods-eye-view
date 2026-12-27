/**
 * @file Linien vereinfachen nach Douglas & Peucker (1973), Cartographica 10(2):
 * Stützpunkte, die weniger als `tolerance` von der Linie abweichen, fallen weg;
 * Anfang und Ende bleiben (Höhenlinien schliessen an die Nachbarblöcke an).
 * @module gisTools/simplify
 */
export function simplifyLine(coords, tolerance) {
  const n = coords.length;
  if (n < 3 || !(tolerance > 0)) return coords;
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = coords[a];
    const dx = coords[b][0] - ax;
    const dy = coords[b][1] - ay;
    const length = dx * dx + dy * dy;
    let far = tolerance;
    let at = -1;
    for (let i = a + 1; i < b; i += 1) {
      const px = coords[i][0] - ax;
      const py = coords[i][1] - ay;
      const f = length ? Math.max(0, Math.min(1, (px * dx + py * dy) / length)) : 0;
      const distance = Math.hypot(px - f * dx, py - f * dy);
      if (distance > far) [far, at] = [distance, i];
    }
    if (at < 0) continue;
    keep[at] = 1;
    stack.push([a, at], [at, b]);
  }
  return coords.filter((_, i) => keep[i]);
}
