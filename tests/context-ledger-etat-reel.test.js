'use strict';
// Bancs de l'état réel d'un sous-agent. Constat d'origine : l'application émet SubagentStop à CHAQUE fin de tour
// d'un sous-agent, y compris quand il s'arrête en attendant son propre travail de fond ; le suivi le marquait alors
// « TERMINÉ » (13 fois pour un seul sous-agent en une nuit), trois secondes avant la notification qui, elle, dit
// l'attente. Formes des notifications relevées dans une session réelle (toutes au statut « completed ») :
//   attente       : résumé « is waiting on its own background work », résultat « has not reported yet » ;
//   rapport rendu : résultat « report was delivered to you as a message » ;
//   sans rapport  : résultat « ended without delivering a report ».
// Sans modèle, jamais dans la vraie maison (~/.agent-memory-ledger) : chaque test a sa propre maison
// <dossier de test>/<nom>/.agent-memory-ledger, passée au noyau et au hook par AGENT_MEMORY_LEDGER_HOME.
// Lancement : node --test tests/context-ledger-etat-reel.test.js
// CONTEXT_LEDGER_HOOK : script à tester (défaut : ../scripts/claude/context-ledger.js) ; son noyau est ../lib/ par rapport à lui.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const HOOK = process.env.CONTEXT_LEDGER_HOOK || path.join(__dirname, '..', 'scripts', 'claude', 'context-ledger.js');
const CORE_PATH = path.join(path.dirname(HOOK), '..', 'lib', 'context-ledger-core.js');
const RUN = path.join(os.tmpdir(), 'aml-tests', 'etat-reel', `run-${Date.now()}-${process.pid}`);
const VRAIE_MAISON = path.join(os.homedir(), '.agent-memory-ledger');
for (const k of ['CONTEXT_LEDGER_DIR', 'CONTEXT_LEDGER_SECOURS_DIR', 'CONTEXT_LEDGER_PREUVES_DIR', 'AGENT_MEMORY_LEDGER_HOME']) delete process.env[k];
process.env.AGENT_MEMORY_LEDGER_HOME = path.join(RUN, 'noyau');
const core = require(CORE_PATH);
assert.ok(!path.resolve(core.racine()).toLowerCase().startsWith(path.resolve(VRAIE_MAISON).toLowerCase()), 'le banc ne doit jamais viser la vraie maison');

const SESSION = 'sess-etat-reel';
const PROJET = '_general';
let compteur = 0;
// Crée la maison du test et rend sa racine contexte (le hook et le noyau reçoivent la maison, pas la racine).
function racineNeuve(nom) {
  const maison = path.join(RUN, `${nom}-${++compteur}`, '.agent-memory-ledger');
  const d = path.join(maison, 'contexte');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// Lance le hook comme Claude Code le fait. env : variables propres à cet appel (le délai de confirmation d'un arrêt).
function hook(racine, evenement, env = {}) {
  const maison = path.dirname(racine);
  const preuves = path.join(maison, 'preuves');
  fs.mkdirSync(preuves, { recursive: true });
  const e = { ...process.env, CONTEXT_LEDGER_BUDGET_MS: '600000', AGENT_MEMORY_LEDGER_HOME: maison, CONTEXT_LEDGER_PREUVES_DIR: preuves, ...env };
  delete e.CONTEXT_LEDGER_DIR;
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(Object.assign({ session_id: SESSION, cwd: path.dirname(maison) }, evenement)), encoding: 'utf8', timeout: 120000, windowsHide: true,
    env: e,
  });
  assert.equal(r.status, 0, `le hook sort en code ${r.status} : ${r.stderr}`);
  let sortie = null;
  try { sortie = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch (_) { sortie = null; }
  return sortie && sortie.hookSpecificOutput ? String(sortie.hookSpecificOutput.additionalContext || '') : '';
}

