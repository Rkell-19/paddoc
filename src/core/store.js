'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const AdmZip = require('adm-zip');
const { readUtoc, readPak } = require('./containers');

const PACKAGE_EXT = ['.pak', '.utoc', '.ucas', '.sig'];
const KEEP_EXT = [...PACKAGE_EXT, '.sav'];
const ARCHIVE_EXT = ['.zip', '.rar', '.7z'];
const ext = f => path.extname(f).toLowerCase();
const stem = f => f.slice(0, f.length - path.extname(f).length);
const newId = () => crypto.randomBytes(6).toString('hex');

function writeJson(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file + '.tmp', JSON.stringify(data, null, 2));
  fs.renameSync(file + '.tmp', file);
}
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw new Error(`Could not read ${file}: ${e.message}`); }
}
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? walk(p) : e.isFile() ? [p] : [];
  });
}

// Archive entries are flattened to their base name, so a hostile path cannot escape `out`.
async function extract(archive, out) {
  const wanted = n => KEEP_EXT.includes(ext(n));
  const put = (name, data) => {
    const base = path.basename(name.replace(/\\/g, '/'));
    const dest = path.join(out, base);
    if (fs.existsSync(dest)) throw new Error(`The archive has two files called ${base}. It may hold several variants: extract it and add the one you want.`);
    fs.writeFileSync(dest, data);
  };
  if (ext(archive) === '.zip') {
    for (const e of new AdmZip(archive).getEntries()) if (!e.isDirectory && wanted(e.entryName)) put(e.entryName, e.getData());
  } else if (ext(archive) === '.rar') {
    const unrar = require('node-unrar-js');
    const ex = await unrar.createExtractorFromData({ data: Uint8Array.from(fs.readFileSync(archive)).buffer });
    for (const f of ex.extract({ files: h => !h.flags.directory && wanted(h.name) }).files) put(f.fileHeader.name, f.extraction);
  } else {
    const { execFileSync } = require('child_process');
    const bin = require('7zip-bin').path7za.replace('app.asar' + path.sep, 'app.asar.unpacked' + path.sep);
    const tmp = path.join(out, '.7z');
    // `e` ignores folder paths inside the archive.
    execFileSync(bin, ['e', '-y', '-aou', `-o${tmp}`, archive], { stdio: 'ignore' });
    for (const f of walk(tmp)) if (wanted(f)) put(f, fs.readFileSync(f));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const CATEGORIES = ['Seasons', 'Liveries', 'Teams', 'Drivers', 'Logos & Sponsors', 'UI', 'Tracks', 'Names & Text', 'Saves', 'Uncategorised'];
// First match wins, so the specific kinds come before the broad "Seasons".
const RULES = [
  ['UI', /\b(ui|hud|menu|font|icons?|interface)\b/],
  ['Logos & Sponsors', /(logo|sponsor|brand)/],
  ['Liveries', /(liver|paint|skin|helmet|suit|kit\b|overall)/],
  ['Drivers', /(driver|photo|portrait|face|hair|helmet|number)/],
  ['Teams', /(team|audi|cadillac|create a team|myteam|constructor)/],
  ['Tracks', /(track|circuit|\bgp\b|grand prix|\bmap\b)/],
  ['Names & Text', /(locres|locali[sz]ation|language|rename|names?\b|text)/],
  ['Seasons', /(season|world cup|\b(19[5-9]\d|20[0-4]\d)\b|update|overhaul|pack)/],
];
function guessCategory(name, kind) {
  if (kind === 'save') return 'Saves';
  const n = String(name).toLowerCase().replace(/[_\-.]+/g, ' ');
  for (const [cat, re] of RULES) if (re.test(n)) return cat;
  return 'Uncategorised';
}

class Store {
  constructor(root) {
    this.root = root;
    this.file = path.join(root, 'library.json');
    fs.mkdirSync(path.join(root, 'mods'), { recursive: true });
    this.data = readJson(this.file, null);
    if (!this.data) {
      const id = newId();
      this.data = { mods: {}, profiles: [{ id, name: 'Default', mods: [], separateSaves: false }], activeProfile: id, settings: {} };
      this.save();
    }
  }
  save() { writeJson(this.file, this.data); }
  modDir(id) { return path.join(this.root, 'mods', id); }
  profile(id = this.data.activeProfile) {
    const p = this.data.profiles.find(p => p.id === id);
    if (!p) throw new Error('Profile not found');
    return p;
  }

  /** Add an archive, folder or loose mod file(s). Loose files sharing a name become one mod. */
  async importMods(inputs) {
    const groups = new Map();
    for (const input of inputs) {
      if (fs.statSync(input).isDirectory() || ARCHIVE_EXT.includes(ext(input))) groups.set(input, { name: stem(path.basename(input)), source: input });
      else if (KEEP_EXT.includes(ext(input))) {
        // Picking one .pak brings its .utoc/.ucas/.sig siblings with it.
        const key = stem(input).toLowerCase() + (ext(input) === '.sav' ? '.sav' : '');
        const sibs = ext(input) === '.sav' ? [input] : PACKAGE_EXT.map(x => stem(input) + x).filter(f => fs.existsSync(f));
        groups.set(key, { name: stem(path.basename(input)), files: sibs });
      } else throw new Error(`${path.basename(input)} is not a mod file. Use .zip, .rar, .7z, .pak or .sav.`);
    }
    const added = [];
    for (const g of groups.values()) added.push(await this.importOne(g));
    return added;
  }

  async importOne({ name, source, files }) {
    const id = newId(), dir = this.modDir(id);
    fs.mkdirSync(dir, { recursive: true });
    try {
      if (source && !fs.statSync(source).isDirectory()) await extract(source, dir);
      else for (const f of files || walk(source).filter(f => KEEP_EXT.includes(ext(f)))) {
        const dest = path.join(dir, path.basename(f));
        if (fs.existsSync(dest)) throw new Error(`The folder has two files called ${path.basename(f)}. Add the variant you want on its own.`);
        fs.copyFileSync(f, dest);
      }
      const got = fs.readdirSync(dir).filter(f => KEEP_EXT.includes(ext(f)));
      const paks = got.filter(f => ext(f) === '.pak');
      const saves = got.filter(f => ext(f) === '.sav');
      if (!paks.length && !saves.length) throw new Error(`${name} has no .pak or .sav files in it.`);
      for (const f of got.filter(f => ['.utoc', '.ucas'].includes(ext(f)))) {
        for (const x of ['.pak', '.utoc', '.ucas']) if (!got.some(g => g.toLowerCase() === (stem(f) + x).toLowerCase()))
          throw new Error(`${name} is incomplete: ${stem(f)}${x} is missing.`);
      }
      const mod = { id, name, added: new Date().toISOString(), files: got, kind: paks.length ? 'pak' : 'save',
        category: guessCategory(name, paks.length ? 'pak' : 'save'), size: got.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0), ...this.scan(dir, got) };
      this.data.mods[id] = mod;
      const p = this.profile();
      p.mods.push({ id, enabled: true });
      this.save();
      return mod;
    } catch (e) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw e;
    }
  }

  scan(dir, files) {
    const assets = [];
    let unreadable = false;
    for (const pak of files.filter(f => ext(f) === '.pak')) {
      const utoc = files.find(f => f.toLowerCase() === (stem(pak) + '.utoc').toLowerCase());
      try { assets.push(...(utoc ? readUtoc(path.join(dir, utoc)) : readPak(path.join(dir, pak)))); }
      catch { unreadable = true; }
    }
    return { assets, unreadable };
  }

  removeMod(id) {
    if (!this.data.mods[id]) return;
    delete this.data.mods[id];
    for (const p of this.data.profiles) p.mods = p.mods.filter(m => m.id !== id);
    this.save();
    fs.rmSync(this.modDir(id), { recursive: true, force: true });
  }

  setEnabled(id, enabled) {
    const p = this.profile();
    const entry = p.mods.find(m => m.id === id);
    if (entry) entry.enabled = enabled; else p.mods.push({ id, enabled });
    this.save();
  }

  /** The active profile's view: its ordered mods, then library mods it has not used yet (off). */
  list() {
    const p = this.profile();
    const listed = new Set(p.mods.map(m => m.id));
    const rest = Object.keys(this.data.mods).filter(id => !listed.has(id));
    if (rest.length) { p.mods.push(...rest.map(id => ({ id, enabled: false }))); this.save(); }
    return p.mods.filter(m => this.data.mods[m.id]).map(m => {
      const mod = this.data.mods[m.id];
      return { ...mod, category: mod.category || guessCategory(mod.name, mod.kind), enabled: m.enabled };
    });
  }

  setCategory(id, category) {
    if (!this.data.mods[id]) throw new Error('Mod not found');
    if (!CATEGORIES.includes(category)) throw new Error('Unknown category');
    this.data.mods[id].category = category;
    this.save();
  }

  move(id, toIndex) {
    const mods = this.profile().mods;
    const from = mods.findIndex(m => m.id === id);
    if (from < 0) return;
    const [m] = mods.splice(from, 1);
    mods.splice(Math.max(0, Math.min(toIndex, mods.length)), 0, m);
    this.save();
  }

  /** Pairs of enabled mods replacing the same asset. The one lower in the list wins. */
  conflicts() {
    const enabled = this.list().filter(m => m.enabled);
    const out = [];
    for (let i = 0; i < enabled.length; i++) {
      const mine = new Map(enabled[i].assets.map(a => [a.key, a.name]));
      for (let j = i + 1; j < enabled.length; j++) {
        const shared = enabled[j].assets.filter(a => mine.has(a.key));
        if (shared.length) out.push({ loser: enabled[i].id, winner: enabled[j].id, count: shared.length,
          examples: shared.map(a => a.name || mine.get(a.key)).filter(Boolean).slice(0, 8) });
      }
    }
    return out;
  }

  addProfile(name, copyFrom) {
    const p = { id: newId(), name: this.cleanName(name), separateSaves: false,
      mods: copyFrom ? structuredClone(this.profile(copyFrom).mods) : [] };
    this.data.profiles.push(p);
    this.data.activeProfile = p.id;
    this.save();
    return p;
  }
  cleanName(name) {
    const n = String(name || '').trim().slice(0, 40);
    if (!n) throw new Error('Give the profile a name.');
    return n;
  }
  updateProfile(id, patch) {
    const p = this.profile(id);
    if ('name' in patch) p.name = this.cleanName(patch.name);
    if ('separateSaves' in patch) p.separateSaves = !!patch.separateSaves;
    this.save();
  }
  selectProfile(id) { this.profile(id); this.data.activeProfile = id; this.save(); }
  removeProfile(id) {
    if (this.data.profiles.length < 2) throw new Error('You need at least one profile.');
    this.profile(id);
    this.data.profiles = this.data.profiles.filter(p => p.id !== id);
    if (this.data.activeProfile === id) this.data.activeProfile = this.data.profiles[0].id;
    this.save(); // its saves folder stays on disk
  }
}

module.exports = { CATEGORIES, guessCategory, Store, writeJson, readJson, walk, ext, stem, PACKAGE_EXT };
