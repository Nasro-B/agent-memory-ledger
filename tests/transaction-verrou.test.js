'use strict';
// Bancs du verrou commun des fichiers transactionnels (avecVerrou de scripts/lib/transaction.js : mémoire, Régulateur, modèles
// d'agents, marqueur de session).
// Constat, par reproduction : un verrou abandonné dont le pid était réutilisé par un processus vivant (ou au contenu illisible)
// bloquait pour toujours, et deux repreneurs d'un verrou mort pouvaient se retirer l'un le verrou neuf de l'autre.
// Variable interne (preuves par mutation) : TRANSACTION_FILE_TESTE = fichier à tester (défaut : ../scripts/lib/transaction.js).
// Lancement : node --test tests/transaction-verrou.test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test, beforeEach } = require('node:test');

const FICHIER = process.env.TRANSACTION_FILE_TESTE || path.join(__dirname, '..', 'scripts', 'lib', 'transaction.js');
const EN_MUTATION = process.env.TRANSACTION_FILE_EN_MUTATION === '1';
const { avecVerrou: withLock } = require(FICHIER);
const MORT = 999999;

let n = 0;
let DIR;
let F;
let LOCK;
beforeEach(() => {
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), `transaction-file-banc-${process.pid}-${++n}-`));
  F = path.join(DIR, 'etat.json');
  LOCK = `${F}.lock`;
});

const vieillir = (f, ms) => { const t = new Date(Date.now() - ms); fs.utimesSync(f, t, t); };
const poser = (contenu, age) => { fs.writeFileSync(LOCK, contenu); if (age !== undefined) vieillir(LOCK, age); };
const essai = () => { try { return withLock(F, () => 'entre', 600); } catch (e) { return `refuse : ${e.message}`; } };

test('la section s exécute, rend son résultat et son verrou', () => {
  assert.equal(withLock(F, () => 'résultat'), 'résultat');
  assert.equal(fs.existsSync(LOCK), false);
  assert.throws(() => withLock(F, () => { throw new Error('boum'); }), /boum/);
  assert.equal(fs.existsSync(LOCK), false, 'le verrou est rendu même quand la section échoue');
});

test('un détenteur vivant garde son verrou, même vieux de 30 s', () => {
  poser(`${process.pid} jeton-vivant`, 30 * 1000);
  assert.match(essai(), /^refuse : verrou occup/);
  assert.equal(fs.readFileSync(LOCK, 'utf8'), `${process.pid} jeton-vivant`);
});

test('un détenteur vivant n est jamais dépossédé, même très vieux (décision du banc memory-transactions)', () => {
  poser(`${process.pid} jeton-ancien`, 10 * 60 * 1000);
  assert.match(essai(), /^refuse : verrou occup/);
  assert.equal(fs.readFileSync(LOCK, 'utf8'), `${process.pid} jeton-ancien`);
});

test('le verrou d un processus mort est repris tout de suite', () => {
  poser(`${MORT} jeton-mort`, 5);
  assert.equal(essai(), 'entre');
});

test('un contenu illisible : protégé tant qu il est jeune, repris quand il est vieux', () => {
  poser('', 500);
  assert.match(essai(), /^refuse/);
  poser('', 10 * 1000);
  assert.equal(essai(), 'entre');
});

test('un retrait en cours chez un autre repreneur empêche le nôtre', () => {
  const avant = `${MORT} jeton-mort`;
  poser(avant, 5);
  fs.writeFileSync(`${LOCK}.reprise`, '1');
  assert.match(essai(), /^refuse : verrou occup/);
  assert.equal(fs.readFileSync(LOCK, 'utf8'), avant);
});

test('un verrou repris par un autre pendant notre section reste le sien à notre libération', () => {
  withLock(F, () => fs.writeFileSync(LOCK, `${process.pid} jeton-autre`));
  assert.equal(fs.readFileSync(LOCK, 'utf8'), `${process.pid} jeton-autre`);
});

// ------------------------------------------------------------------ preuves par mutation
const MUTATIONS = [
  ['tf-vivant-depossede', 'tf-prise', "    jeton = verrouSur.prendre(verrou, { courtMs: 0, illisibleMs: 5000, longMs: 0 });"],
  ['tf-vivant-depossede-apres-une-minute', 'tf-prise', "    jeton = verrouSur.prendre(verrou, { courtMs: 0, illisibleMs: 5000, longMs: 60000 });"],
  ['tf-mort-attend', 'tf-prise', "    jeton = verrouSur.prendre(verrou, { courtMs: 600000, illisibleMs: 5000, longMs: Infinity });"],
  ['tf-illisible-vole', 'tf-prise', "    jeton = verrouSur.prendre(verrou, { courtMs: 0, illisibleMs: 0, longMs: Infinity });"],
  ['tf-illisible-jamais-repris', 'tf-prise', "    jeton = verrouSur.prendre(verrou, { courtMs: 0, illisibleMs: 600000, longMs: Infinity });"],
  ['tf-jamais-repris', 'tf-prise', "    jeton = (() => { try { fs.closeSync(fs.openSync(verrou, 'wx')); return 'x'; } catch (e) { if (e.code === 'EEXIST') return null; throw e; } })();"],
  ['tf-liberation-aveugle', 'tf-liberation', "    try { fs.unlinkSync(verrou); } catch (_) {}"],
  ['tf-liberation-omise', 'tf-liberation', '    // MUTATION : verrou jamais rendu'],
];

function copieMutee(nom, ancre, remplacement) {
  const src = path.dirname(FICHIER);
  const dest = path.join(DIR_MUT, nom, 'lib');
  fs.mkdirSync(dest, { recursive: true });
  for (const f of fs.readdirSync(src)) {
    if (fs.statSync(path.join(src, f)).isFile() && !/\.bak/.test(f)) fs.copyFileSync(path.join(src, f), path.join(dest, f));
  }
  const cible = path.join(dest, path.basename(FICHIER));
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
const DIR_MUT = path.join(os.tmpdir(), 'aml-tests', 'transaction-verrou', `mut-${Date.now()}-${process.pid}`);

function relancer(fichier) {
  const env = { ...process.env, TRANSACTION_FILE_TESTE: fichier, TRANSACTION_FILE_EN_MUTATION: '1' };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', '--test-reporter=tap', __filename], { env, encoding: 'utf8', timeout: 600000, windowsHide: true });
}

test('mutation : chaque garantie du verrou commun retirée rend le banc rouge', { skip: EN_MUTATION }, () => {
  const temoin = relancer(copieMutee('temoin'));
  assert.equal(temoin.status, 0, 'la copie non mutée doit être verte :\n' + temoin.stdout);
  const survivantes = [];
  for (const [nom, ancre, remplacement] of MUTATIONS) {
    const r = relancer(copieMutee(nom, ancre, remplacement));
    if (r.status === 0 || !/^not ok \d+ - /m.test(r.stdout)) survivantes.push(nom);
  }
  assert.deepEqual(survivantes, [], 'mutations restées vertes');
});