function transcript(racine) {
  const f = path.join(path.dirname(racine), 'transcript.jsonl');
  fs.writeFileSync(f, JSON.stringify({ type: 'user', message: { role: 'user', content: 'début' } }) + '\n');
  return f;
}

const lignes = racine => JSON.parse(fs.readFileSync(path.join(racine, '.etat', `${PROJET}.claude.json`), 'utf8')).lignes;
const ecritures = (racine, id) => fs.readFileSync(path.join(racine, `${PROJET}.claude.journal.log`), 'utf8').split('\n').filter(l => l.includes(`"id":"${id}"`) && l.includes('"evt":"etat"')).length;

function lancer(racine, t, agentId, titre) {
  return hook(racine, {
    hook_event_name: 'PostToolUse', prompt_id: 'p-1', transcript_path: t, tool_name: 'Agent',
    tool_input: { description: titre, subagent_type: 'general-purpose', prompt: 'fais X', run_in_background: true },
    tool_response: { isAsync: true, status: 'async_launched', agentId, description: titre, outputFile: `C:\\tmp\\tasks\\${agentId}.output` },
  });
}

// L'événement de fin de tour d'un sous-agent, tel que la session parente le reçoit.
function arret(racine, t, agentId, env) {
  return hook(racine, {
    hook_event_name: 'SubagentStop', agent_id: agentId, agent_type: 'general-purpose', stop_hook_active: false,
    last_assistant_message: 'je surveille mon banc', transcript_path: t, agent_transcript_path: `C:\\tmp\\subagents\\agent-${agentId}.jsonl`,
  }, env);
}

function outil(racine, t, env) {
  return hook(racine, { hook_event_name: 'PostToolUse', prompt_id: 'p-1', transcript_path: t, tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: {} }, env);
}

// Les trois formes réelles d'une notification de fin de sous-agent.
const NOTE_ATTENTE = 'This agent stopped with background work of its own still running. It may resume on its own when that work completes or reports, and the same task-id notifies again if it does; the result below may be interim.';
const NOTE_FIN = 'A task-notification fires each time this agent stops with no live background children of its own. The user can send it another message and resume it, so the same task-id may notify more than once.';
function notification(id, forme, titre = 'Vague X') {
  const corps = {
    attente: [`Agent "${titre}" is waiting on its own background work`, NOTE_ATTENTE, 'This agent has not reported yet: it is waiting on its own background work and will deliver its report through SubagentHandback when that finishes.'],
    rapport: [`Agent "${titre}" finished`, NOTE_FIN, `This agent's report was delivered to you as a message from "${id}" (its SubagentHandback call). Read it there; it is not repeated here.`],
    'rapport-fond-vivant': [`Agent "${titre}" is waiting on its own background work`, NOTE_ATTENTE, `This agent's report was delivered to you as a message from "${id}" (its SubagentHandback call). Read it there; it is not repeated here.`],
    'sans-rapport': [`Agent "${titre}" finished`, NOTE_FIN, 'The subagent ended without delivering a report through SubagentHandback, so no report was delivered. Its unsent text is not shown. Send the agent a message (SendMessage) to ask it to deliver its report.'],
    // Formes partielles (jamais relevées telles quelles) : un seul des trois marqueurs d'attente à la fois.
    'attente-resume': [`Agent "${titre}" is waiting on its own background work`, NOTE_FIN, 'x'],
    'attente-note': [`Agent "${titre}" finished`, NOTE_ATTENTE, 'x'],
    'attente-resultat': [`Agent "${titre}" finished`, NOTE_FIN, 'This agent has not reported yet: it is waiting on its own background work and will deliver its report through SubagentHandback when that finishes.'],
  }[forme];
  return `<task-notification>\n<task-id>${id}</task-id>\n<output-file>C:\\tmp\\tasks\\${id}.output</output-file>\n<status>completed</status>\n<summary>${corps[0]}</summary>\n<note>${corps[1]}</note>\n<result>${corps[2]}\n</result>\n<usage><subagent_tokens>1</subagent_tokens></usage>\n</task-notification>`;
}

