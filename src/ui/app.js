'use strict';
let state, page = 'home';
const $ = s => document.querySelector(s);

// Mod names come from downloaded files, so they only ever go in as text.
function h(tag, props = {}, ...kids) {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...kids.flat().filter(k => k !== null && k !== false && k !== undefined));
  return el;
}
const button = (label, onclick, className = '', disabled = false) => h('button', { onclick, className, disabled }, label);
const size = n => n > 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n > 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.ceil(n / 1e3) + ' KB';
const busy = () => state.status !== 'idle' || state.deployed;
const modName = id => state.mods.find(m => m.id === id)?.name;

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 7000);
}
async function act(name, ...args) {
  const r = await window.paddock.do(name, ...args);
  state = r.state;
  if (r.error) toast(r.error);
  render();
  return !r.error;
}

const pages = {
  home() {
    const upd = state.update.state === 'ready' ? h('div', { className: 'card good' }, `Update ${state.update.version} is ready. `, button('Restart to update', () => act('installUpdate'), 'primary'))
      : state.update.state === 'downloading' ? h('div', { className: 'card' }, `Downloading update ${state.update.version}…`) : null;
    const on = state.mods.filter(m => m.enabled).length;
    const label = { idle: 'Play modded', launching: 'Starting…', running: 'Game running' }[state.status];
    const profile = state.profiles.find(p => p.id === state.activeProfile);
    return [
      upd,
      h('section', { className: 'hero' },
        h('h1', {}, profile.name),
        h('p', {}, `${on} mod${on === 1 ? '' : 's'} enabled` + (profile.separateSaves ? ' · separate saves' : '')),
        h('div', { className: 'row' },
          button(label, () => act('play', true), 'play', state.status !== 'idle' || !state.gameOk),
          button('Play vanilla', () => act('play', false), '', busy() || !state.gameOk),
          state.deployed && button('Restore vanilla', () => act('restore'))),
        h('p', { className: 'muted' }, 'Keep Paddock open while you play. It removes your mods when the game closes.')),
      !state.gameOk && h('div', { className: 'card warn' }, 'F1 Manager 2024 was not found. ', button('Choose game folder', () => act('chooseGame'))),
      state.conflicts.length > 0 && h('div', { className: 'card warn' }, `${state.conflicts.length} overlap${state.conflicts.length === 1 ? '' : 's'} between enabled mods. See the Mods page.`),
      h('h2', {}, 'Recent activity'),
      h('pre', {}, state.log.slice(-6).join('\n') || 'Nothing yet.'),
    ];
  },

  mods() {
    const all = state.mods;
    const row = m => {
      const i = all.indexOf(m);
      const group = all.filter(x => x.category === m.category);
      const gi = group.indexOf(m);
      const lost = state.conflicts.filter(c => c.loser === m.id);
      const el = h('li', { className: 'mod' + (m.enabled ? '' : ' off'), draggable: !busy() },
        h('span', { className: 'grip' }, String(i + 1)),
        h('input', { type: 'checkbox', checked: m.enabled, disabled: busy(), onchange: e => act('enable', m.id, e.target.checked), ariaLabel: 'Enable ' + m.name }),
        h('div', { className: 'info' },
          h('strong', {}, m.name),
          h('span', { className: 'muted' }, `${m.kind === 'save' ? 'Save file' : 'Pak mod'} · ${size(m.size)}` +
            (m.kind === 'pak' ? (m.unreadable ? ' · contents unreadable, overlaps not checked' : ` · ${m.assetCount} asset${m.assetCount === 1 ? '' : 's'}`) : '')),
          lost.map(c => h('details', {},
            h('summary', {}, `${c.count} asset${c.count === 1 ? '' : 's'} overridden by ${modName(c.winner)}`),
            h('pre', {}, c.examples.join('\n') || 'Asset names not available.')))),
        h('select', { ariaLabel: 'Category', onchange: e => act('setCategory', m.id, e.target.value) },
          state.categories.map(c => h('option', { value: c, selected: c === m.category }, c))),
        button('↑', () => act('move', m.id, all.indexOf(group[gi - 1])), 'small', busy() || gi === 0),
        button('↓', () => act('move', m.id, all.indexOf(group[gi + 1])), 'small', busy() || gi === group.length - 1),
        button('Remove', () => act('remove', m.id), 'small', busy()));
      el.ondragstart = e => e.dataTransfer.setData('text/mod', m.id);
      el.ondragover = e => { if (e.dataTransfer.types.includes('text/mod')) e.preventDefault(); };
      el.ondrop = e => {
        const id = e.dataTransfer.getData('text/mod');
        if (id) { e.preventDefault(); e.stopPropagation(); act('move', id, i); }
      };
      return el;
    };
    const sections = state.categories.map(cat => {
      const mods = all.filter(m => m.category === cat);
      if (!mods.length) return null;
      const on = mods.filter(m => m.enabled).length;
      return h('section', { className: 'cat' }, h('h2', {}, `${cat} `, h('span', { className: 'muted' }, `${on}/${mods.length} on`)), h('ol', {}, mods.map(row)));
    });
    return [
      h('header', {}, h('h1', {}, 'Mods'),
        h('div', { className: 'row' }, button('Add files', () => act('pick', false), 'primary', busy()), button('Add folder', () => act('pick', true), '', busy()), button('Browse Overtake', () => act('openBrowser')))),
      h('p', { className: 'muted' }, 'Drop .zip, .rar, .7z, .pak or .sav files anywhere on this window. Categories are guessed from the name; use the dropdown to move a mod. Mods lower in the list win overlaps. In Browse Overtake, log in and click Download as usual; the file is added here automatically.'),
      all.length ? sections : h('div', { className: 'empty' }, 'No mods yet. Drop one here.'),
    ];
  },

  profiles() {
    const input = h('input', { type: 'text', placeholder: 'New profile name', maxLength: 40 });
    const create = copy => act('addProfile', input.value, copy ? state.activeProfile : null);
    return [
      h('h1', {}, 'Profiles'),
      h('p', { className: 'muted' }, 'Each profile has its own enabled mods and load order. Separate saves are optional.'),
      h('div', { className: 'row' }, input, button('Create empty', () => create(false), 'primary', busy()), button('Copy current', () => create(true), '', busy())),
      state.profiles.map(p => h('div', { className: 'card' + (p.id === state.activeProfile ? ' current' : '') },
        h('div', { className: 'info' },
          h('input', { type: 'text', value: p.name, maxLength: 40, disabled: busy(), ariaLabel: 'Profile name', onchange: e => act('updateProfile', p.id, { name: e.target.value }) }),
          h('span', { className: 'muted' }, `${p.enabled} enabled`),
          h('label', {}, h('input', { type: 'checkbox', checked: p.separateSaves, disabled: busy(), onchange: e => act('updateProfile', p.id, { separateSaves: e.target.checked }) }),
            ' Separate saves (turn Steam Cloud off for the game first)')),
        button(p.id === state.activeProfile ? 'In use' : 'Use', () => act('selectProfile', p.id), 'small', busy() || p.id === state.activeProfile),
        button('Delete', () => act('removeProfile', p.id), 'small', busy() || state.profiles.length < 2))),
    ];
  },

  logs: () => [h('h1', {}, 'Logs'), h('pre', { className: 'full' }, state.log.join('\n') || 'Nothing yet.')],

  settings() {
    const toggle = (key, text, help) => h('div', { className: 'card' }, h('div', { className: 'info' },
      h('label', {}, h('input', { type: 'checkbox', checked: !!state.settings[key], disabled: busy(), onchange: e => act('setting', key, e.target.checked) }), ' ' + text),
      h('span', { className: 'muted' }, help)));
    return [
      h('h1', {}, 'Settings'),
      h('div', { className: 'card' }, h('div', { className: 'info' }, h('strong', {}, 'Game folder'), h('span', { className: 'muted' }, state.gameDir || 'Not set')),
        button('Change', () => act('chooseGame'), 'small', busy())),
      toggle('useModsSubfolder', 'Install into Paks\\~mods', 'Off by default: mods go straight into Paks, as most F1 Manager mod pages instruct.'),
      toggle('keepNames', 'Keep original file names', 'Turn on if a mod stops working when renamed. Load order is then not enforced.'),
      h('div', { className: 'row' }, button('Open game folder', () => act('open', 'game')), button('Open saves', () => act('open', 'saves')), button('Open Paddock data', () => act('open', 'data'))),
    ];
  },
};

function render() {
  document.querySelectorAll('nav button').forEach(b => b.classList.toggle('active', b.dataset.page === page));
  const select = $('#profile');
  select.replaceChildren(...state.profiles.map(p => h('option', { value: p.id, selected: p.id === state.activeProfile }, p.name)));
  select.disabled = busy();
  $('#page').replaceChildren(...pages[page]().flat().filter(Boolean));
}

document.querySelectorAll('nav button').forEach(b => { b.onclick = () => { page = b.dataset.page; render(); }; });
$('#profile').onchange = e => act('selectProfile', e.target.value);
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', e => {
  e.preventDefault();
  const files = [...e.dataTransfer.files].map(f => window.paddock.pathFor(f)).filter(Boolean);
  if (files.length) { page = 'mods'; act('import', files); }
});
window.paddock.onChanged(async () => { const r = await window.paddock.do('state'); state = r.state; render(); });
act('state');
