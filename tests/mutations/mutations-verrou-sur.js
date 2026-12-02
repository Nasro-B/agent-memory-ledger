'use strict';
// Preuve par mutation du banc verrou-sur.test.js (verrou commun des noyaux).
//   node mutations-verrou-sur.js                 toutes les mutations (témoin non muté d'abord)
//   node mutations-verrou-sur.js nom1 nom2       seulement celles nommées
//   node mutations-verrou-sur.js --liste         affiche les noms
//   node mutations-verrou-sur.js --ancres        vérifie sans lancer le banc que chaque ancre existe une fois
// Mutations équivalentes écartées (la sortie observable ne change pas) : la garde `!(age >= 0)` d'abandonne (un âge négatif ou
// inconnu rend déjà faux chaque `age > seuil` qui suit) ; la fermeture du descripteur après l'écriture du jeton (une fuite de
// descripteur n'est pas observable d'ici) ; `e.code === 'EPERM'` dans pidVivant (un EPERM réel d'un autre utilisateur n'est pas
// reproductible dans un banc).

const path = require('node:path');
const { executer } = require('../lib/mutations-fichier.js');

const LIB = path.join(__dirname, '..', '..', 'scripts', 'lib');
const m = (nom, suite, de, vers) => ({ nom: `verrou-${nom}`, suite, de, vers });

