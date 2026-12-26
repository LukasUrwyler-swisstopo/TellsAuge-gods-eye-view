import { formatNumber, t } from '../i18n/index.js';

/**
 * @file Im Titelfeld der Ladeanzeige ("TELL’S AUGE", index.html
 * `.loader-count-stac`): wie viele STAC-Items die Brücke (stac/stac_bridge.py)
 * gerade lädt. Sie lädt die ITEM-Liste schon beim Start, parallel zur
 * 3D-Ansicht; der Zwischenstand steht in /api/status (`loadedSoFar`, je Seite
 * der Paginierung). Gefragt wird, bis die Liste geladen oder die Ladeanzeige
 * ausgeblendet ist; ohne Brücke bleibt die Zeile leer.
 * @module app/loaderStacCount
 */

/** Text der Zeile zum Status der Brücke ('' ohne Brücke). */
export function stacLoadText(status) {
  if (!status?.ok) return '';
  if (status.loadJob) return t('STAC – items loading: {count}', { count: formatNumber(Number(status.loadedSoFar) || 0) });
  if (status.itemsLoaded > 0) return t('STAC – items loaded: {count}', { count: formatNumber(status.itemsLoaded) });
  if (status.loadError) return t('STAC – item list not loaded');
  return '';
}

/**
 * @param {object} options
 * @param {HTMLElement|null} options.element Zeile `.loader-count-stac`.
 * @returns {() => void} Beendet die Abfrage (Aufräumen).
 */
export function showLoaderStacCount({
  element,
  fetchImpl = (...args) => globalThis.fetch(...args),
  pollMs = 700,
  setTimer = globalThis.setTimeout.bind(globalThis),
  clearTimer = globalThis.clearTimeout.bind(globalThis),
}) {
  if (!element) return () => {};
  const screen = element.closest?.('#loading-screen') ?? null;
  let stopped = false;
  let timer = null;
  let controller = null;

  async function poll() {
    if (stopped) return;
    if (screen?.classList?.contains('hidden')) return stop();
    let status = null;
    controller = new AbortController();
    try {
      const response = await fetchImpl('/stac-bridge/api/status', {
        headers: { 'X-GEV-Request': '1' },
        cache: 'no-store',
        signal: controller.signal,
      });
      status = response.ok ? await response.json() : null;
    } catch {
      status = null; // Brücke (noch) nicht da: weiter fragen
    }
    if (stopped) return;
    element.textContent = stacLoadText(status);
    // Liste geladen oder Laden fehlgeschlagen: fertig.
    if (status?.ok && !status.loadJob && (status.itemsLoaded > 0 || status.loadError)) return;
    timer = setTimer(poll, pollMs);
  }

  function stop() {
    stopped = true;
    clearTimer(timer);
    controller?.abort();
  }

  void poll();
  return stop;
}
