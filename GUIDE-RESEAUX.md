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

1. Anne Princesse crée le compte Instagram du carnet, ou en choisit un existant.
2. Elle le passe en **compte professionnel** de type « Créateur » : Paramètres → Type de compte
   et outils → Passer à un compte professionnel.
3. Dans sa bio, elle met le lien du blog : <https://ossimiossimiwilliam10-cyber.github.io/entre-deux-souffles/>.
   Les légendes disent « lien dans la bio ».

### L'application Meta (une fois)

C'est Anne Princesse qui s'en charge : le pas à pas illustré est dans l'Espace d'écriture, onglet
**Aide & Mode d'emploi** → « Relier votre compte Instagram », et dans `Guide-Autrice.html`,
section 8. Il suit la documentation de Meta « Créer une application Meta pour l'API Instagram »
(mise à jour du 14 mai 2025), relue le 29/11/2026 :

1. Sur <https://developers.facebook.com/apps>, connexion avec le compte Facebook, inscription
   comme développeur la première fois (Meta peut demander un numéro de téléphone).
2. **Créer une app** ; pas d'entreprise reliée pour l'instant.
3. Cas d'usage **Autre**, puis type **Entreprise** (seul type qui accepte le produit Instagram).
4. Nom et e-mail de contact.
5. Produit **Instagram** → **Configurer** : la configuration de l'API avec connexion Instagram
   s'ajoute toute seule. Pas de Page Facebook.
6. **Instagram** → **Configuration de l'API avec connexion Instagram** → **Ajouter un compte**
   (le compte doit être public), connexion avec le compte du carnet. Si Instagram montre une
   invitation de testeur : Paramètres → Applications et sites web → Invitations de testeur.
7. **Générer un jeton** à côté du compte. Le jeton vaut 60 jours.

### Relier le compte au blog

1. Espace d'écriture → **Mon blog & Paramètres** → **Compte Instagram relié**.
2. Colle le jeton seul, puis **Relier le compte**. Le blog demande à Instagram de quel compte il
   s'agit (`GET /me?fields=user_id,username`) et enregistre le numéro et le pseudo. Le réglage
   de secours, replié sous le champ, permet de les saisir à la main si cette demande échoue.
3. Le blog prolonge seul le jeton après 30 jours, s'il tourne au moins une fois dans ce délai.
   Sinon, recommence à l'étape 7.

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

1. Anne Princesse crée le compte TikTok du carnet.
2. Pour chaque annonce validée, l'atelier propose les images à enregistrer, la légende à copier et
   le bouton « Ouvrir TikTok ».
3. Elle crée une publication photo, colle la légende et publie.
4. Elle clique ensuite sur **C'est publié** pour que l'atelier s'en souvienne.

La publication automatique sur TikTok demanderait une application auditée par TikTok : site,
politique de confidentialité, vidéo de démonstration, plusieurs semaines d'attente. Elle reste
possible plus tard.

## 4. Groupes Facebook (assisté)

1. Anne Princesse rejoint elle-même les groupes, avec son compte. Elle répond aux questions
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

Les annonces Instagram restent envoyées depuis ce PC, à partir des données d'Anne Princesse.
