// Reading and writing JSON files from the browser.
// Chromium browsers (Chrome, Edge, Arc, ...) support the File System Access API, so
// "Save" writes back to the file that was opened. Elsewhere (Safari, Firefox)
// opening uses a file input and saving downloads a file.

const PICKER_TYPES = [{ description: 'JSON config', accept: { 'application/json': ['.json'] } }];
export const canWriteInPlace = typeof window !== 'undefined' && 'showSaveFilePicker' in window;

export class ConfigFile {
  constructor(fileInput) {
    this.fileInput = fileInput;
    this.handle = null; // FileSystemFileHandle when available
    this.name = null;
  }

  /** Ask the user for a file. Resolves to { name, text } or null if cancelled. */
  async open() {
    if ('showOpenFilePicker' in window) {
      try {
        const [handle] = await window.showOpenFilePicker({ types: PICKER_TYPES });
        const file = await handle.getFile();
        this.handle = handle;
        this.name = file.name;
        return { name: file.name, text: await file.text() };
      } catch (e) {
        if (e.name === 'AbortError') return null;
        throw e;
      }
    }
    return new Promise((resolve) => {
      this.fileInput.value = '';
      this.fileInput.onchange = async () => {
        const file = this.fileInput.files[0];
        if (!file) return resolve(null);
        this.handle = null;
        this.name = file.name;
        resolve({ name: file.name, text: await file.text() });
      };
      this.fileInput.click();
    });
  }

  /** Use a file obtained by drag and drop. */
  async fromDrop(item) {
    const handle = item.getAsFileSystemHandle ? await item.getAsFileSystemHandle().catch(() => null) : null;
    const file = handle?.kind === 'file' ? await handle.getFile() : item.getAsFile();
    if (!file) return null;
    this.handle = handle?.kind === 'file' ? handle : null;
    this.name = file.name;
    return { name: file.name, text: await file.text() };
  }

  forget(name = null) {
    this.handle = null;
    this.name = name;
  }

  /** Save to the current file, or ask where to save. Returns the file name or null if cancelled. */
  async save(text, { saveAs = false, suggestedName = 'simulation.json' } = {}) {
    if (canWriteInPlace) {
      try {
        let handle = this.handle;
        if (!handle || saveAs) {
          handle = await window.showSaveFilePicker({ suggestedName: this.name ?? suggestedName, types: PICKER_TYPES });
        } else if ((await handle.queryPermission?.({ mode: 'readwrite' })) !== 'granted') {
          if ((await handle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') return null;
        }
        const w = await handle.createWritable();
        await w.write(text);
        await w.close();
        this.handle = handle;
        this.name = handle.name;
        return handle.name;
      } catch (e) {
        if (e.name === 'AbortError') return null;
        throw e;
      }
    }
    download(text, this.name ?? suggestedName, 'application/json');
    return this.name ?? suggestedName;
  }
}

export function download(text, name, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
