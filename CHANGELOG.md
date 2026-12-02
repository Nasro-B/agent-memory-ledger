# Journal des versions

Ce que chaque version apporte, et ce qu'il faut refaire, ou non, en la prenant. La version est celle du manifeste du plugin (`.claude-plugin/plugin.json`), la même que dans l'entrée de marketplace et dans `package.json`.

## 0.13.2

Le rappel avant commit est vérifié dans le dossier où le commit a réellement lieu. Constat d'origine, sur l'installation dont ce code est issu : un commit qui portait des migrations a été accepté sans confirmation, parce que la garde lisait l'index d'un autre dossier que celui où la commande se plaçait (`Set-Location` puis `git commit`), et un ajout à l'index placé dans la même commande que le commit échappait à la lecture (le rappel lit l'index avant l'ajout).

- **Le dossier réel du commit.** La commande est suivie segment par segment : `cd`, `chdir`, `sl`, `Set-Location`, `pushd` et `popd` (avec leurs options), `Push-Location` et `Pop-Location`, les sous-shells entre parenthèses, les variables affectées à un chemin écrit (`$d = '...'` ou `d=...`), les `git -C` cumulés, un commit après un tube ou dans un bloc. Le rappel est évalué dans CHAQUE dossier où un commit de la commande peut avoir lieu ; la première résolution (celle que lisent le journal des commits et la liste de travail) est inchangée.
- **Dossier illisible : refus.** Quand le dossier d'un commit ne peut pas être lu (variable calculée, expression, changement de dossier inconnu), la garde refuse et dit comment l'écrire : `git -C "<chemin du dépôt>" commit ...`.
- **Ajout et commit dans la même commande : refus.** `git add ... && git commit`, `git rm`, `git mv`, `git commit -a`, `-i`, `-o`, `-p`, `--all`, `--include`, `--only`, `--patch`, `--interactive`, `--pathspec-from-file` ou un chemin écrit après `commit`. Réglage `checklist.refuserAjoutEtCommit` dans `gardes.json` (vrai par défaut) ; la règle ne vaut que si la garde de rappel est active.
- **Le corps d'un message n'est pas une commande.** Le corps des here-strings PowerShell et des here-documents (un message de commit multi-ligne) est écarté de cette lecture : un message qui cite `git add` ou `cd` n'est ni un ajout ni un changement de dossier. Il reste lu quand la ligne qui l'annonce nomme un interpréteur (il est alors exécuté). `lireMots` accepte pour cela une option `corps`.
- **Trace des refus.** Les deux nouveaux refus ont leur identifiant dans la trace d'un refus adressé à un sous-agent : `commit-dossier-illisible` et `commit-ajout-et-commit`.

Banc ajouté : `gardes-commit-cible` (vrais dépôts git temporaires, la vraie garde, ses mutations dans le banc).

**Mise à jour : un changement de comportement par défaut.** Tant que la garde est active, une commande qui ajoute à l'index et commite dans la même ligne est refusée, et la garde dit de lancer `git add` dans une commande, puis `git commit` dans la suivante. Pour retrouver l'ancien comportement : `{ "checklist": { "refuserAjoutEtCommit": false } }` dans `gardes.json`. Rien d'autre à refaire : la garde est relue à chaque appel.

## 0.13.1

Corrige des défauts de la liste de travail, de la mémoire, du Cockpit, de la Nuit et du travail des sous-agents, observés ou reproduits sur l'installation dont ce code est issu.

