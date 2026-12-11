---
source:
  start:
    "b9aff79b75b72acb"
  "#what-you-can-turn-off":
    "76b616b8e61f2914"
  "#download-the-samples":
    "665023ecec23920c"
  "#where-the-policy-lives":
    "02e77818291fbab3"
  "#on-a-mac":
    "77341bfb9189d1cb"
  "#on-windows":
    "b0150aa7b6ea4162"
  "#on-linux-or-as-a-file-on-any-computer":
    "dfbfc48a86d72eba"
  "#the-strictest-value-wins":
    "e5dc282e07ab6033"
  "#serve-the-policy-from-your-own-address":
    "dfc2cc9c93ac7bb7"
  "#what-the-address-answers":
    "e357a208edc3d7fc"
  "#how-each-computer-reads-it":
    "191d5d4a4676b70b"
  "#what-people-see-on-a-managed-computer":
    "4ef91d6093e6c1c4"
  "#what-the-switches-leave-out":
    "526cad75fc76f61d"
title: Gérer Infinitary dans votre organisation
description: Pour les administrateurs. Désactivez le navigateur de l’équipage, l’accès à distance, les Diagnostics et les rapports d’utilisation propres à une personne sur les ordinateurs que vous gérez, avec un profil Mac, une stratégie de groupe Windows ou un fichier de stratégie.
---

Cette page s’adresse à l’administrateur des ordinateurs sur lesquels tourne Infinitary.
Une stratégie que vous fixez désactive des parties d’Infinitary sur un ordinateur que vous gérez, et ni la personne qui l’utilise ni les projets sur lesquels il travaille ne peuvent les réactiver.
Infinitary n’a besoin pour cela d’aucun compte ni d’aucun serveur de notre part : chaque ordinateur lit la stratégie à des endroits où seul un administrateur peut écrire.

## Ce que vous pouvez désactiver {#what-you-can-turn-off}

Chaque réglage est un interrupteur : `true` désactive sa partie, et `false`, ou son absence, ne désactive rien.

| Clé | Ce que `true` désactive |
| --- | --- |
| `disableBrowser` | Le navigateur de l’équipage. Aucune tâche n’ouvre de page web dans un navigateur à elle, et une tâche n’a pas d’onglet **Navigateur**. Un navigateur déjà ouvert se ferme. |
| `disableRemoteAccess` | Toute connexion depuis ou vers un autre appareil. Téléphones, tablettes et autres ordinateurs ne peuvent ni se jumeler ni se connecter, et Tailscale intégré, les connexions par SSH, les copies du second gardées sur un autre ordinateur et les notifications sur le téléphone s’arrêtent. Seules la fenêtre et la ligne de commande de cet ordinateur atteignent son second. |
| `disableDiagnostics` | Les Diagnostics. Infinitary ne garde et n’envoie aucun diagnostic depuis cet ordinateur ni depuis les téléphones jumelés avec lui, et oublie son identifiant d’installation et les événements en attente d’envoi. |
| `disableUsageConnection` | Les rapports d’utilisation propres à la personne. Aucune connexion de rapports ne peut être ajoutée ou modifiée dans les Réglages, et celle déjà enregistrée n’envoie rien, tandis que **Retirer** reste proposé. Une configuration de rapports d’entreprise dans les réglages gérés de Claude Code n’est pas cette connexion et continue d’envoyer ses rapports. |

Chaque ordinateur lit sa propre stratégie.
Quand une tâche tourne sur un autre ordinateur de la personne, elle suit la plus stricte des stratégies des deux ordinateurs, si bien qu’une stratégie sur l’ordinateur où vit le second vaut aussi pour le travail qu’il envoie ailleurs.
Les Diagnostics et la connexion de rapports d’utilisation n’envoient que depuis l’ordinateur où vit le second, donc `disableDiagnostics` et `disableUsageConnection` s’appliquent là.

Une version d’Infinitary qui ne connaît pas une clé la liste dans les Réglages et ne désactive rien pour elle.

## Télécharger les exemples {#download-the-samples}

Chaque exemple met les quatre interrupteurs à `true`.
Supprimez une clé, ou mettez-la à `false`, pour laisser cette partie active.

- [Profil de configuration Mac](/policy/infinitary.mobileconfig) (`infinitary.mobileconfig`)
- [Modèle d’administration Windows](/policy/Infinitary.admx) (`Infinitary.admx`) et [son fichier de langue anglaise](/policy/en-US/Infinitary.adml) (`en-US/Infinitary.adml`)
- [Fichier de stratégie](/policy/managed-policy.json) (`managed-policy.json`) et un [fichier d’adresse de stratégie](/policy/managed-policy.d/policy-address.json) pour son dossier `managed-policy.d`

## Où se trouve la stratégie {#where-the-policy-lives}

