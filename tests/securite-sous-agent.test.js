'use strict';
// Bancs de la garde de sécurité (scripts/gardes/securite.js) pour un SOUS-AGENT. Constat réel, relevé dans des transcripts de
// sous-agents : un sous-agent écrit une note ou une commande qui CITE en clair ce que la garde refuse (une commande de
// suppression récursive, l'option qui saute les vérifications de git) ; la garde refuse et le tour du sous-agent peut s'arrêter
// sans rapport, l'orchestrateur ne le sait pas.
// Ce banc prouve : (1) AUCUNE règle de refus n'a bougé (mêmes décisions, même texte pour l'agent principal) ;
// (2) le refus d'un sous-agent se termine par une consigne courte, et par un conseil de réécriture quand la commande
// refusée est une note ou une demande de la liste ; (3) une trace (garde, règles, sous-agent, jamais la commande) est écrite
// pour le suivi de l'orchestrateur, seulement pour un sous-agent et seulement pour un refus ; (4) la sortie d'un refus ne porte
// jamais d'ordre d'arrêt, ni pour un sous-agent ni pour l'agent principal.
// Les commandes dangereuses sont CONSTRUITES par morceaux : ce fichier ne les contient jamais en clair.
// Lancement : node --test tests/securite-sous-agent.test.js
// GARDE_SECURITE : garde à tester (défaut : ../scripts/gardes/securite.js).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const SC = process.env.GARDE_SECURITE || path.join(__dirname, '..', 'scripts', 'gardes', 'securite.js');
const EN_MUTATION = process.env.GARDE_SECURITE_EN_MUTATION === '1';
const RUN = path.join(os.tmpdir(), 'aml-tests', 'securite-sous-agent', `${EN_MUTATION ? 'mut' : 'run'}-${Date.now()}-${process.pid}`);
fs.mkdirSync(RUN, { recursive: true });

const J = (...p) => p.join('');
const RM = `${J('r', 'm')} -${J('r', 'f')} /tmp/secret-chemin-xyz`;
const RESET = ['git', 'reset', '--ha' + 'rd'].join(' ');
const CLEAN = ['git', 'clean', '-f' + 'd'].join(' ');
const FORCE = ['git', 'push', '--for' + 'ce', 'origin', 'main'].join(' ');
const NV = '--no-' + 'verify';
const COMMIT_NV = `git commit -m x ${NV}`;
const WIN = ['Remove-Item', '-Recurse', '-For' + 'ce', 'C:/tmp/zzz'].join(' ');

// [commande, décision attendue, règle attendue] : décisions de la garde avant l'ajout de la consigne et de la trace.
const CAS = [
  [RM, 'deny', 'rm-recursif-force'],
  [RESET, 'deny', 'git-reset-hard'],
  [CLEAN, 'deny', 'git-clean-force'],
  [FORCE, 'deny', 'force-push'],
  [COMMIT_NV, 'deny', 'saute-les-verifications-git'],
  [WIN, 'deny', 'suppression-recursive-windows'],
  ['wrangler deploy', 'deny', 'wrangler-sans-keep-vars'],
  ['git push origin main', 'ask', null],
  ['vercel deploy --prod', 'ask', null],
  ['ls -la', 'ok', null],
  ['git status', 'ok', null],
  ['node script.js', 'ok', null],
  [`${J('r', 'm')} -f fichier.txt`, 'ok', null],
];

