'use strict';
// Bancs du verrou commun : scripts/lib/verrou-sur.js
// Lancement : node --test tests/verrou-sur.test.js
// Variable interne (preuves par mutation) : VERROU_SUR_TESTE = fichier à tester (défaut : ../scripts/lib/verrou-sur.js)
// Jamais dans les vraies racines : chaque test a son dossier temporaire. Un pid « mort » est inventé (999999, jamais attribué).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { test, describe, beforeEach } = require('node:test');

const FICHIER = process.env.VERROU_SUR_TESTE || path.join(__dirname, '..', 'scripts', 'lib', 'verrou-sur.js');
const V = require(FICHIER);
const MORT = 999999;

let n = 0;
let DIR;
let LOCK;
beforeEach(() => {
  DIR = fs.mkdtempSync(path.join(os.tmpdir(), `verrou-sur-banc-${process.pid}-${++n}-`));
  LOCK = path.join(DIR, 'etat.lock');
});

const vieillir = (f, ms) => { const t = new Date(Date.now() - ms); fs.utimesSync(f, t, t); };
const poser = (contenu, age) => { fs.writeFileSync(LOCK, contenu); if (age !== undefined) vieillir(LOCK, age); };
const jetonDe = autre => JSON.stringify({ pid: process.pid, ts: new Date().toISOString(), jeton: autre });
// fs.<nom> enveloppé le temps d'un test : l'action est jouée une fois, juste avant ou juste après l'appel qui vise le chemin.
function enveloppe(nom, filtre, action, apres) {
  const vrai = fs[nom];
  let fait = false;
  fs[nom] = function (p, ...a) {
    if (!fait && filtre(String(p))) {
      fait = true;
      if (!apres) action();
      const r = vrai.call(this, p, ...a);
      if (apres) action();
      return r;
    }
    return vrai.call(this, p, ...a);
  };
  return () => { fs[nom] = vrai; };
}

describe('prise et libération', () => {
  test('le verrou est exclusif et porte le pid, l heure et un jeton', () => {
    const j = V.prendre(LOCK);
    assert.equal(typeof j, 'string');
    const c = JSON.parse(fs.readFileSync(LOCK, 'utf8'));
    assert.equal(c.pid, process.pid);
    assert.equal(typeof c.jeton, 'string');
    assert.ok(Math.abs(Date.parse(c.ts) - Date.now()) < 10000);
    assert.equal(V.prendre(LOCK), null, 'un second essai trouve le verrou occupé');
    assert.equal(fs.readFileSync(LOCK, 'utf8'), j, 'le verrou du premier est intact');
  });

  test('deux prises successives ne portent jamais le même jeton', () => {
    const a = V.prendre(LOCK);
    V.rendre(LOCK, a);
    const b = V.prendre(LOCK);
    assert.notEqual(a, b);
    assert.notEqual(JSON.parse(a).jeton, JSON.parse(b).jeton, 'le jeton lui-même change, pas seulement l heure');
  });

  test('rendre libère le verrou pris, et lui seul', () => {
    const j = V.prendre(LOCK);
    V.rendre(LOCK, j);
    assert.equal(fs.existsSync(LOCK), false);
    poser('4242 un autre détenteur');
    V.rendre(LOCK, j);
    assert.equal(fs.readFileSync(LOCK, 'utf8'), '4242 un autre détenteur', 'le verrou d un autre reste');
    V.rendre(path.join(DIR, 'absent.lock'), j);
  });

  test('un verrou repris par un autre pendant notre section reste le sien à notre libération', () => {
    const j = V.prendre(LOCK);
    const autre = jetonDe('autre-jeton');
    fs.writeFileSync(LOCK, autre);
    V.rendre(LOCK, j);
    assert.equal(fs.readFileSync(LOCK, 'utf8'), autre);
  });

  test('une erreur qui n est pas « occupé » est levée, pas avalée', () => {
    assert.throws(() => V.prendre(path.join(DIR, 'dossier-absent', 'etat.lock')), e => e.code === 'ENOENT');
  });

  test('le chemin passe par lp quand il est donné', () => {
    const vus = [];
    // Le nom logique est un chemin du dossier du test : une altération qui ignore lp écrit là, jamais dans le dossier courant de qui lance le banc.
    const logique = path.join(DIR, 'nom-logique');
    const j = V.prendre(logique, { lp: x => { vus.push(x); return path.join(DIR, 'reel.lock'); } });
    assert.equal(fs.existsSync(path.join(DIR, 'reel.lock')), true);
    V.rendre(logique, j, { lp: x => { vus.push(x); return path.join(DIR, 'reel.lock'); } });
    assert.equal(fs.existsSync(path.join(DIR, 'reel.lock')), false);
    assert.deepEqual(vus, [logique, logique]);
  });
});

