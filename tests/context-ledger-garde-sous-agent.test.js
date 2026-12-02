'use strict';
// Bancs de la garde de la liste pour un sous-agent : le nom « context-ledger » n'est un appel que si c'est le script que node
// lance (ou un code ou un module préchargé qui le nomme). Constat réel : des commandes d'un sous-agent refusées alors qu'aucune
// n'appelait la liste, dont
//   node comparer.js <noyau d'une sauvegarde> <noyau d'un autre dépôt>      (le nom n'est qu'un ARGUMENT)
// Le noyau chargé par un code en ligne (node -e, -p), ou par un module préchargé, reste refusé : il écrit par défaut dans la vraie
// liste, et la garde ne sait pas prouver le contraire.
// Sans modèle, jamais dans la vraie maison : le hook ne fait ici que juger une commande (aucune écriture).
// Lancement : node --test tests/context-ledger-garde-sous-agent.test.js
// CONTEXT_LEDGER_HOOK : script à tester (défaut : ../scripts/claude/context-ledger.js) ; son noyau est ../lib/ par rapport à lui.
// Le nom du noyau est écrit « N » (construit) : la garde en service refuse un nom de noyau passé en argument.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const HOOK = process.env.CONTEXT_LEDGER_HOOK || path.join(__dirname, '..', 'scripts', 'claude', 'context-ledger.js');
const EN_MUTATION = process.env.CONTEXT_LEDGER_EN_MUTATION === '1';
const RUN = path.join(os.tmpdir(), 'aml-tests', 'garde-sous-agent', `${EN_MUTATION ? 'mut' : 'run'}-${Date.now()}-${process.pid}`);
const MAISON = path.join(RUN, 'maison'); // faux dossier personnel : la liste y est dans .agent-memory-ledger/contexte
const OUTILS = path.join(MAISON, 'outils');
const N = 'context-ledger' + '-core.js';
const CLI = 'context-ledger' + '.js';
const slash = p => p.replace(/\\/g, '/');

fs.mkdirSync(RUN, { recursive: true });
fs.mkdirSync(path.join(MAISON, '.agent-memory-ledger', 'contexte'), { recursive: true });
fs.mkdirSync(OUTILS, { recursive: true });

// Juge une commande Bash d'un sous-agent (agent_id) : true si la garde la refuse. env : variables propres à l'appel.
function refusee(command, { cwd = RUN, env = {}, agent_id = 'a42' } = {}) {
  const e = { ...process.env, CONTEXT_LEDGER_BUDGET_MS: '600000', USERPROFILE: MAISON, HOME: MAISON };
  for (const k of ['CONTEXT_LEDGER_HOOK', 'CONTEXT_LEDGER_EN_MUTATION', 'CONTEXT_LEDGER_DIR', 'AGENT_MEMORY_LEDGER_HOME', 'NODE_TEST_CONTEXT']) delete e[k];
  Object.assign(e, env);
  const input = { hook_event_name: 'PreToolUse', session_id: 's-garde', cwd, tool_name: 'Bash', tool_input: { command } };
  if (agent_id) input.agent_id = agent_id;
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(input), encoding: 'utf8', env: e, timeout: 120000, windowsHide: true });
  assert.equal(r.status, 0, `le hook sort en code ${r.status} : ${r.stderr}`);
  const j = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  const refus = !!(j && j.hookSpecificOutput && j.hookSpecificOutput.permissionDecision === 'deny');
  return { refus, raison: refus ? j.hookSpecificOutput.permissionDecisionReason : '' };
}
const permise = (c, o) => { const r = refusee(c, o); assert.equal(r.refus, false, `devait passer : ${c}\n${r.raison}`); };
const refuse = (c, o) => { const r = refusee(c, o); assert.equal(r.refus, true, `devait être refusée : ${c}`); return r.raison; };

test('les commandes où le nom du noyau n\'est qu\'un ARGUMENT d\'un autre script passent', () => {
  const sauvegarde = 'C:/travail/sauvegarde/lib/' + N + '.bak';
  const autreCopie = 'C:/travail/depot/scripts/lib/' + N;
  permise(`cd "${slash(RUN)}" && node comparer.js "${sauvegarde}" "${autreCopie}" > sorties.txt 2>&1; wc -l sorties.txt; head -c 9000 sorties.txt`);
  permise(`cd "${slash(RUN)}" && node comparer.js "${sauvegarde}" "${autreCopie}"`);
  permise(`cd "${slash(RUN)}" && node comparer.js src/noyau-avant.js "${autreCopie}"`);
  // Variantes sans changement de dossier, avec options de node connues.
  permise(`node --no-warnings comparer.js a "${autreCopie}"`);
  permise(`node --max-old-space-size=4096 "mon script.js" "${autreCopie}"`);
});

