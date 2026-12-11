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
title: Infinitary in deiner Organisation verwalten
description: Für Administratoren. Schalte den Browser der Crew, den Fernzugriff, die Diagnose und die eigenen Nutzungsberichte einer Person auf den Computern aus, die du verwaltest, mit einem Mac-Profil, einer Windows-Gruppenrichtlinie oder einer Richtliniendatei.
---

Diese Seite ist für den Administrator von Computern, auf denen Infinitary läuft.
Eine Richtlinie, die du festlegst, schaltet Teile von Infinitary auf einem Computer aus, den du verwaltest, und weder die Person, die ihn nutzt, noch die Projekte, in denen es arbeitet, können sie wieder einschalten.
Infinitary braucht dafür kein Konto und keinen Server von uns: Jeder Computer liest die Richtlinie von Orten, an die nur ein Administrator schreiben kann.

## Was du ausschalten kannst {#what-you-can-turn-off}

Jede Einstellung ist ein Schalter: `true` schaltet ihren Teil aus, und `false` oder das Weglassen schaltet nichts aus.

| Schlüssel | Was `true` ausschaltet |
| --- | --- |
| `disableBrowser` | Den Browser der Crew. Keine Aufgabe öffnet eine Webseite in einem eigenen Browser, und eine Aufgabe hat keinen Tab **Browser**. Ein bereits offener Browser schließt sich. |
| `disableRemoteAccess` | Jede Verbindung von oder zu einem anderen Gerät. Telefone, Tablets und andere Computer können sich weder koppeln noch verbinden, und das eingebaute Tailscale, Verbindungen über SSH, Kopien des ersten Offiziers, die auf einem anderen Computer liegen, und Benachrichtigungen aufs Telefon enden. Nur das eigene Fenster und die Befehlszeile dieses Computers erreichen seinen ersten Offizier. |
| `disableDiagnostics` | Die Diagnose. Infinitary behält und sendet keine Diagnose von diesem Computer oder den damit gekoppelten Telefonen und vergisst seine Installations-ID und die Ereignisse, die auf das Senden warten. |
| `disableUsageConnection` | Die eigenen Nutzungsberichte der Person. In den Einstellungen lässt sich keine Berichtsverbindung hinzufügen oder bearbeiten, und eine bereits gespeicherte sendet nichts, während **Entfernen** weiter angeboten wird. Eine Berichtseinrichtung der Firma in den verwalteten Einstellungen von Claude Code ist nicht diese Verbindung und berichtet weiter. |

Jeder Computer liest seine eigene Richtlinie.
Läuft eine Aufgabe auf einem anderen Computer der Person, folgt sie der strengeren der Richtlinien beider Computer, sodass eine Richtlinie auf dem Computer, auf dem der erste Offizier lebt, auch für Arbeit gilt, die er anderswohin schickt.
Diagnose und die Verbindung für Nutzungsberichte senden nur von dem Computer, auf dem der erste Offizier lebt, daher wirken `disableDiagnostics` und `disableUsageConnection` dort.

Eine Version von Infinitary, die einen Schlüssel nicht kennt, listet ihn in den Einstellungen auf und schaltet dafür nichts aus.

## Die Beispiele herunterladen {#download-the-samples}

Jedes Beispiel setzt alle vier Schalter auf `true`.
Lösche einen Schlüssel oder setze ihn auf `false`, um diesen Teil eingeschaltet zu lassen.

- [Mac-Konfigurationsprofil](/policy/infinitary.mobileconfig) (`infinitary.mobileconfig`)
- [Administrative Vorlage für Windows](/policy/Infinitary.admx) (`Infinitary.admx`) und [ihre englische Sprachdatei](/policy/en-US/Infinitary.adml) (`en-US/Infinitary.adml`)
- [Richtliniendatei](/policy/managed-policy.json) (`managed-policy.json`) und eine [Datei für die Richtlinienadresse](/policy/managed-policy.d/policy-address.json) für ihren Ordner `managed-policy.d`

## Wo die Richtlinie liegt {#where-the-policy-lives}

