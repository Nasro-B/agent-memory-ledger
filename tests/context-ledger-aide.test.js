'use strict';
// Bancs de la demande d'aide d'un sous-agent à l'agent principal. Ce qui existait : une note de genre question ou bloque,
// dite à l'orchestrateur UNE fois puis oubliée. Ajouté : la commande courte demander, le rappel des questions restées sans
// réponse (fin de tour, nouveau message, démarrage, compactage), l'indication de la façon de répondre, et l'arrêt du rappel
// quand l'orchestrateur a envoyé un message à CE sous-agent.
// Sans modèle, jamais dans la vraie maison (~/.agent-memory-ledger) : chaque test a sa propre maison
// <dossier de test>/<nom>/.agent-memory-ledger, passée au noyau et au hook par AGENT_MEMORY_LEDGER_HOME.
// Lancement : node --test tests/context-ledger-aide.test.js
// CONTEXT_LEDGER_HOOK : script à tester (défaut : ../scripts/claude/context-ledger.js) ; son noyau est ../lib/ par rapport à lui.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const HOOK = process.env.CONTEXT_LEDGER_HOOK || path.join(__dirname, '..', 'scripts', 'claude', 'context-ledger.js');
const CORE_PATH = path.join(path.dirname(HOOK), '..', 'lib', 'context-ledger-core.js');
const EN_MUTATION = process.env.CONTEXT_LEDGER_EN_MUTATION === '1';
const RUN = path.join(os.tmpdir(), 'aml-tests', 'aide', `${EN_MUTATION ? 'mut' : 'run'}-${Date.now()}-${process.pid}`);
const VRAIE_MAISON = path.join(os.homedir(), '.agent-memory-ledger');
for (const k of ['CONTEXT_LEDGER_DIR', 'CONTEXT_LEDGER_SECOURS_DIR', 'CONTEXT_LEDGER_PREUVES_DIR', 'AGENT_MEMORY_LEDGER_HOME']) delete process.env[k];
process.env.AGENT_MEMORY_LEDGER_HOME = path.join(RUN, 'noyau');
const core = require(CORE_PATH);
assert.ok(!path.resolve(core.racine()).toLowerCase().startsWith(path.resolve(VRAIE_MAISON).toLowerCase()), 'le banc ne doit jamais viser la vraie maison');

const SESSION = 'sess-aide';
const PROJET = '_general';
let compteur = 0;
// Crée la maison du test et rend sa racine contexte (le hook et le noyau reçoivent la maison, pas la racine).
function racineNeuve(nom) {
  const maison = path.join(RUN, `${nom}-${++compteur}`, '.agent-memory-ledger');
  const d = path.join(maison, 'contexte');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function envPour(racine, env = {}) {
  const maison = path.dirname(racine);
  const preuves = path.join(maison, 'preuves');
  fs.mkdirSync(preuves, { recursive: true });
  const e = { ...process.env, CONTEXT_LEDGER_BUDGET_MS: '600000', AGENT_MEMORY_LEDGER_HOME: maison, CONTEXT_LEDGER_PREUVES_DIR: preuves, CONTEXT_LEDGER_DELAI_ARRET_S: '60', ...env };
  delete e.CONTEXT_LEDGER_DIR;
  return e;
}

// Rend { texte, json } : le texte injecté (additionalContext, ou raison d'un refus).
function hook(racine, evenement, env = {}) {
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify(Object.assign({ session_id: SESSION, cwd: path.dirname(path.dirname(racine)) }, evenement)), encoding: 'utf8', timeout: 120000, windowsHide: true, env: envPour(racine, env),
  });
  assert.equal(r.status, 0, `le hook sort en code ${r.status} : ${r.stderr}`);
  let json = null;
  try { json = r.stdout.trim() ? JSON.parse(r.stdout) : null; } catch (_) { json = null; }
  const o = json && json.hookSpecificOutput;
  return { json, texte: o ? String(o.additionalContext || o.permissionDecisionReason || '') : '', refus: !!(o && o.permissionDecision === 'deny') };
}

function cli(racine, args, env = {}) {
  const r = spawnSync(process.execPath, [HOOK, ...args], { encoding: 'utf8', timeout: 120000, windowsHide: true, env: envPour(racine, env) });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}

function transcript(racine) {
  const f = path.join(path.dirname(racine), 'transcript.jsonl');
  fs.writeFileSync(f, JSON.stringify({ type: 'user', message: { role: 'user', content: 'début' } }) + '\n');
  return f;
}

