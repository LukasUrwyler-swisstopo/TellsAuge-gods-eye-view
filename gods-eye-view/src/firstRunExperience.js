import { applyTellsAugeView } from './app/missionViews.js';
import { t } from './i18n/index.js';

/**
 * @file Start in "Tell’s Auge".
 *
 * Tell’s Auge ist die einzige Ansicht der App. Wo früher die Auswahl
 * "Mission Control" erschien, wird sie direkt hergestellt
 * (app/missionViews.js): einmal je Browser-Sitzung, damit ein Neuladen die
 * eigene Layer-Wahl behält.
 *
 * Nicht angewendet wird sie
 *   - bei einem Share-Link (sein Zustand hat Vorrang),
 *   - mit `?welcome=0`,
 *   - in einer eingebetteten Ansicht (`?embed=1`).
 * `?welcome=1` wendet sie auch ein zweites Mal in derselben Sitzung an.
 * @module firstRunExperience
 */

/** Merker je Sitzung: Tell’s Auge ist schon hergestellt. */
export const FIRST_RUN_SESSION_KEY = 'gev:first-run-mission-session:v1';

/*
 * Den Speicher erst beim Zugriff und abgesichert lesen: `sessionStorage` ist
 * ein Getter, der in Safari (privat) oder unter Richtlinien wirft. Ein
 * Default-Parameter würde ausserhalb jedes try werfen.
 */
function sessionStore(injected) {
  if (injected !== undefined) return injected;
  try {
    return globalThis.sessionStorage;
  } catch {
    return null;
  }
}

function readSession(injected) {
  try {
    return sessionStore(injected)?.getItem?.(FIRST_RUN_SESSION_KEY) ?? null;
  } catch {
    return null;
  }
}

function writeSession(injected) {
  try {
    sessionStore(injected)?.setItem?.(FIRST_RUN_SESSION_KEY, 'dismissed');
  } catch {
    /* Speicher gesperrt: beim Neuladen gilt die Ansicht erneut. */
  }
}

/**
 * Gehört Tell’s Auge an den Anfang dieses Seitenaufrufs?
 * @param {object} input
 * @param {boolean} [input.hasShareState]
 * @param {{getItem: Function}|null} [input.sessionStorageRef]
 * @param {{search?: string}|null} [input.location]
 * @returns {boolean}
 */
export function shouldApplyStartView({
  hasShareState = false,
  sessionStorageRef,
  location = globalThis.location,
} = {}) {
  if (hasShareState) return false;
  const params = new URLSearchParams(location?.search || '');
  if (params.get('welcome') === '0') return false;
  if (params.get('embed') === '1' || globalThis.GEV_EMBED_INLINE === true)
    return false;
  if (params.get('welcome') === '1') return true;
  return readSession(sessionStorageRef) !== 'dismissed';
}

/**
 * Tell’s Auge zu Beginn der Sitzung herstellen.
 * @param {object} input
 * @param {object} input.styleManager Initialisierte Anzeige-Steuerung.
 * @param {object} [input.dataManager] Layer-Manager.
 * @param {object|null} [input.basemap] Basemap-Steuerung; ohne sie wird sie
 *   beim Aufruf nachgeschlagen (sie entsteht mit den Werkzeugen).
 * @param {{getItem: Function, setItem: Function}|null} [input.sessionStorageRef]
 * @param {{search?: string}|null} [input.location]
 * @param {Function} [input.apply] Stellt die Ansicht her (Tests).
 * @returns {null|{ready: Promise<object|null>, destroy: () => void}}
 */
export function initFirstRunExperience({
  styleManager,
  dataManager = styleManager?._dataManager,
  basemap = null,
  sessionStorageRef,
  location = globalThis.location,
  apply = applyTellsAugeView,
} = {}) {
  if (
    !shouldApplyStartView({
      hasShareState: styleManager?.hasShareState,
      sessionStorageRef,
      location,
    })
  )
    return null;
  // Sofort merken: ein zweiter Aufruf (oder ein Neuladen während des
  // Herstellens) wendet die Ansicht nicht noch einmal an, und auch nach einem
  // Teilerfolg schaltet nicht jedes Neuladen alles aus.
  writeSession(sessionStorageRef);
  let destroyed = false;
  const ready = (async () => {
    let outcome = null;
    try {
      outcome = await apply({
        styleManager,
        dataManager,
        basemap: basemap ?? globalThis.__godsEyeView?.basemap ?? null,
      });
    } catch (error) {
      console.warn('[Start] Tell’s Auge not applied:', error);
    }
    if (destroyed) return outcome;
    const failed = outcome?.failedLayerIds || [];
    if (outcome && !outcome.ok && failed.length)
      styleManager?._showToast?.(
        t('Some layers could not be switched off ({layers}).', {
          layers: failed.join(', '),
        }),
      );
    return outcome;
  })();
  return {
    ready,
    destroy() {
      destroyed = true;
    },
  };
}
