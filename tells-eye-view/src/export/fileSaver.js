/**
 * @file Dateien speichern: in einen gewählten Ordner (File System Access
 * API, Chrome/Edge) oder, ohne diese Möglichkeit, als Download.
 *
 * Bestehende Dateien überschreibt `writeFiles` erst nach einer Bestätigung
 * (zweiter Aufruf mit `overwrite: true`). Grosse Dateien (Assets der
 * Spezialbefliegungen, teils mehrere GB) laufen mit `saveUrl` direkt vom
 * Server in die Datei, ohne sie im Speicher zu halten.
 * @module export/fileSaver
 */

/**
 * @param {object} [options]
 * @param {string} [options.id] Merkname des Ordnerdialogs (je Werkzeug).
 */
export function createFileSaver({ id = 'gev-export', windowRef = globalThis } = {}) {
  let folder = null;
  const canPickFolder = typeof windowRef.showDirectoryPicker === 'function';

  /** Den Ordnerdialog öffnen; muss synchron aus einem Klick heraus beginnen. */
  function pickFolder() {
    if (!canPickFolder) return Promise.resolve(null);
    let pending;
    try {
      pending = windowRef.showDirectoryPicker({ id, mode: 'readwrite', startIn: 'documents' });
    } catch (error) {
      return Promise.reject(error);
    }
    return pending.then((handle) => {
      folder = handle;
      return handle;
    });
  }

  /** Der gewählte Ordner, oder (aus dem Klick heraus) jetzt wählen. */
  const ensureFolder = () => (folder ? Promise.resolve(folder) : pickFolder());

  /** Welche der Dateien es im Ordner schon gibt. */
  async function existing(dir, names) {
    const found = [];
    for (const name of names) {
      try {
        await dir.getFileHandle(name);
        found.push(name);
      } catch {
        /* gibt es noch nicht */
      }
    }
    return found;
  }

  function download(name, bytes, type = 'application/octet-stream') {
    const url = URL.createObjectURL(new Blob([bytes], { type }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  /**
   * Dateien speichern.
   * @param {Array<{name:string, bytes:Uint8Array|string, type?:string}>} files
   * @param {{overwrite?: boolean}} [options]
   * @returns {Promise<{status:'saved'|'downloaded'|'exists'|'cancelled', folder?:string, names:string[]}>}
   */
  async function writeFiles(files, { overwrite = false } = {}) {
    const names = files.map((file) => file.name);
    if (!canPickFolder) {
      for (const file of files) download(file.name, file.bytes, file.type);
      return { status: 'downloaded', names };
    }
    let dir;
    try {
      dir = await ensureFolder();
    } catch (error) {
      if (error?.name === 'AbortError') return { status: 'cancelled', names };
      throw error;
    }
    if (!dir) return { status: 'cancelled', names };
    const clash = overwrite ? [] : await existing(dir, names);
    if (clash.length) return { status: 'exists', folder: dir.name, names: clash };
    for (const file of files) {
      const handle = await dir.getFileHandle(file.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file.bytes);
      await writable.close();
    }
    return { status: 'saved', folder: dir.name, names };
  }

  /**
   * Eine Datei von `url` direkt in den Ordner laden (Streaming).
   * @param {object} dir Ordner (`ensureFolder`).
   * @param {(bytes: number, total: number|null) => void} [onProgress]
   */
  async function saveUrl(dir, name, url, { onProgress = () => {}, signal, fetchImpl = (...a) => globalThis.fetch(...a) } = {}) {
    const response = await fetchImpl(url, { signal });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    const total = Number(response.headers.get('content-length')) || null;
    const handle = await dir.getFileHandle(name, { create: true });
    const writable = await handle.createWritable();
    let done = 0;
    const counter = new TransformStream({
      transform(chunk, controller) {
        done += chunk.byteLength;
        onProgress(done, total);
        controller.enqueue(chunk);
      },
    });
    await response.body.pipeThrough(counter).pipeTo(writable, { signal });
    return done;
  }

  return {
    canPickFolder,
    pickFolder,
    ensureFolder,
    folderName: () => folder?.name ?? null,
    existing,
    writeFiles,
    saveUrl,
    download,
  };
}