describe('quand un verrou existant est repris', () => {
  test('jeune : jamais, même d un détenteur mort', () => {
    poser(JSON.stringify({ pid: MORT, ts: 'x' }), 2000);
    assert.equal(V.prendre(LOCK), null);
  });

  test('vieux et mort : repris, avec son ancien format de contenu aussi', () => {
    for (const contenu of [JSON.stringify({ pid: MORT, ts: 'x' }), `${MORT} 2000-01-01T00:00:00.000Z`]) {
      poser(contenu, 30 * 1000);
      assert.equal(typeof V.prendre(LOCK), 'string', contenu);
      fs.unlinkSync(LOCK);
    }
  });

  test('vieux mais détenteur VIVANT : jamais repris (un hook lent garde son verrou)', () => {
    for (const contenu of [jetonDe('x'), `${process.pid} 2000-01-01T00:00:00.000Z`]) {
      poser(contenu, 30 * 1000);
      assert.equal(V.prendre(LOCK), null, contenu);
      assert.equal(fs.readFileSync(LOCK, 'utf8'), contenu);
    }
  });

  test('plus vieux que tout détenteur possible : repris même si son pid vit (pid réutilisé)', () => {
    poser(jetonDe('x'), V.LONG_MS + 5000);
    assert.equal(typeof V.prendre(LOCK), 'string');
  });

  test('illisible : repris seulement quand il est vieux', () => {
    for (const contenu of ['', 'tenu', '{pas du json']) {
      poser(contenu, 2000);
      assert.equal(V.prendre(LOCK), null, `jeune : ${contenu}`);
      vieillir(LOCK, 30 * 1000);
      assert.equal(typeof V.prendre(LOCK), 'string', `vieux : ${contenu}`);
      fs.unlinkSync(LOCK);
    }
  });

  test('daté du futur : jamais repris', () => {
    poser(JSON.stringify({ pid: MORT, ts: 'x' }));
    const futur = new Date(Date.now() + 60 * 1000);
    fs.utimesSync(LOCK, futur, futur);
    assert.equal(V.prendre(LOCK), null);
  });

  test('les seuils sont ceux demandés', () => {
    poser(JSON.stringify({ pid: MORT, ts: 'x' }), 3000);
    assert.equal(V.prendre(LOCK, { courtMs: 5000 }), null);
    assert.equal(typeof V.prendre(LOCK, { courtMs: 1000 }), 'string');
    fs.unlinkSync(LOCK);
    poser(jetonDe('x'), 3000);
    assert.equal(V.prendre(LOCK, { courtMs: 1000, longMs: 5000 }), null);
    assert.equal(typeof V.prendre(LOCK, { courtMs: 1000, longMs: 2000 }), 'string');
    fs.unlinkSync(LOCK);
    poser('', 3000);
    assert.equal(V.prendre(LOCK, { illisibleMs: 5000 }), null);
    assert.equal(typeof V.prendre(LOCK, { illisibleMs: 1000 }), 'string');
  });

  test('courtMs à zéro : un détenteur mort est remplacé tout de suite, un contenu illisible jeune reste protégé', () => {
    poser(JSON.stringify({ pid: MORT, ts: 'x' }), 5);
    assert.equal(typeof V.prendre(LOCK, { courtMs: 0, illisibleMs: 5000 }), 'string');
    fs.unlinkSync(LOCK);
    poser('', 5);
    assert.equal(V.prendre(LOCK, { courtMs: 0, illisibleMs: 5000 }), null, 'un verrou en train d être écrit par un vivant n est pas volé');
    poser(jetonDe('x'), 5);
    assert.equal(V.prendre(LOCK, { courtMs: 0, illisibleMs: 5000 }), null, 'un détenteur vivant garde son verrou');
  });
});