function lancer(command, { agent_id, session_id = 's-sec', racine } = {}) {
  const input = { hook_event_name: 'PreToolUse', session_id, cwd: RUN, tool_name: 'Bash', tool_input: { command } };
  if (agent_id) input.agent_id = agent_id;
  const env = { ...process.env };
  // Jamais la vraie liste : sans racine donnée, la trace d'un refus va dans un dossier de ce banc ; et un réglage des gardes
  // (gardes.json) de la vraie maison n'est jamais lu : la maison est celle du banc.
  env.CONTEXT_LEDGER_DIR = racine || path.join(RUN, 'racine-par-defaut');
  env.AGENT_MEMORY_LEDGER_HOME = path.join(RUN, 'maison');
  assert.ok(!path.resolve(env.CONTEXT_LEDGER_DIR).toLowerCase().startsWith(path.join(os.homedir(), '.agent-memory-ledger').toLowerCase()));
  const r = spawnSync(process.execPath, [SC, '--agent', 'claude'], { input: JSON.stringify(input), encoding: 'utf8', env, timeout: 60000, windowsHide: true });
  let json = null;
  try { json = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch (_) { json = null; }
  const o = json && json.hookSpecificOutput;
  return { code: r.status, json, decision: o ? o.permissionDecision : 'ok', raison: o ? String(o.permissionDecisionReason || '') : '', stderr: r.stderr };
}
const racineNeuve = nom => { const d = path.join(RUN, `${nom}-${Math.random().toString(36).slice(2, 8)}`); fs.mkdirSync(d, { recursive: true }); return d; };
const trace = (racine, session = 's-sec') => {
  const f = path.join(racine, '.refus-gardes', `${session}.jsonl`);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
};

const CONSIGNE = ' | CONSIGNE SOUS-AGENT : ne contourne pas ce refus ; ne cite pas en clair ce que la garde refuse (décris-le en mots, ou écris-le dans un fichier avec l\'outil de fichier) ; continue ta mission et dis ce refus dans ton rapport.';
// Le refus de la suppression récursive, tel que la garde le rend à l'agent principal (sans consigne).
const REFUS_RM = 'DANGER (refusé par la garde de sécurité) : Suppression récursive forcée détectée (flags combinés ou séparés). Confirme explicitement le chemin et l\'intention avant. | Ne contourne pas ce refus : explique le risque à l\'utilisateur et attends son ordre explicite.';

test('aucune règle de refus n\'a bougé : mêmes décisions pour l\'agent principal et pour un sous-agent, code de sortie 2 sur un refus', () => {
  for (const [cmd, decision] of CAS) {
    const principal = lancer(cmd);
    const sous = lancer(cmd, { agent_id: 'a1111111111111111' });
    assert.equal(principal.decision, decision, `agent principal : ${decision} attendu pour ${cmd.slice(0, 40)}`);
    assert.equal(sous.decision, decision, `sous-agent : ${decision} attendu pour ${cmd.slice(0, 40)}`);
    assert.equal(principal.code, decision === 'deny' ? 2 : 0);
    assert.equal(sous.code, decision === 'deny' ? 2 : 0, 'un sous-agent refusé l\'est aussi par le code de sortie');
  }
});

test('agent principal : le refus est exactement celui d\'avant, sans consigne ni trace', () => {
  const racine = racineNeuve('principal');
  const r = lancer(RM, { racine });
  assert.equal(r.raison, REFUS_RM);
  assert.doesNotMatch(r.raison, /CONSIGNE SOUS-AGENT/);
  assert.deepEqual(trace(racine), []);
});

test('sous-agent : le refus garde son texte et se termine par la consigne (ne pas contourner, ne pas citer, continuer, le dire au rapport)', () => {
  const r = lancer(RM, { agent_id: 'a1111111111111111' });
  assert.equal(r.raison, REFUS_RM + CONSIGNE);
  assert.ok(r.stderr.includes('CONSIGNE SOUS-AGENT'), 'la consigne est aussi sur la sortie d\'erreur');
});

test('sous-agent : une note ou une demande refusée reçoit en plus le conseil de réécriture', () => {
  const note = `node "C:/outils/context-ledger.js" note --fiche a1111111111111111 "REPRISE : ma commande citait ${NV}"`;
  const r = lancer(note, { agent_id: 'a1111111111111111' });
  assert.equal(r.decision, 'deny');
  assert.match(r.raison, /CONSIGNE SOUS-AGENT : .*dans ton rapport\. Ta note ou ta demande a été refusée parce qu'elle CITE ce que la garde interdit : réécris-la en le décrivant en mots \(par exemple « une suppression récursive forcée », « l'option qui saute les vérifications de git »\), sans le citer, ou mets le détail dans un fichier et cite seulement son chemin\.$/);
  const demande = `node C:/x/context-ledger.js demander --fiche a1 --bloque "ma commande etait : ${RM}"`;
  assert.match(lancer(demande, { agent_id: 'a1' }).raison, /Ta note ou ta demande a été refusée/);
  // Un autre refus (pas une note de la liste) n'a pas ce conseil.
  assert.doesNotMatch(lancer(RM, { agent_id: 'a1' }).raison, /Ta note ou ta demande/);
  // Le conseil n'existe que pour un sous-agent.
  assert.doesNotMatch(lancer(note).raison, /Ta note ou ta demande/);
});

