'use strict';
// Lecture d'une ligne de commande shell : y a-t-il un VRAI `git commit`, et dans quel dépôt ?
// Utilisé par le noyau du fichier contexte (preuve par message de commit), par le journal des commits et par la garde
// de sécurité (rappel avant commit).

const os = require('os');
const path = require('path');
const cs = require('./commande-securite.js');

// Masque le contenu des chaînes "..." et '...' SANS changer les index (remplacé par des espaces) : un
// `rg "git commit"` ou un `echo "cd x && git commit"` ne doit jamais passer pour un commit.
function maskQuotedSegments(value) {
  const source = [...String(value)];
  const masked = [...source];
  let quote = '';
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (!quote) {
      if (char === '"' || char === "'") quote = char;
      continue;
    }
    if (char === quote) {
      let backslashes = 0;
      for (let j = i - 1; j >= 0 && source[j] === '\\'; j--) backslashes++;
      const escaped = (quote === '"' && (backslashes % 2 === 1 || source[i - 1] === '`')) ||
        (quote === "'" && source[i + 1] === "'");
      if (!escaped) {
        quote = '';
        continue;
      }
    }
    masked[i] = ' ';
  }
  return masked.join('');
}

const RE_COMMIT_SIMPLE = /(?:^|&&|\|\||[;\r\n])\s*(?:&\s*)?git\s+(?:-C\s+(?:"[^"]*"|'[^']*'|[^\s"']+)\s+|-c\s+\S+\s+|--git-dir=\S+\s+|--work-tree=\S+\s+)*commit\b/i;

// Première résolution : `git -C <chemin>` d'abord, sinon un `cd <chemin> &&` en tête de commande, sinon `hookCwd`.
// `--amend` n'importe où dans la commande : pas un nouveau travail à journaliser. Elle reste calculée telle quelle :
// la garde ne perd aucune cible qu'elle vérifiait déjà.
function cibleSimple(texte, hookCwd) {
  const masked = maskQuotedSegments(texte); // ancre-mutation:citation
  const m = masked.match(RE_COMMIT_SIMPLE);
  if (!m) return { isCommit: false };
  if (/--amend\b/i.test(texte)) return { isCommit: false };
  const gitOffset = m[0].search(/\bgit\b/i);
  const gitStart = m.index + gitOffset;
  const prefix = texte.slice(gitStart, m.index + m[0].length);
  const mC = prefix.match(/git\s+-C\s+(?:"([^"]+)"|'([^']+)'|([^\s"']+))/i);
  const mCd = texte.match(/^\s*cd\s+(?:"([^"]+)"|'([^']+)'|([^\s"'&;]+))\s*&&/);
  const target = mC ? (mC[1] || mC[2] || mC[3]) : (mCd ? (mCd[1] || mCd[2] || mCd[3]) : null);
  const gitCwd = target ? path.resolve(hookCwd, target) : hookCwd;
  return { isCommit: true, gitCwd };
}

// ---------------------------------------------------------------------------
// Dossier RÉEL d'un commit : la commande est suivie segment par segment (cd, chdir, sl, Set-Location, pushd,
// Push-Location, popd, Pop-Location, sous-shells entre parenthèses, variables affectées à un chemin écrit, `git -C`
// cumulés, commit après un tube ou dans un bloc). Sans ce suivi, `Set-Location x; git commit` visait un autre dépôt
// que celui dont la garde lisait l'index. Un dossier qu'on ne peut pas lire (variable calculée, expression) est
// signalé : la garde refuse alors le commit, avec la façon de l'écrire.

const VALEUR = String.raw`(?:"[^"]*"|'[^']*'|[^\s"']+)`;
const OPTIONS_GIT = String.raw`(?:-C\s+${VALEUR}\s+|-c\s+${VALEUR}\s+|--git-dir=${VALEUR}\s+|--work-tree=${VALEUR}\s+|--no-pager\s+|--no-optional-locks\s+|-P\s+)`;
const RE_COMMIT = new RegExp(String.raw`^(?:[A-Za-z_]\w*=\S*\s+)*git\s+(${OPTIONS_GIT}*)commit(?![\w-])`, 'id');
const RE_DOSSIER = /^(cd|chdir|sl|set-location|pushd|push-location)(?![\w-])(?:\s+-(?:passthru|literalpath|path)(?![\w-]))*(?:\s+\/d(?=\s+[^\s<>]))?(?:\s+("[^"]*"|'[^']*'|[^\s"'<>]+))?/id;
const RE_RETOUR = /^(?:popd|pop-location)(?![\w-])/i;
const RE_AFFECTATION_PS = /^\$(?:(?:script|global|local):)?([A-Za-z_]\w*)\s*=(?!=)\s*([\s\S]*)$/d;
const RE_AFFECTATION_SH = /^(?:export\s+)?([A-Za-z_]\w*)=("[^"]*"|'[^']*'|[^\s"']*)\s*$/d;

// Un ajout à l'index et un commit dans la MÊME commande échappent au rappel avant commit : il lit l'index avant
// l'ajout. La garde refuse cette commande (réglage `checklist.refuserAjoutEtCommit`).
const RE_INDEX = new RegExp(String.raw`^(?:[A-Za-z_]\w*=\S*\s+)*git\s+${OPTIONS_GIT}*(?:(?:add|stage|rm|mv|update-index)(?![\w-])|apply(?![\w-])[\s\S]*?\s--(?:cached|index)(?![\w-])|restore(?![\w-])[\s\S]*?\s--staged(?![\w-]))`, 'i');

// Arguments d'un `git commit` qui ajoutent eux-mêmes des fichiers : -a/--all, -i/--include, -o/--only, -p/--patch,
// --interactive, --pathspec-from-file, ou un chemin écrit (avec ou sans `--`). Les options qui prennent une valeur
// (m, F, C, c, t et leurs formes longues) la consomment ; S et u n'ont qu'une valeur collée.
function ajouteAuCommit(reste) {
  const mots = String(reste || '').match(/"[^"]*"|'[^']*'|[^\s"']+/g) || [];
  for (let i = 0; i < mots.length; i++) {
    const mot = mots[i];
    if (!/^["']/.test(mot) && /[<>]/.test(mot)) break; // redirection : fin des arguments
    if (mot === '--') return i + 1 < mots.length;
    if (/^--(?:all|include|only|patch|interactive|pathspec-from-file)(?![\w-])/.test(mot)) return true;
    if (/^--(?:message|file|reuse-message|reedit-message|fixup|squash|author|date|template|cleanup|trailer)$/.test(mot) || mot.endsWith('=')) { i++; continue; }
    if (mot === '-' || mot.startsWith('--')) continue;
    if (/^-[A-Za-z]/.test(mot)) {
      for (let k = 1; k < mot.length; k++) {
        if ('aiop'.includes(mot[k])) return true;
        if ('mFCct'.includes(mot[k])) { if (k === mot.length - 1) i++; break; }
        if ('Su'.includes(mot[k])) break;
      }
      continue;
    }
    return true; // chemin écrit après commit
  }
  return false;
}

// Valeur d'une affectation : le chemin écrit, ou null si elle est calculée.
function valeurEcrite(brut) {
  const v = brut.trim();
  let m = /^'([^']*)'$/.exec(v);
  if (m) return m[1];
  m = /^"([^"$`]*)"$/.exec(v) || /^([^\s"'$`()]+)$/.exec(v);
  return m ? m[1] : null;
}

