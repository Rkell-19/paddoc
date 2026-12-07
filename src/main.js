'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');
const { Store, CATEGORIES } = require('./core/store');
const game = require('./core/game');

let win, store, session, browseWin;
let update = { state: 'none', version: null };
let status = 'idle'; // idle | launching | running
const log = [];
const send = (channel, data) => win && !win.isDestroyed() && win.webContents.send(channel, data);
function note(text) {
  const line = `${new Date().toLocaleTimeString()}  ${text}`;
  log.push(line);
  if (log.length > 500) log.shift();
  try { fs.appendFileSync(path.join(store.root, 'launcher.log'), line + '\n'); } catch { /* logging only */ }
  send('changed');
}

// null means we could not tell. Mods must not be removed on a guess.
const gameRunning = () => new Promise(resolve => {
  if (process.platform !== 'win32') return resolve(false);
  execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, maxBuffer: 8e6 },
    (err, out) => resolve(err ? null : /^"F1Manager(24)?(-Win64-Shipping)?\.exe"/im.test(out)));
});

async function restore(reason) {
  if ((await gameRunning()) !== false) throw new Error('Close F1 Manager 24 first.');
  if (session.restore()) note(`${reason}: game restored to vanilla.`);
  status = 'idle';
  send('changed');
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function watch() {
  const deadline = Date.now() + 5 * 60 * 1000;
  while (status === 'launching' && Date.now() < deadline) {
    await sleep(3000);
    if ((await gameRunning()) === true) { status = 'running'; note('Game is running.'); }
  }
  if (status === 'launching') { note('The game did not appear. Mods are still installed; press Restore vanilla when ready.'); status = 'idle'; return send('changed'); }
  let gone = 0;
  while (status === 'running') {
    await sleep(3000);
    // Require several misses in a row, so a launcher-to-game handover is not read as quitting.
    gone = (await gameRunning()) === false ? gone + 1 : 0;
    if (gone >= 4) {
      try { await restore('Game closed'); } catch (e) { note(e.message); }
    }
  }
}

async function play(modded) {
  if (status !== 'idle') throw new Error('The game is already starting or running.');
  if ((await gameRunning()) === true) throw new Error('F1 Manager 24 is already running.');
  status = 'launching';
  try {
    if (modded) note(`Installed ${session.deploy(store.data.settings.gameDir)} mod files for "${store.profile().name}".`);
    else if (session.restore()) note('Removed mods before vanilla launch.');
    await shell.openExternal(`steam://rungameid/${game.APP_ID}`);
    note('Asked Steam to start the game.');
  } catch (e) {
    status = 'idle';
    session.restore();
    throw e;
  }
  if (modded) watch(); else status = 'idle';
}


// ---- Overtake browser -------------------------------------------------------
// A plain browser window: the person logs in and clicks Download themselves.
// Paddock only picks up the file the browser saves. It never crawls or requests pages on its own.
const BROWSE_URL = process.env.PADDOCK_BROWSE_URL || 'https://overtake.gg/';
const allowedHosts = () => new Set(['overtake.gg', 'www.overtake.gg', new URL(BROWSE_URL).hostname]);
const BROWSE_EXT = ['.zip', '.rar', '.7z', '.pak', '.sav'];
const isAllowed = url => { try { const u = new URL(url); return /^https?:$/.test(u.protocol) && allowedHosts().has(u.hostname); } catch { return false; } };
const openOutside = url => { try { const u = new URL(url); if (u.protocol === 'https:') shell.openExternal(u.href); } catch { /* ignore */ } };

function openBrowser() {
  if (browseWin && !browseWin.isDestroyed()) { browseWin.focus(); return; }
  const partition = 'persist:overtake';
  browseWin = new BrowserWindow({ width: 1200, height: 800, title: 'Overtake: Paddock', autoHideMenuBar: true,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { partition, sandbox: true, contextIsolation: true, nodeIntegration: false } });
  browseWin.removeMenu();
  const ses = browseWin.webContents.session;
  ses.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  browseWin.webContents.on('will-navigate', (e, url) => { if (!isAllowed(url)) { e.preventDefault(); openOutside(url); } });
  browseWin.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowed(url)) browseWin.loadURL(url); else openOutside(url);
    return { action: 'deny' };
  });
  if (!ses.__paddockHooked) {
    ses.__paddockHooked = true;
    ses.on('will-download', (_e, item) => onDownload(item));
  }
  browseWin.loadURL(BROWSE_URL);
}

