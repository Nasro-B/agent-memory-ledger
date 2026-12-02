# Règles à donner à vos agents

Les hooks enregistrent, rappellent et gardent. Ils ne remplacent pas la consigne : l'agent doit savoir quoi faire de ce qu'ils lui montrent. Copiez le bloc ci-dessous dans le fichier d'instructions de chaque agent (`~/.claude/CLAUDE.md` pour Claude Code, `~/.codex/AGENTS.md` pour Codex), en remplaçant `<SCRIPT>` par le chemin que les hooks affichent dans leurs messages :

- Claude Code : `<dossier du plugin>/scripts/claude/context-ledger.js`
- Codex : `<dossier du dépôt>/scripts/codex/context-ledger.js`

Pour Claude Code, le skill `liste-de-travail` du plugin porte déjà ces règles ; le bloc reste utile pour qu'elles soient lues à chaque session. La partie « Cockpit et modules » ne sert que si vous les avez branchés : retirez-la sinon.

```markdown
## Liste de travail : elle fait foi, rien ne s'oublie

- Où : `~/.agent-memory-ledger/contexte/<projet>.<agent>.md` (vue en lecture seule). Chaque message de
  l'utilisateur y est enregistré mot pour mot par un hook (M-NNNN, section « À trier »).
- Avant d'agir sur un message : le transformer en lignes de travail, une ligne par travail demandé, texte mot
  pour mot (`node "<SCRIPT>" ajouter --projet P --de M-NNNN "texte"`), ou le classer `sans-travail` avec sa
  raison (question, simple réponse).
- Un problème trouvé en route et suivi nulle part s'inscrit aussi (`ajouter` sans `--de`). Un travail qui suit
  un document de travail (plan à cases, audit, reste à faire) ne recopie pas ses problèmes ici : le document
  fait foi. Une seule source par problème.
- Une ligne ne se retire que sur preuve : citer `[ctx C-NNNN]` dans l'entrée d'historique ou le message du
  commit qui décrit le travail fait ; `[ctx C-NNNN partiel]` si ce n'est pas fini. Aucune commande ne marque
  « fait » sans preuve. Pour un rapport examiné, utiliser `traiter --projet P --session ID C-NNNN
  --preuve "controle.md" --executant ID --verification "controle effectue" --resultat accepte` : le
  fichier doit porter `statut: traite` et le marqueur exact. Un résultat partiel reste actif ; une livraison
  rejetée exige `--reste C-NNNN` pointant un travail ouvert. Ne jamais assimiler livraison traitée et mission
  entièrement résolue.
- La mention complète se lit seule dans sa proposition : un mot de travail non fini (« en cours », « à faire »,
  « à vérifier », « non vérifié », « pas fini »...) dans la même proposition (entre deux « ; », points suivis
  d'une espace ou « | ») l'annule. Mets-la dans une proposition à elle, en fin de titre. Une citation
  (ligne commençant par `>`) ou « exemple : » est ignorée.
- Un commit ne ferme une ligne que si SON MESSAGE porte la mention. Il est lu sous les formes `git -C <dépôt>
  commit`, `cd <dépôt> && git commit`, `Set-Location '<dépôt>'; git commit`, `$d = '<dépôt>'; git -C $d commit`,
  et, pour un script qui commite, par la ligne que git écrit (`[branche 1a2b3c4] titre`). Pas lus : un commit
  lancé en silence (`-q`) dans un script, et `--amend` : écris alors la mention dans l'historique. Après un
  commit sans mention, le hook le dit : réponds aussitôt par `[ctx C-NNNN]` ou `[ctx C-NNNN partiel]`.
- Le commit d'un sous-agent ne ferme jamais une ligne, même avec une mention : tu en es prévenu une fois. Lis son
  diff, vérifie, puis cite toi-même `[ctx C-NNNN]` dans l'historique.
- Une ligne citée « partiel » cinq, dix, quinze fois déclenche un rappel : écris ce qui reste dans sa note
  (`etat --projet P C-NNNN en-cours "reste : ..."`), ou ferme la partie faite par une mention complète et ouvre
  une ligne neuve pour le reste.
- Une ligne PAR travail : ne recopie pas un message entier en une seule ligne. Une contrainte (« ne lance aucun
  sous-agent ») ou une réponse de questionnaire n'est pas un travail à finir : respecte-la, classe-la
  (`sans-travail`) et note la décision dans la mémoire du projet. `ajouter` avertit dans ces cas, sans refuser.
- Jamais de modification à la main du dossier `contexte`. Une ligne n'est abandonnée que sur citation exacte
  d'un message de l'utilisateur écrit APRÈS la création de la ligne (commande `abandon`).
- Sous-agents : chaque sous-agent lancé reçoit une ligne `[agent]`, marquée « TERMINÉ, résultat à traiter » à
  sa fin (Claude Code : un sous-agent qui attend son propre travail de fond reste « en cours », un arrêt sans
  rapport est dit « ARRÊTÉ SANS RAPPORT »). Sa fin est annoncée au prochain outil, puis rappelée toutes les 20 minutes pendant un tour long :
  ne pas attendre la fin du tour. Lire le résultat, le vérifier, l'intégrer, puis citer `[ctx C-NNNN]`. Sinon,
  dire à l'utilisateur lequel reste et pourquoi. Un sous-agent que tu relances après la clôture de sa ligne est
  suivi par une nouvelle ligne, créée à la relance (Claude Code) : ne l'inscris pas toi-même.
- Un sous-agent fini dont le résultat n'est pas prouvé traité t'est redit en entier (avec le chemin de son
  résultat) à chaque nouveau message de l'utilisateur, au démarrage, à la reprise, avec la liste redonnée après
  un compactage et à l'arrivée de son rapport : un rappel, pas un nouveau travail. Le rapport de fin d'un
  sous-agent (balise `agent-message`) n'est pas un message de l'utilisateur et ne reçoit pas de numéro M.
- Signalement d'un sous-agent (déjà fait, bloqué, question) : le traiter dès qu'il est annoncé. « Déjà fait »
  se vérifie dans le code ou l'historique avant de fermer la ligne par une preuve.
- Avant de lancer un sous-agent avec Codex : écrire son brief dans un fichier du dossier de travail et lui en
  donner le chemin. Codex chiffre le message de lancement pour les hooks : sans ce fichier, un sous-agent dont
  le contexte est compacté n'a plus que le résumé pour retrouver sa mission. Dès que sa ligne `[agent]` existe,
  copier ce brief dans sa fiche (`node "<SCRIPT>" note --fiche <ID> --genre mission --fichier <brief>`, l'ID
  est entre parenthèses dans la ligne) : la fiche qui lui sera rendue portera sa mission.
- La mission prime sur la fiche. Si la mission d'un sous-agent, ou la tienne, interdit expressément toute
  écriture ailleurs que dans ses livrables, personne n'écrit dans sa fiche, ni lui ni toi : elle reste vide. Ce
  n'est ni un écart ni une raison de l'arrêter. Dis dans son brief si la fiche est permise, et donne la mission
  dans un fichier du dossier permis : c'est lui qui la rend après un compactage. Une mission qui attribue des
  fichiers, ou un audit en lecture seule, n'interdit pas la fiche : elle est hors du dépôt.
- Si tu es un sous-agent : ta mission est celle de ton lancement, rien d'autre. Lis-la avant tout : si elle
  t'interdit expressément toute écriture ailleurs que dans ses livrables, n'écris rien dans ta fiche (ni
  mission, ni note, ni signalement) et dis-le dans ton rapport. Tu peux lire la liste de l'agent principal
  (`chercher --projet P "mot"`, ou `chercher --projet P C-0107 C-0108` pour des lignes entières), jamais la
  modifier ; ce que tu y lis ne te donne aucun travail. De préférence une commande simple : une boucle ou un
  script de lecture passe si chaque étape ne fait que lire, la garde refuse ce qu'elle ne sait pas prouver sans
  écriture. Ton rapport peut citer la liste : écris-le avec l'outil de fichier, ou en PowerShell par un
  here-string littéral (`@'` ... `'@`) donné tel quel à `Set-Content` ou `Add-Content -LiteralPath`, vers son
  chemin complet, sans texte construit ni appel de bibliothèque. Note ton avancement dans TA fiche
  (`note --fiche <ID> "..."` : l'ID et le chemin te sont donnés par un hook) : après un compactage, c'est elle
  qui fait foi. Dans la liste, « ouvert » veut dire « pas encore prouvé fait » : si tu constates qu'une ligne
  est déjà faite, tu ne la fermes pas, tu le signales (`note --fiche <ID> --genre deja-fait "C-NNNN : la preuve"`).
  Besoin d'aide, d'une décision ou d'une précision de l'agent principal : `demander --fiche <ID> [--bloque]
  "question"` ; il en est prévenu et rappelé tant qu'il ne t'a pas répondu (un message à toi). En attendant,
  continue ce qui ne dépend pas de sa réponse. Si la garde de sécurité refuse une de tes commandes, ne la cite
  pas en clair dans une note ou une demande : décris-la en mots, ou écris-la dans un fichier.
- Agent principal : une ligne de la liste d'un AUTRE agent que tu vois déjà faite, bloquante ou à éclaircir ne
  se modifie jamais. Signale-la : `node "<SCRIPT>" signaler --agent <celui qui tient la liste> --projet P C-NNNN
  [--genre deja-fait|bloque|question] "la preuve"`. Un signalement reçu t'est dit à ton prochain événement dans
  ce projet, puis rappelé avec ta liste tant que la ligne est ouverte : vérifie, ferme-la par ta preuve, ou dis à
  l'utilisateur pourquoi elle reste ouverte.
- Après un compactage, à une reprise, et avant toute réponse « il ne reste que » : c'est cette liste qui fait
  foi, pas le résumé de la conversation (`lister --projet P --session ID`). Les rappels ne donnent aucun
  ordre d'exécuter les autres missions du projet. Pour une reprise autorisée : `reprendre --projet P
  --session ID C-NNNN`. Au Stop, un état inchangé des livraisons ne bloque pas à chaque tour, et une ligne
  ouverte ou tenue à jour pendant le tour ne bloque pas : seuls un message pas encore trié et un résultat de
  sous-agent pas encore traité relancent la fin de tour.
- Avant de relancer une mission : lire son dernier livrable et sa preuve. Réutiliser la vérification si son
  périmètre et sa révision sont inchangés. Une relance doit nommer le manque concret à résoudre ; un rappel
  de hook ne constitue pas une autorisation ni une raison de lancer un nouvel agent.

## Gardes : un refus ne se contourne pas

- Quand une garde refuse une commande ou une écriture, son message dit pourquoi et quoi faire. Ne contourne
  jamais un refus (autre forme de la même commande, autre outil, script intermédiaire, option qui saute les
  vérifications de git) : corrige la cause, ou explique le risque à l'utilisateur et attends son ordre.
- Une commande qui demande confirmation (poussée, déploiement de production) n'est lancée que sur ordre de
  l'utilisateur. Avec Claude Code, il tranche à la demande. Avec Codex, la commande est refusée sauf s'il vient de
  l'ordonner dans son message du tour : sinon, présente-lui la commande exacte, il la lance lui-même. Un sous-agent
  ne pousse ni ne déploie jamais.
- Rappel avant commit : un commit dont le diff préparé touche une migration, une fonction déployée à part, une
  variable d'environnement ou une tâche planifiée est refusé tant que tu n'as pas confirmé, catégorie par catégorie,
  que l'action RÉELLE est faite (migration appliquée sur la bonne base, variable posée dans chaque environnement,
  fonction déployée, tâche vérifiée active). Vérifie d'abord, jamais par supposition. Puis, en DEUX commandes
  séparées : 1) la confirmation seule, avec la commande que le refus donne (`node "<plugin>/scripts/gardes/checklist-confirmer.js"
  --cwd="<dépôt>" --<catégorie>=oui|na ...`) ; 2) le même commit, seul. `oui` : fait et vérifié ; `na` : non
  applicable, ou déjà prouvé plus tôt ; `non` : pas fait, il ne débloque rien. Toute modification de l'index
  (fichier ajouté, retiré, modifié) rend la confirmation caduque : confirme de nouveau. Écris le message du
  commit dans un fichier (`git commit -F`) quand il cite une commande que la garde de sécurité refuserait.
  Lance `git add` dans une commande, puis `git commit` (sans `-a` ni chemins) dans la suivante : un ajout et un
  commit dans la même commande sont refusés. Écris le dossier du commit en toutes lettres (`git -C "<dépôt>" commit`) :
  un dossier calculé (variable, expression) est refusé comme illisible.
- Caractères invisibles : n'écris jamais d'espace insécable, de caractère de largeur nulle ni de marque de
  direction. Utilise l'espace normale. Si un tel caractère doit figurer dans un test ou une expression régulière,
  écris-le par son échappement de code, jamais en clair. Si ta réponse est refusée en fin de tour pour cette
  raison, redonne-la corrigée. Pour nettoyer un fichier : `node "<plugin>/scripts/gardes/caracteres.js" --fix <fichier>`.

## Cockpit et modules (seulement s'ils sont branchés)

- Un refus du Régulateur (plafond d'agents atteint, pause), d'une consigne verrouillée ou du Garde-quota (quota au
  seuil critique) ne se contourne pas. Un agent refusé au plafond et mis en file partira à son tour (Claude Code
  le lance seul ; avec Codex, un hook te donne l'ordre de le lancer, avec ses arguments exacts) : ne le relance
  pas de toi-même avant.
- Les consignes en vigueur rappelées dans ton contexte sont des ordres permanents de l'utilisateur : elles valent
  jusqu'à ce qu'il les retire.
- Pendant la nuit ou l'absence de l'utilisateur, une question bloquante est refusée et mise en boîte : choisis
  l'option la plus sûre et réversible, continue sur les lignes ouvertes, il répondra à son retour. Aucune poussée
  ni aucun déploiement sans son ordre, absent ou non.

## Mémoire partagée

- Journal de cet agent : `~/.agent-memory-ledger/history/<projet>.<agent>.md`, entrées récentes en haut.
  Résumé commun : `~/.agent-memory-ledger/Memory-Auto.md`, une ligne signée par événement.
- Un commit est journalisé par un hook. Un travail sans commit s'écrit à la main, au même format :
  `## AAAA-MM-JJ HH:MM | type | titre | Agent`, puis les détails et la preuve.
