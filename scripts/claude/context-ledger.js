#!/usr/bin/env node
'use strict';
// context-ledger.js : adaptateur CLAUDE CODE du fichier contexte (liste de travail sur disque)
// + point d'entrée de la CLI. Noyau : ../lib/context-ledger-core.js (API documentée en tête).
//
// Hooks (Claude Code 2.1.284) : UserPromptSubmit, SessionStart, PostToolUse (fichiers, commits, lancement
// d'un sous-agent ou d'un workflow), PreToolUse (garde), Stop, SubagentStart (fiche du sous-agent),
// SubagentStop (fin d'un sous-agent), PostCompact (compactage d'un sous-agent).
// Sortie vers le modèle : UNIQUEMENT hookSpecificOutput.additionalContext (<= 9 000 caractères) ; le
// systemMessage d'un hook synchrone n'atteint jamais le modèle.
// Événement venu d'un sous-agent (agent_id, ou transcript rangé sous « subagents ») : jamais la liste ni
// les messages de l'orchestrateur. Il reçoit sa consigne et le chemin de sa fiche à son démarrage (redonnés à
// son premier outil si son transcript ne les contient pas), puis sa fiche après un compactage de son
// contexte. La garde PreToolUse lui laisse la lecture de la liste et lui
// refuse toute écriture, sauf une note dans sa propre fiche. SubagentStop porte l'agent_id du sous-agent fini.
// Toute erreur interne : silence et exit 0 (un hook qui plante ne doit jamais bloquer l'utilisateur),
// sauf la garde PreToolUse qui refuse si l'appel vise la racine contexte ou la CLI.
//
// CLI : node "<ce script>" <commande> --projet <projet> [args]
// L'agent est déduit de l'emplacement de CE script (__dirname), jamais du payload.
//
// Messages envoyés PENDANT un tour (mesuré avec Claude Code 2.1.284) : ils déclenchent
// UserPromptSubmit avec le prompt_id du tour EN COURS (la clé d'un message porte donc aussi l'empreinte de
// son texte), et le transcript les range en pièce jointe « queued_command » (origin.kind = human,
// commandMode = prompt). Filet : chaque événement (SessionStart, UserPromptSubmit, PostToolUse, Stop) lit
// la suite du transcript (transcript_path) depuis le dernier octet vu et enregistre mot pour mot ceux que
// UserPromptSubmit n'a pas déjà enregistrés.

const crypto = require('crypto');
const path = require('path');
const config = require('../lib/config.js');
const core = require('../lib/context-ledger-core.js');

function reconcilierContenu() {
  return core.reconcilierDansHook({ agent: AGENT, base: process.env.CONTEXT_LEDGER_PREUVES_DIR || config.maison() });
}

const AGENT = core.agentDepuisChemin(__dirname);
const SCRIPT = __filename;
const PLAFOND = core.PLAFOND;

// Règle des documents opérationnels. Texte identique à celui de l'adaptateur Codex : une seule
// formulation pour tous les agents.
const REGLE_6BIS = 'Règle : un problème trouvé en route et suivi nulle part s\'inscrit ici (ajouter sans --de) ; un travail qui suit un document opérationnel (plan à cases, audit, reste à faire) ne recopie pas ses problèmes ici, le document fait foi et un problème manquant s\'y ajoute en case ; une seule source par problème.';

// Ajoute une ligne en bas d'un texte du noyau sans dépasser le plafond : si ça déborde, les dernières
// lignes « - ... » partent et la mention « (N lignes de plus : lister) » est mise à jour (N cumule ce que
// le noyau avait déjà omis). Même logique que ajuster() de l'adaptateur Codex.
function ajuster(texte, bas, lister) {
  const joindre = ls => ls.filter(x => x !== '' && x != null).join('\n');
  const complet = joindre([texte, bas]);
  if (complet.length <= PLAFOND) return complet;
  const lignes = String(texte || '').split('\n');
  let dejaOmises = 0;
  const iPlus = lignes.findIndex(l => /^\(\d+ lignes de plus : /.test(l));
  let pos = -1;
  if (iPlus >= 0) { dejaOmises = parseInt(lignes[iPlus].slice(1), 10) || 0; lignes.splice(iPlus, 1); pos = iPlus; }
  let omises = 0;
  for (;;) {
    const total = omises + dejaOmises;
    const essai = lignes.slice();
    if (total) essai.splice(pos >= 0 ? Math.min(pos, essai.length) : essai.length, 0, `(${total} lignes de plus : ${lister})`);
    const t = joindre([essai.join('\n'), bas]);
    if (t.length <= PLAFOND) return t;
    let i = -1;
    for (let k = lignes.length - 1; k >= 0; k--) if (lignes[k].startsWith('- ')) { i = k; break; }
    if (i < 0) return t.slice(0, PLAFOND - 1) + '…';
    lignes.splice(i, 1);
    pos = i;
    omises++;
  }
}

function sortir(evenement, texte) {
  if (!texte) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: evenement, additionalContext: core.composerContexte(texte, [], '', '') },
  }));
}

// ---------------------------------------------------------------------------
// Filet de réinjection après compactage (version 0.6.0). Avant : la liste ne revenait
// que par SessionStart(compact) ; si ce hook échouait (verrou occupé, délai dépassé), l'erreur était avalée et
// rien ne retenait qu'une réinjection était due. Maintenant PostCompact pose un drapeau par session ;
// SessionStart, quand il a réellement émis la liste, laisse un témoin ; le premier PostToolUse suivant prend
// le drapeau (suppression atomique : un seul processus) et redonne la liste, sauf si le témoin montre que
// SessionStart l'a déjà fait pour ce compactage (les deux événements à moins de deux minutes d'écart, dans
// un ordre ou dans l'autre). Même idée que le drapeau de l'adaptateur Codex.
const APRES_COMPACTAGE = 'Réinjection après compactage : ce fichier fait foi pour ce qui reste, pas le résumé de compactage.';
const ECART_TEMOIN_MS = 120000;
function cheminFilet(sessionId, suffixe) {
  const s = String(sessionId || '').replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 120);
  return path.join(core.racine(), '.sessions', `reinject-${AGENT}-${s}${suffixe}`);
}
function poserDrapeau(sessionId) {
  if (!sessionId) return;
  const fs = require('fs');
  const f = cheminFilet(sessionId, '');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, new Date().toISOString() + '\n');
}
function poserTemoin(sessionId) {
  if (!sessionId) return;
  const fs = require('fs');
  try {
    const f = cheminFilet(sessionId, '.vu');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, new Date().toISOString() + '\n');
  } catch (_) { /* au pire la liste sera redite une fois */ }
}
// Vrai si une réinjection est due : le drapeau existait, CE processus l'a pris, et SessionStart ne l'a pas déjà servie.
function reinjectionDue(sessionId) {
  if (!sessionId) return false;
  const fs = require('fs');
  const f = cheminFilet(sessionId, '');
  let pose = 0;
  try { pose = fs.statSync(f).mtimeMs; } catch (_) { return false; }
  try { fs.unlinkSync(f); } catch (_) { return false; } // ancre-mutation:filet-prise-unique
  let vu = 0;
  try { vu = fs.statSync(cheminFilet(sessionId, '.vu')).mtimeMs; } catch (_) { vu = 0; }
  return !(vu && Math.abs(vu - pose) < ECART_TEMOIN_MS); // ancre-mutation:filet-temoin
}
// Le message de l'utilisateur reçoit déjà la liste : le drapeau n'a plus lieu d'être.
function effacerDrapeau(sessionId) {
  if (!sessionId) return;
  try { require('fs').unlinkSync(cheminFilet(sessionId, '')); } catch (_) { /* pas de drapeau */ }
}