const A1 = 'a1111111111111111';
const A2 = 'a2222222222222222';

function lancer(racine, t, agentId, titre) {
  return hook(racine, {
    hook_event_name: 'PostToolUse', prompt_id: 'p-1', transcript_path: t, tool_name: 'Agent',
    tool_input: { description: titre, subagent_type: 'general-purpose', prompt: 'fais X', run_in_background: true },
    tool_response: { isAsync: true, status: 'async_launched', agentId, description: titre, outputFile: `C:\\tmp\\tasks\\${agentId}.output` },
  }).texte;
}
const outil = (racine, t) => hook(racine, { hook_event_name: 'PostToolUse', prompt_id: 'p-1', transcript_path: t, tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: {} }).texte;
const message = (racine, t, n = 1) => hook(racine, { hook_event_name: 'UserPromptSubmit', prompt_id: `p-m${n}-${Date.now()}`, transcript_path: t, prompt: `Message numéro ${n}` }).texte;
const finDeTour = (racine, t, dernier = 'ok') => hook(racine, { hook_event_name: 'Stop', prompt_id: 'p-1', transcript_path: t, stop_hook_active: false, last_assistant_message: dernier }).texte;
const envoyer = (racine, t, to, reponse = { success: true, message: 'Message sent' }) => hook(racine, {
  hook_event_name: 'PostToolUse', prompt_id: 'p-1', transcript_path: t, tool_name: 'SendMessage',
  tool_input: { to, summary: 'réponse', message: 'Voici la réponse' }, tool_response: reponse,
}).texte;
const attend = texte => /Sous-agent\(s\) qui attendent TA réponse/.test(texte);
const lignes = racine => JSON.parse(fs.readFileSync(path.join(racine, '.etat', `${PROJET}.claude.json`), 'utf8')).lignes;
const indexFiche = (racine, id) => JSON.parse(fs.readFileSync(path.join(racine, '.fiches', `claude-${id}.json`), 'utf8'));
// Un sous-agent demande de l'aide (commande réelle, sur sa fiche).
const demande = (racine, id, texte, bloque = false) => {
  const r = cli(racine, ['demander', '--fiche', id, ...(bloque ? ['--bloque'] : []), texte]);
  assert.equal(r.code, 0, r.err);
  return r;
};