// La notification arrive pendant un tour de l'orchestrateur : une pièce jointe dans son transcript.
function notifier(t, id, forme) {
  fs.appendFileSync(t, JSON.stringify({ type: 'attachment', isSidechain: false, attachment: { type: 'queued_command', prompt: notification(id, forme), commandMode: 'task-notification' } }) + '\n');
}

const DELAI = { CONTEXT_LEDGER_DELAI_ARRET_S: '60' };
const A1 = 'a1111111111111111';

test('arrêt intermédiaire : un sous-agent qui attend son propre travail de fond n\'est jamais dit TERMINÉ', () => {
  const racine = racineNeuve('attente');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  // L'application émet SubagentStop à la fin du tour du sous-agent, puis écrit la notification d'attente.
  assert.equal(arret(racine, t, A1, DELAI), '');
  assert.match(lignes(racine)['C-0001'].note, /^agent en cours depuis /, 'un arrêt seul ne prouve pas une fin');
  assert.equal(lignes(racine)['C-0001'].statut, 'en-cours');
  notifier(t, A1, 'attente');
  const dit = outil(racine, t, DELAI);
  assert.doesNotMatch(dit, /terminé|TERMINÉ/i, 'rien n\'est annoncé comme fini');
  const l = lignes(racine)['C-0001'];
  assert.equal(l.statut, 'en-cours');
  assert.match(l.note, /^agent en cours depuis \d{4}-[\d: -]+ : en attente de son propre travail de fond depuis \d{4}-[\d: -]+, rapport pas encore rendu$/);
  // À la fin du tour de l'orchestrateur : aucun rappel de livraison, l'agent est dit en cours et en attente.
  const fin = hook(racine, { hook_event_name: 'Stop', prompt_id: 'p-1', transcript_path: t, stop_hook_active: false, last_assistant_message: 'ok' }, DELAI);
  assert.doesNotMatch(fin, /Sous-agents TERMINÉS/);
});

test('arrêts intermédiaires répétés : la ligne n\'est écrite qu\'une fois', () => {
  const racine = racineNeuve('repetes');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  const avant = ecritures(racine, 'C-0001');
  for (let i = 0; i < 4; i++) {
    arret(racine, t, A1, DELAI);
    notifier(t, A1, 'attente');
    outil(racine, t, DELAI);
  }
  assert.equal(ecritures(racine, 'C-0001') - avant, 1, 'une seule note d\'attente pour quatre arrêts');
  assert.match(lignes(racine)['C-0001'].note, /en attente de son propre travail de fond/);
});

test('après l\'attente, le rapport rendu marque la fin : TERMINÉ, annoncé une fois', () => {
  const racine = racineNeuve('rapport');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, DELAI);
  notifier(t, A1, 'attente');
  outil(racine, t, DELAI);
  // Le travail de fond finit, le sous-agent reprend, rend son rapport et s'arrête pour de bon.
  arret(racine, t, A1, DELAI);
  notifier(t, A1, 'rapport');
  const dit = outil(racine, t, DELAI);
  assert.match(dit, /^Sous-agent\(s\) terminé\(s\), résultat à traiter : C-0001 « Vague X »/);
  const l = lignes(racine)['C-0001'];
  assert.equal(l.statut, 'ouvert');
  assert.match(l.note, /^TERMINÉ \(completed\) le \d{4}-[\d: -]+ : résultat à lire, vérifier et intégrer : C:\\tmp\\subagents\\agent-a1111111111111111\.jsonl$/);
  assert.equal(outil(racine, t, DELAI), '', 'annoncé une seule fois');
});

