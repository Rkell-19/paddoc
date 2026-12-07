'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), os = require('os');
const AdmZip = require('adm-zip');
const { Store } = require('../src/core/store');
const { Session, findGame, paksDir, orderedStem } = require('../src/core/game');
const { readUtoc, readPak } = require('../src/core/containers');
const fx = require('./fixtures');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pd-'));
function setup() {
  const root = tmp(), gameDir = path.join(root, 'game'), saves = path.join(root, 'SaveGames');
  fs.mkdirSync(paksDir(gameDir), { recursive: true });
  fs.writeFileSync(path.join(paksDir(gameDir), 'pakchunk0-Windows.pak'), 'ORIGINAL');
  fs.mkdirSync(saves);
  fs.writeFileSync(path.join(saves, 'career.sav'), 'real');
  const store = new Store(path.join(root, 'lib'));
  return { root, gameDir, saves, store, session: new Session(store, saves) };
}
const zip = (root, name, entries) => {
  const z = new AdmZip();
  for (const [n, d] of Object.entries(entries)) z.addFile(n, d);
  const p = path.join(root, name);
  z.writeZip(p);
  return p;
};
const modZip = (root, name, assets, id) => zip(root, name + '.zip', {
  [`sub/${name}_P.pak`]: Buffer.from('stub'), [`sub/${name}_P.utoc`]: fx.utoc(assets, id), [`sub/${name}_P.ucas`]: Buffer.from('data'),
  'readme.txt': Buffer.from('hi'),
});

test('reads utoc and pak indexes', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'a.utoc'), fx.utoc(['Car.uasset', 'Logo.uasset'], 1));
  assert.deepStrictEqual(readUtoc(path.join(d, 'a.utoc')).map(a => a.name), ['../../../Game/Car.uasset', '../../../Game/Logo.uasset']);
  fs.writeFileSync(path.join(d, 'a.pak'), fx.pak(['Car.uasset']));
  assert.deepStrictEqual(readPak(path.join(d, 'a.pak')).map(a => a.name), ['Game/Car.uasset']);
});

test('import, overlap, order, deploy and restore', async () => {
  const { root, gameDir, store, session } = setup();
  const [a] = await store.importMods([modZip(root, 'Alpha', ['Car.uasset', 'A.uasset'], 1)]);
  const [b] = await store.importMods([modZip(root, 'Beta', ['Car.uasset'], 2)]);
  assert.deepStrictEqual(a.files.sort(), ['Alpha_P.pak', 'Alpha_P.ucas', 'Alpha_P.utoc']);
  assert.deepStrictEqual(store.conflicts().map(c => [c.loser, c.winner, c.count]), [[a.id, b.id, 1]]);
  store.move(b.id, 0);
  assert.strictEqual(store.conflicts()[0].winner, a.id);
  assert.strictEqual(session.deploy(gameDir), 6);
  assert.ok(fs.existsSync(path.join(paksDir(gameDir), 'Beta_100_P.utoc')));
  assert.ok(fs.existsSync(path.join(paksDir(gameDir), 'Alpha_101_P.ucas')));
  session.restore();
  assert.deepStrictEqual(fs.readdirSync(paksDir(gameDir)), ['pakchunk0-Windows.pak']);
});

test('never overwrites a file already in the game', async () => {
  const { root, gameDir, store, session } = setup();
  await store.importMods([modZip(root, 'Alpha', ['x'], 1)]);
  const mine = path.join(paksDir(gameDir), 'Alpha_100_P.pak');
  fs.writeFileSync(mine, 'hand installed');
  assert.throws(() => session.deploy(gameDir), /already in the game folder/);
  assert.strictEqual(fs.readFileSync(mine, 'utf8'), 'hand installed');
  assert.strictEqual(session.active, false);
});

