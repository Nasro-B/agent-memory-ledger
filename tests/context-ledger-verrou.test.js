'use strict';
// Bancs du verrou de la liste de travail (avecVerrou de scripts/lib/context-ledger-core.js).
// Constat, par reproduction : un détenteur VIVANT mais lent (verrou vieux de plus de 10 s) était dépossédé, un verrou pris
// par un autre entre le contrôle d'âge et le retrait était supprimé, et la libération supprimait le verrou d'un autre :
// deux écrivains en même temps sur la liste, une mise à jour perdue. Chaque scénario tourne dans un processus à part
// (les remplacements de fs ne polluent rien) avec une racine d'essai : jamais la vraie liste.
// Variable interne (preuves par mutation) : CONTEXT_LEDGER_CORE_TESTE = noyau à tester (défaut : ../scripts/lib/context-ledger-core.js).
// Lancement : node --test tests/context-ledger-verrou.test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const CORE = process.env.CONTEXT_LEDGER_CORE_TESTE || path.join(__dirname, '..', 'scripts', 'lib', 'context-ledger-core.js');
const EN_MUTATION = process.env.CONTEXT_LEDGER_VERROU_EN_MUTATION === '1';
const RUN = path.join(os.tmpdir(), 'aml-tests', 'ledger-verrou', `${EN_MUTATION ? 'mut' : 'run'}-${Date.now()}-${process.pid}`);
fs.mkdirSync(RUN, { recursive: true });
const MORT = 999999;