function refuser(raison) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: raison },
  }));
}

// Sous charge (plusieurs sessions, hooks parallèles), le verrou de 3 s du noyau peut expirer : mesuré,
// 1 `ajouter` sur 10 refusé « verrou occupé » sur une machine saturée. Cette erreur est levée AVANT
// toute écriture : on réessaie (même correction que l'adaptateur Codex).
const DELAI_MESSAGE_MS = 6000;
const DELAI_CLI_MS = 8000;
function patienter(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
function verrouOccupe(e) { return /verrou occupé/.test(e && e.message ? e.message : String(e)); }

function enregistrerAvecReessai(input, prompt, cle = input.prompt_id) {
  const limite = Date.now() + DELAI_MESSAGE_MS;
  for (;;) {
    try {
      return core.enregistrerMessage({
        agent: AGENT, sessionId: input.session_id, promptId: cle, cwd: input.cwd, texte: prompt,
      });
    } catch (e) {
      if (!verrouOccupe(e) || Date.now() > limite) throw e; // ancre-mutation:message-reessai
      patienter(50 + Math.floor(Math.random() * 100));
    }
  }
}

// ---------------------------------------------------------------------------
// Messages de l'utilisateur envoyés pendant un tour (pièces jointes « queued_command » du transcript)

// Une ligne du transcript -> { cle, texte } si c'est un message humain mis en file, sinon null.
// Exclus : notifications de tâche, messages d'agents (origin.kind = peer), relances de l'application
// (origin absent), entrées de sous-agent (isSidechain).
function messageHumainEnFile(ligne) {
  let o;
  try { o = JSON.parse(ligne); } catch (_) { return null; }
  const a = o && o.attachment;
  if (!o || o.type !== 'attachment' || o.isSidechain || !a || a.type !== 'queued_command') return null;
  if (!a.origin || a.origin.kind !== 'human' || a.commandMode !== 'prompt') return null;
  let texte = '';
  if (typeof a.prompt === 'string') texte = a.prompt;
  else if (Array.isArray(a.prompt)) {
    texte = a.prompt.map(b => {
      if (b && b.type === 'text') return String(b.text || '');
      if (b && b.type === 'image') return '[image jointe]';
      return '';
    }).filter(Boolean).join('\n');
  }
  if (!texte.trim()) return null;
  // Jamais un message de l'utilisateur : un texte de machine ou le message d'un autre agent, même mis en file.
  if (core.texteDeMachine(texte) || core.expediteurMessageAgent(texte)) return null;
  const id = a.source_uuid || o.uuid || crypto.createHash('sha1').update(String(a.timestamp || '') + texte).digest('hex').slice(0, 16);
  return { cle: 'file:' + id, texte, ts: Date.parse(a.timestamp || o.timestamp) || 0 };
}

function empreinte(t) { return crypto.createHash('sha1').update(String(t)).digest('hex').slice(0, 12); }

// Clé d'un message soumis par UserPromptSubmit. Mesuré (cause d'une perte de messages) : un message envoyé
// PENDANT un tour déclenche bien UserPromptSubmit, mais avec le prompt_id du tour en cours. Dédoublonner par
// prompt_id seul jetait donc tous ces messages : la clé porte aussi l'empreinte du texte.
function cleMessage(input, texte) {
  return input.prompt_id ? `${input.prompt_id}:${empreinte(texte)}` : undefined; // ancre-mutation:cle-message
}

// Vrai si ce texte est déjà enregistré pour cette session depuis `depuisMs` : l'autre voie (UserPromptSubmit
// ou lecture du transcript) est passée avant. Un message ne donne jamais deux M.
function dejaEnregistre(input, texte, depuisMs) {
  try {
    const projet = core.projetDeSession(AGENT, input.session_id, input.cwd);
    const e = core.lireLedger(projet, AGENT);
    return Object.keys(e.demandes).some(id => {
      const d = e.demandes[id];
      return d.session === input.session_id && d.texte === texte && (Date.parse(d.ts) || 0) >= depuisMs;
    });
  } catch (_) { return false; }
}

// Un message reçu pendant un tour s'ajoute au tour : le début et la clé du tour d'origine sont conservés
// (un seul rappel de fin de tour, qui cite tous les messages du tour encore à trier).
function rattacherAuTour(input, avant, id) {
  if (!avant || !avant.tourDebut) return;
  try {
    core.modifierSession(AGENT, input.session_id, s => {
      s.promptCourant = avant.promptCourant || null;
      s.tourDebut = avant.tourDebut;
      s.tourMessages = (Array.isArray(avant.tourMessages) ? avant.tourMessages : []).filter(x => x !== id).concat(id);
    });
  } catch (_) { /* le message est enregistré : seul le rattachement au tour manque */ }
}

// Suite du transcript depuis le dernier octet vu (noyau : suiteTranscript). Premier passage sur un transcript
// déjà existant : sert de base, rien n'est enregistré. Retourne null s'il n'y a rien de nouveau.
function suiteTranscript(input) {
  const messages = [];
  const fins = []; // notifications de fin de tâche de fond (sous-agents, workflows)
  const r = core.suiteTranscript({
    agent: AGENT, sessionId: input.session_id, fichier: input.transcript_path,
    surLigne: ligne => {
      if (ligne.includes('<task-notification>')) {
        const t = finDeTacheDansLigne(ligne.toString('utf8'));
        if (t) fins.push(t);
      }
      if (!ligne.includes('"queued_command"')) return;
      const m = messageHumainEnFile(ligne.toString('utf8'));
      if (m) messages.push(m);
    },
  });
  return r ? { messages, fins, vu: r.vu, base: r.base } : null;
}

// ---------------------------------------------------------------------------
// Livraisons des sous-agents et des workflows. Le suivi lui-même est dans le
// noyau (suivreTache, finirTache, texteLivraisons) ; ici, seulement les formes propres à Claude Code.

// Notification de fin de tâche contenue dans un texte -> { id, statut, etat } ou null.
function finDeTache(texte) {
  const t = String(texte || '');
  if (!t.includes('<task-notification>')) return null;
  const id = (/<task-id>([^<\s]+)<\/task-id>/.exec(t) || [])[1];
  if (!id) return null;
  return { id, statut: (/<status>([^<]+)<\/status>/.exec(t) || [])[1] || 'terminé', etat: etatDeNotification(t) };
}

// État réel que la notification dit d'un sous-agent. Formes relevées dans une session réelle : le statut vaut
// « completed » dans les trois cas, seul le texte les distingue. Le résultat prime : un rapport rendu est une fin
// même si du travail de fond tourne encore. null : forme inconnue (workflow, autre version), le statut fait foi
// comme avant.
function etatDeNotification(t) {
  const resultat = (/<result>([\s\S]*?)<\/result>/.exec(t) || [])[1] || '';
  if (/report was delivered to you/i.test(resultat)) return 'rapport'; // ancre-mutation:notification-rapport
  if (/ended without delivering a report/i.test(resultat)) return 'sans-rapport'; // ancre-mutation:notification-sans-rapport
  // Attente : chacun des trois marqueurs suffit (le résultat, la note, le résumé).
  if (/has not reported yet/i.test(resultat)) return 'attente'; // ancre-mutation:notification-attente-resultat
  if (/<note>\s*This agent stopped with background work of its own still running/i.test(t)) return 'attente'; // ancre-mutation:notification-attente-note
  if (/<summary>[^<]*is waiting on its own background work\s*<\/summary>/i.test(t)) return 'attente'; // ancre-mutation:notification-attente-resume
  return null;
}

// Une ligne du transcript : notification arrivée en cours de tour (pièce jointe) ou en tour séparé.
function finDeTacheDansLigne(ligne) {
  let o;
  try { o = JSON.parse(ligne); } catch (_) { return null; }
  if (!o || o.isSidechain) return null;
  const a = o.attachment;
  if (o.type === 'attachment' && a && a.type === 'queued_command' && a.commandMode === 'task-notification') return finDeTache(a.prompt);
  if (o.type === 'user' && o.message && typeof o.message.content === 'string' && o.message.content.trimStart().startsWith('<task-notification>')) return finDeTache(o.message.content);
  return null;
}

// Tâche de fond lancée par cet appel d'outil (forme relevée dans les transcripts de Claude Code 2.1.284) :
// Agent -> tool_response { isAsync, status: 'async_launched', agentId, outputFile } ;
// Workflow -> tool_response { status: 'async_launched', taskId, workflowName, transcriptDir }.
function tacheLancee(input) {
  const ti = input.tool_input || {};
  let tr = input.tool_response;
  if (typeof tr === 'string') { try { tr = JSON.parse(tr); } catch (_) { tr = {}; } }
  if (!tr || typeof tr !== 'object') return null;
  if (input.tool_name === 'Agent' && tr.agentId && (tr.isAsync || tr.status === 'async_launched')) {
    // mission : le brief mot pour mot (tool_input.prompt), copié dans la fiche du sous-agent.
    return { id: String(tr.agentId), genre: ti.subagent_type || 'agent', titre: String(ti.description || tr.description || 'sans titre'), resultat: String(tr.outputFile || ''), mission: typeof ti.prompt === 'string' ? ti.prompt : '' };
  }
  if (input.tool_name === 'Workflow' && tr.taskId && tr.status === 'async_launched') {
    return { id: String(tr.taskId), genre: 'workflow', titre: String(tr.workflowName || tr.summary || 'sans titre'), resultat: String(tr.transcriptDir || '') };
  }
  return null;
}

// Sous-agent déjà suivi que cet appel d'outil fait repartir : l'outil d'envoi de message à un agent
// (SendMessage) répond { success, message: 'Resuming agent ...', resumedAgentId }. Un message envoyé à un agent
// encore en train de tourner ne porte pas resumedAgentId : ce n'est pas une relance.
function tacheRelancee(input) {
  if (input.tool_name !== 'SendMessage') return null;
  let tr = input.tool_response;
  if (typeof tr === 'string') { try { tr = JSON.parse(tr); } catch (_) { return null; } }
  return tr && typeof tr === 'object' && tr.resumedAgentId ? String(tr.resumedAgentId) : null;
}

// Message que l'agent principal envoie à un sous-agent (SendMessage, tool_input.to = identifiant du sous-agent) : ses
// questions et blocages d'avant sont répondus (demande d'aide). Un envoi refusé (success false) ne répond à rien.
function destinataireMessage(input) {
  if (input.tool_name !== 'SendMessage') return null;
  const to = input.tool_input && input.tool_input.to;
  let tr = input.tool_response;
  if (typeof tr === 'string') { try { tr = JSON.parse(tr); } catch (_) { tr = null; } }
  if (tr && typeof tr === 'object' && tr.success === false) return null;
  return typeof to === 'string' && to.trim() ? to.trim() : null;
}

// Fin d'une tâche suivie. reprise = true seulement pour un événement reçu en direct (SubagentStop) : le
// transcript et les tours de notification peuvent revoir une fin déjà traitée.
function marquerFin(input, id, statut, reprise = false, depuisArret = false) {
  return core.finirTache({ agent: AGENT, sessionId: input.session_id, id, statut, reprise, depuisArret,
    resultat: input.agent_transcript_path, livraisonId: input.turn_id || input.tool_use_id,
    dernierMessage: input.last_assistant_message });
}

// Ce qu'une notification de fin fait au suivi (l'état réel est dit, jamais supposé) :
//  - le sous-agent attend son propre travail de fond : il reste « en cours », sa ligne le dit, rien n'est annoncé ;
//  - il s'est arrêté sans rendre son rapport : la fin est marquée « sans rapport » ;
//  - sinon : la fin, avec le statut de la notification. Elle confirme l'arrêt vu en direct, s'il y en a un.
function appliquerNotification(input, f) {
  if (f.etat === 'attente') return core.attendreTache({ agent: AGENT, sessionId: input.session_id, id: f.id }); // ancre-mutation:notification-attente-appliquee
  return marquerFin(input, f.id, f.etat === 'sans-rapport' ? 'sans rapport' : f.statut, false, true);
}

// Ce que l'orchestrateur doit lire avant la fin du tour : fins pas encore annoncées (SubagentStop marque
// une fin sans rien lui dire) et rappel des résultats qui attendent. Le rappel de fin de tour reste le filet.
// force : tout ce qui attend est redit, sans délai (nouveau message de l'utilisateur, démarrage, reprise, liste
// redonnée après un compactage, rapport de fin reçu) : un sous-agent fini ne s'oublie jamais « après un
// compactage ou après des demandes multiples ».
function suiviEnCours(input, force) {
  try { return core.texteSuiviEnCours({ agent: AGENT, sessionId: input.session_id, force: !!force }); } catch (_) { return ''; } // ancre-mutation:suivi-en-cours
}

// Enregistre les messages en file trouvés. Un message en file appartient au tour en cours : le début et la
// clé du tour sont conservés, et le message s'ajoute aux messages du tour (rappel de fin de tour).
// En cas d'échec, l'octet vu n'avance pas : le message sera réessayé au prochain événement.
function rattraperMessagesEnFile(input) {
  const bilan = { ids: [], messages: [], echecs: [], projet: null };
  let suite = null;
  try { suite = suiteTranscript(input); } catch (_) { return bilan; }
  if (!suite) return bilan; // ancre-mutation:file-rattrapage
  for (const m of suite.messages) {
    // UserPromptSubmit a pu enregistrer ce message avant la lecture du transcript : pas de second M.
    if (dejaEnregistre(input, m.texte, m.ts ? m.ts - 5000 : Date.now() - 120000)) continue; // ancre-mutation:file-doublon
    let avant = null;
    try { avant = core.lireSession(AGENT, input.session_id); } catch (_) { avant = null; }
    let r;
    try { r = enregistrerAvecReessai(input, m.texte, m.cle); } catch (e) {
      bilan.echecs.push({ texte: m.texte, erreur: e && e.message ? e.message : String(e) });
      continue;
    }
    if (!r || !r.id || r.doublon) continue;
    bilan.ids.push(r.id);
    bilan.messages.push({ id: r.id, texte: m.texte });
    bilan.projet = r.projet;
    rattacherAuTour(input, avant, r.id);
  }
  // Fins de sous-agents et de workflows vues dans le transcript (filet de SubagentStop). L'annonce à
  // l'orchestrateur est faite par suiviEnCours, quel que soit l'événement qui a marqué la fin.
  for (const f of suite.fins || []) {
    try { appliquerNotification(input, f); } catch (_) { /* réessayé par SubagentStop ou au rappel */ }
  }
  if (!bilan.echecs.length) {
    try { core.modifierSession(AGENT, input.session_id, s => { s.transcriptVu = suite.vu; }); } catch (_) { /* relu au prochain passage */ }
  }
  return bilan;
}

function texteMessagesEnFile(bilan) {
  const out = [];
  if (bilan.ids.length) out.push(`Message(s) de l'utilisateur reçu(s) pendant ce tour, enregistré(s) mot pour mot : ${bilan.ids.join(', ')}. À trier comme tout message.`);
  for (const e of bilan.echecs) {
    const t = e.texte.length > 1500 ? e.texte.slice(0, 1500) + '…' : e.texte;
    out.push(`Message de l'utilisateur reçu pendant ce tour et NON enregistré (${e.erreur}) : inscris-le toi-même avec la commande ajouter. Texte : « ${t} »`);
  }
  return out.join('\n');
}

function surUserPromptSubmit(input) {
  try { reconcilierContenu(); } catch (_) { /* prochain evenement */ }
  const prompt = typeof input.prompt === 'string' ? input.prompt : '';
  if (!prompt.trim()) return;
  // UserPromptSubmit se déclenche aussi pour les tours injectés : ce ne sont pas des messages de l'utilisateur.
  // Un tour ouvert par la fin d'un sous-agent marque sa livraison « à traiter » et le dit au modèle.
  if (prompt.trimStart().startsWith('<task-notification>')) {
    try { const f = finDeTache(prompt); if (f) appliquerNotification(input, f); } catch (_) { /* rappelé en fin de tour */ }
    let file = { ids: [], messages: [], echecs: [], projet: null };
    try { file = rattraperMessagesEnFile(input); } catch (_) { /* rien */ }
    sortir('UserPromptSubmit', [texteMessagesEnFile(file), suiviEnCours(input)].filter(Boolean).join('\n'));
    return;
  }
  // Message d'un autre agent (rapport de fin d'un sous-agent, message d'une autre session) : ce n'est pas un
  // message de l'utilisateur, il ne reçoit pas de numéro M. Si l'expéditeur est un sous-agent suivi, sa fin est
  // marquée ; tout ce qui attend est redit.
  const expediteur = core.expediteurMessageAgent(prompt);
  if (expediteur) { // ancre-mutation:agent-message-non-enregistre
    // Un rapport reçu est une livraison en direct, identifiée par son tour et son texte : si la ligne du
    // sous-agent est déjà close (il a été relancé sans que la relance soit vue), une nouvelle ligne le suit.
    try {
      core.finirTache({ agent: AGENT, sessionId: input.session_id, id: expediteur, statut: 'terminé', reprise: true, // ancre-mutation:rapport-nouvelle-livraison
        livraisonId: 'rapport:' + (input.prompt_id || ''), dernierMessage: empreinte(prompt), depuisArret: true }); // ancre-mutation:rapport-depuis-arret
    } catch (_) { /* rappelé en fin de tour */ }
    let file = { ids: [], messages: [], echecs: [], projet: null };
    try { file = rattraperMessagesEnFile(input); } catch (_) { /* rien */ }
    sortir('UserPromptSubmit', [texteMessagesEnFile(file), suiviEnCours(input, true)].filter(Boolean).join('\n')); // ancre-mutation:rappel-force-rapport
    return;
  }
  // Texte soumis par une machine (demande générée par l'application) : ce n'est pas un message de l'utilisateur,
  // rien à trier. Les messages en file et le suivi des sous-agents sont traités quand même.
  if (core.texteDeMachine(prompt)) { // ancre-mutation:machine-non-enregistree
    let file = { ids: [], messages: [], echecs: [], projet: null };
    try { file = rattraperMessagesEnFile(input); } catch (_) { /* rien */ }
    sortir('UserPromptSubmit', [texteMessagesEnFile(file), suiviEnCours(input)].filter(Boolean).join('\n'));
    return;
  }
  try { core.assurerVues(AGENT); } catch (_) { /* l'enregistrement du message passe avant tout */ }
  // Messages restés en file pendant le tour précédent : enregistrés d'abord (ordre chronologique des M).
  let file = { ids: [], messages: [], echecs: [], projet: null };
  try { file = rattraperMessagesEnFile(input); } catch (_) { /* le message courant passe avant tout */ }
  const cle = cleMessage(input, prompt);
  // Le message courant vient peut-être d'être rattrapé depuis le transcript (un message envoyé pendant un
  // tour y est écrit avant que ce hook tourne) : c'est le même message, pas un second.
  const jumeau = (file.messages || []).find(x => x.texte === prompt);
  let r;
  if (jumeau) {
    r = { id: jumeau.id, projet: file.projet, doublon: false };
    file = Object.assign({}, file, { ids: file.ids.filter(x => x !== jumeau.id) });
    if (cle) {
      try {
        core.modifierSession(AGENT, input.session_id, s => {
          s.promptsVus = (Array.isArray(s.promptsVus) ? s.promptsVus : []).concat(cle).slice(-200);
        });
      } catch (_) { /* la vérification par contenu (dejaEnregistre) couvre ce cas */ }
    }
  } else {
    let avant = null;
    try { avant = core.lireSession(AGENT, input.session_id); } catch (_) { avant = null; }
    try {
      r = enregistrerAvecReessai(input, prompt, cle);
    } catch (e) {
      // Jamais de perte silencieuse d'un message de l'utilisateur : copie de secours + consigne au modèle.
      const erreur = e && e.message ? e.message : String(e);
      let fichierSecours = null;
      try { fichierSecours = core.secours({ agent: AGENT, sessionId: input.session_id, promptId: input.prompt_id, texte: prompt, erreur }); } catch (_) { /* rien */ }
      let projet = '_general';
      try { projet = core.projetDeSession(AGENT, input.session_id, input.cwd); } catch (_) { /* repli */ }
      sortir('UserPromptSubmit', core.contexteEchecMessage({ agent: AGENT, projet, script: SCRIPT, erreur, fichierSecours, sessionId: input.session_id }));
      return;
    }
    // Même prompt_id que le tour en cours : message envoyé pendant ce tour, il s'y ajoute au lieu de le remplacer.
    const memeTour = avant && input.prompt_id && String(avant.promptCourant || '').split(':')[0] === input.prompt_id;
    if (memeTour && r && r.id && !r.doublon) rattacherAuTour(input, avant, r.id);
  }
  // Nouveau message de l'utilisateur : les sous-agents finis dont le résultat attend sont redits en entier, à chaque fois.
  const enFile = [texteMessagesEnFile(file), suiviEnCours(input, true)].filter(Boolean).join('\n'); // ancre-mutation:rappel-force-message
  if (r.doublon || !r.id) {
    if (enFile) sortir('UserPromptSubmit', enFile);
    return;
  }
  sortir('UserPromptSubmit', ajuster(
    [enFile, core.contexteMessage({ agent: AGENT, projet: r.projet, idMessage: r.id, script: SCRIPT, sessionId: input.session_id })].filter(Boolean).join('\n'),
    REGLE_6BIS, core.commandes(SCRIPT, r.projet, input.session_id).lister)); // ancre-mutation:regle-6bis-message
}

function surSessionStart(input) {
  try { core.nettoyerTemporaires(); } catch (_) { /* au prochain démarrage */ }
  try { reconcilierContenu(); } catch (_) { /* prochain evenement */ }
  const projet = core.lierSession(AGENT, input.session_id, input.cwd);
  let file = { ids: [], echecs: [], projet: null };
  try { file = rattraperMessagesEnFile(input); } catch (_) { /* la vue reste injectée */ }
  core.assurerVues(AGENT);
  sortir('SessionStart', ajuster(
    [texteMessagesEnFile(file), suiviEnCours(input, true), core.contexteSession({ agent: AGENT, projet, script: SCRIPT, sessionId: input.session_id })].filter(Boolean).join('\n'), // ancre-mutation:rappel-force-demarrage
    REGLE_6BIS, core.commandes(SCRIPT, projet, input.session_id).lister)); // ancre-mutation:regle-6bis-session
  poserTemoin(input.session_id); // la liste vient d'être émise : le filet d'après compactage n'a pas à la redire
}

// Réponses de l'utilisateur à un questionnaire (outil AskUserQuestion) : ce sont ses décisions, mais elles ne
// passent pas par UserPromptSubmit. Sans ce relevé, une décision donnée par questionnaire n'était enregistrée
// nulle part. Forme relevée dans les transcripts de Claude Code 2.1.284 :
// tool_response { questions, answers: { "<question>": "<réponse>" ou [réponses] } }.
function reponsesQuestionnaire(input) {
  if (input.tool_name !== 'AskUserQuestion') return null;
  let tr = input.tool_response;
  if (typeof tr === 'string') { try { tr = JSON.parse(tr); } catch (_) { return null; } }
  const a = tr && typeof tr === 'object' ? tr.answers : null;
  if (!a || typeof a !== 'object') return null;
  const lignes = Object.entries(a).map(([q, r]) => `« ${q} » : « ${Array.isArray(r) ? r.join(' ; ') : String(r)} »`);
  return lignes.length ? `Réponses de l'utilisateur à un questionnaire :\n${lignes.join('\n')}` : null;
}

function surPostToolUse(input) {
  core.assurerVues(AGENT);
  let file = { ids: [], echecs: [], projet: null };
  try { file = rattraperMessagesEnFile(input); } catch (_) { /* les preuves sont traitées quand même */ }
  // Réponses à un questionnaire : enregistrées comme un message de l'utilisateur reçu pendant le tour.
  const reponses = reponsesQuestionnaire(input);
  if (reponses) {
    let avant = null;
    try { avant = core.lireSession(AGENT, input.session_id); } catch (_) { avant = null; }
    try {
      const r = enregistrerAvecReessai(input, reponses, 'questionnaire:' + (input.tool_use_id || empreinte(reponses))); // ancre-mutation:questionnaire
      if (r && r.id && !r.doublon) {
        file.ids.push(r.id);
        file.messages = (file.messages || []).concat({ id: r.id, texte: reponses });
        file.projet = r.projet;
        rattacherAuTour(input, avant, r.id);
      }
    } catch (e) { file.echecs.push({ texte: reponses, erreur: e && e.message ? e.message : String(e) }); }
  }
  // Sous-agent ou workflow lancé en arrière-plan : une ligne de travail le suit jusqu'à la preuve.
  let suivi = '';
  const lancee = tacheLancee(input);
  if (lancee) {
    try {
      const l = core.suivreTache({ agent: AGENT, sessionId: input.session_id, cwd: input.cwd, tache: lancee });
      if (l) suivi = `Fichier contexte : ${lancee.genre === 'workflow' ? 'workflow' : 'sous-agent'} « ${lancee.titre.replace(/\s+/g, ' ').slice(0, 90)} » suivi par ${l}. À sa fin, son résultat devra être lu, vérifié et intégré ; la ligne ne se retire que sur preuve ([ctx ${l}] dans l'historique).`;
    } catch (e) {
      suivi = `Fichier contexte : le sous-agent « ${lancee.titre.slice(0, 90)} » (${lancee.id}) n'a PAS pu être inscrit (${e && e.message ? e.message : e}) : inscris-le toi-même avec la commande ajouter.`;
    }
  }
  // Sous-agent déjà suivi que ce message fait repartir : suivi de nouveau, sa prochaine fin sera une livraison.
  const relancee = tacheRelancee(input);
  if (relancee) {
    try {
      const r = core.relancerTache({ agent: AGENT, sessionId: input.session_id, id: relancee }); // ancre-mutation:relance-suivie
      if (r) suivi = `Fichier contexte : sous-agent « ${r.titre} » relancé, suivi par ${r.ligne}${r.nouvelle ? ' (nouvelle ligne : la précédente était close)' : ''}. À sa fin, son nouveau résultat devra être lu, vérifié et intégré ; la ligne ne se retire que sur preuve ([ctx ${r.ligne}] dans l'historique).`;
    } catch (e) {
      suivi = `Fichier contexte : la relance du sous-agent ${relancee} n'a PAS pu être inscrite (${e && e.message ? e.message : e}) : inscris-la toi-même avec la commande ajouter.`;
    }
  }
  // Message envoyé à un sous-agent suivi : il a reçu une réponse, le rappel de ses questions s'arrête.
  const destinataire = destinataireMessage(input);
  if (destinataire) { try { core.repondreTache({ agent: AGENT, sessionId: input.session_id, cible: destinataire }); } catch (_) { /* rappelé au prochain événement */ } } // ancre-mutation:reponse-detectee
  const p = core.preuvesDepuisOutil({
    toolName: input.tool_name, toolInput: input.tool_input, toolResponse: input.tool_response, cwd: input.cwd,
    avecCommitNu: true,
  });
  let resultat = p && p.marqueurs.length ? core.appliquerPreuves({ agent: AGENT, marqueurs: p.marqueurs, preuve: p.preuve }) : null;
  try {
    const r = reconcilierContenu();
    if (!resultat) resultat = r;
    else for (const k of ['faits', 'partiels', 'ignores', 'projets', 'insistants']) resultat[k] = [...new Set([...(resultat[k] || []), ...(r[k] || [])])];
  } catch (_) { /* la file durable sera rejouee */ }
  const preuve = p ? p.preuve : 'fichier de preuve (historique ou memoire)';
  if (resultat && !resultat.faits.length && !resultat.partiels.length) resultat = null;
  // Commit sans aucune mention : dit tout de suite, c'est le moment où une ligne se ferme ou reste ouverte.
  let commitNu = '';
  if (p && p.nu) { try { commitNu = core.texteCommitNu({ agent: AGENT, sessionId: input.session_id, court: p.court }); } catch (_) { commitNu = ''; } } // ancre-mutation:rappel-commit-nu
  // Après les preuves : un résultat que cet outil vient de prouver traité n'est plus annoncé.
  // Filet d'après compactage : SessionStart n'a pas redonné la liste (échec ou délai), ce premier outil la redonne,
  // avec le rappel complet des sous-agents finis (le contexte vient d'être résumé : c'est là qu'ils s'oublient).
  const filet = reinjectionDue(input.session_id);
  const courts = [suivi, commitNu, suiviEnCours(input, filet)].filter(Boolean).join('\n'); // ancre-mutation:rappel-force-filet
  const enFile = texteMessagesEnFile(file);
  if (filet) {
    const projetFilet = file.projet || core.projetDeSession(AGENT, input.session_id, input.cwd);
    sortir('PostToolUse', ajuster(
      [APRES_COMPACTAGE, enFile, courts, core.contexteSession({ agent: AGENT, projet: projetFilet, script: SCRIPT, sessionId: input.session_id })].filter(Boolean).join('\n'),
      REGLE_6BIS, core.commandes(SCRIPT, projetFilet, input.session_id).lister)); // ancre-mutation:filet-reinjection
    return;
  }
  // Liste renvoyée seulement si elle a changé (preuve) ou si un message est arrivé pendant le tour.
  if (!resultat && !enFile) {
    if (courts) sortir('PostToolUse', courts);
    return;
  }
  const projet = file.projet || core.projetDeSession(AGENT, input.session_id, input.cwd);
  if (!enFile) {
    sortir('PostToolUse', [courts, core.contexteApresPreuve({ agent: AGENT, projet, script: SCRIPT, resultat, preuve, sessionId: input.session_id })].filter(Boolean).join('\n'));
    return;
  }
  const haut = [
    courts,
    resultat && resultat.faits.length ? `Retiré sur preuve (${preuve}) : ${resultat.faits.join(', ')}.` : '',
    resultat && resultat.partiels.length ? `Passé en-cours (partiel, ${preuve}) : ${resultat.partiels.join(', ')}.` : '',
    core.texteInsistants(resultat),
    enFile,
  ].filter(Boolean).join('\n');
  const dernier = file.ids[file.ids.length - 1];
  const corps = dernier
    ? core.contexteMessage({ agent: AGENT, projet, idMessage: dernier, script: SCRIPT, sessionId: input.session_id })
    : core.contexteSession({ agent: AGENT, projet, script: SCRIPT, sessionId: input.session_id });
  sortir('PostToolUse', ajuster(`${haut}\n${corps}`, REGLE_6BIS, core.commandes(SCRIPT, projet, input.session_id).lister));
}

function surStop(input) {
  // Les messages en file sont enregistrés même quand le rappel est déjà passé (stop_hook_active).
  let file = { ids: [], echecs: [], projet: null };
  try { file = rattraperMessagesEnFile(input); } catch (_) { /* rien */ }
  if (input.stop_hook_active) return;
  try { reconcilierContenu(); } catch (_) { /* prochain evenement */ }
  core.assurerVues(AGENT);
  const texte = core.rappelStop({ agent: AGENT, sessionId: input.session_id, promptId: input.prompt_id, script: SCRIPT });
  // Le rappel du noyau cite déjà les messages du tour encore à trier ; sans rappel (déjà fait pour ce
  // tour), un message tout juste rattrapé est quand même signalé.
  const complement = texteMessagesEnFile(texte ? { ids: [], echecs: file.echecs } : file);
  // Livraisons de sous-agents non traitées : rappelées à CHAQUE fin de tour, pas seulement une fois.
  sortir('Stop', [texte, complement, core.texteLivraisons({ agent: AGENT, sessionId: input.session_id, dernierMessage: input.last_assistant_message })].filter(Boolean).join('\n'));
}

// Arrêt d'un sous-agent (événement de la session parente, qui porte l'agent_id du sous-agent). Constat réel :
// l'application l'émet à CHAQUE fin de tour du sous-agent, y compris quand il s'arrête en attendant son propre
// travail de fond. Ce n'est donc pas une fin : l'arrêt est retenu, et c'est la notification (ou le rapport) qui
// dit ce qu'il est. Sans rien pour le dire après le délai, il est tenu pour une fin (filet du noyau).
function surSubagentStop(input) {
  if (!input.agent_id) return;
  core.arreterTache({ agent: AGENT, sessionId: input.session_id, id: String(input.agent_id), // ancre-mutation:arret-pas-une-fin
    resultat: input.agent_transcript_path, livraisonId: input.turn_id || input.tool_use_id, dernierMessage: input.last_assistant_message });
}

// ---------------------------------------------------------------------------
// Sous-agents : leur fiche. Le noyau tient les fiches ; ici, seulement les
// formes propres à Claude Code. Mesuré dans 372 transcripts de sous-agents : les événements d'outils d'un
// sous-agent portent agent_id ; SessionStart après SON compactage ne le porte pas toujours, d'où la
// reconnaissance par le chemin du transcript (dossier « subagents »).

// ID du sous-agent qui a déclenché l'événement, ou '' pour l'orchestrateur.
function idSousAgent(input) {
  if (input.agent_id) return String(input.agent_id);
  if (core.transcriptDUnSousAgent(input.transcript_path, input.session_id, AGENT)) return core.idDepuisTranscript(input.transcript_path) || 'inconnu'; // ancre-mutation:sous-agent-par-transcript
  return '';
}

// Transcript du sous-agent : donné par l'événement, ou déduit de celui de la session
// (<dossier>/<session>/subagents/agent-<id>.jsonl, forme relevée dans Claude Code 2.1.284).
function transcriptSousAgent(input, id) {
  if (typeof input.agent_transcript_path === 'string' && input.agent_transcript_path) return input.agent_transcript_path;
  const tp = typeof input.transcript_path === 'string' ? input.transcript_path : '';
  if (!tp) return '';
  if (core.transcriptDUnSousAgent(tp, input.session_id, AGENT)) return tp;
  return require('path').join(tp.replace(/\.jsonl$/i, ''), 'subagents', `agent-${id}.jsonl`);
}

// Mission d'un sous-agent : le premier message de son transcript (son brief, mot pour mot), sinon ''.
function missionDepuisTranscript(fichier) {
  if (!fichier) return '';
  const fs = require('fs');
  let debut = '';
  try {
    const fd = fs.openSync(fichier, 'r');
    try { const b = Buffer.alloc(262144); debut = b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0)); } finally { fs.closeSync(fd); }
  } catch (_) { return ''; }
  const fin = debut.indexOf('\n');
  if (fin < 0) return ''; // première ligne plus longue que le tampon, ou pas encore écrite en entier
  let o;
  try { o = JSON.parse(debut.slice(0, fin)); } catch (_) { return ''; }
  const c = o && o.type === 'user' && o.message ? o.message.content : null;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(x => (x && x.type === 'text' && typeof x.text === 'string' ? x.text : '')).join('\n').trim();
  return '';
}