Infinitary lit chacun des endroits ci-dessous qui contient une stratégie, à chaque démarrage et de nouveau dans les 30 secondes suivant un changement, sans redémarrage.
Rien dans le dossier personnel de la personne ni dans les données propres à Infinitary n’est jamais lu comme une stratégie.

| Ordinateur | Endroit | Qui l’écrit |
| --- | --- | --- |
| Mac | Un profil de configuration avec une charge utile de réglages pour `com.getinfinitary.infinitary`, que macOS garde dans `/Library/Managed Preferences` | Votre service de gestion des appareils, ou un administrateur qui installe le profil |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` et `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | La stratégie de groupe, ou tout outil de gestion qui importe des modèles d’administration ou fixe des valeurs de registre |
| Mac | `managed-policy.json` dans `/Library/Application Support/Infinitary` | Un administrateur |
| Windows | `managed-policy.json` dans `C:\ProgramData\Infinitary` | Un administrateur |
| Linux | `managed-policy.json` dans `/etc/infinitary` | Un administrateur |

À côté de `managed-policy.json`, chaque fichier `.json` d’un dossier `managed-policy.d` est lu aussi, pour que vous puissiez ajouter une stratégie par morceaux.

### Sur un Mac {#on-a-mac}

Téléversez `infinitary.mobileconfig` dans votre service de gestion des appareils comme profil personnalisé, et attribuez-le aux Mac que vous gérez.
La charge utile de réglages du profil a le type `com.getinfinitary.infinitary`, et ses clés sont celles ci-dessus, chacune `<true/>` ou `<false/>`.
Pour l’essayer sur un seul Mac, ouvrez le fichier, puis approuvez-le dans Réglages Système → **Général** → **Gestion des appareils** avec le mot de passe d’un administrateur.
Un profil installé pour un seul compte ne s’applique qu’à ce compte.

### Sous Windows {#on-windows}

Copiez `Infinitary.admx` dans `C:\Windows\PolicyDefinitions` et `Infinitary.adml` dans `C:\Windows\PolicyDefinitions\en-US`, ou dans le magasin central de votre domaine.
Les stratégies apparaissent alors sous **Modèles d’administration** → **Infinitary**, à la fois sous Configuration ordinateur et sous Configuration utilisateur.
**Activé** écrit la valeur `1`, qui désactive sa partie, et **Désactivé** écrit `0`, qui ne désactive rien.
Sans les modèles, fixez vous-même chaque clé comme `REG_DWORD` valant `1` sous l’une ou l’autre clé de stratégie.

### Sous Linux, ou sous forme de fichier sur n’importe quel ordinateur {#on-linux-or-as-a-file-on-any-computer}

Placez `managed-policy.json` dans le dossier correspondant au système de l’ordinateur, par exemple sous Linux :

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

Le fichier est un objet JSON des clés ci-dessus, chacune `true` ou `false`.
Ne laissez le dossier et ses fichiers modifiables que par les administrateurs, car quiconque peut supprimer un fichier de stratégie peut la lever.
Sous Windows, créez vous-même `C:\ProgramData\Infinitary` et ne donnez aux utilisateurs standard qu’un accès en lecture, car sinon n’importe quel compte peut créer ce dossier et posséder ce qu’il contient.

## La valeur la plus stricte l’emporte {#the-strictest-value-wins}

Quand plusieurs endroits fixent une clé, la valeur la plus stricte l’emporte : une partie est désactivée dès qu’un endroit la désactive.
Un endroit qui met une clé à `false` ne réactive jamais ce qu’un autre endroit a désactivé, si bien que la seule façon de lever un réglage est de le supprimer de chaque endroit qui le fixe.

Un endroit qui contient une stratégie mais ne peut pas être lu en entier, comme un fichier qui n’est pas du JSON valide ou une valeur du mauvais type, compte comme désactivant chaque partie.
Les Réglages le nomment, pour que vous voyiez quel endroit corriger.

## Servir la stratégie depuis votre propre adresse {#serve-the-policy-from-your-own-address}

Au lieu d’envoyer un nouveau profil ou fichier à chaque fois, vous pouvez servir la stratégie depuis une adresse HTTPS à vous, signée avec une clé que vous seul détenez.
Un endroit sur l’ordinateur nomme l’adresse avec trois clés :

| Clé | Contient |
| --- | --- |
| `policyAddress` | L’adresse, en `https` uniquement, sans nom d’utilisateur ni mot de passe. |
| `policyKeys` | Une à quatre clés publiques Ed25519, en base64, qui peuvent signer la stratégie. |
| `policyRefreshMinutes` | La fréquence à laquelle l’adresse est relue, de 15 à 1440 minutes ; 60 en son absence. |

Chaque exemple les contient : dans le profil Mac, supprimez les deux lignes du commentaire qui les entoure ; sous Windows, activez **Read the policy from an address** (lire la stratégie depuis une adresse) ; avec les fichiers, ajoutez `policy-address.json` à `managed-policy.d`.
Remplacez l’adresse et la clé de l’exemple par les vôtres, car personne ne détient la moitié privée de la clé d’exemple et sa stratégie ne s’applique jamais.

