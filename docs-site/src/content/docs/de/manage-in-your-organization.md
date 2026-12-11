---
source:
  start:
    "47b177deaedd7a2b"
  "#what-you-can-turn-off":
    "76b616b8e61f2914"
  "#allow-only-some-kinds-of-remote-connection":
    "7fd06f337df30086"
  "#ask-the-person-before-another-device-drives-a-computer":
    "afd182ab4ca0e4e3"
  "#download-the-samples":
    "de3629dc4331670d"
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
    "ee0604c45b0b09a0"
  "#what-the-address-answers":
    "e357a208edc3d7fc"
  "#how-each-computer-reads-it":
    "191d5d4a4676b70b"
  "#what-people-see-on-a-managed-computer":
    "85fb0dd13bc3fe8f"
  "#what-the-switches-leave-out":
    "526cad75fc76f61d"
  "#send-usage-errors-and-an-audit-log-to-your-collector":
    "f8a79c67f5187092"
  "#the-managed-settings-file":
    "79c91f2078ffd095"
  "#keep-the-collectors-token-out-of-the-file":
    "3e2e6bce455f7caa"
  "#what-arrives":
    "89c997088b75a360"
  "#the-audit-events":
    "4fdab5b94a3bacad"
  "#forward-audit-events-to-your-siem":
    "abc321695ed3b305"
  "#notice-a-computer-that-stops-reporting":
    "bab1f76afa9a90de"
  "#what-the-audit-log-leaves-out":
    "b8c39dcd133b423f"
title: Infinitary in deiner Organisation verwalten
description: Für Administratoren. Schalte den Browser der Crew, den Fernzugriff, die Diagnose und die eigenen Nutzungsberichte einer Person aus, oder verlange eine Zustimmung, bevor ein anderes Gerät einen Computer steuert, auf den Computern, die du verwaltest, mit einem Mac-Profil, einer Windows-Gruppenrichtlinie oder einer Richtliniendatei, und sende Nutzung, Fehler und ein Audit-Protokoll an deinen eigenen Collector.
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

## Nur einige Arten von Fernverbindungen erlauben {#allow-only-some-kinds-of-remote-connection}

Statt jede Fernverbindung auszuschalten, listet `allowRemoteAccess` die Arten auf, die erlaubt bleiben, und jede Art, die es auslässt, ist in beide Richtungen geschlossen.

| Art | Was sie erlaubt |
| --- | --- |
| `phones` | Telefone und Tablets: ihr Koppeln, ihre Verbindung, das eingebaute Tailscale für ein Telefon, das nicht beim Computer ist, und Benachrichtigungen aufs Telefon. |
| `computer-windows` | Das Fenster eines anderen Computers, das diesen ersten Offizier steuert, und das Fenster dieses Computers, das den ersten Offizier eines anderen steuert. |
| `work-computers` | Andere Computer, auf denen Arbeit läuft: ihr Koppeln über einen Link, einen Befehl oder ihre Adresse, das Finden von Computern in der Nähe, das eingebaute Tailscale, Kopien des ersten Offiziers, die dort liegen, sowie das Übernehmen und Umziehen des ersten Offiziers. |
| `this-computer-users` | Ein anderes Konto auf diesem Computer, in dem Arbeit läuft. Es verbindet sich über das eigene Loopback des Computers, daher öffnet diese Art allein nichts zum Netzwerk hin. |

```json
{ "allowRemoteAccess": ["phones", "work-computers"] }
```

Eine leere Liste erlaubt keine Art, genau wie `disableRemoteAccess`.
Setzen mehrere Orte die Liste, bleiben nur die Arten erlaubt, die jeder von ihnen aufführt, und `disableRemoteAccess` hat Vorrang vor jeder Liste.
Ein Ort, der nicht gelesen werden kann, erlaubt keine Art.
Eine Verbindung einer Art, die aus der Liste fällt, schließt sich sofort.