describe('le retrait ne vole jamais un verrou neuf', () => {
  test('un verrou pris par un autre entre notre lecture et notre retrait reste intact', () => {
    poser(JSON.stringify({ pid: MORT, ts: 'x' }), 30 * 1000);
    const neuf = jetonDe('neuf');
    const fin = enveloppe('writeFileSync', p => p.endsWith('.reprise'), () => fs.writeFileSync(LOCK, neuf), true);
    try { assert.equal(V.prendre(LOCK), null); } finally { fin(); }
    assert.equal(fs.readFileSync(LOCK, 'utf8'), neuf);
    assert.equal(fs.existsSync(`${LOCK}.reprise`), false, 'le retrait ne laisse rien derrière lui');
  });

  test('un verrou rendu puis repris par un autre pendant le contrôle du détenteur précédent reste intact', () => {
    poser(JSON.stringify({ pid: MORT, ts: 'x' }), 30 * 1000);
    const neuf = jetonDe('neuf');
    const vrai = process.kill;
    let fait = false;
    process.kill = (pid, s) => {
      if (pid !== MORT) return vrai.call(process, pid, s);
      if (!fait) { fait = true; fs.writeFileSync(LOCK, neuf); }
      throw Object.assign(new Error('ESRCH'), { code: 'ESRCH' });
    };
    try { assert.equal(V.prendre(LOCK), null); } finally { process.kill = vrai; }
    assert.equal(fs.readFileSync(LOCK, 'utf8'), neuf);
  });

  test('un retrait en cours chez un autre empêche le nôtre', () => {
    const avant = JSON.stringify({ pid: MORT, ts: 'x' });
    poser(avant, 30 * 1000);
    fs.writeFileSync(`${LOCK}.reprise`, '1');
    assert.equal(V.prendre(LOCK), null);
    assert.equal(fs.readFileSync(LOCK, 'utf8'), avant);
    assert.equal(fs.existsSync(`${LOCK}.reprise`), true, 'le retrait en cours d un autre n est pas interrompu');
  });

  test('un retrait laissé en plan par un processus mort se périme', () => {
    poser(JSON.stringify({ pid: MORT, ts: 'x' }), 30 * 1000);
    fs.writeFileSync(`${LOCK}.reprise`, '1');
    vieillir(`${LOCK}.reprise`, 60 * 1000);
    assert.equal(typeof V.prendre(LOCK), 'string');
    assert.equal(fs.existsSync(`${LOCK}.reprise`), false);
  });

  test('un retrait récent n est pas périmé par erreur', () => {
    poser(JSON.stringify({ pid: MORT, ts: 'x' }), 30 * 1000);
    fs.writeFileSync(`${LOCK}.reprise`, '1');
    vieillir(`${LOCK}.reprise`, 2000);
    assert.equal(V.prendre(LOCK), null);
    assert.equal(fs.existsSync(`${LOCK}.reprise`), true);
  });
});

