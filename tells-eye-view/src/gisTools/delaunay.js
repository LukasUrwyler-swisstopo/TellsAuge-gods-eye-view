/**
 * @file Delaunay-Triangulation (teile und herrsche nach Guibas & Stolfi 1985,
 * "Primitives for the manipulation of general subdivisions and the
 * computation of Voronoi diagrams", ACM Trans. Graph. 4(2)).
 *
 * Die Koordinaten sind ganze Zahlen (Millimeter, Betrag < 2²⁵, also 33 km):
 * die Seitentests sind damit exakt, der Umkreistest rechnet dort, wo die
 * Gleitkommazahl nicht sicher ist, mit BigInt nach. Regelmässige Punktgitter
 * (vier Punkte auf einem Kreis) und Punkte auf einer Geraden sind deshalb
 * keine Sonderfälle.
 * @module gisTools/delaunay
 */

/** Grösste Koordinate (mm). */
export const MAX_COORD = 2 ** 25;

/** Ob d im Umkreis von a, b, c (gegen den Uhrzeigersinn) liegt. */
export function inCircle(ax, ay, bx, by, cx, cy, dx, dy) {
  const [adx, ady, bdx, bdy, cdx, cdy] = [ax - dx, ay - dy, bx - dx, by - dy, cx - dx, cy - dy];
  const [ad, bd, cd] = [adx * adx + ady * ady, bdx * bdx + bdy * bdy, cdx * cdx + cdy * cdy];
  const [p1, p2, q1, q2, r1, r2] = [bdx * cdy, cdx * bdy, cdx * ady, adx * cdy, adx * bdy, bdx * ady];
  const det = ad * (p1 - p2) + bd * (q1 - q2) + cd * (r1 - r2);
  const size = ad * (Math.abs(p1) + Math.abs(p2)) + bd * (Math.abs(q1) + Math.abs(q2)) + cd * (Math.abs(r1) + Math.abs(r2));
  // Bis 2⁵³ ist jeder Zwischenwert ganzzahlig und exakt.
  if (size < 2 ** 53 || Math.abs(det) > size * 1.2e-15) return det > 0;
  const [Ax, Ay, Bx, By, Cx, Cy] = [adx, ady, bdx, bdy, cdx, cdy].map(BigInt);
  return (Ax * Ax + Ay * Ay) * (Bx * Cy - Cx * By) + (Bx * Bx + By * By) * (Cx * Ay - Ax * Cy) + (Cx * Cx + Cy * Cy) * (Ax * By - Bx * Ay) > 0n;
}

/**
 * @param {Float64Array} xs ganze Zahlen, nach x, dann y sortiert, ohne doppelte Punkte
 * @param {Float64Array} ys
 * @returns {{triangles: Uint32Array, neighbors: Int32Array, hull: Uint32Array}}
 *   `triangles`: je drei Punktnummern gegen den Uhrzeigersinn; `neighbors`: das
 *   Dreieck jenseits der Kante (i → i+1), −1 am Rand; `hull`: Punkte der konvexen Hülle.
 */
