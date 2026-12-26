import { formatNumber, t } from '../i18n/index.js';
import { onTileLoadProgress } from './tileLoadProgress.js';

/**
 * @file Im Titelfeld der Ladeanzeige ("TELL’S AUGE", index.html
 * `.loader-count-tiles`): wie viele Kacheln gerade laden – schon während des
 * Intros (app/loaderIntro.js), bis die Ladeanzeige ausgeblendet ist. Die
 * Zahl ändert sich je Kachel; gezeichnet wird höchstens alle `pollMs`.
 * @module app/loaderTileCount
 */

/**
 * @param {object} options
 * @param {HTMLElement|null} options.element Zeile `.loader-count-tiles`.
 * @param {object|null} options.source Google-3D-Kachelsatz oder der Globus.
 * @param {string} options.name Name der Quelle in der Zeile.
 * @returns {() => void} Beendet die Anzeige (Aufräumen).
 */
export function showLoaderTileCount({
  element,
  source,
  name,
  pollMs = 250,
  setRepeat = globalThis.setInterval.bind(globalThis),
  clearRepeat = globalThis.clearInterval.bind(globalThis),
}) {
  if (!element || !source) return () => {};
  const screen = element.closest?.('#loading-screen') ?? null;
  let pending = null;
  let stopped = false;
  const off = onTileLoadProgress(source, (count) => {
    pending = count;
  });
  const paint = () => {
    // Ladeanzeige ausgeblendet: nicht mehr zählen.
    if (screen?.classList?.contains('hidden')) return stop();
    if (pending === null) return;
    const text = t('{source} – tiles loading: {count}', { source: name, count: formatNumber(pending) });
    if (element.textContent !== text) element.textContent = text;
  };
  const timer = setRepeat(paint, pollMs);
  function stop() {
    if (stopped) return;
    stopped = true;
    off();
    clearRepeat(timer);
  }
  return stop;
}