// Le corps de chaque scénario : `core`, `verrou` (chemin du verrou de la session essayée), `fs`, `vieillir(ms)`, `neuf()` et
// `essai()` (une modification de la session, qui rend « entre » ou « refuse ») sont donnés.
function scenario(nom, corps, { budget = 500 } = {}) {
  const dir = fs.mkdtempSync(path.join(RUN, `${nom}-`));
  const code = `
    const fs = require('node:fs'); const path = require('node:path');
    const core = require(process.env.TEST_CORE);
    const verrou =path.join(process.env.CONTEXT_LEDGER_DIR, '.sessions', 'claude-s-1.json.lock');
    const vieillir = ms => { const t = new Date(Date.now() - ms); fs.utimesSync(verrou, t, t); };
    const neuf = () => JSON.stringify({ pid: process.pid, ts: new Date().toISOString(), jeton: 'neuf' });
    // Le budget du hook court depuis le démarrage du processus : chaque essai le réarme pour ${budget} ms à partir de maintenant.
    const essai = (fn = x => { x.a = 1; }) => { core.fixerBudget(Math.round(process.uptime() * 1000) + ${budget}); try { core.modifierSession('claude', 's-1', fn); return 'entre'; } catch (e) { return 'refuse'; } };
    fs.mkdirSync(path.dirname(verrou), { recursive: true });
    const sortie = (() => { ${corps} })();
    process.stdout.write(JSON.stringify(sortie));`;
  const env = { ...process.env, CONTEXT_LEDGER_DIR: dir, TEST_CORE: CORE };
  delete env.CONTEXT_LEDGER_BUDGET_MS;
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['-e', code], { env, encoding: 'utf8', timeout: 60000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}

test('un détenteur vivant, même lent (verrou vieux de 30 s), garde son verrou', () => {
  const r = scenario('vivant-lent', `
    fs.writeFileSync(verrou, JSON.stringify({ pid: process.pid, ts: 'x', jeton: 'lent' }));
    vieillir(30 * 1000);
    return { r: essai(), reste: fs.readFileSync(verrou, 'utf8') };`);
  assert.equal(r.r, 'refuse');
  assert.match(r.reste, /"jeton":"lent"/);
});

test('l ancien format de verrou « pid heure » d un vivant est protégé de même', () => {
  const r = scenario('ancien-format-vivant', `
    fs.writeFileSync(verrou, process.pid + ' 2000-01-01T00:00:00.000Z');
    vieillir(30 * 1000);
    return essai();`);
  assert.equal(r, 'refuse');
});

test('un verrou pris par un autre entre le contrôle d âge et le retrait reste intact', () => {
  const r = scenario('neuf-apres-controle', `
    fs.writeFileSync(verrou, JSON.stringify({ pid: ${MORT}, ts: 'x' }));
    vieillir(30 * 1000);
    const vrai = fs.statSync; let fait = false;
    fs.statSync = function (p, ...a) { const s = vrai.call(this, p, ...a); if (!fait && String(p).endsWith('.lock')) { fait = true; fs.writeFileSync(verrou, neuf()); } return s; };
    const r = essai();
    fs.statSync = vrai;
    return { r, reste: fs.readFileSync(verrou, 'utf8') };`);
  assert.equal(r.r, 'refuse');
  assert.match(r.reste, /"jeton":"neuf"/);
});

test('la libération ne supprime pas le verrou d un autre détenteur', () => {
  const r = scenario('liberation', `
    core.modifierSession('claude', 's-1', x => { x.a = 1; fs.writeFileSync(verrou, '4242 un autre détenteur'); });
    return fs.existsSync(verrou) ? fs.readFileSync(verrou, 'utf8') : null;`);
  assert.equal(r, '4242 un autre détenteur');
});

test('une section normale rend son verrou, et la suivante passe', () => {
  const r = scenario('normal', `
    const a = essai(); const apres = fs.existsSync(verrou); const b = essai();
    return { a, apres, b, fin: fs.existsSync(verrou) };`);
  assert.deepEqual(r, { a: 'entre', apres: false, b: 'entre', fin: false });
});

test('le verrou d un processus mort depuis plus de 10 s est repris', () => {
  const r = scenario('mort-vieux', `
    fs.writeFileSync(verrou, JSON.stringify({ pid: ${MORT}, ts: 'x' }));
    vieillir(30 * 1000);
    return { r: essai(), reste: fs.existsSync(verrou) };`);
  assert.deepEqual(r, { r: 'entre', reste: false });
});

test('le verrou d un processus mort depuis moins de 10 s reste respecté', () => {
  const r = scenario('mort-jeune', `
    fs.writeFileSync(verrou, JSON.stringify({ pid: ${MORT}, ts: 'x' }));
    vieillir(2000);
    return essai();`);
  assert.equal(r, 'refuse');
});

test('un verrou plus vieux que tout détenteur possible est repris même si son pid vit (pid réutilisé)', () => {
  const r = scenario('pid-reutilise', `
    fs.writeFileSync(verrou, JSON.stringify({ pid: process.pid, ts: 'x', jeton: 'ancien' }));
    vieillir(120 * 1000);
    return essai();`);
  assert.equal(r, 'entre');
});

test('un verrou illisible jeune bloque, vieux il est repris', () => {
  const r = scenario('illisible', `
    fs.writeFileSync(verrou, 'tenu'); vieillir(2000); const jeune = essai();
    vieillir(30 * 1000); const vieux = essai();
    return { jeune, vieux };`);
  assert.deepEqual(r, { jeune: 'refuse', vieux: 'entre' });
});

// ------------------------------------------------------------------ preuves par mutation
const NOYAU = 'lib/context-ledger-core.js';
const MUTATIONS = [
  ['verrou-vivant-depossede', 'verrou-prise', '      jeton = verrouSur.prendre(verrou, { lp, courtMs: VERROU_PERIME_MS, illisibleMs: VERROU_PERIME_MS, longMs: 0 });'],
  ['verrou-mort-jeune-repris', 'verrou-prise', '      jeton = verrouSur.prendre(verrou, { lp, courtMs: 0, illisibleMs: 0, longMs: VERROU_ABANDON_MS });'],
  ['verrou-pid-reutilise-garde', 'verrou-prise', '      jeton = verrouSur.prendre(verrou, { lp, courtMs: VERROU_PERIME_MS, illisibleMs: VERROU_PERIME_MS, longMs: Infinity });'],
  ['verrou-jamais-repris', 'verrou-prise', "      jeton = (() => { try { fs.closeSync(fs.openSync(lp(verrou), 'wx')); return 'x'; } catch (e) { if (e.code === 'EEXIST') return null; throw e; } })();"],
  ['verrou-liberation-aveugle', 'verrou-liberation', "    try { fs.unlinkSync(lp(verrou)); } catch (_) { /* rien */ }"],
  ['verrou-liberation-omise', 'verrou-liberation', '    // MUTATION : verrou jamais rendu'],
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
  const env = { ...process.env, CONTEXT_LEDGER_CORE_TESTE: noyau, CONTEXT_LEDGER_VERROU_EN_MUTATION: '1' };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', '--test-reporter=tap', __filename], { env, encoding: 'utf8', timeout: 600000, windowsHide: true });
}

test('mutation : chaque garantie du verrou de la liste retirée rend le banc rouge', { skip: EN_MUTATION }, () => {
  const temoin = relancer(copieMutee('temoin'));
  assert.equal(temoin.status, 0, 'la copie non mutée doit être verte :\n' + temoin.stdout);
  const survivantes = [];
  for (const [nom, ancre, remplacement] of MUTATIONS) {
    const r = relancer(copieMutee(nom, ancre, remplacement));
    if (r.status === 0 || !/^not ok \d+ - /m.test(r.stdout)) survivantes.push(nom);
  }
  assert.deepEqual(survivantes, [], 'mutations restées vertes');
});