// Fiche du sous-agent : créée si elle manque, complétée si sa mission manque. Retourne son index ou null.
function assurerFiche(input, id) {
  let index = core.lireIndexFiche(AGENT, id);
  if (index && index.mission) return index;
  const mission = missionDepuisTranscript(transcriptSousAgent(input, id));
  if (!index || mission) {
    // Sous-agent déjà suivi par l'orchestrateur (ligne [agent]) : la fiche reprend sa ligne et son titre.
    let suivi = null;
    try { const s = core.lireSession(AGENT, input.session_id); suivi = s && s.taches ? s.taches[id] : null; } catch (_) { suivi = null; }
    const projet = index ? index.projet : (suivi && suivi.projet) || core.projetDeSession(AGENT, input.session_id, input.cwd);
    // Titre de repli quand ni l'orchestrateur ni la fiche n'en ont : remplacé dès que le vrai titre arrive.
    const titre = (suivi && suivi.titre) || (index && !index.titreRepli ? index.titre : '');
    core.creerFiche({
      agent: AGENT, sessionId: input.session_id, id, projet, mission, cwd: input.cwd, ligne: suivi ? suivi.ligne : null,
      titre: titre || (index ? index.titre : `sous-agent ${input.agent_type || ''}`.trim()), titreRepli: !titre,
      genre: (suivi && suivi.genre) || input.agent_type || 'agent',
    });
    index = core.lireIndexFiche(AGENT, id);
  }
  return index;
}

