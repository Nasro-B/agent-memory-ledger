'use strict';
// Bancs de la demande d'aide d'un sous-agent CODEX à l'agent principal, côté adaptateur Codex.
// Le noyau (rappel des questions, commande demander, consigne) est partagé avec Claude et son banc est
// context-ledger-aide.test.js ; ici : ce que l'adaptateur Codex ajoute ou relaie.
//  - la commande demander et la consigne marchent chez un sous-agent Codex ;
//  - le signalement dit COMMENT répondre avec l'outil de Codex (send_message, target = chemin de la tâche) ;
//  - le rappel de fin de tour passe par le Stop bloquant de Codex ;
//  - un message envoyé au sous-agent (send_message) arrête le rappel.
// NON VÉRIFIÉ en réel : le nom exact (tool_name) et le champ de la cible de l'événement PostToolUse que Codex envoie à ses
// hooks pour send_message (formes relevées seulement dans des rollouts : { target: "/root/<tâche>", message }). Ces
// payloads sont simulés, sans validation contre le schéma d'entrée de codex-cli 0.155 (le banc complet,
// context-ledger-codex.test.js, valide les siens).
// Sans modèle, jamais dans la vraie maison (~/.agent-memory-ledger) : chaque scène a sa propre maison, passée par
// AGENT_MEMORY_LEDGER_HOME.
// Lancement : node --test tests/context-ledger-codex-aide.test.js
// CONTEXT_LEDGER_CODEX_HOOK : adaptateur à tester (défaut : ../scripts/codex/context-ledger.js) ; son noyau est ../lib/.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const SCRIPT = process.env.CONTEXT_LEDGER_CODEX_HOOK || path.join(__dirname, '..', 'scripts', 'codex', 'context-ledger.js');
const EN_MUTATION = process.env.CONTEXT_LEDGER_EN_MUTATION === '1';
const RUN = path.join(os.tmpdir(), 'aml-tests', 'codex-aide', `${EN_MUTATION ? 'mut' : 'run'}-${Date.now()}-${process.pid}`);
const VRAIE_MAISON = path.join(os.homedir(), '.agent-memory-ledger');
const SESSION = 'sess-codex-aide';
const FIL = 'th-1';
const CHEMIN = '/root/revue-x';

let n = 0;
function scene(nom) {
  const d = path.join(RUN, `${nom}-${++n}`);
  const maison = path.join(d, '.agent-memory-ledger');
  fs.mkdirSync(path.join(maison, 'contexte'), { recursive: true });
  const rollout = path.join(d, `rollout-${FIL}.jsonl`);
  fs.writeFileSync(rollout, JSON.stringify({ type: 'session_meta', payload: { session_id: SESSION, id: FIL, source: { subagent: { thread_spawn: { parent_thread_id: SESSION, depth: 1, agent_path: CHEMIN, agent_nickname: 'Revue', agent_role: 'worker' } } } } }) + '\n');
  assert.ok(!path.resolve(maison).toLowerCase().startsWith(path.resolve(VRAIE_MAISON).toLowerCase()), 'le banc ne doit jamais viser la vraie maison');
  const env = { ...process.env, CONTEXT_LEDGER_BUDGET_MS: '600000', AGENT_MEMORY_LEDGER_HOME: maison, CONTEXT_LEDGER_PREUVES_DIR: path.join(d, 'base') };
  for (const k of ['CONTEXT_LEDGER_DIR', 'CONTEXT_LEDGER_SECOURS_DIR', 'CONTEXT_LEDGER_CODEX_HOOK', 'CONTEXT_LEDGER_EN_MUTATION', 'NODE_TEST_CONTEXT']) delete env[k];
  const hook = (evt, extra) => {
    const p = Object.assign({ session_id: SESSION, cwd: d, hook_event_name: evt, model: 'gpt-5.5', transcript_path: null, permission_mode: 'default', turn_id: 'turn-1' }, extra);
    const r = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify(p), encoding: 'utf8', env, timeout: 120000, windowsHide: true });
    assert.equal(r.status, 0, `${evt} : ${r.stderr}`);
    const j = r.stdout.trim() ? JSON.parse(r.stdout) : null;
    return { json: j, texte: j ? String((j.hookSpecificOutput && j.hookSpecificOutput.additionalContext) || j.reason || (j.hookSpecificOutput && j.hookSpecificOutput.permissionDecisionReason) || '') : '' };
  };
  const cli = args => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env, timeout: 120000, windowsHide: true });
  return { d, rollout, hook, cli, script: SCRIPT };
}

