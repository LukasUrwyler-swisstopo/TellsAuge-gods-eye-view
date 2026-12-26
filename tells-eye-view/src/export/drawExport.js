import { onLocaleChange, t } from '../i18n/index.js';
import { exportCrsOptions } from './crs.js';
import { drawnFeatures, geometryPoints, safeFileName } from './features.js';
import { toKml } from './kml.js';
import { shapefileFiles } from './shapefile.js';
import { zipStored } from './zip.js';

/**
 * @file Export gezeichneter Formen (Werkzeuge ▸ Zeichnen ▸ Exportieren).
 *
 * Der Dialog wählt Formen, Format (KML oder Shapefile), Bezugssystem, Name
 * und Ordner. Gespeichert wird direkt in den gewählten Ordner (File System
 * Access API, Chrome/Edge); ein Browser ohne diese Möglichkeit lädt die
 * Datei herunter (ein Shapefile dann als ZIP). Bestehende Dateien werden
 * erst nach einem zweiten Klick auf "Speichern" überschrieben.
 * @module export/drawExport
 */

const today = () => new Date().toISOString().slice(0, 10);

/**
 * @param {object} options
 * @param {{list: () => object[]}} options.annotations Annotation-Engine.
 * @param {(view: object|null) => void} options.publish Zustand des Dialogs.
 * @param {(actions: object) => () => void} options.connect Aktionen anmelden.
 * @param {(text: string) => void} [options.toast]
 */
