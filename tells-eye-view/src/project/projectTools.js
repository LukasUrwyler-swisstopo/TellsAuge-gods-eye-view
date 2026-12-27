import { t } from '../i18n/index.js';
import { activeTools, EXCLUSIVE_TOOLS } from '../ui/toolExclusivity.js';
import { PROJECT_EXTENSION, packProject, unpackProject } from './projectFile.js';
import { captureProject, hasSessionContent, restoreProject } from './projectState.js';

/**
 * @file Ribbon ▸ Projekt: "Projekt speichern unter" schreibt den ganzen
 * Zustand (projectState.js) in eine Datei `.tellsauge` (projectFile.js),
 * "Projekt öffnen" stellt ihn wieder her. Chrome und Edge fragen nach dem
 * Speicherort (File System Access API); andere Browser laden die Datei
 * herunter. "Projekt schliessen" fragt, ob gespeichert werden soll, und beendet
 * dann Tell's Auge: den lokalen Server (server/standalone/quit.js) und das Fenster.
 * @module project/projectTools
 */

const FILE_TYPES = [{ description: 'Tell’s Auge', accept: { 'application/octet-stream': [PROJECT_EXTENSION] } }];

/** Datei wählen ohne File System Access API; null = abgebrochen. */
function chooseFile() {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = PROJECT_EXTENSION;
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function initProjectTools({ app, display, workspace, publish, connect, toast = () => {}, windowRef = globalThis, fetchImpl = (...args) => globalThis.fetch(...args), confirm = (text) => globalThis.confirm(text) }) {
  let busy = null;
  let name = '';
  /** Die geöffnete Datei: ihre lokalen Layer lesen aus ihr. */
  let opened = null;
  /** 'ask' (Frage offen), 'closed' (beendet) oder null. */
  let closing = null;
  const present = () => publish({ busy, name, closing });
  const cancelled = (error) => error?.name === 'AbortError';

  /** @returns {Promise<boolean>} ausgeführt, also weder abgebrochen noch fehlgeschlagen */
  async function run(kind, job) {
    if (busy) return false;
    busy = kind;
    present();
    try {
      await job();
      return true;
    } catch (error) {
      if (!cancelled(error)) {
        console.warn(`[Project] ${kind} failed:`, error);
        toast(messageOf(kind, error));
      }
      return false;
    } finally {
      busy = null;
      present();
    }
  }
  function messageOf(kind, error) {
    if (error?.code === 'format') return t('This is not a Tell’s Auge project file, or it is damaged.');
    if (error?.code === 'version') return t('This project was saved with a newer version of Tell’s Auge.');
    const detail = error?.message || String(error);
    return kind === 'save' ? t('The project could not be saved: {error}', { error: detail }) : t('The project could not be opened: {error}', { error: detail });
  }
  const title = (fileName) => fileName.replace(/\.tellsauge$/i, '');

  /** Nach dem Überschreiben der geöffneten Datei: lokale Layer lesen aus der neuen. */
  async function rebind(handle) {
    if (!opened?.isSameEntry || !(await opened.isSameEntry(handle))) return;
    const state = await unpackProject(await handle.getFile());
    const imports = app.dataManager.layers.get('imported-layers')?.module;
    // Eben gespeichert: die Ids in der Datei sind die jetzigen.
    for (const saved of state.imports) if (saved.file) imports?.replaceFile(saved.id, saved.file);
    for (const saved of state.files) app.files?.replaceFile(saved.id, saved.file);
  }

  const save = () =>
    run('save', async () => {
      const suggested = `${name || `TellsAuge_${new Date().toISOString().slice(0, 10)}`}${PROJECT_EXTENSION}`;
      // Der Dialog muss noch im Klick beginnen, vor allem anderen.
      const handle = typeof windowRef.showSaveFilePicker === 'function' ? await windowRef.showSaveFilePicker({ id: 'gev-project', suggestedName: suggested, types: FILE_TYPES }) : null;
      toast(t('Saving the project …'));
      const blob = await packProject(await captureProject(app));
      if (!handle) download(suggested, blob);
      else {
        const writable = await handle.createWritable();
        try {
          await writable.write(blob);
          await writable.close();
        } catch (error) {
          await writable.abort?.().catch(() => {});
          throw error;
        }
        await rebind(handle);
      }
      name = title(handle?.name ?? suggested);
      toast(t('Project "{name}" saved.', { name }));
    });

  /** Offene Werkzeuge schliessen; eine Editier-Sitzung endet, das Bearbeitete bleibt. */
  function closeTools() {
    if (display.features?.session) display.act('stopFeatureEdit', true);
    const open = new Set(activeTools(display, workspace));
    for (const tool of EXCLUSIVE_TOOLS) if (open.has(tool.id)) tool.close(display, workspace);
    workspace.activate(null);
  }

  async function openFile(file, handle = null) {
    // Zuerst ganz lesen und prüfen: eine defekte Datei ändert nichts.
    const state = await unpackProject(file);
    if (hasSessionContent(app) && !confirm(t('Open the project "{name}"? The current temporary and imported layers are removed.', { name: title(file.name) }))) return;
    toast(t('Opening the project …'));
    closeTools();
    const failed = await restoreProject(app, state, { onProgress: (layer) => toast(t('Reading {name}…', { name: layer })) });
    opened = handle;
    name = title(file.name);
    toast(
      failed.length
        ? t('Project "{name}" opened; not restored: {items}.', { name, items: failed.join(', ') })
        : t('Project "{name}" opened.', { name }),
    );
  }

  const open = () =>
    run('open', async () => {
      if (typeof windowRef.showOpenFilePicker === 'function') {
        const [handle] = await windowRef.showOpenFilePicker({ id: 'gev-project', types: FILE_TYPES });
        await openFile(await handle.getFile(), handle);
        return;
      }
      const file = await chooseFile();
      if (file) await openFile(file);
    });

  /** Tell's Auge beenden: Server (falls vom Launcher gestartet), dann das Fenster. */
  async function quit() {
    closing = 'closed';
    present();
    try {
      await fetchImpl('/tellsauge-quit', { method: 'POST', headers: { 'X-Tells-Auge': 'quit' } });
    } catch (error) {
      console.warn('[Project] quit:', error);
    }
    // Lässt der Browser das Schliessen nicht zu, bleibt der Hinweis stehen.
    windowRef.close?.();
  }

  const disconnect = connect({
    saveProject: () => void save(),
    openProject: () => void open(),
    closeProject: () => {
      if (busy) return;
      closing = 'ask';
      present();
    },
    cancelCloseProject: () => {
      closing = null;
      present();
    },
    quitWithoutSaving: () => quit(),
    // Beim Speichern abgebrochen oder gescheitert: offen lassen.
    saveAndQuit: async () => {
      if (await save()) await quit();
    },
  });
  present();
  return {
    save,
    open,
    openFile,
    destroy() {
      disconnect?.();
      publish(null);
    },
  };
}