Infinitary liest jeden der Orte unten, der eine Richtlinie enthält, bei jedem Start und erneut innerhalb von 30 Sekunden nach einer Änderung, ohne Neustart.
Nichts im Benutzerordner der Person oder in den eigenen Daten von Infinitary wird je als Richtlinie gelesen.

| Computer | Ort | Wer ihn schreibt |
| --- | --- | --- |
| Mac | Ein Konfigurationsprofil mit Einstellungs-Payload für `com.getinfinitary.infinitary`, das macOS in `/Library/Managed Preferences` ablegt | Dein Geräteverwaltungsdienst oder ein Administrator, der das Profil installiert |
| Windows | `HKEY_LOCAL_MACHINE\SOFTWARE\Policies\Infinitary` und `HKEY_CURRENT_USER\SOFTWARE\Policies\Infinitary` | Gruppenrichtlinie oder jedes Verwaltungswerkzeug, das administrative Vorlagen importiert oder Registrierungswerte setzt |
| Mac | `managed-policy.json` in `/Library/Application Support/Infinitary` | Ein Administrator |
| Windows | `managed-policy.json` in `C:\ProgramData\Infinitary` | Ein Administrator |
| Linux | `managed-policy.json` in `/etc/infinitary` | Ein Administrator |

Neben `managed-policy.json` wird auch jede `.json`-Datei in einem Ordner `managed-policy.d` gelesen, sodass du eine Richtlinie in Teilen hinzufügen kannst.

### Auf einem Mac {#on-a-mac}

Lade `infinitary.mobileconfig` als eigenes Profil in deinen Geräteverwaltungsdienst hoch und weise es den Macs zu, die du verwaltest.
Die Einstellungs-Payload des Profils hat den Typ `com.getinfinitary.infinitary`, und ihre Schlüssel sind die oben genannten, jeder `<true/>` oder `<false/>`.
Um es auf einem einzelnen Mac auszuprobieren, öffne die Datei und genehmige sie dann in Systemeinstellungen → **Allgemein** → **Geräteverwaltung** mit dem Passwort eines Administrators.
Ein Profil, das für ein Benutzerkonto installiert ist, gilt nur für dieses Konto.

### Unter Windows {#on-windows}

Kopiere `Infinitary.admx` nach `C:\Windows\PolicyDefinitions` und `Infinitary.adml` nach `C:\Windows\PolicyDefinitions\en-US` oder in den zentralen Speicher deiner Domäne.
Die Richtlinien erscheinen dann unter **Administrative Vorlagen** → **Infinitary**, sowohl unter Computerkonfiguration als auch unter Benutzerkonfiguration.
**Aktiviert** schreibt den Wert `1`, der seinen Teil ausschaltet, und **Deaktiviert** schreibt `0`, der nichts ausschaltet.
Ohne die Vorlagen setzt du jeden Schlüssel selbst als `REG_DWORD` mit `1` unter einem der beiden Richtlinienschlüssel.

### Unter Linux oder als Datei auf jedem Computer {#on-linux-or-as-a-file-on-any-computer}

Leg `managed-policy.json` in den Ordner für das System des Computers, unter Linux etwa so:

```sh
sudo mkdir -p /etc/infinitary
sudo install -m 644 managed-policy.json /etc/infinitary/managed-policy.json
```

Die Datei ist ein JSON-Objekt aus den Schlüsseln oben, jeder `true` oder `false`.
Halte den Ordner und seine Dateien nur für Administratoren beschreibbar, denn wer eine Richtliniendatei löschen kann, kann sie aufheben.
Unter Windows legst du `C:\ProgramData\Infinitary` selbst an und gibst Standardbenutzern nur Lesezugriff, da sonst jedes Konto diesen Ordner anlegen und besitzen kann, was darin liegt.

## Der strengste Wert gewinnt {#the-strictest-value-wins}

Wenn mehr als ein Ort einen Schlüssel setzt, gewinnt der strengste Wert: Ein Teil ist aus, wenn irgendein Ort ihn ausschaltet.
Ein Ort, der einen Schlüssel auf `false` setzt, schaltet nie wieder ein, was ein anderer Ort ausgeschaltet hat, also lässt sich eine Einstellung nur aufheben, indem du sie an jedem Ort löschst, der sie setzt.