test('trace d\'un refus de sous-agent : garde, règles, sous-agent, outil ; jamais la commande', () => {
  const racine = racineNeuve('trace');
  lancer(`${RM} && ${RESET}`, { agent_id: 'a1111111111111111', racine });
  const t = trace(racine);
  assert.equal(t.length, 1);
  assert.equal(t[0].garde, 'securite');
  assert.deepEqual(t[0].regles, ['rm-recursif-force', 'git-reset-hard']);
  assert.equal(t[0].agent_id, 'a1111111111111111');
  assert.equal(t[0].outil, 'Bash');
  assert.match(t[0].le, /^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
  const brut = fs.readFileSync(path.join(racine, '.refus-gardes', 's-sec.jsonl'), 'utf8');
  assert.ok(!brut.includes('secret-chemin-xyz') && !brut.includes(RM) && !brut.includes(RESET), 'la commande refusée n\'est jamais recopiée');
  // Une ligne par refus, une règle par ligne selon la commande.
  lancer(COMMIT_NV, { agent_id: 'a1111111111111111', racine });
  assert.deepEqual(trace(racine).map(x => x.regles), [['rm-recursif-force', 'git-reset-hard'], ['saute-les-verifications-git']]);
});

test('pas de trace : refus de l\'agent principal, commande qui demande confirmation, commande permise, sous-agent sans session', () => {
  const racine = racineNeuve('sans-trace');
  lancer(RM, { racine });
  lancer('git push origin main', { agent_id: 'a1111111111111111', racine });
  lancer('ls -la', { agent_id: 'a1111111111111111', racine });
  assert.equal(fs.existsSync(path.join(racine, '.refus-gardes')), false);
  const r = lancer(RM, { agent_id: 'a1111111111111111', racine, session_id: '' });
  assert.equal(r.decision, 'deny');
  assert.equal(fs.existsSync(path.join(racine, '.refus-gardes')), false, 'sans identifiant de session, rien à rattacher');
});

test('une trace impossible à écrire ne change pas le refus', () => {
  const fichier = path.join(RUN, 'un-fichier-pas-un-dossier');
  fs.writeFileSync(fichier, 'x');
  const r = lancer(RM, { agent_id: 'a1111111111111111', racine: fichier });
  assert.equal(r.decision, 'deny');
  assert.equal(r.code, 2);
  assert.match(r.raison, /CONSIGNE SOUS-AGENT/);
});

// Le refus ne porte jamais d'ordre d'arrêt (`continue:false` et `stopReason` mettraient fin au tour de l'agent, sans rapport pour
// un sous-agent) : le refus reste entier (décision deny, texte, code de sortie 2) et l'agent le reçoit.
test('sous-agent : le refus est entier mais la sortie ne porte ni continue ni stopReason', () => {
  const r = lancer(RM, { agent_id: 'a1111111111111111' });
  assert.equal(r.decision, 'deny');
  assert.equal(r.code, 2, 'le code de sortie 2 reste : le refus est bloquant');
  assert.match(r.raison, /^DANGER \(refusé par la garde de sécurité\) : Suppression récursive forcée détectée/);
  assert.deepEqual(Object.keys(r.json), ['hookSpecificOutput']);
});

test('agent principal : même sortie, sans ordre d\'arrêt', () => {
  const r = lancer(RM);
  assert.equal(r.decision, 'deny');
  assert.equal(r.code, 2);
  assert.deepEqual(Object.keys(r.json), ['hookSpecificOutput']);
});

// ------------------------------------------------------------------ preuves par mutation
const MUTATIONS = [
  ['refus-consigne-sous-agent', '      // MUTATION : consigne retirée'],
  ['refus-trace-ecrite', '      // MUTATION : trace retirée'],
];

function copieMutee(nom, ancre, remplacement) {
  // Copie du dossier scripts/ du dépôt : la garde et ses modules (../lib).
  const dest = path.join(RUN, 'mutations', nom, 'scripts');
  for (const d of ['gardes', 'lib']) fs.mkdirSync(path.join(dest, d), { recursive: true });
  const src = path.join(path.dirname(SC), '..');
  for (const f of fs.readdirSync(path.join(src, 'lib'))) {
    if (fs.statSync(path.join(src, 'lib', f)).isFile()) fs.copyFileSync(path.join(src, 'lib', f), path.join(dest, 'lib', f));
  }
  const cible = path.join(dest, 'gardes', 'securite.js');
  fs.copyFileSync(SC, cible);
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

function relancer(copie) {
  const env = { ...process.env, GARDE_SECURITE: copie, GARDE_SECURITE_EN_MUTATION: '1' };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', '--test-reporter=tap', __filename], { env, encoding: 'utf8', timeout: 600000, windowsHide: true });
}

test('mutation : chaque ajout retiré rend le banc rouge', { skip: EN_MUTATION }, () => {
  const temoin = relancer(copieMutee('temoin'));
  assert.equal(temoin.status, 0, 'la copie non mutée doit être verte :\n' + temoin.stdout);
  const survivantes = [];
  for (const [ancre, remplacement] of MUTATIONS) {
    const r = relancer(copieMutee(ancre, ancre, remplacement));
    if (r.status === 0 || !/^not ok \d+ - /m.test(r.stdout)) survivantes.push(ancre);
  }
  assert.deepEqual(survivantes, [], 'mutations restées vertes');
});
