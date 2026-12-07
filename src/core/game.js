'use strict';
// Finding the game, putting mods in, and taking them out again.
const fs = require('fs');
const path = require('path');
const { writeJson, readJson, ext, stem, PACKAGE_EXT } = require('./store');

const APP_ID = '2591280';
const paksDir = game => path.join(game, 'F1Manager24', 'Content', 'Paks');
const isGameDir = dir => !!dir && fs.existsSync(paksDir(dir));
const defaultSaveDir = () => path.join(process.env.LOCALAPPDATA || path.join(require('os').homedir(), 'AppData', 'Local'), 'F1Manager24', 'Saved', 'SaveGames');

function findGame(steamRoots) {
  const roots = steamRoots || ['C:\\Program Files (x86)\\Steam', 'C:\\Program Files\\Steam', ...'CDEFGH'.split('').flatMap(d => [`${d}:\\Steam`, `${d}:\\SteamLibrary`])];
  const libs = new Set(roots);
  for (const root of roots) {
    try {
      const vdf = fs.readFileSync(path.join(root, 'steamapps', 'libraryfolders.vdf'), 'utf8');
      for (const m of vdf.matchAll(/"path"\s+"([^"]+)"/g)) libs.add(m[1].replace(/\\\\/g, '\\'));
    } catch { /* not a Steam root */ }
  }
  for (const lib of libs) {
    const apps = path.join(lib, 'steamapps');
    const names = ['F1 Manager 2024', 'F1Manager2024'];
    try {
      const acf = fs.readFileSync(path.join(apps, `appmanifest_${APP_ID}.acf`), 'utf8');
      const m = acf.match(/"installdir"\s+"([^"]+)"/);
      if (m) names.unshift(m[1]);
    } catch { /* not installed in this library */ }
    for (const n of names) if (isGameDir(path.join(apps, 'common', n))) return path.join(apps, 'common', n);
  }
  return null;
}

/** Name that makes Unreal mount patch paks in list order: a higher _N_P number wins. */
const orderedStem = (name, i) => `${name.replace(/(_\d+)?_P$/i, '')}_${100 + i}_P`;

class Session {
  constructor(store, saveDir) {
    this.store = store;
    this.saveDir = saveDir || defaultSaveDir();
    this.manifest = path.join(store.root, 'deployed.json');
  }
  get active() { return fs.existsSync(this.manifest); }
  profileSaves(id) { return path.join(this.store.root, 'profile-saves', id); }

  deploy(game) {
    if (!isGameDir(game)) throw new Error('Set the game folder in Settings first.');
    if (this.active) this.restore();
    const profile = this.store.profile();
    const enabled = this.store.list().filter(m => m.enabled);
    const target = this.store.data.settings.useModsSubfolder ? path.join(paksDir(game), '~mods') : paksDir(game);
    fs.mkdirSync(target, { recursive: true });

    const plan = [];
    let order = 0;
    for (const mod of enabled.filter(m => m.kind === 'pak')) {
      for (const pak of mod.files.filter(f => ext(f) === '.pak')) {
        const base = this.store.data.settings.keepNames ? stem(pak) : orderedStem(stem(pak), order++);
        for (const f of mod.files.filter(f => PACKAGE_EXT.includes(ext(f)) && stem(f).toLowerCase() === stem(pak).toLowerCase()))
          plan.push({ from: path.join(this.store.modDir(mod.id), f), to: path.join(target, base + ext(f)) });
      }
    }
    // Check everything before touching anything.
    const seen = new Set();
    for (const { to } of plan) {
      if (fs.existsSync(to)) throw new Error(`${path.basename(to)} is already in the game folder. Remove that hand-installed copy, then try again.`);
      if (seen.has(to.toLowerCase())) throw new Error(`Two enabled mods both install ${path.basename(to)}. Turn one off.`);
      seen.add(to.toLowerCase());
    }

    const state = { game, files: [], saves: null, addedSaves: [] };
    const record = () => writeJson(this.manifest, state);
    record();
    try {
      if (profile.separateSaves) this.swapSavesIn(profile, state, record);
      for (const { from, to } of plan) {
        state.files.push(to);
        record(); // recorded first, so a crash mid-copy is still cleaned up
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      }
      // Save-file mods are copied in once and then belong to the player: never overwritten or removed.
      for (const mod of enabled.filter(m => m.kind === 'save')) {
        fs.mkdirSync(this.saveDir, { recursive: true });
        for (const f of mod.files) {
          const to = path.join(this.saveDir, f);
          if (!fs.existsSync(to)) fs.copyFileSync(path.join(this.store.modDir(mod.id), f), to);
        }
      }
    } catch (e) {
      this.restore();
      throw e;
    }
    return plan.length;
  }

  swapSavesIn(profile, state, record) {
    const held = this.saveDir + '.paddock-original';
    if (fs.existsSync(held)) throw new Error(`${held} already exists. Check it for your saves and move it away before launching.`);
    fs.mkdirSync(this.saveDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    fs.cpSync(this.saveDir, path.join(this.store.root, 'save-backups', stamp), { recursive: true });
    state.saves = { profile: profile.id, held, ready: false };
    record(); // before the rename, so a crash here can still be undone
    fs.renameSync(this.saveDir, held);
    fs.mkdirSync(this.saveDir, { recursive: true });
    const mine = this.profileSaves(profile.id);
    if (fs.existsSync(mine)) fs.cpSync(mine, this.saveDir, { recursive: true });
    state.saves.ready = true;
    record();
  }

  /** Remove everything we added. Safe to call repeatedly, including after a crash. */
  restore() {
    const state = readJson(this.manifest, null);
    if (!state) return false;
    for (const f of state.files) fs.rmSync(f, { force: true });
    if (state.saves) {
      const { profile, held, ready } = state.saves;
      if (fs.existsSync(held)) {
        // A half-copied profile must not overwrite the stored one.
        if (!ready) fs.rmSync(this.saveDir, { recursive: true, force: true });
        if (fs.existsSync(this.saveDir)) {
          const mine = this.profileSaves(profile), next = mine + '.new';
          fs.rmSync(next, { recursive: true, force: true });
          fs.cpSync(this.saveDir, next, { recursive: true });
          fs.rmSync(mine, { recursive: true, force: true });
          fs.renameSync(next, mine);
          fs.rmSync(this.saveDir, { recursive: true, force: true });
        }
        fs.renameSync(held, this.saveDir);
      }
    }
    fs.rmSync(this.manifest);
    return true;
  }
}

module.exports = { APP_ID, Session, findGame, isGameDir, paksDir, defaultSaveDir, orderedStem };
