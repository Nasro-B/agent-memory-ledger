# Gabarit de registre de vérification

Un fichier de reprise pour un gros chantier (vérifier un corpus, trier une liste, intégrer des lots, reprendre un travail interrompu). Il dit, après un compactage ou une nouvelle session, ce qui est vérifié, ce qui ne l'est pas et la prochaine action. But : ne pas refaire ce qui est prouvé et ne pas tourner en rond.

Le plugin ne lit pas ce fichier et ne le vérifie pas : c'est un fichier à toi, que tu ranges où tu veux, et qui ne doit jamais être publié s'il contient des chemins, des identifiants ou des décisions propres à ton installation. Il complète la liste de travail, il ne la remplace pas.

## Ce que le registre apporte à la liste de travail

| La liste de travail dit | Le registre dit |
| --- | --- |
| Ce qui reste à faire, ligne par ligne (`C-NNNN`), et ce qui prouve qu'une ligne est faite | Où en est le chantier : la méthode choisie, les mesures déjà prises, les résultats datés, ce qu'il ne faut pas refaire |
| L'état d'une ligne (`ouvert`, `en-cours`, `bloque-utilisateur`) | Rien de cet état : il cite l'identifiant de la ligne et renvoie à la liste |

Un fait n'est écrit qu'à un seul endroit. L'état d'une ligne vit dans la liste ; le registre ne le recopie pas, sinon les deux se contredisent un jour.

## Le lier à la liste

Une note sur chaque ligne concernée, pour que la liste, qui est réinjectée après un compactage, renvoie au registre :

```text
node "<script>" etat --projet P C-NNNN en-cours "registre de vérification : <chemin du fichier> : à relire après chaque compactage"
```

## Règles d'usage

1. **À relire après chaque compactage, avant toute action**, comme la liste. Une reprise qui ne le relit pas refait le travail.
2. **Une liste maîtresse courte en tête** (une page, une quinzaine de lignes). Cases : `[x]` fait et prouvé, `[~]` partiel, `[ ]` pas commencé. Chaque case porte l'identifiant de sa ligne, ce qui reste et la prochaine action.
3. **« Fait » ne s'écrit qu'avec sa preuve** : la commande, son résultat réel, le fichier ou la révision, la date et le périmètre. Sans preuve, la case reste `[~]` ou `[ ]`. Un fait prouvé porte la mention « ne pas refaire » tant que son périmètre n'a pas changé.
4. **Les valeurs qui changent seules sont des photos, pas des états** : mémoire libre, tête d'une branche, quota, espace disque. Elles s'écrivent avec leur date et leur commande de mesure, dans une section à part, et se remesurent avant usage. Les mélanger aux faits durables fait relire une vieille mesure comme un état courant.
5. **Écrire l'étape avant de passer à la suivante.** Le journal prend une ligne par étape terminée, avec sa preuve, toujours dans le même sens (la plus récente en bas, par exemple).
6. **Une décision de l'utilisateur** se note avec son message (`M-NNNN`), ce qu'il a décidé, où elle est prise en compte (la ligne, la mémoire) et si elle est appliquée, avec la preuve. « Décidée » seul ne veut rien dire.
7. **Ce qui est périmé se marque « remplacé par … »** avec un renvoi. Une vieille section qui contredit une récente, laissée telle quelle, est un piège pour la reprise suivante.
8. **Une erreur trouvée dans le registre se corrige par une ligne datée « correction : … »**, avec renvoi depuis l'ancienne mention. On ne réécrit pas l'histoire en silence.
9. **Le garder court.** Au-delà de deux cents lignes environ, il n'est plus relu en entier : déplacer le journal vers un fichier d'archive, garder la liste maîtresse et les sections vivantes.
10. **Aucun secret** : ni valeur de clé ou de mot de passe, ni chemin d'un fichier de secrets. Une valeur sensible se désigne par son nom, jamais par son contenu.
11. **Un échec se note avec sa cause**, trouvée, puis la suite : relancé ou autre voie, jamais contourné. Écrire « échec » sans cause renvoie la reprise au point de départ.

## Gabarit

```text
# Registre de vérification : <chantier>

À relire après chaque compactage, avant toute action. Dernière mise à jour : <date heure>.

## Liste maîtresse (une page)

Cases : [x] fait et prouvé, [~] partiel, [ ] pas commencé.
- [ ] 1. <travail> (ligne C-NNNN) : prochaine action : <...>
- [~] 2. <travail> (ligne C-NNNN) : fait : <...> ; reste : <...> ; prochaine action : <...>
- [x] 3. <travail> (ligne C-NNNN) : preuve : <commande, résultat, fichier ou révision> ; ne pas refaire

## Ordres de l'utilisateur et décisions

| Message | Décision | Prise en compte (où) | Appliquée (preuve) |
| --- | --- | --- | --- |
| M-NNNN | <ce qu'il a décidé> | <ligne C-NNNN, mémoire> | <commit, mesure, ou « non appliquée »> |

## Fait et prouvé : ne pas refaire

- <étape> : <commande, résultat réel, fichier ou révision> (<date>, périmètre : <...>)

## Photos périssables (à remesurer avant usage)

- <valeur> mesurée le <date heure> par <commande> : <résultat>

## Échecs et causes

- <ce qui a échoué> : cause : <...> ; suite : <relancé | autre voie>

## Journal

- <date heure> : <une ligne par étape terminée, avec sa preuve>
```