test('un code en ligne qui reçoit le nom du noyau en ARGUMENT reste refusé : il peut le charger sans le nommer', () => {
  // Avec -e ou -p, les mots qui suivent le code sont ses arguments ; le code peut charger celui qui porte le nom du noyau
  // (require du premier argument) sans jamais le nommer.
  const autre = 'C:/travail/depot/scripts/lib/' + N;
  refuse(`node -e "require(process.argv[1])" "${autre}"`);
  refuse(`node -p "require(process.argv[1]).racine()" ${autre}`);
  refuse(`node -e "console.log(1)" -- "${autre}"`);
  refuse(`cd "${slash(RUN)}" && node --eval "require(process.argv[1])" ./${CLI}`);
  // Sans le nom du noyau parmi ses arguments, un code en ligne sans rapport passe.
  permise('node -e "console.log(process.argv.length)" autre-fichier.js');
});

test('un code en ligne ou un module préchargé qui NOMME le noyau reste refusé, y compris pour le noyau d\'un autre dépôt', () => {
  const depot = slash(path.join(MAISON, 'depot'));
  refuse(`cd "${depot}" && node -e "const c=require('./scripts/lib/${N}'); console.log(typeof c.texteDeMachine)"`);
  refuse(`node -p "Object.keys(require('${depot}/scripts/lib/${N}')).length"`);
  refuse(`cd "${slash(path.join(MAISON, 'depot', 'scripts'))}" && node -e "require('./lib/context-ledger-core')"`);
  refuse(`node -e "var a = 1; require('${depot}/scripts/lib/${N}')"`, {});
});

test('voisines qui restent refusées : la CLI de la liste, le script lancé, le code ou le module préchargé qui nomme le noyau', () => {
  const R = slash(OUTILS);
  refuse(`node "${R}/${CLI}" ajouter --projet x "y"`);
  refuse(`node ${R}/${CLI} etat --projet x C-0001 ouvert`);
  refuse(`cd ${R} && node context-ledger ajouter --projet x "y"`);
  refuse(`node ${R}/lib/${N}`);
  refuse(`node -e "require('${R}/lib/${N}').ajouterLigne({projet:'x',agent:'claude',texte:'y'})"`);
  refuse(`node -r ./${N} comparer.js`);
  refuse(`node --require ${R}/lib/${N} comparer.js`);
  refuse(`node --require=./${N} comparer.js`);
  refuse(`node --import ./lib/${N} comparer.js`);
  refuse(`node --test ${R}/lib/${N} ${R}/${CLI}`);
  refuse(`node --test comparer.test.js ${R}/${CLI}`);
  // Une option inconnue peut prendre une valeur : le script n'est alors pas celui qu'on croit.
  refuse(`node --option-inconnue valeur ${R}/${CLI} ajouter --projet x "y"`);
  // Substitution ou joker à la place du script : on ne sait pas lequel sera lancé.
  refuse(`node $(echo ${CLI}) ajouter --projet x "y"`);
  // Une CLI lancée après un script sans rapport, dans la même commande.
  refuse(`node comparer.js a ${N}; node ${R}/${CLI} ajouter --projet x "y"`);
  refuse(`node comparer.js a ${N} && node ${R}/${CLI} sans-travail --projet x M-0001 "r"`);
  // Guillemet non fermé : la commande n'est pas lisible.
  refuse(`bash -c "node ${R}/${CLI} ajouter --projet x y"`);
  // Le point-virgule d'un code entre guillemets ne cache pas le nom du noyau.
  refuse(`node -e "var a = 1; require('${R}/lib/${N}')"`);
});

test('autres lanceurs que node : forme large, le nom où qu\'il soit reste refusé', () => {
  refuse(`bun comparer.js ${N}`);
  refuse(`deno run comparer.js x ${N}`);
  refuse(`npx tsx comparer.ts ${N}`);
});

test('ce qui touche la vraie racine reste refusé, même quand le nom du noyau n\'est qu\'un argument', () => {
  const racine = slash(path.join(MAISON, '.agent-memory-ledger', 'contexte'));
  refuse(`cd ${racine} && node comparer.js x ${N}`);
  refuse(`node comparer.js ${racine}/x.md ${N}`);
  refuse(`node -e "require('fs').writeFileSync('${racine}/x.md','')"`);
});

