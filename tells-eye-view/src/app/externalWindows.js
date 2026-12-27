/**
 * @file Links nach aussen öffnen ein eigenes Browserfenster, keinen Tab neben
 * Tell’s Auge: die App läuft im Vollbild (F11), ein Tab verdeckte sie dort
 * ganz (Vorgabe von Lukas, 2026-12-27).
 *
 * Nur ein Fenster mit eigener Grösse (`popup`) macht der Browser nicht zum
 * Tab. Dateien zum Herunterladen bleiben, wie sie sind; mit Ctrl, Shift oder
 * der mittleren Maustaste entscheidet weiter die Person.
 * @module app/externalWindows
 */
const DOWNLOAD = /\.(tiff?|laz|las|zip|gz|7z|kmz|kml|geojson|gpkg|csv|shp|vrt|nc|jp2)$/i;

/** Ob eine Adresse in ein eigenes Fenster gehört. */
export function isExternalPage(href, base = globalThis.location?.href) {
  try {
    const url = new URL(href, base);
    return /^https?:$/.test(url.protocol) && url.origin !== new URL(base).origin && !DOWNLOAD.test(url.pathname);
  } catch {
    return false;
  }
}

/** Fenster von 80 % des Bildschirms, in der Mitte. */
export function windowFeatures(screen = globalThis.screen) {
  const width = Math.round((screen?.availWidth || 1280) * 0.8);
  const height = Math.round((screen?.availHeight || 800) * 0.8);
  const left = Math.round((screen?.availLeft || 0) + ((screen?.availWidth || width) - width) / 2);
  const top = Math.round((screen?.availTop || 0) + ((screen?.availHeight || height) - height) / 2);
  return `popup,width=${width},height=${height},left=${left},top=${top}`;
}

/**
 * Für Links (`target="_blank"`) und `window.open(…, '_blank')` der ganzen App.
 * @returns {() => void} hebt es wieder auf
 */
export function installExternalWindows(win = globalThis.window) {
  const original = win.open;
  const open = original.bind(win);
  win.open = (url, target, features = '') =>
    (!target || target === '_blank') && isExternalPage(String(url ?? ''), win.location.href)
      ? open(url, '_blank', [windowFeatures(win.screen), features].filter(Boolean).join(','))
      : open(url, target, features);
  const onClick = (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.shiftKey || event.metaKey || event.altKey) return;
    const link = event.target?.closest?.('a[target="_blank"][href]');
    if (!link || link.hasAttribute('download') || !isExternalPage(link.href, win.location.href)) return;
    event.preventDefault();
    win.open(link.href, '_blank', 'noopener,noreferrer');
  };
  win.document.addEventListener('click', onClick);
  return () => {
    win.document.removeEventListener('click', onClick);
    win.open = original;
  };
}
