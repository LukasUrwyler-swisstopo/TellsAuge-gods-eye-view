import { t } from '../i18n/index.js';
import { openLayerGroup } from '../ui/layerPanel/groupState.js';
import { IMPORTED_LAYERS_ID, ImportError, checkImportUrl, fileKind } from './importedLayers.js';

/**
 * @file Daten ▸ Import ▸ Online: der Dialog für die Adresse (Href) eines COG
 * oder einer COPC-Punktwolke. Importiert über den Layer "Importierte Layer"
 * (importedLayers.js), schaltet ihn ein, klappt seine Gruppe im Contents
 * Pane auf und fliegt zum Import. Fehler (Adresse, CORS, Koordinatensystem)
 * stehen im Dialog.
 * Dazu die Weiche für Import ▸ Lokal (`localImportRoute`): lokale COG/COPC
 * gehen an denselben Layer, GeoJSON/KML/KMZ/GPX weiter an ui/geoFileImport.js.
 * @module import/onlineImport
 */

/** Der gemeinsame Abschluss: Layer ein, Gruppe auf, hinfliegen, Meldung. */
async function showImported(dataManager, module, result, { fly = true, toast = () => {} } = {}) {
  await dataManager.setEnabled(IMPORTED_LAYERS_ID, true, { origin: 'user' });
  openLayerGroup('group:Imported layers');
  if (fly) module.flyTo(result.id);
  toast(t('"{name}" is listed under Imported layers in Data Layers.', { name: result.name }));
}

/**
 * Weiche für Import ▸ Lokal (Dateidialog und Ablegen auf dem Globus): ein
 * GeoTIFF (.tif, .tiff, auch mit World-File) oder eine COPC (.laz) geht an "Importierte Layer".
 * @returns {(file: File, options?: {mayFly?: () => boolean, companions?: {world?: File, prj?: File}|null}) =>
 *   Promise<{name: string, ok: boolean, id?: string, error?: string}>|null}
 *   null für alle anderen Dateien (die liest ui/geoFileImport.js).
 */
export function localImportRoute({ dataManager, toast = () => {} }) {
  return (file, { mayFly = () => true, companions = null } = {}) => {
    const module = dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module ?? null;
    const name = String(file?.name || 'file');
    if (!module?.importFile || !fileKind(name)) return null;
    return (async () => {
      try {
        const result = await module.importFile(file, { companions });
        await showImported(dataManager, module, result, { fly: mayFly(), toast });
        return { name, ok: true, id: result.id };
      } catch (error) {
        const message =
          error instanceof ImportError ? error.message : String(error?.message || t('That file could not be read.'));
        // Der Hinweis im Bereich "Werkzeuge" ist vom Ribbon aus nicht zu sehen.
        toast(`${name}: ${message}`);
        return { name, ok: false, error: message };
      }
    })();
  };
}

/**
 * @param {object} options
 * @param {object} options.dataManager Layer-Manager (Modul "imported-layers").
 * @param {(view: object|null) => void} options.publish Zustand für den Dialog.
 * @param {(actions: object) => () => void} options.connect Aktionen des Dialogs.
 */
export function initOnlineImport({ dataManager, publish = () => {}, connect = () => () => {}, toast = () => {} }) {
  let state = { open: false, url: '', name: '', busy: false, error: '', kind: null };
  let destroyed = false;
  const present = () => {
    if (!destroyed) publish({ ...state });
  };
  const set = (patch) => {
    state = { ...state, ...patch };
    present();
  };
  const layer = () => dataManager?.layers?.get(IMPORTED_LAYERS_ID)?.module ?? null;

  /** Die Art laut Adresse, für den Hinweis im Dialog (ohne Fehlermeldung). */
  const kindOf = (url) => {
    try {
      return checkImportUrl(url).kind;
    } catch {
      return null;
    }
  };

  async function run() {
    if (state.busy) return;
    const module = layer();
    if (!module) {
      set({ error: t('Import is not available.') });
      return;
    }
    set({ busy: true, error: '' });
    try {
      const result = await module.importUrl({ url: state.url, name: state.name });
      if (destroyed) return;
      await showImported(dataManager, module, result, { toast });
      set({ open: false, busy: false, url: '', name: '', kind: null });
    } catch (error) {
      if (destroyed) return;
      set({
        busy: false,
        error: error instanceof ImportError ? error.message : String(error?.message || error),
      });
    }
  }

  const disconnect = connect({
    openOnlineImport: () => set({ open: true, error: '' }),
    closeOnlineImport: () => set({ open: false, busy: false, error: '' }),
    setOnlineImport: (patch = {}) => {
      const next = {};
      if (typeof patch.url === 'string') {
        next.url = patch.url;
        next.kind = kindOf(patch.url);
        next.error = '';
      }
      if (typeof patch.name === 'string') next.name = patch.name;
      set(next);
    },
    runOnlineImport: () => void run(),
  });
  present();

  return {
    run,
    view: () => ({ ...state }),
    destroy() {
      destroyed = true;
      disconnect?.();
      publish(null);
    },
  };
}