export function initDrawExport({
  annotations,
  publish,
  connect,
  toast = () => {},
  windowRef = globalThis,
}) {
  let destroyed = false;
  /** Zustand des offenen Dialogs, oder null. */
  let state = null;
  /** Der gewählte Ordner (bleibt für die Sitzung). */
  let folder = null;
  const canPickFolder = typeof windowRef.showDirectoryPicker === 'function';

  const features = () => drawnFeatures(annotations?.list?.() || []);

  /** Was gespeichert würde: Formen, Bezugssystem, Dateien. */
  function plan() {
    const all = features();
    const chosen = all.filter((feature) => state.selected.has(feature.id));
    const points = (chosen.length ? chosen : all).flatMap((feature) =>
      geometryPoints(feature.geometry),
    );
    const { options, defaultId } = exportCrsOptions(points);
    if (!options.some((option) => option.id === state.crsId))
      state.crsId = defaultId;
    const crs = options.find((option) => option.id === state.crsId);
    const base = safeFileName(state.name);
    return { all, chosen, options, crs, base };
  }

  function buildFiles({ chosen, crs, base }) {
    if (state.format === 'kml')
      return [
        {
          name: `${base}.kml`,
          bytes: new TextEncoder().encode(
            toKml(chosen, { name: base, created: today() }),
          ),
        },
      ];
    return shapefileFiles(chosen, crs, base);
  }

  function present() {
    if (destroyed) return;
    if (!state) {
      publish(null);
      return;
    }
    const current = plan();
    const kml = state.format === 'kml';
    const files = current.chosen.length
      ? buildFiles(current).map((file) => file.name)
      : [];
    publish({
      open: true,
      shapes: current.all.map((feature) => ({
        id: feature.id,
        name: feature.name,
        kind: feature.kind,
        checked: state.selected.has(feature.id),
      })),
      format: state.format,
      crsId: kml ? 'EPSG:4326' : current.crs.id,
      crsOptions: kml
        ? [{ id: 'EPSG:4326', label: 'EPSG:4326 · WGS 84' }]
        : current.options.map(({ id, label }) => ({ id, label })),
      crsLocked: kml,
      name: state.name,
      folder: folder?.name ?? null,
      canPickFolder,
      files,
      status: state.status,
      statusKind: state.statusKind,
      busy: state.busy,
      canSave: current.chosen.length > 0 && !state.busy,
    });
  }

  const setStatus = (status, statusKind = 'info') => {
    state.status = status;
    state.statusKind = statusKind;
  };

  function open() {
    const all = features();
    if (!all.length) {
      toast(t('Draw a shape first.'));
      return;
    }
    state = {
      selected: new Set(all.map((feature) => feature.id)),
      format: 'shp',
      crsId: null,
      name: `zeichnung_${today()}`,
      status: '',
      statusKind: 'info',
      busy: false,
      overwrite: '',
    };
    present();
  }

  function update(patch = {}) {
    if (!state || state.busy) return;
    if (patch.format === 'kml' || patch.format === 'shp')
      state.format = patch.format;
    if (typeof patch.crsId === 'string') state.crsId = patch.crsId;
    if (typeof patch.name === 'string') state.name = patch.name.slice(0, 120);
    if (typeof patch.toggle === 'string') {
      if (state.selected.has(patch.toggle)) state.selected.delete(patch.toggle);
      else state.selected.add(patch.toggle);
    }
    state.overwrite = '';
    setStatus('');
    present();
  }

  /**
   * Den Ordnerdialog öffnen. Muss synchron aus dem Klick heraus beginnen
   * (der Browser verlangt eine Benutzeraktion).
   */
  function pickFolder() {
    if (!canPickFolder) return Promise.resolve(null);
    let pending;
    try {
      pending = windowRef.showDirectoryPicker({
        id: 'gev-draw-export',
        mode: 'readwrite',
        startIn: 'documents',
      });
    } catch (error) {
      return Promise.reject(error);
    }
    return pending.then((handle) => {
      folder = handle;
      if (state) state.overwrite = '';
      present();
      return handle;
    });
  }

  async function writeToFolder(dir, files) {
    // Schon vorhanden? Erst nach einem zweiten Klick überschreiben.
    const existing = [];
    for (const file of files) {
      try {
        await dir.getFileHandle(file.name);
        existing.push(file.name);
      } catch {
        /* gibt es noch nicht */
      }
    }
    const signature = `${dir.name}|${files.map((file) => file.name).join(',')}`;
    if (existing.length && state.overwrite !== signature) {
      state.overwrite = signature;
      setStatus(
        t('{files} already exist in "{folder}". Click Save again to overwrite.', {
          files: existing.join(', '),
          folder: dir.name,
        }),
        'warn',
      );
      return false;
    }
    for (const file of files) {
      const handle = await dir.getFileHandle(file.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file.bytes);
      await writable.close();
    }
    state.overwrite = '';
    setStatus(
      t('Saved {count} files in "{folder}".', {
        count: files.length,
        folder: dir.name,
      }),
      'ok',
    );
    return true;
  }

  function download(name, bytes, type) {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  function save() {
    if (!state || state.busy) return;
    const current = plan();
    if (!current.chosen.length) return;
    let files;
    try {
      files = buildFiles(current);
    } catch (error) {
      setStatus(t('Export failed: {detail}', { detail: error.message }), 'error');
      present();
      return;
    }
    if (!canPickFolder) {
      // Ohne Ordnerwahl: herunterladen (ein Shapefile als ZIP).
      if (files.length === 1) download(files[0].name, files[0].bytes, 'application/vnd.google-earth.kml+xml');
      else download(`${current.base}.zip`, zipStored(files), 'application/zip');
      setStatus(
        t('Downloaded {name}.', {
          name: files.length === 1 ? files[0].name : `${current.base}.zip`,
        }),
        'ok',
      );
      present();
      return;
    }
    // Ohne Ordner zuerst wählen lassen – noch im Klick, ohne vorheriges await.
    const target = folder ? Promise.resolve(folder) : pickFolder();
    state.busy = true;
    present();
    void target
      .then((dir) => (dir ? writeToFolder(dir, files) : false))
      .catch((error) => {
        if (error?.name === 'AbortError') setStatus('');
        else
          setStatus(
            t('Export failed: {detail}', { detail: error?.message || String(error) }),
            'error',
          );
      })
      .finally(() => {
        if (!state) return;
        state.busy = false;
        present();
      });
  }

  function close() {
    state = null;
    present();
  }

  const disconnect = connect({
    openDrawExport: open,
    closeDrawExport: close,
    setDrawExport: update,
    chooseDrawExportFolder: () => {
      void pickFolder().catch((error) => {
        if (error?.name !== 'AbortError' && state) {
          setStatus(t('Export failed: {detail}', { detail: error.message }), 'error');
          present();
        }
      });
    },
    saveDrawExport: save,
  });
  const offLocale = onLocaleChange(present);
  publish(null);

  return {
    open,
    close,
    getState: () => (state ? { ...state, selected: [...state.selected] } : null),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      disconnect?.();
      offLocale?.();
      publish(null);
    },
  };
}