function onDownload(item) {
  const name = path.basename(item.getFilename().replace(/\\/g, '/'));
  if (!BROWSE_EXT.includes(path.extname(name).toLowerCase())) { item.cancel(); return note(`Skipped download "${name}": only .zip, .rar, .7z, .pak and .sav are mod files.`); }
  if (status !== 'idle' || session.active) { item.cancel(); return note('Download cancelled: close the game and restore vanilla before adding mods.'); }
  const dir = fs.mkdtempSync(path.join(store.root, 'incoming-'));
  const file = path.join(dir, name);
  item.setSavePath(file);
  note(`Downloading ${name}…`);
  item.once('done', async (_e, state) => {
    try {
      if (state !== 'completed') return note(`Download of ${name} did not finish (${state}).`);
      for (const m of await store.importMods([file])) note(`Added ${m.name} from Overtake.`);
    } catch (e) { note(`Could not add ${name}: ${e.message}`); }
    finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}

// ---- Updates ---------------------------------------------------------------
function setupUpdates() {
  // Only an installed build with publish info can update; dev runs and the portable exe skip this.
  if (!app.isPackaged || !fs.existsSync(path.join(process.resourcesPath, 'app-update.yml'))) return;
  const { autoUpdater } = require('electron-updater');
  autoUpdater.autoInstallOnAppQuit = false; // never swap files while mods are installed in the game
  autoUpdater.on('update-available', i => { update = { state: 'downloading', version: i.version }; send('changed'); });
  autoUpdater.on('update-downloaded', i => { update = { state: 'ready', version: i.version }; note(`Update ${i.version} is ready.`); });
  autoUpdater.on('error', e => note(`Update check failed: ${e.message}`));
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  check();
  setInterval(check, 6 * 60 * 60 * 1000);
  actions.installUpdate = () => {
    if (status !== 'idle' || session.active) throw new Error('Close the game and restore vanilla before updating.');
    autoUpdater.quitAndInstall();
  };
}

const snapshot = () => ({
  status, log, deployed: session.active, update,
  gameDir: store.data.settings.gameDir || null,
  gameOk: game.isGameDir(store.data.settings.gameDir),
  settings: store.data.settings, categories: CATEGORIES,
  mods: store.list().map(({ assets, ...m }) => ({ ...m, assetCount: assets.length })),
  conflicts: store.conflicts(),
  profiles: store.data.profiles.map(p => ({ id: p.id, name: p.name, separateSaves: p.separateSaves, enabled: p.mods.filter(m => m.enabled).length })),
  activeProfile: store.data.activeProfile,
});

// Changing mods or profiles mid-session would desync what is installed from what is shown.
const locked = () => { if (status !== 'idle' || session.active) throw new Error('Mods are installed in the game. Close it and restore vanilla first.'); };

const actions = {
  state: () => {},
  openBrowser: () => openBrowser(),
  play: modded => play(modded),
  restore: () => restore('Restore'),
  import: async files => { locked(); for (const m of await store.importMods(files)) note(`Added ${m.name}.`); },
  pick: async folder => {
    const r = await dialog.showOpenDialog(win, folder ? { properties: ['openDirectory'] }
      : { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Mods', extensions: ['zip', 'rar', '7z', 'pak', 'sav'] }] });
    if (!r.canceled) await actions.import(r.filePaths);
  },
  remove: async id => {
    locked();
    const { response } = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Cancel', 'Remove'], defaultId: 0, cancelId: 0,
      message: `Remove ${store.data.mods[id]?.name}?`, detail: 'It is removed from every profile.' });
    if (response === 1) store.removeMod(id);
  },
  setCategory: (id, cat) => store.setCategory(id, cat),
  enable: (id, on) => { locked(); store.setEnabled(id, on); },
  move: (id, to) => { locked(); store.move(id, to); },
  addProfile: (name, copy) => { locked(); store.addProfile(name, copy); },
  selectProfile: id => { locked(); store.selectProfile(id); },
  updateProfile: (id, patch) => { locked(); store.updateProfile(id, patch); },
  removeProfile: async id => {
    locked();
    const { response } = await dialog.showMessageBox(win, { type: 'warning', buttons: ['Cancel', 'Delete'], defaultId: 0, cancelId: 0, message: `Delete profile "${store.profile(id).name}"?` });
    if (response === 1) store.removeProfile(id);
  },
  chooseGame: async () => {
    locked();
    const r = await dialog.showOpenDialog(win, { title: 'Choose the F1 Manager 2024 folder', properties: ['openDirectory'] });
    if (r.canceled) return;
    if (!game.isGameDir(r.filePaths[0])) throw new Error('That folder has no F1Manager24\\Content\\Paks inside it.');
    store.data.settings.gameDir = r.filePaths[0];
    store.save();
  },
  setting: (key, value) => {
    locked();
    if (!['useModsSubfolder', 'keepNames'].includes(key)) throw new Error('Unknown setting');
    store.data.settings[key] = !!value;
    store.save();
  },
  open: which => {
    const dirs = { game: store.data.settings.gameDir, saves: session.saveDir, data: store.root };
    if (dirs[which]) return shell.openPath(dirs[which]);
  },
};

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { win.restore(); win.focus(); } });
  app.whenReady().then(async () => {
    try {
      store = new Store(app.getPath('userData') + path.sep + 'library');
    } catch (e) {
      dialog.showErrorBox('Paddock could not start', e.message);
      return app.quit();
    }
    session = new game.Session(store, process.env.PADDOCK_SAVE_DIR);
    if (!game.isGameDir(store.data.settings.gameDir)) {
      const found = game.findGame();
      if (found) { store.data.settings.gameDir = found; store.save(); }
    }
    // Clean up after a crash or power cut.
    if (session.active) {
      if ((await gameRunning()) === false) { try { await restore('Left over from last time'); } catch (e) { note(e.message); } }
      else { status = 'running'; watch(); }
    }

    ipcMain.handle('do', async (_e, name, args) => {
      let error = null;
      try {
        if (!Object.hasOwn(actions, name)) throw new Error('Unknown action');
        await actions[name](...args);
      } catch (e) {
        error = e.message;
        note(error);
      }
      return { error, state: snapshot() };
    });

    win = new BrowserWindow({ width: 1100, height: 720, minWidth: 860, minHeight: 560, backgroundColor: '#101216',
      title: 'Paddock', autoHideMenuBar: true, icon: path.join(__dirname, '..', 'build', 'icon.png'),
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true } });
    win.removeMenu();
    win.webContents.on('will-navigate', e => e.preventDefault());
    win.on('close', e => {
      if (status === 'idle') return;
      const quit = dialog.showMessageBoxSync(win, { type: 'warning', buttons: ['Keep open', 'Close anyway'], cancelId: 0,
        message: 'The game is still running.', detail: 'If you close Paddock now, mods stay installed until you next open it.' });
      if (quit === 0) e.preventDefault();
    });
    win.loadFile(path.join(__dirname, 'ui', 'index.html'));
    setupUpdates();
  });
  app.on('window-all-closed', () => app.quit());
}
