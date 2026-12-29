/**
 * @file Anzeige der Hochwassersimulation: Wasserquellen über Globus und
 * 2D-Karte (features/overlay.js) und die Zeitreihe von Zufluss und Abfluss
 * (Diagramm: floodReport.js).
 * @module simulation/floodView
 */

/** Die Quellen als nummerierte Punkte, die Durchlässe als Linien. */
export function createSourcePainter({ refresh }) {
  let points = [];
  let lines = [];
  return {
    active: () => points.length > 0 || lines.length > 0,
    /** `lines`: Durchlässe, `start`: erster Punkt eines Durchlasses, der eben gesetzt wird. */
    show(next) {
      points = next?.points ?? [];
      lines = [...(next?.lines ?? []).map((line) => line.path), ...(next?.start ? [[next.start]] : [])];
      refresh();
    },
    paint(context, surface) {
      for (const path of lines) {
        const ends = path.map((point) => surface.toScreen(point)).filter(Boolean);
        for (const [color, width] of [['#fff', 5], ['#e0762f', 3]]) {
          context.strokeStyle = color;
          context.lineWidth = width;
          context.beginPath();
          ends.forEach((at, i) => (i ? context.lineTo(at.x, at.y) : context.moveTo(at.x, at.y)));
          context.stroke();
        }
        context.fillStyle = '#e0762f';
        for (const at of ends) {
          context.beginPath();
          context.arc(at.x, at.y, 4, 0, 2 * Math.PI);
          context.fill();
        }
      }
      context.font = '600 11px "Segoe UI", sans-serif';
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      points.forEach(({ lon, lat }, i) => {
        const at = surface.toScreen([lon, lat]);
        if (!at) return;
        context.beginPath();
        context.arc(at.x, at.y, 9, 0, 2 * Math.PI);
        context.fillStyle = '#1667a8';
        context.fill();
        context.strokeStyle = '#fff';
        context.lineWidth = 2;
        context.stroke();
        context.fillStyle = '#fff';
        context.fillText(String(i + 1), at.x, at.y + 0.5);
      });
    },
  };
}

/** Sekunden als "h:mm". */
export function clockText(seconds) {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
}

/** Je Zeitbild: Zufluss und Abfluss über den Perimeterrand (m³/s), Wasser im Gebiet (m³). */
export function flowSeries(frames) {
  let last = { time: 0, outflow: 0 };
  return frames.map((frame) => {
    const span = frame.time - last.time;
    const out = span > 0 ? (frame.outflow - last.outflow) / span : 0;
    last = frame;
    return { time: frame.time, inflow: frame.rate, outflow: Math.max(0, out), stored: frame.stored };
  });
}
