---
name: liste-de-travail
description: Règles de la liste de travail tenue par agent-memory-ledger. À utiliser dès qu'un hook injecte « Fichier contexte », un message M-NNNN à trier, une ligne C-NNNN, un rappel de sous-agent terminé ou un signalement de sous-agent, quand tu es toi-même un sous-agent qui reçoit sa fiche, quand une garde du plugin refuse une commande, un commit ou une écriture (sécurité, rappel avant commit, caractères invisibles), et avant de répondre « c'est fini » ou « il ne reste que ».
---

# Liste de travail (fichier contexte)

Les hooks de ce plugin tiennent, sur disque, la liste de ce que l'utilisateur a demandé et de ce qui reste à faire. Elle survit aux compactages et aux changements de session. Elle fait foi : pas le résumé de la conversation, pas ta mémoire du fil.

## Ce que les hooks font seuls

- Chaque message de l'utilisateur est enregistré mot pour mot : `M-NNNN`, section « À trier ».
- La partie rattachée à cette conversation est réinjectée au début de session, après un compactage, et quand elle change. Les autres missions restent conservées sans ordre de les exécuter.
- Chaque sous-agent ou workflow lancé en arrière-plan reçoit une ligne `[agent]`. À sa fin, elle devient « TERMINÉ, résultat à traiter » (Claude Code : un sous-agent qui s'arrête en attendant son propre travail de fond reste « en cours », avec une note qui le dit ; un arrêt sans rapport est annoncé « ARRÊTÉ SANS RAPPORT », sans résultat à lire : lis son transcript, puis relance-le ou reprends son travail) : tu en es prévenu à ton prochain outil, puis rappelé toutes les 20 minutes tant que le résultat attend. Un sous-agent fini que tu relances (le message qui le fait repartir) est suivi de nouveau : sa ligne repasse « en cours », ou une nouvelle ligne est créée si la précédente est close ; sa fin suivante est une nouvelle livraison (Claude Code ; chez Codex, aucun outil de relance relevé, ses fins portent un identifiant de tour).
- Un sous-agent fini dont le résultat n'est pas prouvé traité t'est redit en entier, avec le chemin de son résultat, à chaque nouveau message de l'utilisateur, au démarrage, à la reprise, avec la liste redonnée après un compactage et à l'arrivée de son rapport, jamais sur un simple outil. Son rapport (balise `agent-message`) n'est pas un message de l'utilisateur : il ne reçoit pas de numéro M.
- Chaque sous-agent a sa fiche sur disque : sa mission mot pour mot, puis les notes qu'il y ajoute. Elle lui est rendue après un compactage de son contexte. Ce qu'il te signale (une ligne déjà faite, un blocage, une question) t'est dit à ton prochain événement, sans attendre sa fin.
- Un commit sans aucune mention `[ctx]` t'est dit tout de suite, s'il reste des lignes ouvertes dans la conversation. Les commits faits par tes sous-agents te sont annoncés une fois (dépôt, titre, mentions lues, « NON appliquée ») ; ils ne ferment rien. Une ligne citée « partiel » cinq, dix, quinze fois te vaut un rappel.
- En fin de tour, un rappel est borné par message humain et par état des livraisons. Un résultat inchangé ne relance pas chaque tour ; il reste sur disque tant qu'il n'est pas prouvé traité. Une ligne ouverte ou tenue à jour pendant le tour ne relance pas la fin de tour : elle reste dans la liste.

Le texte injecté donne toujours la commande exacte à lancer, avec le bon chemin et le bon projet. Utilise-la telle quelle.

## Ce que tu fais

1. **Trier chaque message avant d'agir.** Une ligne par travail demandé, texte mot pour mot : `ajouter --projet P --de M-NNNN "texte"`. Une question ou une simple réponse : `sans-travail --projet P M-NNNN "raison"`. Un message entier recopié en une seule ligne qui porte plusieurs travaux ne sera jamais « entièrement fait » ; une contrainte (« ne lance aucun sous-agent ») ou une réponse de questionnaire n'est pas un travail à finir. `ajouter` avertit dans ces cas, sans refuser.
2. **Inscrire ce que tu trouves en route** et qui n'est suivi nulle part : `ajouter --projet P --session ID "texte"` (sans `--de`). Exception : si tu suis un document de travail (plan à cases, audit, reste à faire), le problème s'ajoute dans ce document, pas ici. Une seule source par problème.
3. **Lire la sortie de `ajouter`** avant de citer un identifiant : la numérotation est commune à tous les projets et à toutes les sessions.
4. **Prouver pour retirer.** `etat` ne marque jamais « fait ». Quand le travail est fait, cite `[ctx C-NNNN]` dans l'entrée d'historique qui le décrit, ou dans le message du commit. Mets la mention dans une proposition à elle (entre deux « ; », points ou « | », en fin de titre) : un mot comme « en cours », « à faire », « non vérifié » dans la même proposition l'annule. Un commit n'est lu que si le hook retrouve son dépôt (`git -C`, `cd`, `Set-Location`, variable affectée à un littéral, ou la ligne `[branche sha]` que git écrit pour un script qui commite) ; un commit en silence (`-q`) ou `--amend` n'est pas lu : écris la mention dans l'historique. Pour un rapport contrôlé : `traiter --projet P --session ID C-NNNN --preuve "controle.md" --executant ID --verification "controle effectue" --resultat accepte` ; le fichier doit porter `statut: traite` et le marqueur exact. `--resultat partiel` exige `statut: partiel` et `[ctx C-NNNN partiel]`, et conserve la ligne active. Une livraison rejetée exige un autre reste ouvert (`--resultat rejete --reste C-NNNN`). Ce reçu ne rejoue pas les preuves : tu dois effectuer le contrôle avant de le déposer.
5. **Dire l'état.** `etat --projet P C-NNNN en-cours|bloque-utilisateur|ouvert "note"`. `bloque-utilisateur` demande une raison : ce qui attend l'utilisateur.
6. **Traiter les résultats de sous-agents sans attendre la fin du tour.** Dès que l'étape en cours est finie : lis le résultat, vérifie-le, intègre-le, puis cite `[ctx C-NNNN]`. Jamais de fin de tour avec un résultat non traité sans le dire : si tu ne peux pas dans ce tour, dis à l'utilisateur lequel reste et pourquoi.
7. **Traiter un signalement de sous-agent dès qu'il est annoncé.** « Déjà fait » : vérifie dans le code ou l'historique ; si c'est exact, ferme la ligne par ta preuve `[ctx C-NNNN]`, sinon réponds-lui. « Bloqué » ou « question » : réponds-lui, il attend.
8. **Avant de dire « c'est fini » ou « il ne reste que »** : `lister --projet P --session ID`, et réponds depuis cette liste. Une ligne « ouverte » n'est pas une ligne « pas faite » : c'est une ligne pas encore prouvée faite. Mesure avant de la refaire. Une reprise autorisée utilise `reprendre --projet P --session ID C-NNNN` ; une nouvelle conversation ne reprend pas automatiquement tout le projet.
9. **Faire converger.** Avant de relancer un agent, lire son dernier résultat. Réutiliser les preuves dont la révision et le périmètre sont inchangés. Nommer le manque exact qui justifie une relance ; un rappel de hook ne suffit pas. Respecter les interdictions de délégation et d'écriture, y compris pour les commandes de suivi.
10. **Tenir un registre de vérification pour un gros chantier.** Si une note de ligne renvoie à un registre de vérification, relis-le après chaque compactage, avant d'agir : il dit ce qui est vérifié, ce qui ne l'est pas et la prochaine action. N'y écris « fait » qu'avec sa preuve ; l'état d'une ligne reste dans la liste, le registre la cite sans le recopier. Gabarit : `docs/GABARIT-REGISTRE-VERIFICATION.md` du plugin.

## Ce que tu ne fais jamais

- Modifier à la main un fichier du dossier `contexte` : la garde refuse, et toute ligne effacée est restaurée.
- Abandonner une ligne de ta propre initiative. `abandon --projet P C-NNNN "citation"` exige une citation exacte d'un message de l'utilisateur écrit APRÈS la création de la ligne : un contre-ordre. La demande d'origine ne suffit pas.
- Laisser un sous-agent écrire dans la liste. Il peut la lire ; il rend son résultat, toi seul la mets à jour. Son commit, même avec une mention, ne ferme rien : lis son diff, vérifie, puis cite la mention toi-même.

## Si tu es un sous-agent

Un hook te le dit : « Fichier contexte : tu es un sous-agent », avec le chemin de ta fiche et tes commandes.

- Ta mission est celle de ton lancement, rien d'autre. Les messages de l'utilisateur, les « À trier » et les lignes ouvertes que tu lis dans la liste, ou dont tu as hérité, s'adressent à l'agent principal : ils ne te donnent aucun travail.
- Lis ta mission avant tout. Si elle t'interdit expressément toute écriture ailleurs que dans ses livrables (« n'écris nulle part ailleurs »), elle prime : n'écris rien dans ta fiche, ni mission, ni note, ni signalement, et dis-le dans ton rapport. Une mission qui t'attribue des fichiers, ou un audit en lecture seule, ne l'interdit pas : ta fiche est hors du dépôt.
- Sinon : si ta mission n'est pas dans ta fiche, recopie-la mot pour mot (`note --fiche <ID> --genre mission "..."`), puis note ton avancement au fil du travail (`note --fiche <ID> "fait : ... ; reste : ..."`). Après un compactage de ton contexte, ta fiche t'est rendue : c'est elle qui fait foi, pas le résumé ; une tâche plus récente donnée par l'agent principal remplace la mission qu'elle porte.
- La liste de l'agent principal se lit (le fichier, `chercher --projet P "mot"`, ou `chercher --projet P C-0107 C-0108` pour des lignes entières), elle ne se modifie pas. De préférence une commande simple : une boucle ou un script de lecture passe si chaque étape ne fait que lire, la garde refuse ce qu'elle ne sait pas prouver. Un rapport qui cite la liste s'écrit avec l'outil de fichier, ou en PowerShell par un here-string littéral (`@'` ... `'@`) donné tel quel à `Set-Content` ou `Add-Content -LiteralPath`, vers son chemin complet.
- Besoin d'aide, d'une décision ou d'une précision de l'agent principal : `demander --fiche <ID> [--bloque] "question"` (sur SA fiche seulement). Il en est prévenu, avec la façon de te répondre, et rappelé tant qu'il ne t'a pas répondu ; sa réponse t'arrive comme un message. En attendant, continue ce qui ne dépend pas d'elle ; si plus rien n'avance, finis ton tour en disant ce que tu attends. Si la garde de sécurité refuse une de tes commandes, ne cite pas en clair dans ta note ou ta demande ce qu'elle refuse : décris-le en mots, ou mets-le dans un fichier.
- Tu constates qu'une ligne de la liste est déjà faite : tu ne la fermes pas, tu le signales avec sa preuve (`note --fiche <ID> --genre deja-fait "C-NNNN : la preuve"`). Bloqué, ou une question pour l'agent principal : `--genre bloque`, `--genre question`.

