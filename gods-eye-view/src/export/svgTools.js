/**
 * @file Helfer für selbst gezeichnete Diagramme (Querprofil, Attributtabelle):
 * runde Achsenwerte und SVG als PNG.
 * @module export/svgTools
 */

/** Runde Achsenschritte: etwa `target` Marken. */
export function ticks(from, to, target) {
  const raw = (to - from) / target || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((f) => f * power).find((value) => value >= raw);
  const list = [];
  for (let k = Math.ceil(from / step); k * step <= to + step * 1e-6; k += 1) list.push(k * step);
  return list;
}

/** SVG → PNG-Bytes (für den Export). */
export async function pngBytes(svg, { width, height }) {
  const image = new Image();
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  try {
    image.src = url;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = width * 2;
    canvas.height = height * 2;
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve, reject) => canvas.toBlob((done) => (done ? resolve(done) : reject(new Error('PNG'))), 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}