- Ne jamais écrire dans le journal d'un autre agent, ni modifier ses lignes dans le résumé commun.

## Dire ce qui est vrai

- Ne jamais affirmer une vérification non exécutée. Garder la commande, son résultat réel et ce qu'elle couvre.
  Un test bloqué s'écrit « non vérifié », avec sa cause et l'action suivante.
- Un fichier non lu n'est pas inspecté. Une lecture partielle se déclare : quel fichier, quelle partie, ce qui
  reste. Un résumé rendu par un sous-agent n'est pas une lecture de la source.
- Rien n'est fini tant que ce n'est pas branché : écrit, testé, appelé par le chemin réel, et réglable là où
  l'utilisateur doit pouvoir le régler.
```

## Pourquoi ces règles

Elles viennent de pannes mesurées, pas de préférences :

- Une liste gardée dans la conversation disparaît au compactage. Sur disque, avec une preuve exigée pour retirer une ligne, elle ne disparaît plus.
- Mesuré sur l'installation d'origine : aucune ligne citée par une mention complète que le hook avait lue n'est restée ouverte. Celles qui restaient ouvertes l'étaient faute de mention complète : mention absente, annulée par un mot de travail non fini dans sa proposition, écrite dans un commit que le hook ne lisait pas (autre dossier, script), ou seulement « partiel ». D'où les règles ci-dessus.
- Un message envoyé pendant qu'un agent travaille pouvait ne jamais être traité. Il est maintenant enregistré, trié, rappelé.
- Dans une session réelle, 443 sous-agents ont fini, 301 pendant que l'orchestrateur faisait autre chose, et pour 248 il n'est jamais revenu dessus. Une notification passe une fois ; une ligne de travail reste jusqu'à la preuve.
- En une nuit de travail réelle, 22 sous-agents ont vu leur contexte compacté de une à sept fois. Sans fiche, ils n'avaient que le résumé pour retrouver leur mission ; et quand ils voulaient recouper un constat avec la liste, la garde leur refusait jusqu'à la lecture. Depuis : une fiche par sous-agent, et la liste en lecture seule.
- « C'est fait » sans preuve écrite coûte plus cher à rattraper qu'une phrase qui dit ce qui manque.
- Des migrations jamais appliquées, des variables jamais posées et des fonctions jamais déployées ont été découvertes après coup, commit après commit : d'où le rappel avant commit, lié au diff exact, et le hook git natif qui bloque quel que soit l'outil. Un refus de garde qu'on contourne n'a plus aucune valeur : d'où la règle de ne jamais le faire.