export function delaunay(xs, ys) {
  const n = xs.length;
  if (n < 3) return { triangles: new Uint32Array(0), neighbors: new Int32Array(0), hull: Uint32Array.from({ length: n }, (_, i) => i) };
  // Gerichtete Kanten: e und e ^ 1 sind Hin- und Rückrichtung; onext/oprev die
  // nächste Kante gegen bzw. mit dem Uhrzeigersinn um den Anfangspunkt.
  const org = new Int32Array(6 * n + 16).fill(-1);
  const onext = new Int32Array(6 * n + 16);
  const oprev = new Int32Array(6 * n + 16);
  const free = [];
  let used = 0;
  const ccw = (a, b, c) => (xs[b] - xs[a]) * (ys[c] - ys[a]) - (ys[b] - ys[a]) * (xs[c] - xs[a]);
  const makeEdge = (a, b) => {
    let e = free.pop();
    if (e === undefined) {
      e = used;
      used += 2;
    }
    org[e] = a;
    org[e + 1] = b;
    onext[e] = oprev[e] = e;
    onext[e + 1] = oprev[e + 1] = e + 1;
    return e;
  };
  const splice = (a, b) => {
    const [an, bn] = [onext[a], onext[b]];
    onext[a] = bn;
    onext[b] = an;
    oprev[bn] = a;
    oprev[an] = b;
  };
  const connect = (a, b) => {
    const e = makeEdge(org[a ^ 1], org[b]);
    splice(e, oprev[a ^ 1]);
    splice(e ^ 1, b);
    return e;
  };
  const remove = (e) => {
    splice(e, oprev[e]);
    splice(e ^ 1, oprev[e ^ 1]);
    org[e] = org[e ^ 1] = -1;
    free.push(e & ~1);
  };
  const circle = (a, b, c, d) => inCircle(xs[a], ys[a], xs[b], ys[b], xs[c], ys[c], xs[d], ys[d]);

  /** Punkte [from, to): Hüllkanten links (gegen) und rechts (mit dem Uhrzeigersinn). */
  function divide(from, to) {
    if (to - from === 2) {
      const a = makeEdge(from, from + 1);
      return [a, a ^ 1];
    }
    if (to - from === 3) {
      const a = makeEdge(from, from + 1);
      const b = makeEdge(from + 1, from + 2);
      splice(a ^ 1, b);
      const side = ccw(from, from + 1, from + 2);
      if (side === 0) return [a, b ^ 1];
      const c = connect(b, a);
      return side > 0 ? [a, b ^ 1] : [c ^ 1, c];
    }
    const middle = (from + to) >> 1;
    let [ldo, ldi] = divide(from, middle);
    let [rdi, rdo] = divide(middle, to);
    // Untere gemeinsame Tangente.
    for (;;) {
      if (ccw(org[rdi], org[ldi], org[ldi ^ 1]) > 0) ldi = oprev[ldi ^ 1];
      else if (ccw(org[ldi], org[rdi ^ 1], org[rdi]) > 0) rdi = onext[rdi ^ 1];
      else break;
    }
    let base = connect(rdi ^ 1, ldi);
    if (org[ldi] === org[ldo]) ldo = base ^ 1;
    if (org[rdi] === org[rdo]) rdo = base;
    const valid = (e) => ccw(org[e ^ 1], org[base ^ 1], org[base]) > 0;
    // Von unten nach oben zusammennähen.
    for (;;) {
      let left = onext[base ^ 1];
      if (valid(left))
        while (circle(org[base ^ 1], org[base], org[left ^ 1], org[onext[left] ^ 1])) {
          const next = onext[left];
          remove(left);
          left = next;
        }
      let right = oprev[base];
      if (valid(right))
        while (circle(org[base ^ 1], org[base], org[right ^ 1], org[oprev[right] ^ 1])) {
          const next = oprev[right];
          remove(right);
          right = next;
        }
      const [l, r] = [valid(left), valid(right)];
      if (!l && !r) break;
      if (!l || (r && circle(org[left ^ 1], org[left], org[right], org[right ^ 1]))) base = connect(right, base ^ 1);
      else base = connect(base ^ 1, left ^ 1);
    }
    return [ldo, rdo];
  }
  const [start] = divide(0, n);

  // Flächen links der Kanten; die äussere hat keinen positiven Umlaufsinn.
  const face = new Int32Array(used).fill(-1);
  const triangles = [];
  for (let e = 0; e < used; e += 1) {
    if (org[e] < 0 || face[e] >= 0) continue;
    const second = oprev[e ^ 1];
    const third = oprev[second ^ 1];
    if (oprev[third ^ 1] !== e || ccw(org[e], org[second], org[third]) <= 0) continue;
    face[e] = face[second] = face[third] = triangles.length / 3;
    triangles.push(e, second, third);
  }
  const neighbors = Int32Array.from(triangles, (e) => face[e ^ 1]);
  const hull = [];
  if (triangles.length) {
    // Die äussere Fläche liegt rechts der Hüllkante `start`.
    let e = start;
    do {
      hull.push(org[e]);
      e = onext[e ^ 1];
    } while (e !== start && hull.length <= n);
  }
  return { triangles: Uint32Array.from(triangles, (e) => org[e]), neighbors, hull: Uint32Array.from(hull) };
}