Ein Ort, der eine Richtlinie enthält, aber nicht vollständig gelesen werden kann, etwa eine Datei, die kein gültiges JSON ist, oder ein Wert vom falschen Typ, zählt so, als würde er jeden Teil ausschalten.
Die Einstellungen nennen ihn, damit du siehst, welchen Ort du korrigieren musst.

## Die Richtlinie von deiner eigenen Adresse bereitstellen {#serve-the-policy-from-your-own-address}

Statt jedes Mal ein neues Profil oder eine neue Datei zu verteilen, kannst du die Richtlinie von einer eigenen HTTPS-Adresse bereitstellen, signiert mit einem Schlüssel, den nur du besitzt.
Ein Ort auf dem Computer nennt die Adresse mit drei Schlüsseln:

| Schlüssel | Enthält |
| --- | --- |
| `policyAddress` | Die Adresse, nur `https`, ohne Benutzernamen oder Passwort darin. |
| `policyKeys` | Einen bis vier öffentliche Ed25519-Schlüssel in Base64, die die Richtlinie signieren dürfen. |
| `policyRefreshMinutes` | Wie oft die Adresse erneut gelesen wird, von 15 bis 1440 Minuten; 60, wenn weggelassen. |

Jedes Beispiel enthält sie: Lösche im Mac-Profil die beiden Zeilen des Kommentars um sie herum; aktiviere unter Windows **Read the policy from an address**; füge bei Dateien `policy-address.json` zu `managed-policy.d` hinzu.
Ersetze die Adresse und den Schlüssel des Beispiels durch deine eigenen, denn niemand besitzt die private Hälfte des Beispielschlüssels, und seine Richtlinie gilt nie.

### Was die Adresse antwortet {#what-the-address-answers}

Die Adresse antwortet mit einem JSON-Objekt aus zwei Base64-Werten: `policy`, den genauen Bytes der Richtlinie, und `signature`, der Ed25519-Signatur dieser Bytes.
Die Richtlinie ist ein JSON-Objekt mit `serial`, einer ganzen Zahl, die nie kleiner wird, einer optionalen Zeit `expires` und beliebigen Schaltern von oben:

```json
{ "serial": 1, "expires": "2027-06-30T00:00:00Z", "disableBrowser": true, "disableRemoteAccess": true }
```

So erzeugst du mit OpenSSL 3 einen Schlüssel und signierst eine Richtlinie:

```sh
openssl genpkey -algorithm ed25519 -out policy-signing.pem
# The value for policyKeys:
openssl pkey -in policy-signing.pem -pubout -outform DER | base64
# Sign policy.json exactly as served, and write the answer:
openssl pkeyutl -sign -inkey policy-signing.pem -rawin -in policy.json -out policy.sig
printf '{"policy":"%s","signature":"%s"}' "$(base64 < policy.json | tr -d '\n')" "$(base64 < policy.sig | tr -d '\n')" > answer.json
```

Stelle `answer.json` unter der Adresse bereit und halte den Signaturschlüssel von den Computern fern, die du verwaltest.
Lege einen zweiten Schlüssel fest, um ohne Lücke zu einem neuen zu wechseln.

### Wie jeder Computer sie liest {#how-each-computer-reads-it}

Jeder Computer liest die Adresse, wenn Infinitary startet, und danach alle `policyRefreshMinutes`, ohne dass die Anfrage etwas enthält, das den Computer oder die Person nennt.
Er verbindet sich direkt, ohne Proxy, und folgt keiner Weiterleitung.
Er wendet eine Kopie nur an, wenn ein festgelegter Schlüssel ihre Signatur bestätigt, ihre Seriennummer nicht niedriger ist als die zuletzt angewendete und sie nicht abgelaufen ist, und er behält die letzte gültige Kopie, die auch gilt, solange die Adresse nicht erreichbar ist, bis zu ihrem `expires`.
Vor der ersten gültigen Kopie und wenn eine Antwort falsch signiert, älter oder abgelaufen ist, gilt die Adresse als nicht lesbar, was jeden Teil ausschaltet.