const attend = t => /Sous-agent\(s\) qui attendent TA réponse/.test(t);
const sa = rollout => ({ agent_id: FIL, agent_type: 'worker', transcript_path: rollout });
function demarrer(s) {
  s.hook('SessionStart', { source: 'startup' });
  return s.hook('SubagentStart', sa(s.rollout));
}
const outil = s => s.hook('PostToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: { output: '' }, tool_use_id: 'c-' + (++n) }).texte;
const stop = s => s.hook('Stop', { stop_hook_active: false, last_assistant_message: 'fini' }).texte;
const message = (s, target, reponse = { output: 'ok' }) => s.hook('PostToolUse', { tool_name: 'send_message', tool_input: { target, message: 'Voici la réponse' }, tool_response: reponse, tool_use_id: 'c-' + (++n) }).texte;

test('Codex : la consigne du sous-agent donne la commande demander, et demander s\'écrit dans sa fiche', () => {
  const s = scene('consigne');
  const consigne = demarrer(s).texte;
  assert.match(consigne, /Besoin d'aide, d'une décision ou d'une précision de l'orchestrateur : `node "[^"]*context-ledger\.js" demander --fiche th-1 "ta question"`/);
  const r = s.cli(['demander', '--fiche', FIL, 'Quelle branche ?']);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^Demande notée \(question\)/);
  const b = s.cli(['demander', '--fiche', FIL, '--bloque', 'pas d\'accès']);
  assert.match(b.stdout, /^Demande notée \(bloque\)/);
});

test('Codex : le signalement dit comment répondre avec send_message et le chemin de la tâche', () => {
  const s = scene('signalement');
  demarrer(s);
  s.cli(['demander', '--fiche', FIL, 'Quelle branche ?']);
  const dit = outil(s);
  assert.match(dit, /^Signalement du sous-agent C-0001 « revue-x \(Revue\) » \(question\) : « Quelle branche \? »\. Réponds-lui\. Sa fiche : .*\. Pour lui répondre : l'outil d'envoi de message de Codex \(send_message avec target = "\/root\/revue-x", ou followup_task\)\. Tant que tu ne lui as pas répondu, ce rappel revient/m);
  assert.equal(outil(s), '', 'dit une seule fois à un simple outil');
});

