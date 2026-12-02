'use strict';
// Bancs du suivi des refus de garde de sécurité : la garde (scripts/gardes/securite.js) écrit une trace quand elle refuse la
// commande d'un SOUS-AGENT (quelle garde, quelle règle, quel sous-agent, jamais la commande) ; le suivi de l'orchestrateur
// la lit et le prévient, une fois par refus, sans recopier la commande. Constat d'origine : le refus pouvait mettre fin au tour
// du sous-agent sans rapport, et l'orchestrateur n'en savait rien.
// Les commandes dangereuses sont CONSTRUITES par morceaux : ce fichier ne les contient jamais en clair.
// Lancement : node --test tests/context-ledger-refus-garde.test.js
// CONTEXT_LEDGER_HOOK : script à tester (défaut : ../scripts/claude/context-ledger.js) ; son noyau est ../lib/ et la garde ../gardes/.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const HOOK = process.env.CONTEXT_LEDGER_HOOK || path.join(__dirname, '..', 'scripts', 'claude', 'context-ledger.js');
const SC = path.join(path.dirname(HOOK), '..', 'gardes', 'securite.js');
const CORE_PATH = path.join(path.dirname(HOOK), '..', 'lib', 'context-ledger-core.js');
const EN_MUTATION = process.env.CONTEXT_LEDGER_EN_MUTATION === '1';
const RUN = path.join(os.tmpdir(), 'aml-tests', 'refus-garde', `${EN_MUTATION ? 'mut' : 'run'}-${Date.now()}-${process.pid}`);
const VRAIE_MAISON = path.join(os.homedir(), '.agent-memory-ledger');
for (const k of ['CONTEXT_LEDGER_DIR', 'CONTEXT_LEDGER_SECOURS_DIR', 'CONTEXT_LEDGER_PREUVES_DIR', 'AGENT_MEMORY_LEDGER_HOME']) delete process.env[k];
process.env.AGENT_MEMORY_LEDGER_HOME = path.join(RUN, 'noyau');
const core = require(CORE_PATH);
assert.ok(!path.resolve(core.racine()).toLowerCase().startsWith(path.resolve(VRAIE_MAISON).toLowerCase()), 'le banc ne doit jamais viser la vraie maison');

const SESSION = 'sess-refus';
const A1 = 'a1111111111111111';
const A2 = 'a2222222222222222';
const J = (...p) => p.join('');
const RM = `${J('r', 'm')} -${J('r', 'f')} /tmp/chemin-secret-xyz`;
const NV = 'git commit -m x --no-' + 'verify';
let compteur = 0;
// Crée la maison du test et rend sa racine contexte (le hook, la garde et le noyau reçoivent la maison, pas la racine).
const racineNeuve = nom => { const d = path.join(RUN, `${nom}-${++compteur}`, '.agent-memory-ledger', 'contexte'); fs.mkdirSync(d, { recursive: true }); return d; };
const envPour = racine => {
  const maison = path.dirname(racine);
  const preuves = path.join(maison, 'preuves');
  fs.mkdirSync(preuves, { recursive: true });
  const e = { ...process.env, CONTEXT_LEDGER_BUDGET_MS: '600000', AGENT_MEMORY_LEDGER_HOME: maison, CONTEXT_LEDGER_PREUVES_DIR: preuves, CONTEXT_LEDGER_DELAI_ARRET_S: '60' };
  delete e.CONTEXT_LEDGER_DIR;
  return e;
};
const dossierDeTravail = racine => path.dirname(path.dirname(racine));

function hook(racine, evenement) {
  const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify(Object.assign({ session_id: SESSION, cwd: dossierDeTravail(racine) }, evenement)), encoding: 'utf8', timeout: 120000, windowsHide: true, env: envPour(racine) });
  assert.equal(r.status, 0, r.stderr);
  const json = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  const o = json && json.hookSpecificOutput;
  return o ? String(o.additionalContext || '') : '';
}

