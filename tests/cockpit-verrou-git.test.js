'use strict';
// Bancs du verrou du rafraîchissement git du Cockpit (git-etat.verrou, scripts/lib/cockpit-core.js).
// Constat, par reproduction : un processus qui jugeait mort le détenteur précédent retirait le verrou NEUF qu'un autre venait
// de prendre, et la libération retirait le verrou d'un autre : deux rafraîchissements en même temps (travail doublé, aucune
// perte : git-etat.json s'écrit de façon atomique).
// Variable interne (preuves par mutation) : COCKPIT_CORE_TESTE = noyau à tester (défaut : ../scripts/lib/cockpit-core.js).
// Lancement : node --test tests/cockpit-verrou-git.test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const CORE = process.env.COCKPIT_CORE_TESTE || path.join(__dirname, '..', 'scripts', 'lib', 'cockpit-core.js');
const EN_MUTATION = process.env.COCKPIT_VERROU_EN_MUTATION === '1';
const RUN = path.join(os.tmpdir(), 'aml-tests', 'cockpit-verrou-git', `${EN_MUTATION ? 'mut' : 'run'}-${Date.now()}-${process.pid}`);
fs.mkdirSync(RUN, { recursive: true });
const MORT = 999999;

// Chaque scénario tourne dans un processus à part (process.kill et fs remplacés le temps d'un essai) avec un COCKPIT_DIR d'essai.
function scenario(nom, corps) {
  const dir = fs.mkdtempSync(path.join(RUN, `${nom}-`));
  const code = `
    const fs = require('node:fs'); const path = require('node:path');
    const core = require(process.env.TEST_CORE);
    const verrou = path.join(core.racine(), 'git-etat.verrou');
    const contenu = (pid, ts = Date.now()) => JSON.stringify({ pid, ts });
    (async () => { const sortie = await (async () => { ${corps} })(); process.stdout.write(JSON.stringify(sortie)); })();`;
  const env = { ...process.env, COCKPIT_DIR: dir, TEST_CORE: CORE };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['-e', code], { env, encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('un verrou pris par un autre pendant le contrôle du détenteur précédent est respecté', () => {
  const r = scenario('neuf-pendant-controle', `
    fs.writeFileSync(verrou, contenu(${MORT}));
    const vrai = process.kill; let fait = false;
    const neuf = contenu(process.pid);
    process.kill = (pid, s) => {
      if (pid === ${MORT}) { if (!fait) { fait = true; fs.writeFileSync(verrou, neuf); } throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' }); }
      return vrai.call(process, pid, s);
    };
    const r = await core.rafraichirGit({ worktrees: [] });
    process.kill = vrai;
    return { ignore: r.ignore, reste: fs.readFileSync(verrou, 'utf8') === neuf };`);
  assert.deepEqual(r, { ignore: 'verrou', reste: true });
});

test('la libération ne supprime pas le verrou d un autre', () => {
  const r = scenario('liberation', `
    const autre = contenu(4242);
    const vrai = fs.renameSync; let fait = false;
    fs.renameSync = function (a, b, ...x) { if (!fait && String(b).endsWith('git-etat.json')) { fait = true; fs.writeFileSync(verrou, autre); } return vrai.call(this, a, b, ...x); };
    const r = await core.rafraichirGit({ worktrees: [] });
    fs.renameSync = vrai;
    return { ok: r.ok, reste: fs.existsSync(verrou) ? fs.readFileSync(verrou, 'utf8') === autre : null };`);
  assert.deepEqual(r, { ok: true, reste: true });
});

test('une section normale rend son verrou', () => {
  const r = scenario('normal', `
    const a = await core.rafraichirGit({ worktrees: [] });
    return { ok: a.ok, apres: fs.existsSync(verrou) };`);
  assert.deepEqual(r, { ok: true, apres: false });
});

test('un verrou frais d un processus vivant évite le travail en double', () => {
  const r = scenario('frais', `
    fs.writeFileSync(verrou, contenu(process.pid));
    const a = await core.rafraichirGit({ worktrees: [] });
    return { ignore: a.ignore, reste: fs.existsSync(verrou) };`);
  assert.deepEqual(r, { ignore: 'verrou', reste: true });
});

test('le verrou d un processus mort est repris, et celui d un vivant vieux de plus de 10 minutes aussi', () => {
  const r = scenario('repris', `
    fs.writeFileSync(verrou, contenu(${MORT}));
    const a = await core.rafraichirGit({ worktrees: [] });
    fs.writeFileSync(verrou, contenu(process.pid, Date.now() - 3 * 60 * 60 * 1000));
    const b = await core.rafraichirGit({ worktrees: [] });
    return { a: a.ok, b: b.ok, reste: fs.existsSync(verrou) };`);
  assert.deepEqual(r, { a: true, b: true, reste: false });
});

// ------------------------------------------------------------------ preuves par mutation
const MUTATIONS = [
  ['git-retrait-sans-relecture', 'git-relecture', '      try { fs.unlinkSync(chemin); } catch (_) { /* rendu entre-temps */ }'],
  ['git-retrait-jamais', 'git-relecture', '      // MUTATION : verrou abandonné jamais retiré'],
  ['git-liberation-aveugle', 'git-liberation', '    try { fs.unlinkSync(verrou); } catch (_) { /* déjà retiré */ }'],
  ['git-liberation-omise', 'git-liberation', '    // MUTATION : verrou jamais rendu'],
];

function copieMutee(nom, ancre, remplacement) {
  const src = path.dirname(CORE);
  const dest = path.join(RUN, 'mutations', nom, 'lib');
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    if (fs.statSync(path.join(src, f)).isFile() && !/\.bak/.test(f)) fs.copyFileSync(path.join(src, f), path.join(dest, f));
  }
  const cible = path.join(dest, path.basename(CORE));
  if (ancre) {
    const L = fs.readFileSync(cible, 'utf8').split('\n');
    const marque = `ancre-mutation:${ancre}`;
    const porte = l => { const k = l.indexOf(marque); return k >= 0 && !/[\w-]/.test(l[k + marque.length] || ''); };
    assert.equal(L.filter(porte).length, 1, `ancre ${ancre} : une seule ligne attendue`);
    L[L.findIndex(porte)] = remplacement;
    fs.writeFileSync(cible, L.join('\n'));
  }
  return cible;
}

function relancer(noyau) {
  const env = { ...process.env, COCKPIT_CORE_TESTE: noyau, COCKPIT_VERROU_EN_MUTATION: '1' };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', '--test-reporter=tap', __filename], { env, encoding: 'utf8', timeout: 600000, windowsHide: true });
}

test('mutation : chaque garantie du verrou git retirée rend le banc rouge', { skip: EN_MUTATION }, () => {
  const temoin = relancer(copieMutee('temoin'));
  assert.equal(temoin.status, 0, 'la copie non mutée doit être verte :\n' + temoin.stdout);
  const survivantes = [];
  for (const [nom, ancre, remplacement] of MUTATIONS) {
    const r = relancer(copieMutee(nom, ancre, remplacement));
    if (r.status === 0 || !/^not ok \d+ - /m.test(r.stdout)) survivantes.push(nom);
  }
  assert.deepEqual(survivantes, [], 'mutations restées vertes');
});
