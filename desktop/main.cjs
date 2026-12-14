const { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session } = require('electron');
const path = require('node:path');
const { createVisionOcr } = require('./vision-ocr.cjs');
const { pathToFileURL } = require('node:url');

const scheme = 'leitorocr';
const origin = `${scheme}://app`;
const page = `${origin}/index.html`;
const assets = path.join(__dirname, '..', 'dist');

protocol.registerSchemesAsPrivileged([{
  scheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
}]);

async function serveAsset(request) {
  try {
    const url = new URL(request.url);
    if (url.host !== 'app' || !['GET', 'HEAD'].includes(request.method)) {
      return new Response(null, { status: 403 });
    }
    const pathname = decodeURIComponent(url.pathname);
    const filename = path.resolve(assets, `.${pathname === '/' ? '/index.html' : pathname}`);
    const relative = path.relative(assets, filename);
    if (!relative || relative.split(path.sep)[0] === '..' || path.isAbsolute(relative)) {
      return new Response(null, { status: 403 });
    }
    const response = await net.fetch(pathToFileURL(filename).href, { method: request.method });
    const headers = new Headers(response.headers);
    if (/\.m?js$/i.test(filename)) headers.set('Content-Type', 'text/javascript');
    headers.set('Content-Security-Policy', [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "font-src 'self' data:",
      "worker-src 'self' blob:",
      "connect-src 'self' blob: data:",
      "object-src 'none'",
      "base-uri 'none'",
    ].join('; '));
    return new Response(response.body, { status: response.status, headers });
  } catch {
    return new Response(null, { status: 404 });
  }
}

async function openWindow() {
  const window = new BrowserWindow({
    title: 'LeitorOCR',
    icon: path.join(assets, 'leitorocr-icon.png'),
    width: 1420,
    height: 920,
    minWidth: 760,
    minHeight: 560,
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());
  window.webContents.on('context-menu', (_event, { isEditable, editFlags }) => {
    if (!isEditable) return;
    Menu.buildFromTemplate([
      { role: 'undo', label: 'Desfazer', enabled: editFlags.canUndo },
      { role: 'redo', label: 'Refazer', enabled: editFlags.canRedo },
      { type: 'separator' },
      { role: 'cut', label: 'Recortar', enabled: editFlags.canCut },
      { role: 'copy', label: 'Copiar', enabled: editFlags.canCopy },
      { role: 'paste', label: 'Colar', enabled: editFlags.canPaste },
      { role: 'selectAll', label: 'Selecionar tudo', enabled: editFlags.canSelectAll },
    ]).popup({ window });
  });
  await window.loadURL(page);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  app.whenReady().then(async () => {
    const vision = createVisionOcr({
      executable: process.platform === 'win32'
        ? path.join(process.resourcesPath, 'vision-engine', 'llama-mtmd-cli.exe')
        : process.env.LEITOROCR_VISION_TEST_EXECUTABLE,
      settingsFile: path.join(app.getPath('userData'), 'visual-ocr.json'),
    });
    const trusted = (action) => (event, ...args) => {
      if (event.senderFrame?.url !== page || event.senderFrame !== event.sender.mainFrame) {
        throw new Error('Origem da operação inválida.');
      }
      return action(event, ...args);
    };
    ipcMain.handle('vision:settings', trusted(() => vision.settings()));
    ipcMain.handle('vision:choose-folder', trusted(async (event) => {
      const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { properties: ['openDirectory'] });
      return result.canceled ? vision.settings() : vision.configure({ folder: result.filePaths[0] });
    }));
    ipcMain.handle('vision:set-cpu', trusted((_event, cpu) => vision.configure({ cpu: cpu === true })));
    ipcMain.handle('vision:recognize', trusted((_event, image, segment, language, review, watermark) =>
      vision.recognize(image, segment === true, language, false, review === true, watermark === true)));
    ipcMain.handle('vision:verify-text', trusted((_event, image) => vision.recognize(image, false, 'auto', true)));
    ipcMain.handle('vision:analyze', trusted((_event, task, source, translation) => vision.analyze(task, source, translation)));
    ipcMain.handle('vision:stop', trusted(() => vision.stop()));
    app.on('before-quit', () => vision.stop());

    protocol.handle(scheme, serveAsset);
    const desktopSession = session.defaultSession;
    desktopSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    desktopSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
      (_request, callback) => callback({ cancel: true }));
    desktopSession.on('will-download', (event, item, contents) => {
      if (contents.getURL() !== page || !item.getURL().startsWith(`blob:${origin}/`)) {
        event.preventDefault();
        return;
      }
      const window = BrowserWindow.fromWebContents(contents);
      const options = {
        defaultPath: path.join(app.getPath('downloads'), path.basename(item.getFilename())),
      };
      const target = window ? dialog.showSaveDialogSync(window, options) : dialog.showSaveDialogSync(options);
      if (target) item.setSavePath(target);
      else event.preventDefault();
    });
    await openWindow();
  }).catch((error) => {
    dialog.showErrorBox('LeitorOCR', `Falha ao abrir o aplicativo: ${error.message}`);
    app.quit();
  });

  app.on('window-all-closed', () => app.quit());
}