// Refus réel de la garde de sécurité pour la commande d'un sous-agent : la trace est écrite par la garde elle-même.
function refuser(racine, command, agent_id) {
  const input = { hook_event_name: 'PreToolUse', session_id: SESSION, cwd: dossierDeTravail(racine), tool_name: 'Bash', tool_input: { command }, agent_id };
  const r = spawnSync(process.execPath, [SC, '--agent', 'claude'], { input: JSON.stringify(input), encoding: 'utf8', env: envPour(racine), timeout: 60000, windowsHide: true });
  assert.equal(r.status, 2, 'la commande est refusée par la garde');
}

function lancer(racine, t, agentId, titre) {
  hook(racine, {
    hook_event_name: 'PostToolUse', prompt_id: 'p-1', transcript_path: t, tool_name: 'Agent',
    tool_input: { description: titre, subagent_type: 'general-purpose', prompt: 'fais X', run_in_background: true },
    tool_response: { isAsync: true, status: 'async_launched', agentId, description: titre, outputFile: `C:\\tmp\\tasks\\${agentId}.output` },
  });
}
const outil = (racine, t) => hook(racine, { hook_event_name: 'PostToolUse', prompt_id: 'p-1', transcript_path: t, tool_name: 'Bash', tool_input: { command: 'ls' }, tool_response: {} });
function transcript(racine) {
  const f = path.join(path.dirname(racine), 'transcript.jsonl');
  fs.writeFileSync(f, JSON.stringify({ type: 'user', message: { role: 'user', content: 'début' } }) + '\n');
  return f;
}

test('refus d\'un sous-agent suivi : l\'orchestrateur est prévenu à son prochain outil, sans la commande, une seule fois', () => {
  const racine = racineNeuve('suivi');
  const t = transcript(racine);
  lancer(racine, t, A1, 'Vague X');
  assert.equal(outil(racine, t), '', 'rien à dire avant tout refus');
  refuser(racine, RM, A1);
  const dit = outil(racine, t);
  assert.match(dit, /^Une garde de sécurité a REFUSÉ une commande de sous-agent \(C-0001 « Vague X » \(a1111111111111111\) : securite, règle rm-recursif-force\)\. La commande refusée n'est pas recopiée ici, et le refus peut avoir mis fin à son tour sans rapport : lis son transcript et sa fiche, puis relance-le \(l'outil SendMessage avec to = "a1111111111111111" \(le message relance le sous-agent s'il s'est arrêté\)\) en lui disant de décrire en mots ce que la garde refuse, ou de le mettre dans un fichier, au lieu de le citer ; ou reprends son travail\./m);
  assert.ok(!dit.includes('chemin-secret-xyz') && !dit.includes('rm -'), 'la commande refusée n\'est jamais recopiée');
  assert.equal(outil(racine, t), '', 'dit une seule fois par refus');
  // Un second refus est dit à son tour, avec sa règle.
  refuser(racine, NV, A1);
  assert.match(outil(racine, t), /\(C-0001 « Vague X » \(a1111111111111111\) : securite, règle saute-les-verifications-git(?:, checklist-non-verifiee)?\)/);
  assert.equal(outil(racine, t), '');
});

test('refus d\'un sous-agent inconnu du suivi : dit quand même, avec son identifiant ; plusieurs refus d\'un coup sont groupés', () => {
  const racine = racineNeuve('inconnu');
  const t = transcript(racine);
  refuser(racine, RM, A2);
  refuser(racine, RM, A2);
  const dit = outil(racine, t);
  assert.match(dit, /\(\(a2222222222222222\) : securite, règle rm-recursif-force ; \(a2222222222222222\) : securite, règle rm-recursif-force\)/);
  assert.equal(outil(racine, t), '');
});