// Démarrage d'un sous-agent : sa fiche existe avant son premier outil, et il sait où elle est.
function surSubagentStart(input) {
  const id = idSousAgent(input);
  if (!id || id === 'inconnu') return;
  try { assurerFiche(input, id); } catch (_) { /* la consigne part quand même, sans fiche */ }
  sortir('SubagentStart', core.texteConsigneSousAgent({ agent: AGENT, id, script: SCRIPT }));
  try { core.consigneADonner({ agent: AGENT, id }); } catch (_) { /* au pire, redite à son premier outil */ }
}

// Événement venu d'un sous-agent. Jamais la liste de l'orchestrateur (défaut mesuré le 2026-10-02 : elle
// lui était injectée après son compactage) : sa fiche, rendue quand son contexte vient d'être compacté.
// Commit fait par un sous-agent : noté dans la session de l'orchestrateur, qui en est prévenu à son prochain
// événement. Rien n'est fermé ici : le parent vérifie et ferme par sa preuve.
function noterCommitsDuSousAgent(input, id) {
  if (input.hook_event_name !== 'PostToolUse' || !core.OUTILS_SHELL.includes(input.tool_name)) return;
  const ti = input.tool_input || {};
  const commande = ti.command || ti.script || ti.input || ti.cmd;
  if (typeof commande !== 'string' || !commande) return;
  const commits = core.commitsDeLOutil({ commande, toolResponse: input.tool_response, cwd: ti.workdir || ti.cwd || input.cwd });
  if (commits.length) core.noterCommitsSousAgent({ agent: AGENT, sessionId: input.session_id, id, commits }); // ancre-mutation:commit-sous-agent
}