// Chemin désigné par un argument, relatif à `base` ; null si on ne peut pas le lire.
function resoudreDossier(brut, variables, base) {
  let v = String(brut || '').trim();
  const entre = /^(["'])([\s\S]*)\1$/.exec(v);
  const litteral = Boolean(entre && entre[1] === "'");
  if (entre) v = entre[2];
  if (!litteral) {
    const mv = /^\$\{?([A-Za-z_]\w*)\}?$/.exec(v);
    if (mv && mv[1].toLowerCase() !== 'home') {
      v = variables.get(mv[1].toLowerCase());
      if (v === undefined || v === null) return null;
    }
    v = v.replace(/^\$(?:\{?HOME\}?|env:USERPROFILE)(?=[\\/]|$)/i, () => os.homedir());
    if (/[$`]/.test(v)) return null;
  }
  if (v === '~' || /^~[\\/]/.test(v)) v = os.homedir() + v.slice(1);
  if (process.platform === 'win32') v = v.replace(/^\/([A-Za-z])(?=\/|$)/, (_, lettre) => lettre.toUpperCase() + ':/');
  if (!v || v === '-' || /[*?]/.test(v)) return null;
  if (path.isAbsolute(v)) return path.resolve(v);
  return base === null ? null : path.resolve(base, v);
}

function segments(masque) {
  const liste = [];
  let debut = 0;
  for (let i = 0; i <= masque.length; i++) {
    const c = masque[i];
    if (c === '{' && masque[i - 1] === '$') { const fin = masque.indexOf('}', i); if (fin > i) { i = fin; continue; } }
    if (i === masque.length || /[;\r\n|&(){}]/.test(c)) {
      liste.push({ debut, fin: i, apres: c || '' });
      debut = i + 1;
    }
  }
  return liste;
}

// Le texte sans le corps des here-documents et des here-strings PowerShell (un message de commit multi-ligne), remplacé
// par des espaces : les index et la longueur restent ceux de la commande. Leur contenu est du texte, jamais des
// chemins ni des commandes, sauf quand la ligne qui l'annonce nomme un interpréteur (alors la lecture des mots ne
// le saute pas et il reste lu). Une commande que la lecture des mots refuse (guillemet jamais fermé) est rendue telle
// quelle : la garde la refuse par ailleurs.
function sansCorps(texte) {
  const corps = [];
  try { cs.lireMots(texte, { corps }); } catch (_) { return texte; }
  let sortie = '';
  let position = 0;
  for (const [debut, fin] of corps.sort((a, b) => a[0] - b[0])) {
    sortie += texte.slice(position, debut) + ' '.repeat(fin - debut);
    position = fin;
  }
  return sortie + texte.slice(position);
}

function suivreCommande(cmd, hookCwd) {
  const masque = maskQuotedSegments(cmd);
  const variables = new Map();
  const emplacements = [];
  const sousShells = [];
  const cibles = [];
  let courant = hookCwd;
  let illisible = false;
  let indexModifie = false;
  let ajoutEtCommit = false;
  for (const s of segments(masque)) {
    const brutMasque = masque.slice(s.debut, s.fin);
    const decalage = brutMasque.length - brutMasque.trimStart().length;
    const m = brutMasque.slice(decalage).trimEnd();
    const original = cmd.slice(s.debut + decalage, s.debut + decalage + m.length);
    const groupe = (res, n) => (res.indices[n] ? original.slice(res.indices[n][0], res.indices[n][1]) : undefined);
    let r;
    if ((r = RE_COMMIT.exec(m))) {
      if (!/--amend(?![\w-])/i.test(m)) {
        let base = courant;
        const options = groupe(r, 1) || '';
        const reC = new RegExp(String.raw`(?:^|\s)-C\s+(${VALEUR})`, 'g');
        let c;
        while ((c = reC.exec(options))) base = resoudreDossier(c[1], variables, base);
        if (base === null) illisible = true; // ancre-mutation:commit-illisible
        else cibles.push(base); // ancre-mutation:commit-cible-suivie
        if (indexModifie || ajouteAuCommit(original.slice(r[0].length))) ajoutEtCommit = true; // ancre-mutation:commit-ajout-meme-commande
      }
    } else if (RE_INDEX.test(m)) {
      indexModifie = true; // ancre-mutation:commit-index-modifie
    } else if (RE_RETOUR.test(m)) {
      if (emplacements.length) courant = emplacements.pop(); // ancre-mutation:commit-retour
    } else if ((r = RE_DOSSIER.exec(m))) {
      const empile = /^push/i.test(r[1]);
      if (empile) emplacements.push(courant);
      const argument = groupe(r, 2);
      if (argument === undefined) courant = empile ? null : os.homedir();
      else courant = resoudreDossier(argument, variables, courant); // ancre-mutation:commit-changement-de-dossier
    } else if ((r = RE_AFFECTATION_PS.exec(m)) || (r = RE_AFFECTATION_SH.exec(m))) {
      variables.set(r[1].toLowerCase(), valeurEcrite(groupe(r, 2) || ''));
    }
    if (s.apres === '(') sousShells.push(courant);
    else if (s.apres === ')' && sousShells.length) courant = sousShells.pop(); // ancre-mutation:commit-sous-shell
  }
  return { cibles, illisible, ajoutEtCommit };
}

// Dit si `cmd` contient un vrai segment `git commit` (pas une citation) et résout les dossiers visés. `gitCwd` garde
// la première résolution (lue aussi par le noyau du fichier contexte et par le journal des commits) ; `cibles` ajoute
// les dossiers suivis, sans doublon ; `illisible` signale un commit dont le dossier ne peut pas être lu ;
// `ajoutEtCommit` signale un ajout à l'index dans la même commande que le commit. `--amend` est exclu : l'index est
// déjà figé plus tôt.
function resolveCommitTarget(cmd, hookCwd) {
  const texte = String(cmd);
  const simple = cibleSimple(texte, hookCwd);
  const suivi = suivreCommande(sansCorps(texte), hookCwd); // ancre-mutation:commit-corps-masques
  if (!simple.isCommit && !suivi.cibles.length && !suivi.illisible) return { isCommit: false };
  const cibles = [...new Set([...(simple.isCommit ? [simple.gitCwd] : []), ...suivi.cibles])];
  return { isCommit: true, gitCwd: simple.isCommit ? simple.gitCwd : hookCwd, cibles, illisible: suivi.illisible, ajoutEtCommit: suivi.ajoutEtCommit };
}

module.exports = { maskQuotedSegments, resolveCommitTarget };