test('refus de l\'agent principal ou commande permise : rien n\'est dit à l\'orchestrateur', () => {
  const racine = racineNeuve('principal');
  const t = transcript(racine);
  const input = { hook_event_name: 'PreToolUse', session_id: SESSION, cwd: dossierDeTravail(racine), tool_name: 'Bash', tool_input: { command: RM } };
  spawnSync(process.execPath, [SC, '--agent', 'claude'], { input: JSON.stringify(input), encoding: 'utf8', env: envPour(racine), timeout: 60000, windowsHide: true });
  input.tool_input.command = 'ls -la';
  input.agent_id = A1;
  spawnSync(process.execPath, [SC, '--agent', 'claude'], { input: JSON.stringify(input), encoding: 'utf8', env: envPour(racine), timeout: 60000, windowsHide: true });
  assert.equal(outil(racine, t), '');
});

test('une trace d\'une autre session n\'est pas dite à celle-ci', () => {
  const racine = racineNeuve('autre-session');
  const t = transcript(racine);
  fs.mkdirSync(path.join(racine, '.refus-gardes'), { recursive: true });
  fs.writeFileSync(path.join(racine, '.refus-gardes', 'une-autre-session.jsonl'), JSON.stringify({ le: new Date().toISOString(), garde: 'securite', regles: ['rm-recursif-force'], agent_id: A1, outil: 'Bash' }) + '\n');
  assert.equal(outil(racine, t), '');
});

// ------------------------------------------------------------------ preuves par mutation
const N = 'lib/context-ledger-core.js';
const MUTATIONS = [
  ['refus-garde-dit', N, '  // MUTATION : refus de garde non lus'],
  ['refus-garde-une-fois', N, '    reessayer(() => modifierSession(agent, sessionId, x => { x.refusGardesVus = 0; }));'],
];

function copieMutee(nom, fichierRel, ancre, remplacement) {
  // Copie du dossier scripts/ du dépôt (l'adaptateur, la garde et le noyau) ; fichierRel est relatif à ce dossier.
  const src = path.join(path.dirname(HOOK), '..');
  const dest = path.join(RUN, 'mutations', nom, 'scripts');
  for (const d of ['claude', 'gardes', 'lib']) fs.mkdirSync(path.join(dest, d), { recursive: true });
  fs.copyFileSync(path.join(src, 'claude', 'context-ledger.js'), path.join(dest, 'claude', 'context-ledger.js'));
  fs.copyFileSync(SC, path.join(dest, 'gardes', 'securite.js'));
  for (const f of fs.readdirSync(path.join(src, 'lib'))) {
    if (fs.statSync(path.join(src, 'lib', f)).isFile()) fs.copyFileSync(path.join(src, 'lib', f), path.join(dest, 'lib', f));
  }
  if (ancre) {
    const cible = path.join(dest, fichierRel);
    const L = fs.readFileSync(cible, 'utf8').split('\n');
    const marque = `ancre-mutation:${ancre}`;
    const porte = l => { const k = l.indexOf(marque); return k >= 0 && !/[\w-]/.test(l[k + marque.length] || ''); };
    assert.equal(L.filter(porte).length, 1, `ancre ${ancre} : une seule ligne attendue`);
    L[L.findIndex(porte)] = remplacement;
    fs.writeFileSync(cible, L.join('\n'));
  }
  return path.join(dest, 'claude', 'context-ledger.js');
}

function relancer(hookCopie) {
  const env = { ...process.env, CONTEXT_LEDGER_HOOK: hookCopie, CONTEXT_LEDGER_EN_MUTATION: '1' };
  delete env.CONTEXT_LEDGER_DIR;
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ['--test', '--test-reporter=tap', __filename], { env, encoding: 'utf8', timeout: 1200000, windowsHide: true });
}

test('mutation : le suivi des refus de garde retiré ou répété rend le banc rouge', { skip: EN_MUTATION }, () => {
  const temoin = relancer(copieMutee('temoin'));
  assert.equal(temoin.status, 0, 'la copie non mutée doit être verte :\n' + temoin.stdout);
  const survivantes = [];
  for (const [ancre, fichier, remplacement] of MUTATIONS) {
    const r = relancer(copieMutee(ancre, fichier, ancre, remplacement));
    if (r.status === 0 || !/^not ok \d+ - /m.test(r.stdout)) survivantes.push(ancre);
  }
  assert.deepEqual(survivantes, [], 'mutations restées vertes');
});