test('rapport rendu alors que du travail de fond tourne encore : c\'est une fin, le rapport prime', () => {
  const racine = racineNeuve('rapport-fond');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, DELAI);
  notifier(t, A1, 'rapport-fond-vivant');
  assert.match(outil(racine, t, DELAI), /Sous-agent\(s\) terminé\(s\), résultat à traiter : C-0001/);
  assert.match(lignes(racine)['C-0001'].note, /^TERMINÉ \(completed\)/);
});

test('arrêt sans rapport : la ligne le dit, et l\'orchestrateur est prévenu que le sous-agent n\'a rien rendu', () => {
  const racine = racineNeuve('sans-rapport');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, DELAI);
  notifier(t, A1, 'sans-rapport');
  const dit = outil(racine, t, DELAI);
  assert.match(dit, /ARRÊTÉ SANS RAPPORT/);
  assert.match(dit, /C-0001 « Vague X »/);
  const l = lignes(racine)['C-0001'];
  assert.equal(l.statut, 'ouvert');
  assert.match(l.note, /^TERMINÉ \(sans rapport\) le \d{4}-[\d: -]+ : le sous-agent s'est arrêté sans rendre son rapport \(refus d'une garde, erreur ou arrêt\) : lis son transcript et sa fiche, puis relance-le ou reprends son travail : C:\\tmp\\subagents\\agent-a1111111111111111\.jsonl$/);
});

test('filet : un arrêt que rien ne confirme est tenu pour une fin une fois le délai passé, pas avant', () => {
  const racine = racineNeuve('filet');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, DELAI);
  // Dans le délai, sans notification : toujours en cours, rien d'annoncé.
  assert.equal(outil(racine, t, DELAI), '');
  assert.match(lignes(racine)['C-0001'].note, /^agent en cours depuis /);
  // Délai passé (ici : nul) et toujours aucune notification : la fin est marquée et annoncée, comme avant.
  const dit = outil(racine, t, { CONTEXT_LEDGER_DELAI_ARRET_S: '0' });
  assert.match(dit, /^Sous-agent\(s\) terminé\(s\), résultat à traiter : C-0001 « Vague X » \(résultat : C:\\tmp\\subagents\\agent-a1111111111111111\.jsonl\)/);
  assert.match(lignes(racine)['C-0001'].note, /^TERMINÉ \(terminé\) le /);
});

test('délai nul : un arrêt est une fin tout de suite (comportement d\'avant, gardé pour qui le règle ainsi)', () => {
  const racine = racineNeuve('delai-nul');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, { CONTEXT_LEDGER_DELAI_ARRET_S: '0' });
  assert.match(lignes(racine)['C-0001'].note, /^TERMINÉ \(terminé\) le /);
});

test('notification d\'attente reçue en tour séparé (orchestrateur au repos) : même effet', () => {
  const racine = racineNeuve('tour-separe');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, DELAI);
  const dit = hook(racine, { hook_event_name: 'UserPromptSubmit', prompt_id: 'p-2', transcript_path: t, prompt: notification(A1, 'attente') }, DELAI);
  assert.doesNotMatch(dit, /terminé|TERMINÉ/i);
  assert.match(lignes(racine)['C-0001'].note, /en attente de son propre travail de fond/);
  assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(racine, '.etat', `${PROJET}.claude.json`), 'utf8')).messages || {}).length, 0, 'une notification n\'est pas un message de l\'utilisateur');
});

test('une fin marquée à tort avant ce correctif est remise « en cours » par la notification d\'attente', () => {
  const racine = racineNeuve('remise');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, { CONTEXT_LEDGER_DELAI_ARRET_S: '0' }); // marquée TERMINÉ tout de suite
  assert.match(lignes(racine)['C-0001'].note, /^TERMINÉ/);
  notifier(t, A1, 'attente');
  assert.doesNotMatch(outil(racine, t, DELAI), /terminé\(s\), résultat à traiter/);
  const l = lignes(racine)['C-0001'];
  assert.equal(l.statut, 'en-cours');
  assert.match(l.note, /^agent en cours depuis .* : en attente de son propre travail de fond/);
});