Um schrittweise auszurollen, gib jeder Gruppe von Computern ein Profil oder eine Datei, die ihre eigene Adresse nennt.

## Was Personen auf einem verwalteten Computer sehen {#what-people-see-on-a-managed-computer}

Einstellungen → **Allgemein** zeigt **Von deiner Organisation festgelegt**, nur auf einem Computer, den du verwaltest, mit einer Zeile für jeden Schlüssel, den du setzt, und dem Ort, von dem er kommt.
Dort lässt sich in der App nichts ändern.
Ein Ort, der nicht gelesen werden kann, und Schlüssel oder Werte, die diese Version nicht kennt, bekommen jeweils eine eigene Zeile.

<img class="picture-dark" src="/pictures/organization-policy-dark.webp" alt="Die Einstellungen auf „Allgemein“, mit „Von deiner Organisation festgelegt“ zwischen „Infinitary zurücksetzen“ und „Teilen“: „Aufgabenbrowser“ und „Verbindungen von anderen Geräten“ stehen beide auf „Aus“, aus dem Konfigurationsprofil." width="984" height="492" />
<img class="picture-light" src="/pictures/organization-policy-light.webp" alt="Die Einstellungen auf „Allgemein“, mit „Von deiner Organisation festgelegt“ zwischen „Infinitary zurücksetzen“ und „Teilen“: „Aufgabenbrowser“ und „Verbindungen von anderen Geräten“ stehen beide auf „Aus“, aus dem Konfigurationsprofil." width="984" height="492" />

- Ist der Browser der Crew aus, hat eine Aufgabe keinen Tab **Browser**, und ein Crewmitglied, das nach einem Browser fragt, erfährt, dass deine Organisation ihn ausgeschaltet hat.
  Website-Anmeldungen von früher bleiben in den Einstellungen aufgelistet, und **Entfernen** wird weiter angeboten.
- Ist der Fernzugriff aus, sagt Einstellungen → **Geräte**, dass deine Organisation ihn ausgeschaltet hat, und bietet keine Möglichkeit zum Koppeln.
  Gekoppelte Geräte bleiben aufgelistet und verbinden sich wieder, sobald die Richtlinie aufgehoben ist, ohne erneutes Koppeln.
  Das iPhone oder iPad der Person zeigt diesen Computer als außer Reichweite.
- Ist die Diagnose aus, zeigt ihre Zeile in Einstellungen → **Allgemein** statt des Schalters **Aus**, mit dem Ort, der es festlegt.
- Sind die Nutzungsberichte aus, zeigt ihre Zeile in Einstellungen → **Intelligenz** auf dieselbe Weise **Aus** und bietet für eine bereits gespeicherte Verbindung nur **Entfernen** an.

Siehe [Einstellungen](/de/settings/#general) für den Rest von Allgemein und [Was deinen Computer verlässt](/de/what-leaves-your-computer/) dafür, was jeder Teil sendet.

## Was die Schalter auslassen {#what-the-switches-leave-out}

- Die Shell eines Crewmitglieds kann weiterhin einen Befehl ausführen, der den Standardbrowser der Person öffnet, etwa `open` auf einem Mac oder `xdg-open` unter Linux.
- Claudes eigene Werkzeuge zum Abrufen und Durchsuchen des Webs und jeder Netzwerkbefehl, den die Shell eines Crewmitglieds ausführt, funktionieren weiter, wenn der Browser der Crew aus ist.
- Links und Anmeldungen, die die Person öffnet, öffnen sich weiter in ihrem Standardbrowser.
- Die App für iPhone und iPad liest keine eigene Richtlinie: Sie zeigt einen Computer, dessen Fernzugriff aus ist, als außer Reichweite, ohne die Richtlinie zu nennen.
- Ist der Fernzugriff aus, erreicht der Computer weiterhin die KI-Anbieter, die du nutzt, und die Hosts, auf denen Projekte liegen, und sucht weiterhin nach Updates.