Jedes Beispiel enthält die Liste: Lösche im Mac-Profil `disableRemoteAccess` und die beiden Zeilen des Kommentars um die Liste herum; aktiviere unter Windows **Allow only some kinds of remote access** und schreib eine Art in jede Zeile; lösche bei Dateien `disableRemoteAccess` aus `managed-policy.json` und füge `remote-access.json` zu `managed-policy.d` hinzu.
Unter Windows schränkt **Deaktiviert** für diese Richtlinie nichts ein, ebenso wenig wie **Aktiviert** ohne eine Zeile, genau wie **Nicht konfiguriert**; um dort keine Art zu erlauben, aktiviere **Turn off remote access** (`disableRemoteAccess`).

## Die Person fragen, bevor ein anderes Gerät einen Computer steuert {#ask-the-person-before-another-device-drives-a-computer}

Ein weiterer Schalter, `requireLocalApproval`, lässt den Fernzugriff an, fragt aber vorher.
Auf einem Computer, dessen eigene Richtlinie ihn auf `true` setzt, steuert kein anderes Gerät Infinitary dort, bis die Person an diesem Computer zustimmt:

- der erste Offizier auf einem anderen Computer, der dort eine Unterhaltung der Crew öffnet, ihr Nachrichten schickt, eine Datei von dort kopiert oder Infinitary dort aktualisiert;
- ein Fenster auf einem anderen Computer oder ein Telefon oder Tablet, das den ersten Offizier steuert, der dort lebt.

Die Person antwortet im Fenster von Infinitary auf diesem Computer, in einer Mitteilung des Systems mit **Erlauben** und **Nicht jetzt** oder, auf einem Computer ohne Bildschirm, mit `work allow` und `work end` in einem Terminal.
Ein Programm, das die Crew gestartet hat, kann nicht antworten.
Eine Zustimmung nennt das Gerät, das gefragt hat, und gilt 8 Stunden, außer die Person beendet sie früher in den Einstellungen oder mit `work end`.
Ein Update fragt jedes Mal und nennt die Version dort und die Version, die daraus würde.
Im Terminal lässt `work allow --update` genau dieses eine Update zu.
Während ein Computer wartet, zeigt die Aufgabe des anderen Geräts **Wartet auf Zustimmung an** diesem Computer.
Nach **Nicht jetzt** geht eine Aufgabe, die Infinitary selbst platziert hat, an einen anderen Computer, und eine Aufgabe, die du auf diesen Computer gelegt hast, wartet in deinem Backlog, bis du sie startest.

## Die Beispiele herunterladen {#download-the-samples}

Jedes Beispiel setzt alle fünf Schalter auf `true`.
Lösche einen Schlüssel oder setze ihn auf `false`, um diesen Teil eingeschaltet zu lassen.

- [Mac-Konfigurationsprofil](/policy/infinitary.mobileconfig) (`infinitary.mobileconfig`)
- [Administrative Vorlage für Windows](/policy/Infinitary.admx) (`Infinitary.admx`) und [ihre englische Sprachdatei](/policy/en-US/Infinitary.adml) (`en-US/Infinitary.adml`)
- [Richtliniendatei](/policy/managed-policy.json) (`managed-policy.json`) und für ihren Ordner `managed-policy.d` eine [Datei für die Richtlinienadresse](/policy/managed-policy.d/policy-address.json) und eine [Datei mit der Fernzugriffsliste](/policy/managed-policy.d/remote-access.json), die Telefone und Arbeit auf anderen Computern erlaubt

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
Unter Windows liest **Deaktiviert** oder **Nicht konfiguriert** keine Adresse, und jede andere Richtlinie, die du setzt, gilt weiter.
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
- Sind nur einige Arten von Fernverbindungen erlaubt, nennt Einstellungen → **Geräte** die Arten, die deine Organisation erlaubt, und bietet nur an, diese hinzuzufügen.
  Der Schalter **Kann deinen ersten Offizier steuern** oder **Kann Arbeit übernehmen** eines gekoppelten Computers steht auf aus, wenn seine Art ausgelassen ist, mit deiner Organisation als Grund.
- Ist die Diagnose aus, zeigt ihre Zeile in Einstellungen → **Allgemein** statt des Schalters **Aus**, mit dem Ort, der es festlegt.
- Sind die Nutzungsberichte aus, zeigt ihre Zeile in Einstellungen → **Intelligenz** auf dieselbe Weise **Aus** und bietet für eine bereits gespeicherte Verbindung nur **Entfernen** an.
- Ist eine Zustimmung erforderlich, nennt ihre Zeile die Regel, und jede geltende Zustimmung steht in der Liste, mit **Jede Zustimmung beenden** daneben.

