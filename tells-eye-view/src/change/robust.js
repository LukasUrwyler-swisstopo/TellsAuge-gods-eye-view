/**
 * @file Robuste Lage- und Streumasse, unempfindlich gegen einzelne Ausreisser
 * (Höhle & Höhle 2009): Median und NMAD = 1.4826 × Median |v − Median|.
 * @module change/robust
 */

/** Der `k`-kleinste Wert (Quickselect); ordnet `a` um. */
export function selectKth(a, k) {
  let [left, right] = [0, a.length - 1];
  while (right > left) {
    const pivot = a[(left + right) >> 1];
    let [i, j] = [left, right];
    while (i <= j) {
      while (a[i] < pivot) i += 1;
      while (a[j] > pivot) j -= 1;
      if (i > j) break;
      [a[i], a[j]] = [a[j], a[i]];
      i += 1;
      j -= 1;
    }
    if (k <= j) right = j;
    else if (k >= i) left = i;
    else break;
  }
  return a[k];
}

/** Median (NaN ohne Werte); die Eingabe bleibt, wie sie ist. */
export function median(values) {
  const n = values.length;
  if (!n) return Number.NaN;
  const copy = Float64Array.from(values);
  const high = selectKth(copy, n >> 1);
  if (n % 2) return high;
  let low = -Infinity;
  for (let i = 0; i < n >> 1; i += 1) if (copy[i] > low) low = copy[i];
  return (low + high) / 2;
}

export function nmad(values, middle = median(values)) {
  const away = new Float64Array(values.length);
  for (let i = 0; i < away.length; i += 1) away[i] = Math.abs(values[i] - middle);
  return 1.4826 * median(away);
}

/** Wiederholbare Zufallszahlen in [0, 1) (Mulberry32): gleiche Daten, gleiches Ergebnis. */
export function randomOf(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let v = Math.imul(a ^ (a >>> 15), 1 | a);
    v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v;
    return ((v ^ (v >>> 14)) >>> 0) / 4294967296;
  };
}
