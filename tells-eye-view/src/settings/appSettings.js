/**
 * @file Einstellungen von Tell’s Auge (Register "Einstellungen"): Vorgaben,
 * Prüfung und Speicherung im Browser (`localStorage`). Reine Funktionen ohne
 * DOM und Cesium; angewendet werden sie in settings/sceneSettings.js und
 * settings/settingsController.js.
 *
 * Gespeichert wird nur, was von der Vorgabe abweicht, damit spätere neue
 * Vorgaben auch für bestehende Nutzer gelten.
 * @module settings/appSettings
 */

export const SETTINGS_STORAGE_KEY = 'gev:tells-auge-settings:v1';

/** Die Vorgaben (so startet Tell’s Auge ohne gespeicherte Einstellungen). */
export const DEFAULT_SETTINGS = Object.freeze({
  /** Allgemein: Intro-Animation (ASCII-Globus) beim Start. */
  intro: true,
  /** Allgemein: Farben der Bedienung, hell (Vorgabe von Lukas, 2026-12-29) oder dunkel (arcgis.css `data-ui-mode`). */
  appearance: 'light',
  /** Karte: Geländeüberhöhung (Faktor auf Gelände und 3D-Kacheln). */
  exaggeration: 1,
  /** Karte: Detailstufe von Gelände und 3D-Kacheln. */
  quality: 'high',
  /** Karte: Renderauflösung. */
  resolution: 'sharp',
  /** Karte: Himmel, Atmosphäre und Dunst. */
  atmosphere: true,
  /** Karte: Sonnenlicht und Schattenwurf zur Zeit der Zeitachse. */
  lighting: false,
  /**
   * Karte: Gelände verdeckt Objekte dahinter (Punkte, Linien, Beschriftungen).
   * Aus: das swisstopo-Gelände (swissALTI3D, älterer Stand) liegt z. B. über
   * abgeschmolzenen Gletschern und würde neuere Punktwolken verdecken.
   * Beginnt bei allen immer aus: gilt nur für die Sitzung (SESSION_KEYS).
   */
  depthTest: false,
  /** Koordinaten: WGS 84 als Dezimalgrad ('dd') oder Grad/Minuten/Sekunden ('dms'). */
  coordinateFormat: 'dd',
  /** Koordinaten: Nachkommastellen von LV95 in der Statusleiste ('0' bis '3'). */
  lv95Digits: '1',
  /** Koordinaten: Nachkommastellen von LV95 im XYZ-Tool und beim Messen. */
  lv95ToolDigits: '2',
  /** Koordinaten: Tausendertrennung von LV95. */
  lv95Separator: 'apostrophe',
  /** Effekte: Sanduhren auf der Karte, solange Assets der Spezialbefliegungen laden. */
  hourglass: true,
});

/** Erlaubte Werte der Auswahlfelder. */
export const SETTING_CHOICES = Object.freeze({
  appearance: Object.freeze(['dark', 'light']),
  quality: Object.freeze(['low', 'normal', 'high']),
  resolution: Object.freeze(['fast', 'standard', 'sharp']),
  coordinateFormat: Object.freeze(['dd', 'dms']),
  lv95Digits: Object.freeze(['0', '1', '2', '3']),
  lv95ToolDigits: Object.freeze(['0', '1', '2', '3']),
  lv95Separator: Object.freeze(['apostrophe', 'space', 'none']),
});

/** Bereich der Geländeüberhöhung. */
export const EXAGGERATION_RANGE = Object.freeze({ min: 1, max: 3, step: 0.1 });

/**
 * Detailstufe: maximaler Bildschirmfehler des Geländes (Pixel) und Faktor auf
 * den der 3D-Kacheln (ihren eigenen Ausgangswert). Kleiner = feiner, langsamer.
 */
export const QUALITY_LEVELS = Object.freeze({
  low: Object.freeze({ globe: 4, tileset: 2 }),
  normal: Object.freeze({ globe: 2, tileset: 1 }),
  high: Object.freeze({ globe: 1.33, tileset: 0.5 }),
});

/**
 * Renderauflösung: 'fast' 75 % der Bildschirmpunkte, 'standard' wie der
 * Browser empfiehlt, 'sharp' volle Geräteauflösung (HiDPI).
 */
export const RESOLUTION_LEVELS = Object.freeze({
  fast: Object.freeze({ scale: 0.75, browser: true }),
  standard: Object.freeze({ scale: 1, browser: true }),
  sharp: Object.freeze({ scale: 1, browser: false }),
});

/** Nie gespeichert: beginnen bei jedem Start mit der Vorgabe (Vorgabe von Lukas, 2026-12-26). */
export const SESSION_KEYS = Object.freeze(['depthTest']);