- **L'état réel d'un sous-agent (Claude Code).** L'application émet l'événement d'arrêt d'un sous-agent à chaque fin de son tour, y compris quand il s'arrête en attendant son propre travail de fond. Le suivi le marquait alors « TERMINÉ » (13 fois pour un seul sous-agent en une nuit), trois secondes avant la notification qui disait l'attente. Désormais l'arrêt est retenu, et la notification qui suit dit ce qu'il est : en attente (la ligne reste « en cours », sa note le dit), rapport rendu (fin, résultat à traiter) ou arrêt sans rapport (« ARRÊTÉ SANS RAPPORT »). Sans notification, l'arrêt vaut une fin après 60 secondes (`CONTEXT_LEDGER_DELAI_ARRET_S` ; `0` rend l'ancien comportement). Une fin marquée à tort avant la correction est remise « en cours » par la notification d'attente.
- **Les verrous entre processus.** Huit scénarios reproduits dans des dossiers d'essai ont confirmé des défauts : un détenteur vivant mais lent (plus de dix secondes) était dépossédé de son verrou, deux écrivains travaillaient alors en même temps et une mise à jour pouvait se perdre ; la libération supprimait le verrou d'un autre ; la reprise d'un verrou mort laissait une fenêtre entre deux repreneurs ; à la Nuit, des questions de la boîte étaient écrasées quand plusieurs processus écrivaient ensemble. Un module commun, `scripts/lib/verrou-sur.js`, garde un détenteur vivant, ne retire un verrou jugé abandonné que s'il est encore celui qu'on a lu (un seul retrait à la fois) et ne libère que le verrou qu'on a pris. La liste de travail, les écritures de mémoire, la mesure git du Cockpit et la Nuit l'utilisent. Le verrou de la Pause, qui ne retient jamais une pause (tenu plus de deux secondes, il est ignoré : la dernière écriture gagne), reste comme avant.
- **Refus adressé à un sous-agent.** Quand la garde de sécurité refuse la commande d'un sous-agent, le refus se termine par une consigne (ne pas contourner, ne pas citer en clair ce que la garde refuse, continuer, le dire dans son rapport), et par un conseil de réécriture quand la commande refusée est une note ou une demande de la liste. Une trace (garde, règles, sous-agent, outil ; jamais la commande) est écrite dans `<racine de la liste>/.refus-gardes/`, et la liste de travail la lit pour prévenir l'agent principal une fois par refus. Aucune règle de refus n'est touchée. La Nuit adresse aussi son refus au sous-agent qui a lancé la commande : l'identifiant du sous-agent est transmis à la garde, le texte de refus ne l'envoie plus vers la liste, une autre ligne ou le réveil de l'utilisateur, et il lit la consigne de la garde (sinon une phrase de repli).
- **Demande d'aide d'un sous-agent.** Nouvelle commande `demander --fiche <ID> [--bloque] "question"`, permise à un sous-agent sur sa propre fiche. L'agent principal en est prévenu avec la façon de répondre (`SendMessage` chez Claude Code, `send_message` chez Codex), puis rappelé à chaque nouveau message, reprise, compactage et fin de tour (une fois par état) jusqu'à ce qu'il ait envoyé un message à ce sous-agent, que le sous-agent ait fini ou que sa ligne soit close. La consigne du sous-agent donne la commande, au démarrage et après son compactage.
- **Garde de la liste plus précise pour un sous-agent.** Une commande dont le nom du noyau n'est qu'un argument d'un autre script (lancer des bancs, comparer deux copies) n'est plus refusée à tort ; tout ce que la garde ne sait pas lire avec certitude reste refusé, et le refus dit maintenant comment lancer un script qui reçoit le nom du noyau. Le cas d'un code en ligne qui charge le noyau d'un autre dépôt, ouvert sur l'installation d'origine parce qu'elle avait deux noyaux de racines différentes, n'est pas porté : il reste refusé.
- **Le module `nuit`.** La réponse de l'utilisateur à un questionnaire date son activité, comme un message : une nuit commencée pendant qu'il tardait à répondre prend fin, et son récap est donné au modèle avec la réponse.

Bancs ajoutés : `verrou-sur` (25 tests, 35 mutations), `context-ledger-verrou` (10), `transaction-verrou` (8), `cockpit-verrou-git` (6), `context-ledger-etat-reel` (15, 21 mutations), `context-ledger-aide` (9 tests, 13 mutations), `context-ledger-refus-garde` (5, 2), `context-ledger-garde-sous-agent` (9, 6), `securite-sous-agent` (10, 2), `context-ledger-codex-aide` (6, 1), plus les tests de verrou et de sous-agent de la Nuit (noyau, logique et module, dont celui de la vraie garde de sécurité) et leurs mutations. Observé en session réelle sur l'installation d'origine : un sous-agent arrêté sur son travail de fond est resté « en cours » avec la note d'attente, puis sa fin a été annoncée une seule fois à son rapport. Pas encore observés : un arrêt sans rapport, le filet du délai, les correctifs de verrous sous une vraie charge, la consigne et la trace des refus, `demander` et son rappel, la garde précise (prouvés par bancs et par les scénarios de reproduction) ; et, pour Codex, le nom exact de l'outil `send_message` dans l'événement que Codex envoie à ses hooks (relevé dans des rollouts seulement).