const MUTATIONS = [
  // seuils
  m('court-defaut-trop-bas', 'quand un verrou existant est repris', 'const COURT_MS = 10 * 1000;', 'const COURT_MS = 1 * 1000;'),
  m('court-defaut-trop-haut', 'quand un verrou existant est repris', 'const COURT_MS = 10 * 1000;', 'const COURT_MS = 40 * 1000;'),
  m('long-defaut-trop-bas', 'quand un verrou existant est repris', 'const LONG_MS = 60 * 1000;', 'const LONG_MS = 1 * 1000;'),
  m('reprise-perimee-trop-basse', 'le retrait ne vole jamais', 'const REPRISE_PERIMEE_MS = 5 * 1000;', 'const REPRISE_PERIMEE_MS = 1 * 1000;'),
  m('reprise-perimee-trop-haute', 'le retrait ne vole jamais', 'const REPRISE_PERIMEE_MS = 5 * 1000;', 'const REPRISE_PERIMEE_MS = 120 * 1000;'),
  m('essais-reprise', 'le retrait ne vole jamais', 'for (let essai = 0; essai < 3; essai++) {', 'for (let essai = 0; essai < 2; essai++) {'),
  m('un-seul-essai', 'le retrait ne vole jamais', 'for (let essai = 0; essai < 3; essai++) {', 'for (let essai = 0; essai < 1; essai++) {'),
  // qui est vivant, et que dit le contenu
  m('pid-invalide-vivant', 'cas limites', 'if (!Number.isInteger(pid) || pid <= 0) return false;', ''),
  m('vivant-pris-pour-mort', 'quand un verrou existant est repris', 'try { process.kill(pid, 0); return true; }', 'try { process.kill(pid, 0); return false; }'),
  m('pid-json-perdu', 'quand un verrou existant est repris', "try { const j = JSON.parse(contenu); if (j !== null && typeof j === 'object' && Number.isInteger(j.pid)) return j.pid; } catch (_) { /* ancien format */ }", ''),
  m('pid-ancien-format-perdu', 'quand un verrou existant est repris', "const m = /^\\s*(\\d+)(?:\\s|$)/.exec(contenu);\n  return m ? Number(m[1]) : null;", 'return null;'),
  // la décision d'abandon
  m('long-ignore', 'quand un verrou existant est repris', 'if (age > longMs) return true;\n', ''),
  m('illisible-jamais-repris', 'quand un verrou existant est repris', 'if (pid === null) return age > illisibleMs;', 'if (pid === null) return false;'),
  m('illisible-toujours-repris', 'quand un verrou existant est repris', 'if (pid === null) return age > illisibleMs;', 'if (pid === null) return true;'),
  m('vivant-repris', 'quand un verrou existant est repris', 'return age > courtMs && !pidVivant(pid);', 'return age > courtMs;'),
  m('mort-jeune-repris', 'quand un verrou existant est repris', 'return age > courtMs && !pidVivant(pid);', 'return !pidVivant(pid);'),
  m('mort-jamais-repris', 'quand un verrou existant est repris', 'return age > courtMs && !pidVivant(pid);', 'return false;'),
  m('abandon-ignore', 'quand un verrou existant est repris', 'if (!abandonne(vu, age, { courtMs, illisibleMs, longMs })) return null;', ''),
  // le retrait
  m('retrait-sans-relecture', 'le retrait ne vole jamais', "if (fs.readFileSync(f, 'utf8') === vu) fs.unlinkSync(f);", 'fs.unlinkSync(f);'),
  m('reprise-non-exclusive', 'le retrait ne vole jamais', "fs.writeFileSync(reprise, String(process.pid), { flag: 'wx' });", 'fs.writeFileSync(reprise, String(process.pid));'),
  m('reprise-occupee-continue', 'le retrait ne vole jamais', "fs.unlinkSync(reprise); } catch (__) { /* parti entre-temps */ }\n    return;", "fs.unlinkSync(reprise); } catch (__) { /* parti entre-temps */ }"),
  m('reprise-laissee', 'le retrait ne vole jamais', '    try { fs.unlinkSync(reprise); } catch (_) { /* déjà retiré */ }\n', ''),
  m('reprise-vieille-gardee', 'le retrait ne vole jamais', 'if (Date.now() - fs.statSync(reprise).mtimeMs >= REPRISE_PERIMEE_MS) fs.unlinkSync(reprise);', ''),
  // la prise
  m('prise-erreur-avalee', 'prise et libération', "if (e.code !== 'EEXIST') throw e;", ''),
  m('prise-transitoire-levee', 'cas limites', 'if (TRANSITOIRES.has(e.code)) return null;', ''),
  m('prise-jeton-non-ecrit', 'prise et libération', 'try { fs.writeSync(fd, jeton); } catch (e) {', 'try { } catch (e) {'),
  m('prise-ecriture-ratee-gardee', 'cas limites', '      try { fs.unlinkSync(f); } catch (_) { /* rien */ }\n      throw e;', '      throw e;'),
  m('jeton-constant', 'prise et libération', "jeton: crypto.randomBytes(6).toString('hex')", "jeton: 'constant'"),
  m('lecture-perdue-leve', 'cas limites', '} catch (_) { continue; } // rendu entre-temps : nouvel essai', '} catch (_) { return null; }'),
  m('lp-ignore-prise', 'prise et libération', 'const f = lp(chemin);\n  const jeton', 'const f = chemin;\n  const jeton'),
  m('lp-ignore-rendre', 'prise et libération', 'const f = lp(chemin);\n  for (let i = 0; i < ESSAIS_LECTURE; i++) {', 'const f = chemin;\n  for (let i = 0; i < ESSAIS_LECTURE; i++) {'),
  // la libération
  m('liberation-aveugle', 'prise et libération', "if (fs.readFileSync(f, 'utf8') === jeton) fs.unlinkSync(f);\n      return;", 'fs.unlinkSync(f);\n      return;'),
  m('liberation-omise', 'prise et libération', "if (fs.readFileSync(f, 'utf8') === jeton) fs.unlinkSync(f);\n      return;", 'return;'),
  m('liberation-sans-reessai', 'cas limites', 'const ESSAIS_LECTURE = 4;', 'const ESSAIS_LECTURE = 1;'),
  m('liberation-transitoire-ignoree', 'cas limites', 'if (!TRANSITOIRES.has(e.code) || i === ESSAIS_LECTURE - 1) return; // déjà rendu, ou à un autre : rien à faire', 'return;'),
];

executer({
  source: path.join(LIB, 'verrou-sur.js'),
  banc: path.join(__dirname, '..', 'verrou-sur.test.js'),
  variable: 'VERROU_SUR_TESTE',
  mutations: MUTATIONS,
  argv: process.argv.slice(2),
}).then(code => { process.exitCode = code; });