const BOOLEAN_KEYS = ['intro', 'atmosphere', 'lighting', 'depthTest', 'hourglass'];

/** Ein Wert für `key`, oder undefined, wenn er nicht taugt. */
export function checkSetting(key, value) {
  if (BOOLEAN_KEYS.includes(key)) return typeof value === 'boolean' ? value : undefined;
  if (key === 'exaggeration') {
    const number = Number(value);
    if (!Number.isFinite(number)) return undefined;
    const { min, max } = EXAGGERATION_RANGE;
    // Auf eine Nachkommastelle, wie der Regler.
    return Math.round(Math.min(max, Math.max(min, number)) * 10) / 10;
  }
  if (Object.hasOwn(SETTING_CHOICES, key)) return SETTING_CHOICES[key].includes(value) ? value : undefined;
  return undefined;
}

/** Vollständige Einstellungen aus beliebigen (gespeicherten) Werten. */
export function normalizeSettings(raw) {
  const settings = { ...DEFAULT_SETTINGS };
  if (raw && typeof raw === 'object')
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      const value = checkSetting(key, raw[key]);
      if (value !== undefined) settings[key] = value;
    }
  return settings;
}

/** Hell oder dunkel: ein Attribut an <html>, die Farben stehen in arcgis.css. */
export function applyAppearance(value, root = globalThis.document?.documentElement) {
  if (root) root.dataset.uiMode = value === 'light' ? 'light' : 'dark';
}

const browserStorage = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/** Die gespeicherten Einstellungen (Vorgaben, wenn nichts oder Defektes gespeichert ist). */
export function readStoredSettings(storage = browserStorage()) {
  try {
    const stored = JSON.parse(storage?.getItem?.(SETTINGS_STORAGE_KEY) || 'null');
    // Auch früher gespeicherte Werte dieser Einstellungen gelten nicht mehr.
    for (const key of SESSION_KEYS) if (stored && typeof stored === 'object') delete stored[key];
    return normalizeSettings(stored);
  } catch {
    return normalizeSettings(null);
  }
}

/** Nur die Abweichungen von der Vorgabe speichern; ohne Abweichung den Eintrag löschen. */
export function writeStoredSettings(settings, storage = browserStorage()) {
  const changed = {};
  for (const [key, value] of Object.entries(normalizeSettings(settings)))
    if (value !== DEFAULT_SETTINGS[key] && !SESSION_KEYS.includes(key)) changed[key] = value;
  try {
    if (Object.keys(changed).length) storage?.setItem?.(SETTINGS_STORAGE_KEY, JSON.stringify(changed));
    else storage?.removeItem?.(SETTINGS_STORAGE_KEY);
    return true;
  } catch {
    // Speicher gesperrt oder voll: die Einstellungen gelten für diese Sitzung.
    return false;
  }
}

/**
 * Die Einstellungen der Sitzung: lesen, ändern (geprüft und gespeichert),
 * zurücksetzen, Änderungen melden.
 * @param {{storage?: Storage|null}} [options]
 */
export function createSettingsStore({ storage = browserStorage() } = {}) {
  let settings = Object.freeze(readStoredSettings(storage));
  const listeners = new Set();

  function emit(changed) {
    if (!changed.length) return;
    for (const listener of [...listeners]) {
      try {
        listener(settings, changed);
      } catch (error) {
        console.warn('[Einstellungen] Listener fehlgeschlagen:', error);
      }
    }
  }

  return {
    get: () => settings,
    /**
     * Einzelne Einstellungen ändern; ungültige Werte werden übergangen.
     * @returns {string[]} die geänderten Schlüssel
     */
    set(patch = {}) {
      const next = { ...settings };
      const changed = [];
      for (const [key, value] of Object.entries(patch)) {
        if (!Object.hasOwn(DEFAULT_SETTINGS, key)) continue;
        const checked = checkSetting(key, value);
        if (checked === undefined || checked === next[key]) continue;
        next[key] = checked;
        changed.push(key);
      }
      if (!changed.length) return changed;
      settings = Object.freeze(next);
      writeStoredSettings(settings, storage);
      emit(changed);
      return changed;
    },
    /** Alle Einstellungen auf die Vorgaben. */
    reset() {
      const changed = Object.keys(DEFAULT_SETTINGS).filter((key) => settings[key] !== DEFAULT_SETTINGS[key]);
      settings = Object.freeze({ ...DEFAULT_SETTINGS });
      writeStoredSettings(settings, storage);
      emit(changed);
      return changed;
    },
    subscribe(listener) {
      if (typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