test('rejects incomplete and empty mods, and ignores archive paths', async () => {
  const { root, store } = setup();
  await assert.rejects(store.importMods([zip(root, 'bad.zip', { 'm.pak': Buffer.from('x'), 'm.utoc': Buffer.from('x') })]), /incomplete/);
  await assert.rejects(store.importMods([zip(root, 'none.zip', { 'a.txt': Buffer.from('x') })]), /no .pak/);
  const z = new AdmZip();
  z.addFile('p.pak', Buffer.from('x'));
  z.getEntries()[0].entryName = '../../escape.pak';
  z.writeZip(path.join(root, 'slip.zip'));
  const [m] = await store.importMods([path.join(root, 'slip.zip')]);
  assert.deepStrictEqual(m.files, ['escape.pak']);
  assert.ok(!fs.existsSync(path.join(root, 'escape.pak')));
  assert.strictEqual(m.unreadable, true);
});

test('separate saves swap in and out, including after an interrupted swap', () => {
  const { gameDir, saves, store, session } = setup();
  store.updateProfile(store.data.activeProfile, { separateSaves: true });
  session.deploy(gameDir);
  assert.ok(!fs.existsSync(path.join(saves, 'career.sav')));
  fs.writeFileSync(path.join(saves, 'modded.sav'), 'm');
  session.restore();
  assert.deepStrictEqual(fs.readdirSync(saves), ['career.sav']);
  session.deploy(gameDir);
  assert.deepStrictEqual(fs.readdirSync(saves), ['modded.sav']);
  const state = JSON.parse(fs.readFileSync(session.manifest));
  state.saves.ready = false;
  fs.writeFileSync(session.manifest, JSON.stringify(state));
  fs.rmSync(path.join(saves, 'modded.sav'));
  session.restore();
  assert.deepStrictEqual(fs.readdirSync(saves), ['career.sav']);
  assert.ok(fs.existsSync(path.join(session.profileSaves(store.data.activeProfile), 'modded.sav')));
});

test('save mods are never overwritten; game is found through Steam libraries', async () => {
  const { root, gameDir, saves, store, session } = setup();
  fs.writeFileSync(path.join(root, 'career.sav'), 'from mod');
  await store.importMods([path.join(root, 'career.sav')]);
  session.deploy(gameDir);
  session.restore();
  assert.strictEqual(fs.readFileSync(path.join(saves, 'career.sav'), 'utf8'), 'real');
  const steam = path.join(root, 'Steam'), lib = path.join(root, 'Lib');
  fs.mkdirSync(path.join(steam, 'steamapps'), { recursive: true });
  fs.writeFileSync(path.join(steam, 'steamapps', 'libraryfolders.vdf'), `"path"\t\t"${lib}"`);
  const g = path.join(lib, 'steamapps', 'common', 'F1 Manager 2024');
  fs.mkdirSync(paksDir(g), { recursive: true });
  assert.strictEqual(findGame([steam]), g);
  assert.strictEqual(orderedStem('x_7_P', 2), 'x_102_P');
});

test('guesses categories from the name', () => {
  const { guessCategory: g } = require('../src/core/store');
  assert.strictEqual(g('2026 Liveries Pack', 'pak'), 'Liveries');
  assert.strictEqual(g('Real Sponsor Logos', 'pak'), 'Logos & Sponsors');
  assert.strictEqual(g('F1 Manager 2020 Season', 'pak'), 'Seasons');
  assert.strictEqual(g('Audi Sport F1 Team', 'pak'), 'Teams');
  assert.strictEqual(g('Zzz Thing', 'pak'), 'Uncategorised');
  assert.strictEqual(g('career', 'save'), 'Saves');
});
test('category can be changed by hand', async () => {
  const { root, store } = setup();
  const [m] = await store.importMods([modZip(root, 'Zzz', ['a'], 1)]);
  assert.strictEqual(m.category, 'Uncategorised');
  store.setCategory(m.id, 'Tracks');
  assert.strictEqual(store.list()[0].category, 'Tracks');
  assert.throws(() => store.setCategory(m.id, 'Nope'));
});