function surEvenementSousAgent(input, id) {
  const evenement = input.hook_event_name;
  try { noterCommitsDuSousAgent(input, id); } catch (_) { /* le sous-agent continue, son commit sera vu dans son rapport */ }
  if (id === 'inconnu' || !['SessionStart', 'PostToolUse', 'UserPromptSubmit', 'PostCompact'].includes(evenement)) return;
  let index = null;
  try { index = assurerFiche(input, id); } catch (_) { index = null; }
  if (!index) return;
  // PostCompact ne peut rien injecter : le compactage est noté, la fiche sera rendue au prochain outil.
  if (evenement === 'PostCompact') { core.noterCompactage({ agent: AGENT, id }); return; }
  let compacte = false;
  try {
    compacte = core.compactageDuSousAgent({
      agent: AGENT, id, fichier: transcriptSousAgent(input, id), motifs: ['"subtype":"compact_boundary"'],
      annonce: evenement === 'SessionStart' && input.source === 'compact',
    });
  } catch (_) { compacte = false; }
  if (compacte) { sortir(evenement, core.texteRepriseSousAgent({ agent: AGENT, id, script: SCRIPT })); return; } // ancre-mutation:reprise-sous-agent
  // Consigne jamais donnée (démarrage du sous-agent non vu), ou marquée mais absente de son transcript (hook de
  // démarrage tué après sa marque) : donnée ici, une fois. La consigne injectée s'y écrit en hook_additional_context.
  if (!index.reprises && !index.consigneVerifieeLe && core.consigneADonner({ agent: AGENT, id, fichier: transcriptSousAgent(input, id), formes: ['"type":"hook_additional_context"'] })) sortir(evenement, core.texteConsigneSousAgent({ agent: AGENT, id, script: SCRIPT })); // ancre-mutation:consigne-filet
}