const tache = (racine, id) => JSON.parse(fs.readFileSync(path.join(racine, '.sessions', `claude-${SESSION}.json`), 'utf8')).taches[id];
const A2 = 'a2222222222222222';

test('chacun des trois marqueurs d\'attente de la notification suffit', () => {
  for (const forme of ['attente-resume', 'attente-note', 'attente-resultat']) {
    const racine = racineNeuve(forme);
    const t = transcript(racine);
    lancer(racine, t, A1, 'Vague X');
    arret(racine, t, A1, DELAI);
    notifier(t, A1, forme);
    assert.doesNotMatch(outil(racine, t, DELAI), /terminé|TERMINÉ/i, forme);
    assert.match(lignes(racine)['C-0001'].note, /en attente de son propre travail de fond/, forme);
  }
});

test('un arrêt revu après une fin déjà marquée est soldé : le filet ne le rejoue pas à chaque événement', () => {
  const racine = racineNeuve('solde');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, DELAI);
  notifier(t, A1, 'rapport');
  outil(racine, t, DELAI);
  assert.equal(tache(racine, A1).arret, null);
  // La même fin revient (même transcript, même dernier message) : rien de nouveau, et l'arrêt ne reste pas en attente.
  arret(racine, t, A1, DELAI);
  assert.ok(tache(racine, A1).arret, 'l\'arrêt est retenu jusqu\'à ce qu\'on sache ce qu\'il est');
  notifier(t, A1, 'rapport');
  assert.equal(outil(racine, t, DELAI), '', 'pas de seconde annonce');
  assert.equal(tache(racine, A1).arret, null);
  assert.deepEqual(Object.keys(lignes(racine)), ['C-0001'], 'pas de seconde ligne');
});

test('filet en fin de tour : un arrêt que rien n\'a confirmé après le délai est rappelé comme une fin', () => {
  const racine = racineNeuve('filet-fin-de-tour');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, DELAI);
  const fin = hook(racine, { hook_event_name: 'Stop', prompt_id: 'p-1', transcript_path: t, stop_hook_active: false, last_assistant_message: 'ok' }, { CONTEXT_LEDGER_DELAI_ARRET_S: '0' });
  assert.match(fin, /Sous-agents TERMINÉS dont le résultat n'est pas traité \(1\) : C-0001 « Vague X »/);
});

