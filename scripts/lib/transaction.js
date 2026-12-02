'use strict';
// Écriture d'un fichier sans le laisser à moitié écrit, et verrou entre processus. Utilisé par la mémoire
// (lib/memoire.js) : deux agents qui journalisent en même temps sur le même projet ne doivent ni perdre une
// ligne ni laisser un fichier tronqué.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const verrouSur = require('./verrou-sur.js');

const TRANSITOIRES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Écrit `contenu` dans un fichier voisin puis le renomme : un lecteur voit l'ancien fichier ou le nouveau, jamais
// un morceau. Sous Windows, un antivirus ou un indexeur peut tenir le fichier une fraction de seconde : le
// renommage est réessayé.
function ecrireAtomique(fichier, contenu) {
  fs.mkdirSync(path.dirname(fichier), { recursive: true });
  const tmp = `${fichier}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, contenu);
    for (let i = 0; ; i++) {
      try { fs.renameSync(tmp, fichier); return; } catch (e) {
        if (i >= 40 || !TRANSITOIRES.has(e.code)) throw e;
        pause(25);
      }
    }
  } finally { try { fs.unlinkSync(tmp); } catch (_) { /* déjà renommé */ } }
}

// Verrou commun (verrou-sur.js), réessayé jusqu'au délai : un détenteur vivant garde son verrou, même très vieux (un vivant n'est
// jamais volé, au prix d'un blocage si son pid est réutilisé), celui d'un processus mort est repris tout de suite, un contenu illisible
// au bout de 5 s ; ni le retrait ni la libération ne touchent le verrou d'un autre, et deux repreneurs ne se retirent pas l'un le verrou
// neuf de l'autre. AML_DELAI_VERROU_MS ne sert qu'aux bancs.
function avecVerrou(fichier, fn, delai) {
  const limiteMs = delai || Number(process.env.AML_DELAI_VERROU_MS) || 5000;
  const verrou = fichier + '.lock';
  fs.mkdirSync(path.dirname(verrou), { recursive: true });
  const fin = Date.now() + limiteMs;
  let jeton;
  for (;;) {
    jeton = verrouSur.prendre(verrou, { courtMs: 0, illisibleMs: 5000, longMs: Infinity }); // ancre-mutation:tf-prise ancre-mutation:verrou-perime
    if (jeton !== null) break;
    if (Date.now() >= fin) throw new Error('verrou occupé : ' + fichier);
    pause(10 + Math.floor(Math.random() * 20));
  }
  try { return fn(); } finally {
    verrouSur.rendre(verrou, jeton); // ancre-mutation:tf-liberation
  }
}

module.exports = { ecrireAtomique, avecVerrou };