// generique : les outils hors Write/Edit/Bash/PowerShell (MCP Windows-MCP FileSystem ou MultiEdit,
// desktop-commander...) sont refusés dès que leur tool_input vise la racine contexte.
function surPreToolUse(input) {
  const raison = core.gardeOutil({ input, generique: true }); // ancre-mutation:garde
  if (raison) refuser(raison);
}

function executerHook(brut) {
  let input;
  try { input = JSON.parse(String(brut).replace(/^\uFEFF/, '')); } catch (_) {
    if (/PreToolUse/.test(brut) && (core.texteToucheRacine(brut) || /context-ledger/i.test(brut))) {
      refuser(core.RAISON_FICHIER);
    }
    return;
  }
  if (!input || typeof input !== 'object') return;
  try { core.capturerEvenement({ agent: AGENT, input, octets: String(brut).length }); } catch (_) { /* diagnostic seulement */ }
  const evenement = input.hook_event_name;
  // Budget de temps, démarrage de node compris : sous le délai de hooks/hooks.json (30 s ; SessionStart 20 s).
  core.fixerBudget(evenement === 'SessionStart' ? 16000 : 25000);
  if (evenement === 'PreToolUse') {
    try { surPreToolUse(input); } catch (_) {
      if (core.texteToucheRacine(brut) || /context-ledger/i.test(brut)) refuser(core.RAISON_FICHIER);
    }
    return;
  }
  if (evenement === 'SubagentStop') {
    if (AGENT) { try { surSubagentStop(input); } catch (_) { /* la notification du transcript sert de filet */ } }
    return;
  }
  if (!AGENT) return;
  if (evenement === 'SubagentStart') { try { surSubagentStart(input); } catch (_) { /* silence */ } return; }
  // Sous-agent : jamais la liste ni les messages de l'orchestrateur, seulement sa propre fiche.
  const sousAgent = idSousAgent(input);
  if (sousAgent) { try { surEvenementSousAgent(input, sousAgent); } catch (_) { /* silence */ } return; }
  try {
    if (evenement === 'UserPromptSubmit') { surUserPromptSubmit(input); effacerDrapeau(input.session_id); }
    else if (evenement === 'PostCompact') poserDrapeau(input.session_id); // ne peut rien injecter : le filet servira au premier outil
    else if (evenement === 'SessionStart') surSessionStart(input);
    else if (evenement === 'PostToolUse') surPostToolUse(input);
    else if (evenement === 'Stop') surStop(input);
  } catch (_) { /* silence : ne jamais bloquer l'utilisateur */ }
}

if (process.argv.length > 2) {
  const limite = Date.now() + DELAI_CLI_MS;
  let r = core.executerCli(process.argv.slice(2), { agent: AGENT, script: SCRIPT });
  while (r.code !== 0 && /verrou occupé/.test(r.erreur || '') && Date.now() < limite) { // ancre-mutation:cli-reessai
    patienter(100 + Math.floor(Math.random() * 200));
    r = core.executerCli(process.argv.slice(2), { agent: AGENT, script: SCRIPT });
  }
  if (r.sortie) process.stdout.write(r.sortie.endsWith('\n') ? r.sortie : r.sortie + '\n');
  if (r.erreur) process.stderr.write(r.erreur.endsWith('\n') ? r.erreur : r.erreur + '\n');
  process.exitCode = r.code;
} else {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', c => (data += c));
  process.stdin.on('end', () => {
    try { executerHook(data); } catch (_) { /* silence */ }
    process.exitCode = 0;
  });
}