test('Codex : le rappel passe par le Stop bloquant, une fois par état, et un message au sous-agent l\'arrête', () => {
  const s = scene('stop');
  demarrer(s);
  assert.ok(!attend(stop(s)));
  s.cli(['demander', '--fiche', FIL, 'Quelle branche ?']);
  const f1 = s.hook('Stop', { stop_hook_active: false, last_assistant_message: 'fini' });
  assert.equal(f1.json.decision, 'block', 'le Stop de Codex fait continuer le tour');
  assert.match(f1.json.reason, /Sous-agent\(s\) qui attendent TA réponse \(1\) : C-0001 « revue-x \(Revue\) » \(th-1\) : question « Quelle branche \? »\. Pour lui répondre : l'outil d'envoi de message de Codex \(send_message avec target = "\/root\/revue-x"/);
  assert.ok(!attend(stop(s)), 'un état inchangé ne relance pas chaque tour');
  // Un message de l'orchestrateur à CE sous-agent (par son chemin de tâche) : répondu.
  message(s, CHEMIN);
  s.cli(['demander', '--fiche', FIL, 'Autre question ?']);
  assert.ok(attend(stop(s)), 'une question posée après la réponse est de nouveau rappelée');
  message(s, CHEMIN);
  assert.ok(!attend(s.hook('UserPromptSubmit', { prompt: 'Nouveau message' }).texte), 'plus de rappel sur un nouveau message');
  assert.ok(!attend(stop(s)));
});

test('Codex : un message à un autre destinataire, ou par un autre outil, n\'est pas une réponse', () => {
  const s = scene('autre');
  demarrer(s);
  s.cli(['demander', '--fiche', FIL, 'Quelle branche ?']);
  outil(s); // dit le signalement
  message(s, '/root/autre-tache');
  s.hook('PostToolUse', { tool_name: 'Bash', tool_input: { target: CHEMIN, message: 'x' }, tool_response: { output: '' }, tool_use_id: 'c-' + (++n) });
  assert.ok(attend(s.hook('UserPromptSubmit', { prompt: 'Nouveau message' }).texte));
  // followup_task et send_input, avec leur cible, répondent aussi.
  s.hook('PostToolUse', { tool_name: 'followup_task', tool_input: { target: CHEMIN, message: 'x' }, tool_response: { output: 'ok' }, tool_use_id: 'c-' + (++n) });
  assert.ok(!attend(s.hook('UserPromptSubmit', { prompt: 'Encore un message' }).texte));
});

test('Codex : la garde laisse un sous-agent demander sur SA fiche et lancer un script qui reçoit le nom du noyau', () => {
  const s = scene('garde');
  demarrer(s);
  const juge = command => s.hook('PreToolUse', Object.assign({ tool_name: 'Bash', tool_input: { command }, tool_use_id: 'c-' + (++n) }, sa(s.rollout)));
  const S = `node "${s.script.replace(/\\/g, '/')}"`;
  assert.equal(juge(`${S} demander --fiche th-1 "ma question"`).json, null);
  assert.ok(juge(`${S} demander --fiche th-2 "dans la fiche d'un autre"`).json, 'refusé : pas sa fiche');
  assert.ok(juge(`${S} ajouter --projet x "y"`).json, 'refusé : écriture de la liste');
  assert.equal(juge(`node comparer.js ${s.d.replace(/\\/g, '/')}/a.js C:/travail/depot/scripts/lib/${'context-ledger' + '-core.js'}`).json, null, 'le nom du noyau n\'est qu\'un argument');
});

// ------------------------------------------------------------------ preuve par mutation
test('mutation : le message envoyé au sous-agent non vu rend le banc rouge', { skip: EN_MUTATION }, () => {
  // Copie du dossier scripts/ du dépôt : l'adaptateur Codex (agent déduit de son dossier) et son noyau.
  const src = path.join(path.dirname(SCRIPT), '..');
  const dest = path.join(RUN, 'source-mutee', 'scripts');
  for (const d of ['codex', 'lib']) fs.mkdirSync(path.join(dest, d), { recursive: true });
  for (const f of fs.readdirSync(path.join(src, 'lib'))) {
    if (fs.statSync(path.join(src, 'lib', f)).isFile()) fs.copyFileSync(path.join(src, 'lib', f), path.join(dest, 'lib', f));
  }
  const t = fs.readFileSync(SCRIPT, 'utf8').split('\n');
  const i = t.findIndex(l => l.includes('ancre-mutation:reponse-detectee-codex'));
  assert.ok(i >= 0, 'ancre absente');
  t[i] = '  // MUTATION : message envoyé au sous-agent non vu';
  const copie = path.join(dest, 'codex', 'context-ledger.js');
  fs.writeFileSync(copie, t.join('\n'));
  const env = { ...process.env, CONTEXT_LEDGER_CODEX_HOOK: copie, CONTEXT_LEDGER_EN_MUTATION: '1' };
  delete env.NODE_TEST_CONTEXT;
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', __filename], { env, encoding: 'utf8', timeout: 600000, windowsHide: true });
  assert.notEqual(r.status, 0, 'la mutation doit rougir le banc');
  assert.match(r.stdout, /^not ok \d+ - Codex : le rappel passe par le Stop bloquant/m);
});
