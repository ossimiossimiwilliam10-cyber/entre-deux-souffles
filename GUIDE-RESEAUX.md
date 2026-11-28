# Relier le blog aux réseaux — guide pour William

Ce guide explique comment brancher les annonces du blog sur les vrais comptes. Tant que rien n'est
relié, l'Espace d'écriture fonctionne en **mode essai** : il prépare tout, mais rien ne part.

Ce qui part tout seul, et ce qui reste à la main :

| Réseau | Comment | Pourquoi |
| --- | --- | --- |
| Instagram | **Automatique** : le carrousel part une fois l'article publié et l'annonce validée, au plus une publication par jour. | L'API d'Instagram le permet pour un compte professionnel. |
| TikTok | **Assisté** : images à enregistrer, légende à copier, publication dans l'application. | TikTok garde privé tout ce qu'une application non auditée publie. |
| Groupes Facebook | **Assisté** : message préparé pour chaque groupe, à coller. | Meta a fermé l'accès des applications aux groupes le 22 avril 2024. |

## 1. Rédaction automatique des annonces

1. Dans la console du service de rédaction, celle d'ELPIS, crée une **nouvelle clé** réservée au
   blog : une clé par appareil, comme pour ELPIS, limitée à l'espace de travail « Default ».
   Le même compte et les mêmes crédits servent ; la limite de dépense de la console s'applique aux deux.
2. Dans l'Espace d'écriture, ouvre **Mon blog & Paramètres** → **Rédaction automatique des
   annonces**, colle la clé, puis **Enregistrer la clé**.
   - La clé reste dans `.local/redaction.json` sur ce PC, jamais dans le dépôt.
   - L'Espace d'écriture ne la réaffiche jamais.
3. Coût : environ 7 centimes par annonce. Le blog s'arrête de lui-même à 2 $ par mois, soit
   environ 1,70 € : le plafond est `DEFAULT_MONTHLY_CAP_DOLLARS` dans `src/redaction.js`.

## 2. Instagram (automatique)

### Le compte

1. Ann-Princesse crée le compte Instagram du carnet, ou en choisit un existant.
2. Elle le passe en **compte professionnel** de type « Créateur » : Paramètres → Type de compte
   et outils → Passer à un compte professionnel.
3. Dans sa bio, elle met le lien du blog : <https://ossimiossimiwilliam10-cyber.github.io/entre-deux-souffles/>.
   Les légendes disent « lien dans la bio ».

### L'application Meta (une fois)

1. Sur <https://developers.facebook.com>, crée un compte développeur avec ton compte Facebook.
   Meta peut demander de vérifier un numéro de téléphone.
2. **Créer une app**, avec le cas d'usage « Gérer les messages et le contenu sur Instagram ».
   C'est l'API Instagram avec connexion Instagram, sans Page Facebook.
3. Dans l'app : **Instagram** → **Configuration de l'API avec connexion Instagram**.
4. Dans **Rôles** → **Testeurs Instagram**, ajoute le compte du carnet.
5. Ann-Princesse accepte l'invitation dans Instagram : Paramètres → Applications et sites web →
   Invitations de testeur.
6. Reviens à la configuration de l'API, ajoute le compte et clique sur **Générer un jeton**.
   Le jeton vaut 60 jours.
7. Note le **numéro du compte Instagram** affiché à côté du compte. C'est l'identifiant de
   l'utilisateur Instagram, un nombre.

### Relier le compte au blog

1. Espace d'écriture → **Mon blog & Paramètres** → **Compte Instagram relié**.
2. Colle le jeton, le numéro du compte et le pseudo, puis **Relier le compte**.
3. Le blog prolonge seul le jeton après 30 jours, s'il tourne au moins une fois dans ce délai.
   Sinon, recommence à l'étape 6.

L'app peut rester en mode développement : elle n'agit que sur le compte testeur, ce qui suffit.
Le passage en mode Live n'est utile que pour servir d'autres comptes ; il demande une
vérification d'entreprise.

### Comment ça part

- Toutes les cinq minutes, et après chaque envoi, le blog regarde s'il y a une annonce prête.
- Une annonce est prête quand trois conditions sont réunies :
  - l'article est publié ;
  - l'annonce est validée ;
  - aucun carrousel n'est parti depuis 20 heures.
- Le blog attend aussi que les images répondent sur le site en ligne. Instagram vient les y chercher.
- Il publie alors le carrousel, une seule fois, et note le lien de la publication dans l'annonce.
- Sans compte relié, il note seulement « mode essai ».

## 3. TikTok (assisté)

1. Ann-Princesse crée le compte TikTok du carnet.
2. Pour chaque annonce validée, l'atelier propose les images à enregistrer, la légende à copier et
   le bouton « Ouvrir TikTok ».
3. Elle crée une publication photo, colle la légende et publie.
4. Elle clique ensuite sur **C'est publié** pour que l'atelier s'en souvienne.

La publication automatique sur TikTok demanderait une application auditée par TikTok : site,
politique de confidentialité, vidéo de démonstration, plusieurs semaines d'attente. Elle reste
possible plus tard.

## 4. Groupes Facebook (assisté)

1. Ann-Princesse rejoint elle-même les groupes, avec son compte. Elle répond aux questions
   d'entrée et lit les règles.
2. Dans **Mon blog & Paramètres** → **Groupes Facebook où partager**, ajoute chaque groupe :
   - son nom et son adresse (`https://www.facebook.com/groups/...`) ;
   - ce que les règles disent des liens : autorisés, seulement en commentaire, ou interdits ;
   - l'écart minimal entre deux partages (30 jours par défaut) ;
   - une note, par exemple « partages de blogs le dimanche ».
3. Pour chaque annonce validée, l'atelier propose :
   - le message adapté à chaque groupe ;
   - un bouton pour ouvrir le groupe ;
   - le bouton **C'est publié**.
4. Il grise un groupe tant que l'écart n'est pas écoulé.

Bonnes pratiques, pour ne pas passer pour du spam (la règle de Meta vise aussi les publications
répétées, même peu fréquentes) :
- un même article jamais le même jour dans tous les groupes ;
- répondre aux commentaires ;
- demander à l'administratrice si un doute existe.

## 5. Quand le compte GitHub sera débloqué

Pour l'instant, le blog est mis en ligne depuis ce PC (`.local/publication.json`, mode
« ordinateur »). Une fois la facturation GitHub réglée :

1. Supprimer `.local/publication.json`.
2. Lancer :

   ```
   gh workflow enable publication.yml
   gh workflow enable "Relais vers la publication"
   gh api -X PUT repos/ossimiossimiwilliam10-cyber/entre-deux-souffles/pages -f build_type=workflow
   gh workflow run publication.yml
   ```

Les annonces Instagram restent envoyées depuis ce PC, à partir des données d'Ann-Princesse.