test('le refus d\'un sous-agent dit comment lancer les bancs ou un script qui reçoit le nom du noyau', () => {
  const raison = refuse(`node ${slash(OUTILS)}/${CLI} ajouter --projet x "y"`);
  assert.match(raison, /^Seul l'orchestrateur écrit dans le fichier contexte\./);
  assert.match(raison, /Pour lancer les bancs ou un script qui reçoit le nom du noyau en argument/);
  assert.match(raison, /node --test <fichier de test>/);
  assert.match(raison, /Charger le noyau lui-même \(`node -e`, `-p`, `-r`, `--require`, `--import`\) reste refusé/);
});

test('l\'agent principal (sans agent_id) n\'est pas concerné : sa CLI passe, comme avant', () => {
  permise(`node ${slash(OUTILS)}/${CLI} ajouter --projet x "y"`, { agent_id: null });
});

// ------------------------------------------------------------------ preuves par mutation
// Chaque mutation retire UNE condition dans une copie de l'adaptateur et de son noyau ; le banc, relancé sur la copie, doit
// rougir. Une ancre est un commentaire « ancre-mutation:<nom> » : la ligne qui le porte est remplacée.
const NOYAU = 'lib/context-ledger-core.js';
const MUTATIONS = [
  ['cli-autre-lanceur', NOYAU, '    if (false) return true;'],
  ['cli-prechargement', NOYAU, '      if (false) return { appel: true };'],
  ['cli-option-inconnue', NOYAU, '    }'],
  ['cli-script-vise', NOYAU, '    if (false) return { appel: true };'],
  ['cli-argument-du-code', NOYAU, '    // MUTATION : les arguments d\'un code en ligne ne sont plus regardés'],
  ['cli-code-en-ligne', NOYAU, '    // MUTATION : le code d\'un -e ou -p qui nomme le noyau n\'est plus un appel'],
];

function copieMutee(nom, fichierRel, ancre, remplacement) {
  // Copie du dossier scripts/ du dépôt (l'adaptateur et son noyau) ; fichierRel est relatif à ce dossier.
  const src = path.join(path.dirname(HOOK), '..');
  const dest = path.join(RUN, 'mutations', nom, 'scripts');
  for (const d of ['claude', 'lib']) fs.mkdirSync(path.join(dest, d), { recursive: true });
  fs.copyFileSync(path.join(src, 'claude', 'context-ledger.js'), path.join(dest, 'claude', 'context-ledger.js'));
  for (const f of fs.readdirSync(path.join(src, 'lib'))) {
    if (fs.statSync(path.join(src, 'lib', f)).isFile()) fs.copyFileSync(path.join(src, 'lib', f), path.join(dest, 'lib', f));
  }
  if (ancre) {
    const cible = path.join(dest, fichierRel);
    const lignesFichier = fs.readFileSync(cible, 'utf8').split('\n');
    const marque = `ancre-mutation:${ancre}`;
    const porte = l => { const k = l.indexOf(marque); return k >= 0 && !/[\w-]/.test(l[k + marque.length] || ''); };
    assert.equal(lignesFichier.filter(porte).length, 1, `ancre ${ancre} : une seule ligne attendue dans ${fichierRel}`);
    lignesFichier[lignesFichier.findIndex(porte)] = remplacement;
    fs.writeFileSync(cible, lignesFichier.join('\n'));
  }
  return path.join(dest, 'claude', 'context-ledger.js');
}

function relancer(hookCopie) {
  const env = { ...process.env, CONTEXT_LEDGER_HOOK: hookCopie, CONTEXT_LEDGER_EN_MUTATION: '1' };
  delete env.CONTEXT_LEDGER_DIR;
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', '--test-reporter=tap', __filename], { env, encoding: 'utf8', timeout: 1200000, windowsHide: true });
}

test('mutation : chaque condition de la garde précise retirée rend le banc rouge', { skip: EN_MUTATION }, () => {
  const temoin = relancer(copieMutee('temoin'));
  assert.equal(temoin.status, 0, 'la copie non mutée doit être verte :\n' + temoin.stdout);
  const survivantes = [];
  for (const [ancre, fichier, remplacement] of MUTATIONS) {
    const r = relancer(copieMutee(ancre, fichier, ancre, remplacement));
    if (r.status === 0 || !/^not ok \d+ - /m.test(r.stdout)) survivantes.push(ancre);
  }
  assert.deepEqual(survivantes, [], 'mutations restées vertes');
});
