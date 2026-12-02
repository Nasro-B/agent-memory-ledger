'use strict';
// Banc du dossier RÉEL d'un commit (scripts/lib/commande-git.js) et des deux refus qui en dépendent dans la garde de
// sécurité (scripts/gardes/securite.js) : le rappel avant commit doit s'appliquer au dépôt où le commit aura
// réellement lieu, quelle que soit la façon de le désigner (git -C, cd, Set-Location, Push-Location, variable,
// sous-shell), et un ajout à l'index dans la même commande que le commit est refusé, parce que le rappel lit l'index
// avant l'ajout. Sur de VRAIS dépôts git temporaires, avec la vraie garde. Sans modèle.
// Lancement : node --test tests/gardes-commit-cible.test.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');
const { creerMonde } = require('./aide-gardes.js');

const m = creerMonde('commit-cible');
const securite = require(m.scripts('gardes', 'securite.js'));
const { resolveCommitTarget } = require(m.scripts('lib', 'commande-git.js'));
const MAISON = m.maison();
const RAPPEL = /COMMIT REFUSE : rappel avant commit/;
const AJOUT = /COMMIT REFUSE - ajout et commit dans la même commande/;
const ILLISIBLE = /COMMIT REFUSE - dossier du commit illisible/;

const hors = path.join(m.run, 'hors');
fs.mkdirSync(hors, { recursive: true });
// Un dépôt dont le diff préparé touche une catégorie du rappel (migrations), et un dépôt sans catégorie touchée.
// Une confirmation du rappel vaut pour le diff préparé d'UN dépôt : un test qui doit voir le refus prend un dépôt neuf.
const depotMigration = nom => {
  const d = m.depot(nom);
  m.preparer(d, 'supabase/migrations/20260101000000_essai.sql', 'select 1;\n');
  return d;
};
const depot = depotMigration('avec migration');
const simple = m.depot('simple');
m.preparer(simple, 'notes.txt', 'rien\n');

const avant = p => p.replace(/\\/g, '/');
const msys = p => avant(p).replace(/^([A-Za-z]):/, (_, l) => '/' + l.toLowerCase());

function decider(commande, cwd = hors, o = {}) {
  const charge = { hook_event_name: 'PreToolUse', tool_name: o.agent === 'codex' ? 'exec_command' : 'Bash', cwd, tool_input: { command: commande, cmd: commande } };
  if (o.sousAgent) { charge.agent_id = 'sous-agent-essai'; charge.session_id = 'session-essai'; }
  const r = m.avecMaison(o.maison || MAISON, () => securite.executer(JSON.stringify(charge), { agent: o.agent || 'claude' }));
  const h = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : {};
  return { decision: h.permissionDecision || 'allow', raison: h.permissionDecisionReason || h.additionalContext || '' };
}
function bloque(commande, cwd, motif = RAPPEL, o = {}) {
  const r = decider(commande, cwd, o);
  assert.equal(r.decision, 'deny', `devait refuser : ${commande} (${r.raison.slice(0, 200)})`);
  assert.match(r.raison, motif, commande);
}
function passe(commande, cwd, o = {}) {
  const r = decider(commande, cwd, o);
  assert.equal(r.decision, 'allow', `devait laisser passer : ${commande} (${r.raison.slice(0, 200)})`);
}

test('commit-cible : git -C avec un chemin écrit : refus (comportement conservé)', () => {
  bloque(`git -C "${depot}" commit -m x`);
});

test('commit-cible : cd puis && : refus (comportement conservé)', () => {
  bloque(`cd "${avant(depot)}" && git commit -m x`);
  bloque(`cd "${path.basename(depot)}" && git commit -m x`, m.run);
});

test('commit-cible : Set-Location, sl et pushd puis commit : refus', () => {
  bloque(`Set-Location '${depot}'; git commit -m x`);
  bloque(`Set-Location -LiteralPath "${depot}"; git commit -F msg.txt`);
  bloque(`sl "${depot}"\ngit commit -m x`);
  bloque(`pushd "${avant(depot)}"; git commit -m x`);
});

test('commit-cible : Push-Location puis commit : refus, et Pop-Location revient au dossier de départ', () => {
  bloque(`Push-Location "${depot}"; git commit -m x; Pop-Location`);
  passe(`Push-Location "${depot}"; Pop-Location; git commit -m x`, simple);
});

test('commit-cible : git -C avec une variable affectée à un chemin écrit : refus', () => {
  bloque(`$d = '${depot}'; git -C $d commit -m x`);
  bloque(`d="${avant(depot)}"; cd "$d" && git commit -m x`);
  passe(`$s = '${simple}'; git -C $s commit -m x`);
});