test('demander : une question et un blocage s\'écrivent dans la fiche, avec le genre, et disent quoi faire en attendant', () => {
  const racine = racineNeuve('commande');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  const q = demande(racine, A1, 'Quelle branche pour le correctif ?');
  assert.match(q.out, /^Demande notée \(question\) dans .*fiches.* : l'orchestrateur en est prévenu à son prochain événement, et rappelé tant qu'il ne t'a pas répondu\. En attendant, continue ce qui ne dépend pas de sa réponse ; si plus rien n'avance, finis ton tour en disant ce que tu attends\. Sa réponse t'arrive comme un message\./);
  const b = demande(racine, A1, 'pas d\'accès à la base de préproduction', true);
  assert.match(b.out, /^Demande notée \(bloque\)/);
  const index = indexFiche(racine, A1);
  assert.deepEqual(index.signalements.map(s => [s.genre, s.texte]), [['question', 'Quelle branche pour le correctif ?'], ['bloque', 'pas d\'accès à la base de préproduction']]);
  assert.match(fs.readFileSync(index.fiche, 'utf8'), /\| question \| Quelle branche pour le correctif \?\n/);
  assert.match(fs.readFileSync(index.fiche, 'utf8'), /\| bloque \| pas d'accès à la base de préproduction\n/);
  // Sans fiche, ou pour un sous-agent inconnu : une erreur claire, rien d'écrit.
  assert.match(cli(racine, ['demander', 'sans fiche']).err, /--fiche <ID de travail du sous-agent> requis/);
  assert.match(cli(racine, ['demander', '--fiche', 'inconnu', 'x']).err, /aucune fiche pour le sous-agent inconnu/);
  // Le texte peut venir d'un fichier.
  const f = path.join(racine, 'question.txt');
  fs.writeFileSync(f, 'Question longue\nsur deux lignes');
  assert.equal(cli(racine, ['demander', '--fiche', A1, '--fichier', f]).code, 0);
  assert.equal(indexFiche(racine, A1).signalements[2].texte, 'Question longue sur deux lignes');
  // L'aide de la CLI la décrit.
  assert.match(cli(racine, ['help']).out, /demander --fiche <ID du sous-agent> \[--bloque\] "question"/);
});

test('garde : un sous-agent peut demander de l\'aide sur SA fiche seulement', () => {
  const racine = racineNeuve('garde');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  const S = `node "${HOOK.replace(/\\/g, '/')}"`;
  const juge = (command, agent_id) => hook(racine, { hook_event_name: 'PreToolUse', transcript_path: t, tool_name: 'Bash', tool_input: { command }, agent_id });
  assert.equal(juge(`${S} demander --fiche ${A1} "ma question"`, A1).refus, false);
  assert.equal(juge(`${S} demander --fiche ${A1} --bloque "je suis bloqué"`, A1).refus, false);
  assert.equal(juge(`${S} demander --fiche ${A2} "dans la fiche d'un autre"`, A1).refus, true);
  assert.equal(juge(`${S} demander "sans fiche"`, A1).refus, true);
  assert.equal(juge(`${S} ajouter --projet x "y"`, A1).refus, true, 'le reste de la CLI d\'écriture reste fermé');
  // L'orchestrateur (sans agent_id) n'est pas limité.
  assert.equal(juge(`${S} demander --fiche ${A1} "x"`, undefined).refus, false);
  // Le refus d'un sous-agent parle de la commande demander.
  assert.match(juge(`${S} ajouter --projet x "y"`, A1).texte, /un besoin d'aide se demande \(commande « demander »\)/);
});

test('signalement d\'une question ou d\'un blocage : il dit COMMENT répondre (SendMessage, identifiant du sous-agent)', () => {
  const racine = racineNeuve('comment');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  demande(racine, A1, 'Quelle branche ?');
  const dit = outil(racine, t);
  assert.match(dit, /^Signalement du sous-agent C-0001 « Vague X » \(question\) : « Quelle branche \? »\. Réponds-lui\. Sa fiche : .*\. Pour lui répondre : l'outil SendMessage avec to = "a1111111111111111" \(le message relance le sous-agent s'il s'est arrêté\)\. Tant que tu ne lui as pas répondu, ce rappel revient/);
  // Une note « déjà fait » n'est pas une demande de réponse : pas de consigne de réponse.
  cli(racine, ['note', '--fiche', A1, '--genre', 'deja-fait', 'C-0009 : corrigé par abc']);
  assert.doesNotMatch(outil(racine, t), /Pour lui répondre/);
  // Un simple outil ne redit pas la question : le rappel n'est pas à chaque outil.
  assert.equal(outil(racine, t), '');
});

test('rappel : tant que l\'orchestrateur n\'a pas répondu, la question revient à chaque événement forcé, jamais à un simple outil', () => {
  const racine = racineNeuve('rappel-force');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  demande(racine, A1, 'Quelle branche ?');
  // Premier événement forcé : le signalement est dit, le rappel ne le répète pas au même moment.
  const m1 = message(racine, t, 1);
  assert.match(m1, /^Signalement du sous-agent C-0001/m);
  assert.ok(!attend(m1), 'pas de rappel dans l\'événement qui vient de dire le signalement');
  // Événements suivants : outil simple (rien), nouveau message (rappel), démarrage et compactage (rappel).
  assert.ok(!attend(outil(racine, t)));
  const m2 = message(racine, t, 2);
  assert.match(m2, /Sous-agent\(s\) qui attendent TA réponse \(1\) : C-0001 « Vague X » \(a1111111111111111\) : question « Quelle branche \? »\. Pour lui répondre : l'outil SendMessage avec to = "a1111111111111111"/);
  const debut = hook(racine, { hook_event_name: 'SessionStart', transcript_path: t, source: 'resume' }).texte;
  assert.ok(attend(debut), 'rappel au démarrage ou à la reprise de la session');
  const compactage = hook(racine, { hook_event_name: 'SessionStart', transcript_path: t, source: 'compact' }).texte;
  assert.ok(attend(compactage), 'rappel après un compactage');
  // Un blocage plus récent est dit BLOQUÉ, la question plus ancienne est comptée.
  demande(racine, A1, 'pas d\'accès à la base', true);
  const m3 = message(racine, t, 3);
  assert.match(m3, /Signalement du sous-agent C-0001 « Vague X » \(bloque\)/);
  const m4 = message(racine, t, 4);
  assert.match(m4, /: BLOQUÉ « pas d'accès à la base » \(\+ 1 plus ancienne\(s\)\)/);
});

test('rappel en fin de tour : une fois par état, et de nouveau quand l\'état change', () => {
  const racine = racineNeuve('rappel-stop');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  assert.ok(!attend(finDeTour(racine, t)), 'rien à rappeler sans question');
  demande(racine, A1, 'Quelle branche ?');
  const f1 = finDeTour(racine, t);
  assert.match(f1, /Sous-agent\(s\) qui attendent TA réponse \(1\) : C-0001 « Vague X » .* : question « Quelle branche \? »/);
  assert.ok(!attend(finDeTour(racine, t)), 'un état inchangé ne relance pas chaque tour');
  demande(racine, A1, 'Et la version ?');
  assert.ok(attend(finDeTour(racine, t)), 'une nouvelle question change l\'état');
  assert.ok(!attend(finDeTour(racine, t)));
});

test('réponse : un message envoyé à CE sous-agent arrête le rappel ; un autre destinataire, un envoi refusé ou un message d\'un sous-agent non', () => {
  const racine = racineNeuve('reponse');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  lancer(racine, t, A2, 'Vague Y');
  demande(racine, A1, 'Quelle branche ?');
  message(racine, t, 1); // dit le signalement
  // Pas une réponse : autre destinataire, envoi refusé, destinataire trop court pour être un identifiant.
  envoyer(racine, t, A2);
  envoyer(racine, t, A1, { success: false, error: 'refusé' });
  envoyer(racine, t, 'a11');
  assert.ok(attend(message(racine, t, 2)), 'toujours sans réponse');
  // Un sous-agent qui envoie un message n'est pas l'orchestrateur.
  hook(racine, { hook_event_name: 'PostToolUse', transcript_path: t, agent_id: A2, tool_name: 'SendMessage', tool_input: { to: A1, message: 'x' }, tool_response: { success: true } });
  assert.ok(attend(message(racine, t, 3)));
  // La réponse (début d'identifiant de 7 caractères au moins accepté) : le rappel s'arrête partout.
  envoyer(racine, t, A1.slice(0, 7));
  assert.ok(!attend(message(racine, t, 4)));
  assert.ok(!attend(finDeTour(racine, t)));
  assert.ok(!attend(hook(racine, { hook_event_name: 'SessionStart', transcript_path: t, source: 'compact' }).texte));
  // Une nouvelle question, après la réponse, est de nouveau rappelée.
  demande(racine, A1, 'Autre question ?');
  assert.match(message(racine, t, 5), /^Signalement du sous-agent C-0001/m);
  assert.ok(attend(message(racine, t, 6)));
  // Message d'un sous-agent relancé (resumedAgentId) : c'est aussi une réponse.
  envoyer(racine, t, A1, { success: true, message: 'Resuming agent a111111', resumedAgentId: A1 });
  assert.ok(!attend(message(racine, t, 7)));
});

test('fin du rappel : sous-agent fini (sa livraison prend le relais) ou ligne close sur preuve', () => {
  const fini = racineNeuve('fini');
  const t = transcript(fini);
  lancer(fini, t, A1, 'Vague X');
  demande(fini, A1, 'Quelle branche ?');
  message(fini, t, 1);
  assert.ok(attend(message(fini, t, 2)));
  hook(fini, {
    hook_event_name: 'SubagentStop', agent_id: A1, agent_type: 'general-purpose', stop_hook_active: false,
    last_assistant_message: 'rapport', transcript_path: t, agent_transcript_path: `C:\\tmp\\subagents\\agent-${A1}.jsonl`,
  }, { CONTEXT_LEDGER_DELAI_ARRET_S: '0' });
  const apres = message(fini, t, 3);
  assert.ok(!attend(apres), 'un sous-agent fini n\'attend plus de réponse');
  assert.match(apres, /Sous-agent\(s\) terminé\(s\)|TERMINÉ/, 'sa livraison est rappelée à la place');
  // Ligne close sur preuve [ctx C-0001] dans un fichier d'historique.
  const close = racineNeuve('close');
  const t2 = transcript(close);
  lancer(close, t2, A1, 'Vague X');
  demande(close, A1, 'Quelle branche ?');
  message(close, t2, 1);
  assert.ok(attend(message(close, t2, 2)));
  // L'événement seul est joué (comme les autres bancs) : rien n'est écrit dans le vrai dossier d'historique.
  const histo = path.join(path.dirname(close), 'history', 'aide-essai.claude.md');
  const contenu = '## 2000-01-01 10:00 | docs | essai - Claude\n- fait [ctx C-0001]\n';
  hook(close, { hook_event_name: 'PostToolUse', transcript_path: t2, tool_name: 'Write', tool_input: { file_path: histo, content: contenu }, tool_response: {} });
  assert.equal(lignes(close)['C-0001'].statut, 'fait', 'la ligne est close');
  assert.ok(!attend(message(close, t2, 3)));
  assert.ok(!attend(finDeTour(close, t2)));
});

test('consigne du sous-agent : besoin d\'aide, commande demander, puis continuer ou finir son tour en disant ce qu\'il attend', () => {
  const racine = racineNeuve('consigne');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  const sa = { agent_id: A1, agent_type: 'general-purpose' };
  const consigne = hook(racine, Object.assign({ hook_event_name: 'SubagentStart', transcript_path: t }, sa)).texte;
  assert.match(consigne, /Besoin d'aide, d'une décision ou d'une précision de l'orchestrateur : `node "[^"]*context-ledger\.js" demander --fiche a1111111111111111 "ta question"` \(`--bloque` si tu ne peux plus avancer\) ; il en est prévenu et rappelé tant qu'il ne t'a pas répondu\./);
  assert.match(consigne, /Une demande s'écrit dans ta fiche, sauf si ta mission t'interdit expressément toute écriture ailleurs que dans ses livrables \(dis alors ta question dans ton rapport\)\./);
  assert.match(consigne, /En attendant : continue ce qui ne dépend pas de sa réponse ; si plus rien n'avance, finis ton tour en disant clairement ce que tu attends \(il t'enverra sa réponse comme un message\)\./);
  // Après SON compactage, la fiche lui est rendue avec la même consigne.
  hook(racine, Object.assign({ hook_event_name: 'PostCompact', transcript_path: t }, sa));
  const reprise = hook(racine, Object.assign({ hook_event_name: 'PostToolUse', transcript_path: t, tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: {} }, sa)).texte;
  assert.match(reprise, /Fichier contexte : ton contexte de sous-agent vient d'être compacté\./);
  assert.match(reprise, /Besoin d'aide, d'une décision ou d'une précision de l'orchestrateur : `node "[^"]*context-ledger\.js" demander --fiche a1111111111111111 "ta question"`/);
});

// ------------------------------------------------------------------ preuves par mutation
// Chaque mutation retire UNE protection dans une copie du hook et de son noyau ; le banc, relancé sur la copie,
// doit rougir. Une ancre est un commentaire « ancre-mutation:<nom> » : la ligne qui le porte est remplacée.
const H = 'claude/context-ledger.js';
const N = 'lib/context-ledger-core.js';
const MUTATIONS = [
  ['demander-sous-agent', N, "  if (!['note'].includes(commande.toLowerCase()) || !agentId) return false;"],
  ['demander-genre', N, "        const genre = 'question';"],
  ['signalement-comment-repondre', N, "      const repondre = '';"],
  ['questions-forcees', N, '  // MUTATION : rappel des questions retiré des événements forcés'],
  ['questions-fin-de-tour', N, '  // MUTATION : rappel des questions retiré de la fin de tour'],
  ['questions-une-fois-par-etat', N, '      if (false) return true;'],
  ['question-repondue', N, '      && true'],
  ['question-agent-fini', N, '    if (!estObjet(t) || t.clos) continue;'],
  ['question-ligne-close', N, '    if (!l) continue;'],
  ['reponse-notee', N, '    if (y) y.reponduLe = null;'],
  ['reponse-detectee', H, '  // MUTATION : message envoyé au sous-agent non vu'],
  ['consigne-demander', N, "    '',"],
  ['reprise-demander', N, "    '',"],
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

test('mutation : chaque protection de la demande d\'aide retirée rend le banc rouge', { skip: EN_MUTATION }, () => {
  const temoin = relancer(copieMutee('temoin'));
  assert.equal(temoin.status, 0, 'la copie non mutée doit être verte :\n' + temoin.stdout);
  const survivantes = [];
  for (const [ancre, fichier, remplacement] of MUTATIONS) {
    const r = relancer(copieMutee(ancre, fichier, ancre, remplacement));
    if (r.status === 0 || !/^not ok \d+ - /m.test(r.stdout)) survivantes.push(ancre);
  }
  assert.deepEqual(survivantes, [], 'mutations restées vertes');
});
