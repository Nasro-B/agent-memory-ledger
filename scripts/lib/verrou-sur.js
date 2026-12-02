'use strict';
// Verrou entre processus par fichier créé en exclusivité ('wx'), commun aux noyaux des hooks.
// Il tient trois garanties que les verrous d'origine ne tenaient pas (reproduit sur l'installation dont ce code est issu) :
//  - un détenteur VIVANT n'est pas dépossédé avant LONG_MS : un hook lent ou un disque saturé gardent leur verrou ;
//  - un verrou jugé abandonné n'est retiré que s'il est ENCORE celui qu'on a lu, un seul retrait à la fois : le détenteur
//    précédent peut l'avoir rendu et un autre en avoir créé un neuf, que le retrait supprimerait (deux écrivains en même temps) ;
//  - la libération ne supprime que le verrou qu'on a pris : l'arrivée d'un autre détenteur n'est pas défaite par notre fin.
// Les boucles d'attente restent à l'appelant : prendre() fait UN essai et rend le jeton, ou null quand le verrou est occupé.

const fs = require('node:fs');
const crypto = require('node:crypto');

// Les refus qui disent « pris par un autre » : le fichier existe (EEXIST), ou Windows refuse de créer un fichier dont la
// suppression est en cours (EPERM, EACCES, EBUSY), ce qui est un verrou en train de se libérer.
const TRANSITOIRES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const COURT_MS = 10 * 1000;
const LONG_MS = 60 * 1000;
const REPRISE_PERIMEE_MS = 5 * 1000;
const ESSAIS_LECTURE = 4;
const PAS_LECTURE_MS = 15;

const dormir = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function pidVivant(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// Le pid écrit dans un verrou : JSON { pid }, ou « pid texte » des anciens verrous ; null s'il est illisible.
function pidDe(contenu) {
  try { const j = JSON.parse(contenu); if (j !== null && typeof j === 'object' && Number.isInteger(j.pid)) return j.pid; } catch (_) { /* ancien format */ }
  const m = /^\s*(\d+)(?:\s|$)/.exec(contenu);
  return m ? Number(m[1]) : null;
}

// Vrai quand le verrou lu (contenu, âge en ms) n'a plus de détenteur : son détenteur est mort (au bout de courtMs) ; son contenu
// reste illisible (au bout de illisibleMs : un détenteur vivant est peut-être en train de l'écrire) ; ou il est plus vieux que tout
// détenteur possible (un pid réutilisé par un processus qui vit encore ne garde pas un verrou pour toujours). Un verrou daté du futur
// ou d'âge inconnu n'est jamais repris.
function abandonne(contenu, age, { courtMs, illisibleMs, longMs }) {
  if (!(age >= 0)) return false;
  if (age > longMs) return true;
  const pid = pidDe(contenu);
  if (pid === null) return age > illisibleMs;
  return age > courtMs && !pidVivant(pid);
}

// Retire le verrou abandonné SEULEMENT s'il est encore celui qu'on a lu. Un fichier .reprise tient le retrait : un seul à la fois, et
// un retrait laissé en plan (processus tué) se périme.
function retirerSiInchange(f, vu) {
  const reprise = `${f}.reprise`;
  try { fs.writeFileSync(reprise, String(process.pid), { flag: 'wx' }); } catch (_) {
    try { if (Date.now() - fs.statSync(reprise).mtimeMs >= REPRISE_PERIMEE_MS) fs.unlinkSync(reprise); } catch (__) { /* parti entre-temps */ }
    return;
  }
  try { if (fs.readFileSync(f, 'utf8') === vu) fs.unlinkSync(f); } catch (_) { /* rendu entre-temps */ } finally {
    try { fs.unlinkSync(reprise); } catch (_) { /* déjà retiré */ }
  }
}

// Un essai. Rend le jeton du verrou pris, ou null quand il est occupé ; lève toute autre erreur (dossier absent, disque plein...).
// options : lp (chemin long de Windows) ; courtMs (âge d'un verrou dont le détenteur est mort avant qu'il soit repris), illisibleMs
// (idem quand son contenu est illisible), longMs (au-delà : repris même si son pid vit). Défauts prudents : 10 s, 10 s, 60 s.
function prendre(chemin, { lp = x => x, courtMs = COURT_MS, illisibleMs = COURT_MS, longMs = LONG_MS } = {}) {
  const f = lp(chemin);
  const jeton = JSON.stringify({ pid: process.pid, ts: new Date().toISOString(), jeton: crypto.randomBytes(6).toString('hex') });
  // Trois essais : retirer un retrait laissé en plan, retirer le verrou abandonné, puis le prendre.
  for (let essai = 0; essai < 3; essai++) {
    let fd;
    try { fd = fs.openSync(f, 'wx'); } catch (e) {
      if (TRANSITOIRES.has(e.code)) return null;
      if (e.code !== 'EEXIST') throw e;
      let vu;
      let age;
      try { vu = fs.readFileSync(f, 'utf8'); age = Date.now() - fs.statSync(f).mtimeMs; } catch (_) { continue; } // rendu entre-temps : nouvel essai
      if (!abandonne(vu, age, { courtMs, illisibleMs, longMs })) return null;
      retirerSiInchange(f, vu);
      continue;
    }
    try { fs.writeSync(fd, jeton); } catch (e) {
      try { fs.closeSync(fd); } catch (_) { /* rien */ }
      try { fs.unlinkSync(f); } catch (_) { /* rien */ }
      throw e;
    }
    fs.closeSync(fd);
    return jeton;
  }
  return null;
}

// Rend le verrou, mais seulement s'il est encore le nôtre.
function rendre(chemin, jeton, { lp = x => x } = {}) {
  const f = lp(chemin);
  for (let i = 0; i < ESSAIS_LECTURE; i++) {
    try {
      if (fs.readFileSync(f, 'utf8') === jeton) fs.unlinkSync(f);
      return;
    } catch (e) {
      if (!TRANSITOIRES.has(e.code) || i === ESSAIS_LECTURE - 1) return; // déjà rendu, ou à un autre : rien à faire
      dormir(PAS_LECTURE_MS);
    }
  }
}

module.exports = { prendre, rendre, abandonne, pidDe, COURT_MS, LONG_MS };