test('un sous-agent en attente est dit tel quel parmi ceux qui sont encore en cours', () => {
  const racine = racineNeuve('attente-dite');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  lancer(racine, t, A2, 'Vague Y');
  arret(racine, t, A1, DELAI);
  notifier(t, A1, 'attente');
  arret(racine, t, A2, DELAI);
  notifier(t, A2, 'rapport');
  outil(racine, t, DELAI);
  const fin = hook(racine, { hook_event_name: 'Stop', prompt_id: 'p-1', transcript_path: t, stop_hook_active: false, last_assistant_message: 'ok' }, DELAI);
  assert.match(fin, /Sous-agents TERMINÉS dont le résultat n'est pas traité \(1\) : C-0002 « Vague Y »/);
  assert.match(fin, /Encore en cours : 1 \(C-0001, en attente de son travail de fond\)\.$/);
});

test('le rapport reçu après un arrêt confirme la fin et garde le transcript du sous-agent comme résultat', () => {
  // Constat réel du 2026-11-26 (essai sur un vrai sous-agent) : la fin confirmée par le rapport donnait le fichier
  // de sortie de la tâche au lieu du transcript du sous-agent, que l'arrêt vu en direct porte.
  const racine = racineNeuve('rapport-direct');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  arret(racine, t, A1, DELAI);
  const dit = hook(racine, { hook_event_name: 'UserPromptSubmit', prompt_id: 'p-9', transcript_path: t, prompt: `<agent-message from="${A1}">\n[Subagent hand-back] rapport final` }, DELAI);
  assert.match(dit, /C-0001 « Vague X »/);
  assert.match(lignes(racine)['C-0001'].note, /^TERMINÉ \(terminé\) le \d{4}-[\d: -]+ : résultat à lire, vérifier et intégrer : C:\\tmp\\subagents\\agent-a1111111111111111\.jsonl$/);
  assert.equal(tache(racine, A1).arret, null);
  // La notification de fin qui suit le rapport n'ajoute ni annonce ni écriture.
  const avant = ecritures(racine, 'C-0001');
  notifier(t, A1, 'rapport');
  assert.equal(outil(racine, t, DELAI), '');
  assert.equal(ecritures(racine, 'C-0001'), avant);
});

// ------------------------------------------------------------------ preuves par mutation
// Chaque mutation retire UNE protection dans une copie du hook et de son noyau ; le banc, relancé sur la copie,
// doit rougir. Une ancre est un commentaire « ancre-mutation:<nom> » : la ligne qui le porte est remplacée.
const EN_MUTATION = process.env.CONTEXT_LEDGER_EN_MUTATION === '1';
const H = 'claude/context-ledger.js';
const N = 'lib/context-ledger-core.js';
const MUTATIONS = [
  ['arret-pas-une-fin', H, "  core.finirTache({ agent: AGENT, sessionId: input.session_id, id: String(input.agent_id), statut: 'terminé', reprise: true,"],
  ['notification-rapport', H, '  if (false) return null;'],
  ['notification-sans-rapport', H, '  if (false) return null;'],
  ['notification-attente-resultat', H, '  if (false) return null;'],
  ['notification-attente-note', H, '  if (false) return null;'],
  ['notification-attente-resume', H, '  if (false) return null;'],
  ['notification-attente-appliquee', H, '  if (false) return null;'],
  ['rapport-depuis-arret', H, "        livraisonId: 'rapport:' + (input.prompt_id || ''), dernierMessage: empreinte(prompt) });"],
  ['arret-confirme', N, '  if (false) {'],
  ['fin-sans-rapport', N, '  // MUTATION : un arrêt sans rapport dit comme une fin ordinaire'],
  ['arret-solde', N, '    if (false) oublierArret(args.agent, args.sessionId, chaine(args.id));'],
  ['arret-delai-nul', N, '  if (false) return null;'],
  ['arret-retenu', N, '      if (y) y.arret = null;'],
  ['attente-une-ecriture', N, '    const ecrire = !close;'],
  ['attente-note', N, '      const note = `agent en cours depuis ${dateLocale(Number.isFinite(depuis) ? new Date(depuis) : new Date())}`;'],
  ['attente-defait-la-fin', N, '      if (false) Object.assign(y, { fini: null, statut: null, annonce: null });'],
  ['arret-delai', N, '    if (false) continue;'],
  ['sans-rapport-dit', N, '  return `${t.ligne} « ${t.titre} »`;'],
  ['attente-dite', N, "  const un = t => (t.notes ? `${t.ligne}, ${t.notes} note(s) dans sa fiche` : t.ligne);"],
  ['arret-filet', N, '  // MUTATION : filet retiré du suivi en cours de tour'],
  ['arret-filet-fin-de-tour', N, '  // MUTATION : filet retiré de la fin de tour'],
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

test('mutation : chaque protection retirée rend le banc rouge', { skip: EN_MUTATION }, () => {
  const temoin = relancer(copieMutee('temoin'));
  assert.equal(temoin.status, 0, 'la copie non mutée doit être verte :\n' + temoin.stdout);
  const survivantes = [];
  for (const [ancre, fichier, remplacement] of MUTATIONS) {
    const r = relancer(copieMutee(ancre, fichier, ancre, remplacement));
    if (r.status === 0 || !/^not ok \d+ - /m.test(r.stdout)) survivantes.push(ancre);
  }
  assert.deepEqual(survivantes, [], 'mutations restées vertes');
});