Siehe [Einstellungen](/de/settings/#general) für den Rest von Allgemein und [Was deinen Computer verlässt](/de/what-leaves-your-computer/) dafür, was jeder Teil sendet.

## Was die Schalter auslassen {#what-the-switches-leave-out}

- Die Shell eines Crewmitglieds kann weiterhin einen Befehl ausführen, der den Standardbrowser der Person öffnet, etwa `open` auf einem Mac oder `xdg-open` unter Linux.
- Claudes eigene Werkzeuge zum Abrufen und Durchsuchen des Webs und jeder Netzwerkbefehl, den die Shell eines Crewmitglieds ausführt, funktionieren weiter, wenn der Browser der Crew aus ist.
- Links und Anmeldungen, die die Person öffnet, öffnen sich weiter in ihrem Standardbrowser.
- Die App für iPhone und iPad liest keine eigene Richtlinie: Sie zeigt einen Computer, dessen Fernzugriff aus ist, als außer Reichweite, ohne die Richtlinie zu nennen.
- Ist der Fernzugriff aus, erreicht der Computer weiterhin die KI-Anbieter, die du nutzt, und die Hosts, auf denen Projekte liegen, und sucht weiterhin nach Updates.

## Nutzung, Fehler und ein Audit-Protokoll an deinen Collector senden {#send-usage-errors-and-an-audit-log-to-your-collector}

Infinitary sendet dem OpenTelemetry-Collector deiner Organisation, was du brauchst, um es auf vielen Computern zu betreiben: die Nutzung jedes KI-Anbieters, Fehler, einen Heartbeat und ein Audit-Protokoll dessen, was die Crew außerhalb der Projekte der Person getan hat.
Es hat dafür keine eigene Einstellung: Es liest die Berichtseinrichtung in den verwalteten Einstellungen von Claude Code, der Datei, mit der ein Administrator bereits die eigenen Berichte von Claude Code sammelt.
Es liest diese Datei selbst, sodass auch ein Computer berichtet, auf dem niemand Claude Code nutzt oder sich dort anmeldet.
Nichts in den eigenen Einstellungen der Person setzt sie außer Kraft, und die Person kann sie in der App nicht entfernen.

Jeder Computer liest seine eigenen verwalteten Einstellungen und sendet seine eigenen Fehler, seinen Heartbeat und seine Audit-Ereignisse.
Der Computer, auf dem der erste Offizier lebt, sendet die Nutzung jeder Aufgabe, auch der Aufgaben, die er auf den anderen Computern der Person ausführt.
Einstellungen → **Allgemein** nennt den Host deines Collectors unter **Von deiner Organisation festgelegt**.

### Die Datei mit den verwalteten Einstellungen {#the-managed-settings-file}

Lege die Datei auf jedem System dort ab, wo Claude Code seine verwalteten Einstellungen liest:

| Computer | Ort |
| --- | --- |
| Mac | `/Library/Application Support/ClaudeCode/managed-settings.json` |
| Windows | `C:\Program Files\ClaudeCode\managed-settings.json` |
| Linux | `/etc/claude-code/managed-settings.json` |

Infinitary liest dieselben Einstellungen, wenn dein Geräteverwaltungsdienst sie auf einem anderen Weg liefert, den Claude Code liest, etwa als Mac-Profil für `com.anthropic.claudecode` oder über die Windows-Registry.
Lade ein Beispiel herunter, um damit anzufangen:

- [Verwaltete Einstellungen für einen Mac oder Linux](/policy/claude-code/managed-settings.json) (`claude-code/managed-settings.json`)
- [Verwaltete Einstellungen für Windows](/policy/claude-code/windows/managed-settings.json) (`claude-code/windows/managed-settings.json`)

```json
{
  "env": {
    "CLAUDE_CODE_ENABLE_TELEMETRY": "1",
    "OTEL_METRICS_EXPORTER": "otlp",
    "OTEL_LOGS_EXPORTER": "otlp",
    "OTEL_EXPORTER_OTLP_PROTOCOL": "http/protobuf",
    "OTEL_EXPORTER_OTLP_ENDPOINT": "https://otel.example.com:4318",
    "OTEL_LOG_TOOL_DETAILS": "1",
    "OTEL_RESOURCE_ATTRIBUTES": "department=engineering"
  },
  "otelHeadersHelper": "/usr/local/bin/otel-headers"
}
```

| Schlüssel | Was er tut |
| --- | --- |
| `CLAUDE_CODE_ENABLE_TELEMETRY` | `1` schaltet die Berichte ein. |
| `OTEL_METRICS_EXPORTER` | `otlp` sendet Nutzungszahlen und den Heartbeat. |
| `OTEL_LOGS_EXPORTER` | `otlp` sendet den Eintrag jedes KI-Aufrufs, Fehler und das Audit-Protokoll. Ohne ihn werden keine Fehler und keine Audit-Ereignisse gesendet. |
| `OTEL_EXPORTER_OTLP_PROTOCOL` | `http/protobuf`, `http/json` oder `grpc`. |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | Die Adresse deines Collectors. Der eigene Schlüssel jedes Signals, etwa `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT`, funktioniert auch. |
| `OTEL_LOG_TOOL_DETAILS` | `1` fügt dem Audit-Protokoll ganze Adressen, Befehle und Eingaben an Integrationen hinzu und den Fehlern ihre Fehlermeldungen. Lass ihn weg, um nur Websites und Namen zu senden. |
| `OTEL_RESOURCE_ATTRIBUTES` | Eigene Bezeichnungen, etwa ein Team, auf jedem Eintrag. |
| `otelHeadersHelper` | Ein Befehl, der die Header ausgibt, die dein Collector verlangt, etwa ein Token. |

Der eigene Client von Claude Code liest dieselbe Datei und sendet seine eigenen Berichte, sodass die Arbeit jedes Anbieters unter denselben Namen ankommt.
Eine Datei mit verwalteten Einstellungen, die `policyHelper` nutzt, sendet nichts von Infinitary, da Infinitary nie erfährt, was dieser Helfer entscheidet.

### Das Token des Collectors aus der Datei heraushalten {#keep-the-collectors-token-out-of-the-file}

Die Datei mit den verwalteten Einstellungen muss für jedes Konto lesbar sein, das den Computer nutzt, deshalb kann ein Token, das darin steht, etwa in `OTEL_EXPORTER_OTLP_HEADERS`, von jedem lokalen Konto gelesen werden.
Nutze stattdessen `otelHeadersHelper`: einen Befehl, der ein JSON-Objekt mit Headern ausgibt, etwa `{"Authorization": "Bearer …"}`.
Infinitary führt ihn so aus wie Claude Code, beim ersten Senden und danach alle 29 Minuten erneut, sodass er ein kurzlebiges Token ausgeben kann.
Lass den Befehl sein Token von einem Ort holen, den nur die richtigen Konten lesen können, etwa von deinem Geräteverwaltungsdienst oder dem eigenen Zertifikat des Computers, statt aus einer Datei, die jedes Konto lesen kann.
Claude Code nutzt die Header des Befehls nur über `http/protobuf` und `http/json`, behalte also das Protokoll der Beispiele bei, wenn du einen solchen Befehl nutzt.

### Was ankommt {#what-arrives}

Jeder Eintrag trägt `infinitary.computer` (`home` für den Computer, auf dem der erste Offizier lebt, `work` für einen, der seine Aufgaben ausführt), den Namen des Computers als `host.name`, das Konto, unter dem Infinitary läuft, als `user.name` und, wo es eine gibt, die E-Mail-Adresse, mit der die Person bei Claude Code angemeldet ist, als `user.email`.

- **Nutzung**: die Metriken `claude_code.cost.usage` und `claude_code.token.usage` und ein Protokolleintrag `claude_code.api_request` für jeden KI-Aufruf, jeweils mit seinem `provider`, so wie Claude Code seine eigenen benennt.
- **Fehler**: ein Protokolleintrag `infinitary.error` für jeden gescheiterten Schritt des ersten Offiziers oder eines Crewmitglieds, jede Aufgabe, die gescheitert endet, und jeden Absturz der eigenen Prozesse von Infinitary, mit `error.source`, `error.kind`, der Rolle, dem Anbieter und dem Modell.
  Ist `OTEL_LOG_TOOL_DETAILS` an, kommt die `message` des Fehlers hinzu, mit verborgenen Schlüsseln und nach 1.000 Zeichen abgeschnitten.
- **Heartbeat**: die Metrik `infinitary.heartbeat` alle 5 Minuten und `infinitary.report.waiting` („Einen Computer bemerken, der nicht mehr berichtet“ unten).
- **Audit-Ereignisse**: die unten genannten Protokolleinträge.

### Die Audit-Ereignisse {#the-audit-events}

Jedes Audit-Ereignis ist ein Protokolleintrag, dessen Inhalt sein Name ist, wie bei den eigenen Ereignissen von Claude Code, mit `event.name` und `event.timestamp`.
Jedes trägt außerdem:

| Feld | Enthält |
| --- | --- |
| `infinitary.audit.id` | Eine ID pro Ereignis, dieselbe auf jedem Collector, den es erreicht, sodass eine Wiederholung verworfen werden kann. |
| `infinitary.task.id`, `infinitary.task.key` | Die Aufgabe, zu der es gehört. |
| `infinitary.role` | `firstmate` oder `crewmate`. |
| `infinitary.harness` | `pi`, `claude` oder `antigravity`. |

Die Ereignisse, ihre eigenen Felder und was `OTEL_LOG_TOOL_DETAILS` jedem hinzufügt:

- `infinitary.browser.page`: jede Seite, die der Browser der Crew geöffnet oder abgelehnt hat.
  Es trägt die Website als `url.domain`, `browser.outcome` (`opened` oder `refused`) und bei einer Ablehnung den Grund als `browser.refusal`.
  Der Schalter fügt die ganze Adresse als `url.full` hinzu.
- `infinitary.browser.download`: jeder Download, einmal an seinem Anfang und einmal an seinem Ende (`download.phase`).
  Es trägt `url.domain`, `file.size`, `download.outcome` (`completed`, `cancelled`, `interrupted` oder `not-saved`) und am Ende eines abgeschlossenen den SHA-256 der Datei als `file.hash.sha256`.
  Der Schalter fügt `url.full` und den Namen der Datei als `file.name` hinzu.
- `infinitary.integration.call`: jeder Aufruf einer Integration.
  Es trägt `integration.kind`, `integration.connection`, `integration.action`, `integration.effect` (`reads`, `changes` oder `sends`), `integration.caller`, das Ja, das ihn erlaubt hat, als `integration.approval` und `integration.outcome` (`ran`, `refused`, `unknown` oder `asked`).
  Der Schalter fügt die Eingabe des Aufrufs als `integration.input` hinzu, nach 2.000 Zeichen abgeschnitten.
- `claude_code.tool_result` mit `tool_name` `Bash`: jeder Shell-Befehl, den der erste Offizier oder ein Crewmitglied angefordert hat, so wie Claude Code seine eigenen sendet.
  Es trägt `tool_use_id`, `success`, `duration_ms`, `tool_parameters` mit dem Namen des Programms als `bash_command` und, wo er bekannt ist, den Exit-Code als `infinitary.shell.exit_code`.
  Der Schalter fügt `tool_parameters` den ganzen Befehl und seine Beschreibung als `full_command` und `description` hinzu, dasselbe als `tool_input`, und den Ordner relativ zum Projekt als `infinitary.shell.folder`; der Befehl wird nach 2.000 Zeichen abgeschnitten.
- `infinitary.shell.job_end`: ein Befehl, der im Hintergrund weiterlief, wenn er endet.
  Es trägt `tool_use_id`, `infinitary.shell.job_id`, `infinitary.shell.exit_code`, `success` und `duration_ms`.

Schlüssel, Tokens und Passwörter, die Infinitary erkennt, werden verborgen, bevor etwas abgeschnitten wird, und Benutzername und Passwort einer Adresse werden entfernt.
Eine Sitzung mit Claude sendet kein `claude_code.tool_result` von Infinitary: Der eigene Client von Claude Code sendet eins für jeden seiner Befehle, nach demselben `OTEL_LOG_TOOL_DETAILS`.

### Audit-Ereignisse an dein SIEM weiterleiten {#forward-audit-events-to-your-siem}

Dein Collector kann die Audit-Ereignisse anhand ihrer Namen an dein SIEM senden und alles andere an dein Observability-Backend.
Dieses [Beispiel für den OpenTelemetry Collector](/policy/otel-collector.yaml) (`otel-collector.yaml`), für die Contrib-Distribution des Collectors, tut das:

```yaml
processors:
  filter/audit-events:
    error_mode: ignore
    logs:
      log_record:
        - >-
          not (body == "infinitary.browser.page"
          or body == "infinitary.browser.download"
          or body == "infinitary.integration.call"
          or body == "claude_code.tool_result"
          or body == "infinitary.shell.job_end")

service:
  pipelines:
    logs/siem:
      receivers: [otlp]
      processors: [filter/audit-events, batch]
      exporters: [otlphttp/siem]
```

Der Filter lässt in der Pipeline des SIEM nur die Audit-Ereignisse durch, während die anderen Pipelines weiterhin jeden Eintrag bekommen.
`claude_code.tool_result` trägt auch die anderen Werkzeuge, die der eigene Client von Claude Code meldet; um nur Shell-Befehle zu behalten, schreib diese Zeile als `or (body == "claude_code.tool_result" and attributes["tool_name"] == "Bash")`.
Ersetze die Adressen des Beispiels durch deine eigenen und setze `SIEM_TOKEN` dort, wo der Collector läuft.

### Einen Computer bemerken, der nicht mehr berichtet {#notice-a-computer-that-stops-reporting}

Jeder Computer sendet `infinitary.heartbeat`, wenn Infinitary startet, und danach alle 5 Minuten, mit `host.name`, `user.name`, der Version als `infinitary.version`, einem Digest der Richtlinie, die er liest, als `infinitary.policy.digest` und den Teilen, die die Richtlinie ausschaltet, als `infinitary.policy.on`.
Lass dich bei einem Computer alarmieren, dessen Heartbeat länger ausbleibt, als ein Computer deiner Erwartung nach schläft oder aus ist, und bei einem Digest, der sich vom Rest seiner Gruppe unterscheidet, denn das zeigt eine Richtlinie, die jemand geändert oder entfernt hat.

Ist dein Collector nicht erreichbar, behält Infinitary, was es senden würde, bis zu 7 Tage oder 100 MB auf dem Computer, sendet es, sobald der Collector antwortet, und sendet danach ein `infinitary.error` mit `error.kind` `report_dropped`, das alles zählt, was es verwerfen musste.
`infinitary.report.waiting` zählt die wartenden Stapel, sodass eine Lücke mit anschließendem Schwall einen Ausfall bedeutet und keinen Computer, der verstummt ist.
Nach einer Minute gescheiterter Sendungen sagt Einstellungen → **Nutzung** der Person, dass Berichte deinen Collector nicht erreichen.

### Was das Audit-Protokoll auslässt {#what-the-audit-log-leaves-out}

- Die eigenen Kindprozesse eines Befehls, etwa was ein Skript startet: Das Protokoll verzeichnet jeden Befehl, den der erste Offizier oder ein Crewmitglied angefordert hat.
- Alles, was die Person tut, während sie den Browser der Crew übernommen hat, etwa sich bei einer Website anmelden.
- Nachrichten, Antworten und Titel von Aufgaben. Der eigene Client von Claude Code folgt wie gewohnt `OTEL_LOG_USER_PROMPTS`.
- Ein Computer, dessen verwaltete Einstellungen `policyHelper` nutzen, und einer, dessen verwaltete Einstellungen keine Protokolle senden.
- Ein Frame innerhalb einer Seite und ein Wechsel zu `about:blank`.
- Ein Integrationsaufruf, der abgelehnt wurde, bevor er geprüft wurde, etwa einer für eine Verbindung, die es nicht gibt.
- Das Ende eines Hintergrundbefehls, der gestoppt wurde, als seine Aufgabe endete.
- Nutzungen von Geheimnissen und Zusammenführungen: Geheimnisse führt einen eigenen Verlauf der Nutzungen.