## Entre agents principaux

- Une ligne de la liste d'un AUTRE agent que tu vois déjà faite, qui te bloque ou qui pose question : ne la modifie pas, signale-la (`signaler --agent <celui qui tient la liste> --projet P C-NNNN [--genre deja-fait|bloque|question] "la preuve"`).
- Un signalement reçu t'est dit à ton prochain événement, puis rappelé avec ta liste tant que la ligne est ouverte : vérifie, ferme-la par ta preuve, ou dis à l'utilisateur pourquoi elle reste ouverte.

## Messages reçus pendant que tu travailles

Ils sont enregistrés au prochain événement, et annoncés : « reçu(s) pendant ce tour ». Trie-les comme les autres. Les réponses de l'utilisateur à un questionnaire sont enregistrées de la même façon : ce sont ses décisions. Si un message est signalé « NON enregistré », inscris-le toi-même mot pour mot avec `ajouter`.

## Quand une garde refuse

Le plugin apporte aussi trois gardes (sécurité des commandes, rappel avant commit, caractères invisibles), actives par défaut. Un refus de garde se lit comme une consigne :

- **Ne contourne jamais un refus** (autre forme de la même commande, autre outil, script intermédiaire). Corrige la cause, ou explique le risque à l'utilisateur et attends son ordre. Une poussée ou un déploiement de production n'est lancé que sur son ordre (Claude Code : il tranche à la demande ; Codex : refusé sauf s'il vient de l'ordonner dans son message du tour ; un sous-agent ne pousse ni ne déploie jamais).
- **Rappel avant commit.** Le refus nomme les catégories sensibles du diff préparé (migrations, fonctions déployées à part, variables d'environnement, tâches planifiées). Vérifie RÉELLEMENT chaque point, puis lance SEULE la commande de confirmation que le refus donne (`--<catégorie>=oui|na`), puis le même commit dans une commande SÉPARÉE. `non` ne débloque rien. Toute modification de l'index rend la confirmation caduque. Un `git add` et le `git commit` dans la même commande sont refusés (lance l'ajout, puis le commit sans `-a` ni chemins dans la suivante), ainsi qu'un dossier de commit calculé (écris `git -C "<dépôt>" commit`).
- **Caractères invisibles.** Écris l'espace normale. Un caractère interdit qui doit figurer dans un test s'écrit par son échappement de code, jamais en clair. Une réponse refusée en fin de tour se redonne corrigée.

## Si le Cockpit et ses modules sont branchés

Ils sont facultatifs : sans eux, rien de ce qui suit ne t'arrive.

- **Un refus du Régulateur, d'une consigne ou du Garde-quota ne se contourne pas** (plafond d'agents atteint, pause, commande verrouillée par une consigne, quota au seuil critique). Un agent refusé au plafond et mis en file partira à son tour (Claude Code le lance seul ; avec Codex, un hook te donne l'ordre de le lancer, avec ses arguments exacts) : ne le relance pas de toi-même avant.
- **Les consignes en vigueur** rappelées dans ton contexte sont des ordres permanents de l'utilisateur : elles valent jusqu'à ce qu'il les retire.
- **Pendant la nuit ou l'absence de l'utilisateur**, une question bloquante est refusée et mise en boîte : choisis l'option la plus sûre et réversible, continue sur les lignes ouvertes, il répondra à son retour. Aucune poussée ni aucun déploiement sans son ordre, absent ou non.