test('commit-cible : commit après un tube ou dans un bloc : refus', () => {
  bloque(`echo message | git -C "${depot}" commit -F -`);
  bloque(`if ($true) { git -C "${depot}" commit -m x }`);
});

test('commit-cible : chemin de style Git Bash : refus', { skip: process.platform !== 'win32' }, () => {
  bloque(`cd "${msys(depot)}" && git commit -m x`);
});

test('commit-cible : un sous-shell ne déplace pas le dossier du commit qui suit', () => {
  bloque(`cd "${avant(depot)}"; (cd "${avant(simple)}" && ls); git commit -m x`);
  passe(`(cd "${avant(depot)}" && ls) && git -C "${simple}" commit -m x`);
  bloque(`(cd "${avant(simple)}" && ls) && git commit -m x`, depot);
});

test('commit-cible : dossier illisible : refus avec la façon d\'écrire le chemin', () => {
  bloque(`$d = Join-Path $x 'y'; git -C $d commit -m x`, hors, ILLISIBLE);
  bloque('Set-Location $env:TEMP; git commit -m x', hors, ILLISIBLE);
  bloque('git -C "$(pwd)" commit -m x', hors, ILLISIBLE);
});

test('commit-cible : un -C écrit reste lisible malgré une variable calculée ailleurs', () => {
  passe(`$x = Get-Date; git -C "${simple}" commit -m x`);
});

test('commit-cible : dépôt sans catégorie, amend, citation et lecture seule : autorisés', () => {
  passe(`git -C "${simple}" commit -m x`);
  passe(`Set-Location '${simple}'; git commit -m x`);
  passe(`git -C "${depot}" commit --amend -m x`);
  passe('echo "git commit -m x"', depot);
  passe(`git -C "${simple}" commit -m "Set-Location '${depot}'"`);
  passe(`git -C "${depot}" status --short`);
});

test('commit-cible : ajout et commit dans la même commande : refus', () => {
  bloque(`git -C "${simple}" add -A; git -C "${simple}" commit -m x`, hors, AJOUT);
  bloque(`cd "${avant(simple)}" && git add notes.txt && git commit -m x`, hors, AJOUT);
  bloque(`git -C "${simple}" rm -q notes.txt; git -C "${simple}" commit -m x`, hors, AJOUT);
  bloque(`git -C "${simple}" commit -am x`, hors, AJOUT);
  bloque(`git -C "${simple}" commit -a -m x`, hors, AJOUT);
  bloque(`git -C "${simple}" commit --all -m x`, hors, AJOUT);
  bloque(`git -C "${simple}" commit -m x -i notes.txt`, hors, AJOUT);
  bloque(`git -C "${simple}" commit -m x -- notes.txt`, hors, AJOUT);
  bloque(`git -C "${simple}" commit notes.txt -m x`, hors, AJOUT);
});

test('commit-cible : valeurs d\'options et redirections ne sont pas des chemins ajoutés', () => {
  passe(`git -C "${simple}" commit -F "dossier avec espace/msg.txt"`);
  passe(`git -C "${simple}" commit --message="a b"`);
  passe(`git -C "${simple}" commit -qm "x y"`);
  passe(`git -C "${simple}" commit -m x 2>$null`);
  passe(`git -C "${simple}" commit -m x --author "Nom <nom@exemple.test>"`);
  passe(`git -C "${simple}" commit -F -`);
});

test('commit-cible : ajout seul, commit seul, citation et options à valeur : autorisés', () => {
  passe(`git -C "${simple}" add notes.txt`);
  passe(`git -C "${simple}" commit -m "git add . puis commit -a"`);
  passe(`git -C "${simple}" commit -mfix`);
  passe(`git -C "${simple}" commit -F msg.txt`);
  passe(`git -C "${simple}" commit --allow-empty -m x`);
  passe(`git -C "${simple}" commit -m x 2>&1`);
  passe(`git -C "${simple}" status; git -C "${simple}" commit -m x`);
});

test('commit-cible : le corps d\'un here-string ou d\'un here-document n\'est jamais lu comme des chemins ni des commandes', () => {
  // Un message de commit multi-ligne (apostrophes, mots de commandes) passe tel quel, avec ou sans dépôt nommé.
  passe(`git -C "${simple}" commit -m @'\nl'ordre du message\n'@`);
  passe(`git -C "${simple}" commit -m @'\nrappel : git add notes.txt puis Set-Location ailleurs\n'@`);
  passe(`git -C "${simple}" commit -F - <<'FIN'\ngit add notes.txt\ncd ailleurs\nFIN\n`);
  passe(`git -C "${simple}" commit -m "$(cat <<'EOF'\nfix: git add x\nEOF\n)"`);
  // La commande qui SUIT le corps reste lue, et le corps d'un interpréteur est exécuté donc lu.
  bloque(`git -C "${simple}" commit -F - <<'FIN'\nmessage\nFIN\ngit -C "${simple}" add -A; git -C "${simple}" commit -m y\n`, hors, AJOUT);
  bloque(`bash <<'EOF'\ngit -C "${simple}" add -A\ngit -C "${simple}" commit -m x\nEOF\n`, hors, AJOUT);
});