Ce dépôt ajoute aussi `docs/GABARIT-REGISTRE-VERIFICATION.md` : un gabarit de fichier de reprise pour un gros chantier (ce qui est vérifié, ce qui ne l'est pas, la prochaine action), relu après chaque compactage et lié aux lignes de la liste par leur note. Le plugin ne le lit pas.

**Mise à jour : rien à refaire** pour les hooks : les correctifs s'appliquent à la prochaine session. Les adaptateurs de Codex (`scripts/codex/context-ledger.js` et `scripts/deepseek_h/context-ledger.js`) restent identiques entre eux. Le module d'interface `nuit` est un plugin à part : il ne change que si vous le mettez à jour, et rien n'est modifié si vous ne l'avez pas installé.

## 0.13.0

Apporte les **six modules d'interface de Claude Code** du Cockpit (`mods/` : `consignes`, `garde-quota`, `regulateur`, `pause`, `nuit`, `cockpit`) : des plugins de plus, déclarés dans la marketplace du dépôt, qui branchent les noyaux dans Claude Code (le plafond d'agents et la file avant le lancement d'un agent, les consignes avant chaque commande, le quota à chaque mesure, la Nuit à chaque question et à chaque fin de tour, la pause avant chaque étape, la bande et le panneau du Cockpit), avec leurs bancs du moteur de Claude Code et leurs preuves par mutation. Ils sont **facultatifs et indépendants** : qui n'en installe aucun n'a rien à faire. Chacun lit et écrit les fichiers d'état des noyaux et de `scripts/cockpit.js` (le dossier `COCKPIT_DIR`, sinon `<maison>/cockpit`). Voir [Les modules d'interface de Claude Code](README.md#les-modules-dinterface-de-claude-code-facultatif) et [docs/MODULES-INTERFACE.md](docs/MODULES-INTERFACE.md).

**Mise à jour : rien à refaire.** Les modules d'interface sont des plugins à part : aucun n'est installé ni actif tant que vous ne l'installez pas. Le comportement des hooks et des gardes ne change pas.

## 0.12.0

Apporte les **hooks de Codex** du Cockpit et de ses modules : l'injection de l'état du travail, le plafond d'agents du Régulateur et sa file d'attente, le refus des commandes verrouillées par une consigne, la Nuit (question mise en boîte, enchaînement, réveil), l'outil qui les branche, les retire ou les vérifie dans le `hooks.json` de Codex (`node scripts/installer-codex.js --cockpit`), le point d'entrée de la file (`scripts/regulateur-file.js`) et l'outil qui recopie une logique commune dans les modules qui en embarquent une copie (`scripts/synchroniser-mods.js`). Ces hooks ne sont **jamais branchés d'eux-mêmes** : qui n'utilise que la liste de travail et la mémoire n'a rien à faire, et Codex demande d'approuver chaque hook ajouté (voir [Brancher le Cockpit dans Codex](README.md#brancher-le-cockpit-dans-codex-facultatif)).

**Mise à jour : rien à refaire.** Les hooks de Codex du Cockpit ne se branchent que par `node scripts/installer-codex.js --cockpit` : sans cette option, rien ne change.

## 0.11.0

Apporte les **noyaux d'entrées-sorties** de cinq modules du Cockpit : le Régulateur d'agents et sa file d'attente, les Consignes, le Garde-quota (avec la lecture native du quota de Codex), la Pause et la Nuit avec sa boîte. La commande `node scripts/cockpit.js` est complète (`politique`, `quota`, `consignes`, `nuit`, `nuit-hook`, `pause`, `reprendre`, `pause-hook` s'ajoutent aux quatre premières), et les noms d'agents du dépôt (`deepseek_H`) sont convertis en clés d'état par une seule fonction. Ces noyaux se pilotent par la ligne de commande (voir [docs/COCKPIT-ET-MODULES.md](docs/COCKPIT-ET-MODULES.md)).

**Mise à jour : rien à refaire.** Les noyaux du Régulateur d'agents, des Consignes, du Garde-quota (avec sa lecture native), de la Pause et de la Nuit sont ajoutés, avec les commandes `politique`, `quota`, `consignes`, `nuit`, `nuit-hook`, `pause`, `reprendre` et `pause-hook` de `scripts/cockpit.js`. Aucun hook ni aucune garde ne les appelle : le comportement des hooks et des gardes ne change pas. Les commandes n'écrivent que dans le dossier d'état du Cockpit. Un seul changement touche la liste de travail : l'enchaînement automatique de la Nuit (« NUIT : L'utilisateur est absent. Continue sans l'attendre ... ») n'est plus enregistré comme un message de l'utilisateur quand un adaptateur le reçoit.

## 0.10.0

Apporte le **noyau du Cockpit** : il mesure l'état réel du travail (la liste de travail de chaque agent, les sous-agents en cours, finis ou à traiter, l'état git des dépôts suivis, l'avancement des plans à cases, le quota) et le rend en une ligne ; avec le noyau des modèles par agent et la commande `node scripts/cockpit.js` (`ligne`, `instantane`, `rafraichir-git`, `config`).

**Mise à jour : rien à refaire.** Le noyau du Cockpit, le noyau des modèles par agent et la commande `scripts/cockpit.js` (`ligne`, `instantane`, `rafraichir-git`, `config`) sont ajoutés. Rien ne les appelle : ni hook ni garde, le comportement des hooks et des gardes ne change pas. La commande n'écrit que dans le dossier d'état du Cockpit (`COCKPIT_DIR`, sinon `cockpit/` dans la maison), et jamais dans vos dépôts, vos plans ou votre liste de travail.

## 0.9.0

Apporte les **logiques pures** du Cockpit et de ses modules (réglages, Régulateur d'agents et sa file d'attente, Consignes, Nuit, Pause, Garde-quota, modèles par agent), avec leurs bancs et leurs preuves par mutation.

**Mise à jour : rien à refaire.** Les logiques pures du Cockpit et de ses modules sont ajoutées, sans effet tant qu'aucune commande ni aucun hook ne les appelle : le comportement des hooks et des gardes ne change pas.

## 0.8.0

Apporte trois gardes (voir [Gardes](docs/GARDES.md)) : une garde de sécurité des commandes (refuse les commandes destructrices, demande confirmation pour une poussée ou un déploiement de production), un rappel avant commit (un commit qui touche une migration, une fonction déployée à part, une variable d'environnement ou une tâche planifiée est refusé tant que l'agent n'a pas confirmé l'action réelle) et une garde des caractères invisibles. Elles sont actives par défaut et se règlent dans `gardes.json`.

**Mise à jour : les trois gardes sont actives dès la mise à jour.** Pour en désactiver une, créez `gardes.json` dans la maison (`~/.agent-memory-ledger`, ou `AGENT_MEMORY_LEDGER_HOME`) : `{ "securite": { "actif": false } }`, `{ "checklist": { "actif": false } }` ou `{ "caracteres": { "actif": false } }`, ensemble ou séparément. Sans ce fichier rien n'est à faire. Seul un `false` écrit comme tel éteint une garde : un fichier illisible, ou une valeur autre qu'un booléen, laisse les gardes actives avec leurs valeurs par défaut, et elles le disent. Le rappel avant commit refuse aussi un commit qui touche une migration, une fonction déployée à part, une variable d'environnement lue par le code ou une tâche planifiée : si vous ne voulez pas de ce rappel, éteignez-le, ou retirez les catégories qui ne vous concernent pas (voir [Gardes](docs/GARDES.md)). Codex : `node scripts/installer-codex.js --appliquer` ajoute les nouveaux hooks, puis approuvez-les dans Codex.

## 0.7.0

Liste de travail :

- la mention complète n'est plus annulée par un mot de travail non fini d'une autre proposition de la ligne (et « non terminée », « à vérifier » avec accent ou au féminin sont reconnus) ;
- un commit est lu après `Set-Location`, `cd` ou `$d = '...'; git -C $d`, et un commit fait par un script est lu par la ligne que git écrit ;
- un commit sans mention est dit tout de suite ;
- les preuves « partiel » sont comptées et rappelées toutes les cinq ;
- le commit d'un sous-agent est annoncé à l'agent principal sans rien fermer ;
- la demande de message suggéré de Codex n'est plus un message de l'utilisateur ;
- `ajouter` avertit d'une ligne qui porte plusieurs travaux, d'une réponse de questionnaire ou d'une consigne ;
- les fichiers temporaires d'écritures interrompues de plus d'une heure sont retirés au démarrage ;
- le rapport de fin d'un sous-agent, que l'application remet comme un tour de l'utilisateur (balise `agent-message`), ne reçoit plus de numéro M, et suit une nouvelle ligne si celle du sous-agent est close ;
- un sous-agent relancé après la clôture de sa ligne est suivi de nouveau (Claude Code : le hook d'après outil écoute aussi l'envoi de message à un agent, `SendMessage`), au lieu de voir son second rapport écarté ;
- un sous-agent fini dont le résultat n'est pas prouvé traité est redit en entier, avec le chemin de son résultat, à chaque nouveau message de l'utilisateur, au démarrage, à la reprise, avec la liste redonnée après un compactage et à l'arrivée d'un rapport (jamais sur un simple outil) ;
- la garde de lecture des sous-agents analyse les scripts de lecture (boucles, affectations, méthodes de lecture, `git` en lecture) ;
- la copie de secours est asynchrone (un travailleur détaché la fait ; `CONTEXT_LEDGER_SECOURS_SYNCHRONE=1` rend l'ancien comportement).

Mémoire :

- les écritures du journal et du résumé passent sous un verrou, par remplacement atomique, et en une transaction rejouée si elle est interrompue ;
- le démarrage rappelle les 25 entrées les plus récentes par horodatage (et non les 25 premières lignes) ;
- le marqueur de travail non documenté compte les éditions et les fichiers distincts, et ignore une écriture échouée ;
- un point de contrôle ou un état avant compactage n'est écrit qu'une fois par minute.

**Mise à jour : rien à refaire.** Les fichiers existants restent lisibles (un marqueur ancien, sans liste de fichiers, s'affiche « fichiers distincts inconnus »).

## 0.6.0

L'agent `deepseek_H` (DeepSeek Harness) est accepté par les scripts de mémoire, avec son adaptateur `scripts/deepseek_h`. Rappel après compactage : fenêtre de six heures, entrées automatiques ignorées et comptées. Liste de travail : quand la liste injectée dépasse son plafond, les lignes les plus anciennes sautent, et cela est annoncé ; les lignes sans conversation sont montrées à part.

## 0.5.1

Bancs : les délais des processus qu'un banc lance sont des garde-fous larges, pas des mesures.

## 0.5.0

Fin de tour : le rappel des lignes ouvertes ou tenues à jour pendant le tour est retiré (la ligne reste dans la liste). Sous-agents : la consigne demande de lire la mission avant d'écrire dans la fiche, et de ne rien y écrire si la mission l'interdit. Un sous-agent peut écrire son rapport même quand son texte cite la liste.

## 0.4.0

Rappels bornés et clôtures tracées : reprises isolées par session, reçus explicites (commande `traiter`), livraisons dédoublonnées.

## 0.3.0

Boîte de signalements entre agents principaux (commande `signaler`).

## 0.2.0

Une fiche par sous-agent, liste en lecture seule pour les sous-agents, signalements, budget de temps des hooks.

**Mise à jour :**

- Claude Code : mettez le plugin à jour ; les deux nouveaux hooks (démarrage d'un sous-agent, après compactage) sont actifs à la session suivante.
- Codex : l'installateur ne modifie jamais un hook déjà en place, vos anciens délais (10 secondes) restent donc. Pour prendre les nouveaux : `node scripts/installer-codex.js --retirer --appliquer`, puis `node scripts/installer-codex.js --appliquer`, et approuvez de nouveau les hooks dans Codex. Si vous gardez les anciens délais, posez `CONTEXT_LEDGER_BUDGET_MS=8000` dans l'environnement où tourne Codex.

## 0.1.0

Première version : liste de travail et mémoire partagée pour Claude Code et Codex. Trois correctifs ont été publiés sous cette version sans la changer ; ils n'ont atteint aucune installation existante avant la 0.2.0 (voir « Avant de publier vos modifications » dans le README).