### Ce que l’adresse répond {#what-the-address-answers}

L’adresse répond un objet JSON de deux valeurs en base64 : `policy`, les octets exacts de la stratégie, et `signature`, la signature Ed25519 de ces octets.
La stratégie est un objet JSON qui contient `serial`, un nombre entier qui ne diminue jamais, une heure `expires` facultative, et n’importe quel interrupteur ci-dessus :

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

Pour créer une clé et signer une stratégie avec OpenSSL 3 :

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

Servez `answer.json` à l’adresse, et gardez la clé de signature hors des ordinateurs que vous gérez.
Fixez une deuxième clé pour passer à une nouvelle sans interruption.

### Comment chaque ordinateur la lit {#how-each-computer-reads-it}

Chaque ordinateur lit l’adresse au démarrage d’Infinitary, puis toutes les `policyRefreshMinutes`, sans rien dans la requête qui nomme l’ordinateur ou la personne.
Il se connecte directement, sans proxy, et ne suit pas de redirection.
Il n’applique une copie que si une clé fixée vérifie sa signature, que son numéro de série n’est pas inférieur au dernier appliqué et qu’elle n’a pas expiré, et il garde la dernière copie valide, qui s’applique encore tant que l’adresse est injoignable, jusqu’à son `expires`.
Avant la première copie valide, et quand une réponse est mal signée, plus ancienne ou expirée, l’adresse compte comme illisible, ce qui désactive chaque partie.

Pour un déploiement par étapes, donnez à chaque groupe d’ordinateurs un profil ou un fichier qui nomme sa propre adresse.

## Ce que voient les personnes sur un ordinateur géré {#what-people-see-on-a-managed-computer}

Réglages → **Général** affiche **Défini par votre organisation**, uniquement sur un ordinateur que vous gérez, avec une ligne pour chaque clé que vous fixez et l’endroit d’où elle vient.
Rien n’y peut être modifié dans l’app.
Un endroit illisible, ainsi que les clés ou valeurs que cette version ne connaît pas, ont chacun leur propre ligne.

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="Réglages, Général, avec Défini par votre organisation entre Réinitialiser Infinitary et Partage : Navigateurs des tâches et Connexions depuis d’autres appareils affichent tous deux Désactivé, depuis le profil de configuration." width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="Réglages, Général, avec Défini par votre organisation entre Réinitialiser Infinitary et Partage : Navigateurs des tâches et Connexions depuis d’autres appareils affichent tous deux Désactivé, depuis le profil de configuration." width="984" height="492" />

- Avec le navigateur de l’équipage désactivé, une tâche n’a pas d’onglet **Navigateur**, et un équipier qui demande un navigateur apprend que votre organisation l’a désactivé.
  Les connexions aux sites web gardées d’avant restent listées dans les Réglages, avec **Retirer** toujours proposé.
- Avec l’accès à distance désactivé, Réglages → **Appareils** indique que votre organisation l’a désactivé, et ne propose aucun moyen de jumeler.
  Les appareils jumelés restent listés, et se reconnectent une fois la stratégie levée, sans nouveau jumelage.
  L’iPhone ou l’iPad de la personne affiche cet ordinateur comme hors de portée.
- Avec les Diagnostics désactivés, leur ligne dans Réglages → **Général** affiche **Désactivé**, avec l’endroit qui le fixe, à la place de l’interrupteur.
- Avec les rapports d’utilisation désactivés, leur ligne dans Réglages → **Intelligence** affiche **Désactivé** de la même façon, et ne propose que **Retirer** pour une connexion déjà enregistrée.

Voir [Réglages](/fr/settings/#general) pour le reste de Général, et [Ce qui quitte votre ordinateur](/fr/what-leaves-your-computer/) pour ce que chaque partie envoie.

## Ce que les interrupteurs laissent de côté {#what-the-switches-leave-out}

- Le shell d’un équipier peut toujours lancer une commande qui ouvre le navigateur par défaut de la personne, comme `open` sur un Mac ou `xdg-open` sous Linux.
- Les outils de récupération web et de recherche web de Claude lui-même, et toute commande réseau que lance le shell d’un équipier, continuent de fonctionner avec le navigateur de l’équipage désactivé.
- Les liens et les connexions que la personne ouvre continuent de s’ouvrir dans son navigateur par défaut.
- L’app iPhone et iPad ne lit aucune stratégie qui lui soit propre : elle affiche un ordinateur dont l’accès à distance est désactivé comme hors de portée, sans nommer la stratégie.
- Avec l’accès à distance désactivé, l’ordinateur joint toujours les fournisseurs d’IA que vous utilisez et les hébergeurs des projets, et recherche toujours les mises à jour.