describe('cas limites du système de fichiers', () => {
  test('un pid invalide dans un verrou vieux (0, négatif) vaut un détenteur mort', () => {
    for (const pid of [0, -5]) {
      poser(JSON.stringify({ pid, ts: 'x' }), 30 * 1000);
      assert.equal(typeof V.prendre(LOCK), 'string', String(pid));
      fs.unlinkSync(LOCK);
    }
  });

  test('un refus transitoire de Windows (EPERM, EACCES, EBUSY) à la création veut dire « occupé », pas une panne', () => {
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
      const vrai = fs.openSync;
      fs.openSync = (p, f, ...a) => { if (String(p) === LOCK) throw Object.assign(new Error(code), { code }); return vrai.call(fs, p, f, ...a); };
      try { assert.equal(V.prendre(LOCK), null, code); } finally { fs.openSync = vrai; }
    }
  });

  test('une écriture du jeton qui échoue ne laisse pas de verrou vide derrière elle', () => {
    const vrai = fs.writeSync;
    fs.writeSync = () => { throw Object.assign(new Error('disque plein'), { code: 'ENOSPC' }); };
    try { assert.throws(() => V.prendre(LOCK), e => e.code === 'ENOSPC'); } finally { fs.writeSync = vrai; }
    assert.equal(fs.existsSync(LOCK), false);
  });

  test('la libération réessaie un refus transitoire de lecture', () => {
    const j = V.prendre(LOCK);
    const vrai = fs.readFileSync;
    let echecs = 0;
    fs.readFileSync = function (p, ...a) {
      if (String(p) === LOCK && echecs < 2) { echecs++; throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' }); }
      return vrai.call(this, p, ...a);
    };
    try { V.rendre(LOCK, j); } finally { fs.readFileSync = vrai; }
    assert.equal(echecs, 2);
    assert.equal(fs.existsSync(LOCK), false);
  });

  test('un verrou rendu entre la création ratée et la lecture est simplement pris au nouvel essai', () => {
    poser(JSON.stringify({ pid: MORT, ts: 'x' }), 30 * 1000);
    const vrai = fs.readFileSync;
    let fait = false;
    fs.readFileSync = function (p, ...a) {
      if (!fait && String(p) === LOCK) { fait = true; fs.unlinkSync(LOCK); }
      return vrai.call(this, p, ...a);
    };
    try { assert.equal(typeof V.prendre(LOCK), 'string'); } finally { fs.readFileSync = vrai; }
  });
});

describe('plusieurs processus', () => {
  const ENFANT = String.raw`
    const fs = require('node:fs');
    const V = require(process.argv[1]);
    const [, , lock, compteur, tours, journal] = process.argv;
    const attente = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    let faits = 0;
    while (faits < Number(tours)) {
      const j = V.prendre(lock, { courtMs: 30, longMs: 600000 });
      if (j === null) { attente(2); continue; }
      try {
        fs.appendFileSync(journal, 'debut ' + process.pid + '\n');
        const v = Number(fs.readFileSync(compteur, 'utf8'));
        if (faits % 7 === 0) attente(40);
        fs.writeFileSync(compteur, String(v + 1));
        fs.appendFileSync(journal, 'fin ' + process.pid + '\n');
      } finally { V.rendre(lock, j); }
      faits++;
    }`;
  const lancer = (compteur, tours, journal) => new Promise((resolve, reject) => {
    const p = spawn(process.execPath, ['-e', ENFANT, FICHIER, LOCK, compteur, String(tours), journal], { stdio: 'ignore', windowsHide: true });
    p.on('error', reject);
    p.on('close', code => (code === 0 ? resolve() : reject(new Error(`enfant : code ${code}`))));
  });

  test('huit processus qui lisent, incrémentent et écrivent un compteur sous le verrou n en perdent aucun et ne se chevauchent jamais', async () => {
    const compteur = path.join(DIR, 'compteur');
    const journal = path.join(DIR, 'journal');
    fs.writeFileSync(compteur, '0');
    fs.writeFileSync(journal, '');
    await Promise.all(Array.from({ length: 8 }, () => lancer(compteur, 15, journal)));
    assert.equal(fs.readFileSync(compteur, 'utf8'), String(8 * 15), 'aucun incrément perdu');
    let dedans = 0;
    for (const l of fs.readFileSync(journal, 'utf8').trim().split('\n')) {
      dedans += l.startsWith('debut') ? 1 : -1;
      assert.ok(dedans === 0 || dedans === 1, 'jamais deux dans la section');
    }
    assert.equal(fs.existsSync(LOCK), false);
  });
});
