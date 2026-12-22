const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktopLibrary', {
  ...(process.platform === 'win32' ? {
    menuItems: () => ipcRenderer.invoke('desktop-library:menu-items'),
    runMenuItem: id => ipcRenderer.invoke('desktop-library:run-menu-item', id),
    windowControls: {
      minimize: () => ipcRenderer.invoke('desktop-library:window-minimize'),
      toggleMaximize: () => ipcRenderer.invoke('desktop-library:window-toggle-maximize'),
      close: () => ipcRenderer.invoke('desktop-library:window-close'),
      isMaximized: () => ipcRenderer.invoke('desktop-library:window-is-maximized'),
      onMaximizedChange(callback) {
        if (typeof callback === 'function') ipcRenderer.on('desktop-library:window-maximized', (_event, maximized) => callback(Boolean(maximized)));
      },
    },
  } : {}),
  importLegacy: () => ipcRenderer.invoke('desktop-library:import-legacy'),
  openSiteLogin: () => ipcRenderer.invoke('desktop-library:open-site-login'),
  onSiteLoginSynced(callback) {
    if (typeof callback === 'function') ipcRenderer.on('desktop-library:site-login-synced', (_event, detail) => callback(detail));
  },
  chooseBooklistText: () => ipcRenderer.invoke('desktop-library:choose-booklist'),
  onMenuCommand(callback) {
    if (typeof callback === 'function') ipcRenderer.on('desktop-library:menu-command', (_event, name) => callback(name));
  },
  chooseDownloadDirectory: currentDirectory => ipcRenderer.invoke('desktop-library:choose-directory', currentDirectory),
  chooseWatchDirectory: () => ipcRenderer.invoke('desktop-library:choose-watch-directory'),
  revealDownloadedFile: jobId => ipcRenderer.invoke('desktop-library:reveal-file', jobId),
  openLibraryFile: id => ipcRenderer.invoke('desktop-library:open-library-file', id),
  revealLibraryFile: id => ipcRenderer.invoke('desktop-library:reveal-library-file', id),
  openBooxTransferPage: () => ipcRenderer.invoke('desktop-library:open-boox-transfer'),
  openCalibreNoInbox: handoffId => ipcRenderer.invoke('desktop-library:open-calibreno-inbox', handoffId),
  chooseCalibreNoInbox: () => ipcRenderer.invoke('desktop-library:choose-calibreno-inbox'),
  receiveWithCalibreNo: () => ipcRenderer.invoke('desktop-library:receive-with-calibreno'),
  openCalibreNoBook: (libraryId, bookId) => ipcRenderer.invoke('desktop-library:open-calibreno-book', libraryId, bookId),
  relinkLibraryFile: id => ipcRenderer.invoke('desktop-library:relink-library-file', id),
  importLibraryBooks: (kind, mode) => ipcRenderer.invoke('desktop-library:import-books', kind, mode),
  cancelLibraryImport: () => ipcRenderer.invoke('desktop-library:cancel-import-books'),
  onLibraryImportProgress(callback) {
    if (typeof callback === 'function') ipcRenderer.on('desktop-library:import-progress', (_event, update) => callback(update));
  },
  trashLibraryBooks: ids => ipcRenderer.invoke('desktop-library:trash-books', ids),
  chooseConversionFile: () => ipcRenderer.invoke('desktop-library:choose-conversion-file'),
  chooseExportDirectory: () => ipcRenderer.invoke('desktop-library:choose-export-directory'),
  openExportDirectory: id => ipcRenderer.invoke('desktop-library:open-export-directory', id),
  onShowCompletion(callback) {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('desktop-library:show-completion', (_event, id) => callback(id));
  },
  openFloatReader: payload => ipcRenderer.invoke('desktop-library:open-float-reader', payload),
  closeFloatReader: () => ipcRenderer.invoke('desktop-library:close-float-reader'),
  setFloatReaderPinned: pinned => ipcRenderer.invoke('desktop-library:set-float-reader-pinned', pinned),
  setFloatReaderAppearance: prefs => ipcRenderer.invoke('desktop-library:set-float-reader-appearance', prefs),
  onFloatReaderClosed(callback) {
    if (typeof callback !== 'function') return;
    ipcRenderer.on('desktop-library:float-reader-closed', () => callback());
  },
});