test('commit-cible : une confirmation réelle débloque aussi le commit après Set-Location', () => {
  const r = spawnSync(process.execPath, [m.scripts('gardes', 'checklist-confirmer.js'), '--migrations=na'], { cwd: depot, encoding: 'utf8', env: m.env(MAISON), windowsHide: true, timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
  passe(`Set-Location '${depot}'; git commit -m x`);
});

test('commit-cible : réglage refuserAjoutEtCommit à faux : l\'ajout passe, jamais le dossier illisible', () => {
  const libre = m.maison({ checklist: { refuserAjoutEtCommit: false } });
  passe(`git -C "${simple}" add -A; git -C "${simple}" commit -m x`, hors, { maison: libre });
  passe(`git -C "${simple}" commit -am x`, hors, { maison: libre });
  bloque('Set-Location $env:TEMP; git commit -m x', hors, ILLISIBLE, { maison: libre });
  const neuf = depotMigration('migration libre');
  bloque(`git -C "${neuf}" add -A; git -C "${neuf}" commit -m y`, hors, RAPPEL, { maison: libre });
});

test('commit-cible : réglage mal formé : le refus est gardé et la garde le dit', () => {
  const mauvais = m.maison({ checklist: { refuserAjoutEtCommit: 'non' } });
  const r = decider(`git -C "${simple}" add -A; git -C "${simple}" commit -m x`, hors, { maison: mauvais });
  assert.equal(r.decision, 'deny');
  assert.match(r.raison, AJOUT);
  assert.match(r.raison, /refuserAjoutEtCommit/, 'l\'avertissement de réglage est dit');
});

test('commit-cible : une garde de commit éteinte ne refuse ni l\'ajout ni l\'illisible', () => {
  const eteinte = m.maison({ checklist: { actif: false } });
  passe(`git -C "${simple}" add -A; git -C "${simple}" commit -m x`, hors, { maison: eteinte });
  passe('Set-Location $env:TEMP; git commit -m x', hors, { maison: eteinte });
});

test('commit-cible : Codex : mêmes refus', () => {
  const neuf = depotMigration('migration codex');
  bloque(`Set-Location '${neuf}'; git commit -m x`, hors, RAPPEL, { agent: 'codex' });
  bloque(`git -C "${simple}" add -A; git -C "${simple}" commit -m x`, hors, AJOUT, { agent: 'codex' });
  passe(`git -C "${simple}" commit -m x`, hors, { agent: 'codex' });
});

test('commit-cible : refus d\'un sous-agent : la trace porte l\'identifiant propre à chaque règle, jamais la commande', () => {
  const dossier = path.join(m.run, 'liste-trace');
  const avantEnv = process.env.CONTEXT_LEDGER_DIR;
  process.env.CONTEXT_LEDGER_DIR = dossier;
  const neuf = depotMigration('migration trace');
  try {
    bloque(`git -C "${simple}" add -A; git -C "${simple}" commit -m x`, hors, AJOUT, { sousAgent: true });
    bloque('Set-Location $env:TEMP; git commit -m x', hors, ILLISIBLE, { sousAgent: true });
    bloque(`Set-Location '${neuf}'; git commit -m x`, hors, RAPPEL, { sousAgent: true });
  } finally {
    if (avantEnv === undefined) delete process.env.CONTEXT_LEDGER_DIR; else process.env.CONTEXT_LEDGER_DIR = avantEnv;
  }
  const brut = fs.readFileSync(path.join(dossier, '.refus-gardes', 'session-essai.jsonl'), 'utf8');
  const lignes = brut.trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(lignes.map(l => l.regles), [['commit-ajout-et-commit'], ['commit-dossier-illisible'], ['checklist-infra-avant-commit']]);
  assert.ok(!brut.includes('git -C') && !brut.includes('Set-Location'), 'la commande refusée n\'est jamais écrite dans la trace');
});

test('commit-cible : la première résolution reste celle que lisent les autres appelants', () => {
  assert.deepEqual(resolveCommitTarget('git -C "x" commit -m a', hors), { isCommit: true, gitCwd: path.resolve(hors, 'x'), cibles: [path.resolve(hors, 'x')], illisible: false, ajoutEtCommit: false });
  assert.deepEqual(resolveCommitTarget('git status', hors), { isCommit: false });
  assert.deepEqual(resolveCommitTarget('git commit --amend -m a', hors), { isCommit: false });
  assert.deepEqual(resolveCommitTarget('echo "git commit -m a"', hors), { isCommit: false });
  // Un commit que la première résolution voit aussi : elle garde son dossier, le suivi ajoute le sien.
  const double = resolveCommitTarget(`(cd "${avant(depot)}" && git commit -m a)`, hors);
  assert.equal(double.isCommit, true);
  assert.equal(double.gitCwd, hors);
  assert.deepEqual(double.cibles.map(avant), [avant(hors), avant(depot)]);
  // Un commit que SEUL le suivi reconnaît (dans un bloc) : le dossier de départ est celui de l'appelant.
  const bloc = resolveCommitTarget(`if ($true) { git -C "${avant(depot)}" commit -m a }`, hors);
  assert.equal(bloc.isCommit, true);
  assert.equal(bloc.gitCwd, hors);
  assert.deepEqual(bloc.cibles.map(avant), [avant(depot)]);
});

// ------------------------------------------------------------------ mutations

test('mutation : chaque règle du dossier réel d\'un commit, défaite dans une copie des scripts, rend son banc rouge', { skip: m.EN_MUTATION }, () => {
  const GIT = 'lib/commande-git.js';
  const SEC = 'gardes/securite.js';
  const rouge = nom => new RegExp('not ok \\d+ - commit-cible : ' + nom);
  m.mutations(__filename, '^commit-cible', [
    ['commit-illisible', '        if (false) illisible = true; // MUTATION : un dossier illisible n\'est jamais signalé', rouge('dossier illisible'), GIT, '^commit-cible : dossier illisible'],
    ['commit-cible-suivie', '        else { /* MUTATION : la cible suivie n\'est pas retenue */ }', rouge('Set-Location, sl et pushd'), GIT, '^commit-cible : Set-Location'],
    ['commit-ajout-meme-commande', '        if (false) ajoutEtCommit = true; // MUTATION : un ajout dans la même commande n\'est pas vu', rouge('ajout et commit dans la même commande'), GIT, '^commit-cible : ajout et commit'],
    ['commit-index-modifie', '      /* MUTATION : un ajout à l\'index n\'est pas retenu */', rouge('ajout et commit dans la même commande'), GIT, '^commit-cible : ajout et commit'],
    ['commit-retour', '      /* MUTATION : Pop-Location ne revient pas au dossier précédent */', rouge('Push-Location puis commit'), GIT, '^commit-cible : Push-Location'],
    ['commit-changement-de-dossier', '      else { /* MUTATION : le changement de dossier est ignoré */ }', rouge('Set-Location, sl et pushd'), GIT, '^commit-cible : Set-Location'],
    ['commit-sous-shell', '    else if (false) courant = sousShells.pop(); // MUTATION : la fin d\'un sous-shell ne rend pas le dossier', rouge('un sous-shell'), GIT, '^commit-cible : un sous-shell'],
    ['commit-corps-masques', '  const suivi = suivreCommande(texte, hookCwd); // MUTATION : le corps d\'un here-string est lu comme des commandes', rouge('le corps d.un here-string'), GIT, '^commit-cible : le corps'],
    ['refus-dossier-illisible', '        if (false) blocs.push(\'COMMIT REFUSE - dossier du commit illisible\'); // MUTATION : un dossier illisible ne fait plus refuser', rouge('dossier illisible'), SEC, '^commit-cible : dossier illisible'],
    ['refus-ajout-et-commit', '        if (false) blocs.push(\'COMMIT REFUSE - ajout et commit dans la même commande\'); // MUTATION : un ajout dans la même commande ne fait plus refuser', rouge('ajout et commit dans la même commande'), SEC, '^commit-cible : ajout et commit'],
    ['garde-sur-chaque-cible', '        const messages = new Set([cible.gitCwd].map(d => checklist.evaluer(d, cfg.checklist.categories)).filter(Boolean)); // MUTATION : seule la première résolution est vérifiée', rouge('Set-Location, sl et pushd'), SEC, '^commit-cible : Set-Location'],
    ['ajout-et-commit-reglage', '    refuserAjoutEtCommit: true, // MUTATION : le réglage est ignoré', rouge('réglage refuserAjoutEtCommit à faux'), 'lib/gardes-config.js', '^commit-cible : réglage refuserAjoutEtCommit à faux'],
  ]);
});
