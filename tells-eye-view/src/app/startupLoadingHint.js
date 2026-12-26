import { formatNumber, t } from '../i18n/index.js';
import { onTileLoadProgress } from './tileLoadProgress.js';

/**
 * @file Ladehinweis beim Start: blau unter dem Ribbon (#global-loading-status,
 * wie beim Laden der Layer), solange die Kacheln der Startansicht laden –
 * Google 3D bzw. ohne Google das Gelände des Globus. Er nennt, wie viele
 * Kacheln noch ausstehen, und verschwindet, sobald der erste Blick geladen
 * ist (spätestens nach `timeoutMs`).
 * @module app/startupLoadingHint
 */

/**
 * @param {object} options
 * @param {object} options.viewer Cesium-Viewer.
 * @param {object|null} [options.tileset] Google-3D-Kachelsatz, sonst der Globus.
 * @param {string} [options.name] Name der Quelle im Hinweis (sonst "Google 3D"
 *   bzw. "Gelände").
 * @param {(label: string, options: object) => void} options.show Hinweis zeigen.
 * @param {(label: string) => void} options.clear Diesen Hinweis entfernen.
 * @returns {() => void} Beendet den Hinweis (Aufräumen).
 */
export function showStartupLoadingHint({
  viewer,
  tileset = null,
  name = tileset ? 'Google 3D' : t('Terrain'),
  show,
  clear,
  timeoutMs = 90_000,
  minimumMs = 800,
  pollMs = 400,
  now = () => globalThis.performance.now(),
  setTimer = globalThis.setTimeout.bind(globalThis),
  clearTimer = globalThis.clearTimeout.bind(globalThis),
  setRepeat = globalThis.setInterval.bind(globalThis),
  clearRepeat = globalThis.clearInterval.bind(globalThis),
}) {
  const source = tileset || viewer?.scene?.globe;
  if (!source || typeof show !== 'function' || typeof clear !== 'function') return () => {};
  const label = t('Loading the display data …');
  const started = now();
  let pending = null;
  let shownDetail = null;
  let paintedAt = -Infinity;
  let done = false;

  // Die Zahl ändert sich je Kachel: höchstens alle 250 ms neu zeichnen.
  const paint = () => {
    const detail =
      pending > 0 ? t('{source}: {count} tiles to go', { source: name, count: formatNumber(pending) }) : name;
    if (detail === shownDetail || (shownDetail !== null && now() - paintedAt < 250)) return;
    shownDetail = detail;
    paintedAt = now();
    show(label, { state: 'loading', persistent: true, detail });
  };

  // Der erste Blick ist geladen: nach einer kurzen Mindestzeit ausblenden,
  // damit der Hinweis nicht nur aufblitzt.
  const loaded = () => source.tilesLoaded === true && !(pending > 0);
  const check = () => {
    if (done || !loaded() || now() - started < minimumMs) return;
    finish();
  };

  const offProgress = onTileLoadProgress(source, (count) => {
    pending = count;
    paint();
    check();
  });
  const offLoaded = tileset?.allTilesLoaded?.addEventListener?.(() => {
    pending = 0;
    check();
  }) ?? (() => {});
  const poll = setRepeat(check, pollMs);
  const timeout = setTimer(() => finish(), timeoutMs);

  function finish() {
    if (done) return;
    done = true;
    offProgress();
    offLoaded();
    clearRepeat(poll);
    clearTimer(timeout);
    clear(label);
  }

  paint();
  viewer?.scene?.requestRender?.();
  return finish;
}
