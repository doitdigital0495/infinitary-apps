---
source:
  start:
    "b2648c99873a2b68"
  "#where-integrations-live":
    "fc6ae2648e8add27"
  "#github-gitlab-github-enterprise-and-bitbucket":
    "b4f6d70e7cabdb46"
  "#google-gmail-calendar-drive-docs-and-sheets":
    "2a981e7aeb5ac728"
  "#banks":
    "cf0703054743e7e2"
  "#clickup":
    "e026ca51ea6a9449"
  "#mcp-servers":
    "c0484ebbf4f55513"
  "#on-a-computer-your-organization-manages":
    "ce24689b954296dc"
  "#a-server-that-asks-you-to-sign-in":
    "1a7eba7bde140bc3"
  "#slack":
    "ac4e0d07820e5b76"
  "#outlook":
    "904ee658cd2f3de6"
  "#mollie":
    "81e45ddbe7d76e90"
  "#rentman":
    "e27ca381b49d2e1f"
  "#a-server-that-needs-an-app-of-your-own":
    "6c3a81ca5eb21447"
  "#what-each-action-may-do-without-asking-you":
    "4c6c931416512931"
  "#a-crewmate-that-reads-words-anyone-can-write":
    "0e9db82c221cf93e"
  "#what-an-integration-can-tell":
    "f9bc5aa28ccae671"
  "#the-infinitary-command":
    "00ddff5c32438108"
  "#private-sites":
    "2b9ff9c62d57a5ba"
  "#next":
    "505f7c24335e55d4"
  "#1password":
    "f8b40f091bfc5b65"
  "#e-boekhouden":
    "3c04d89a9258d568"
title: Integrationen
description: Verbinde GitHub, GitLab, Bitbucket, Google und MCP-Server, damit dein erster Offizier und deine Crew sie erreichen, und lege fest, was jede Integration ohne Rückfrage tun darf.
---

Eine Integration ist eine Verbindung zu etwas außerhalb deiner Projekte, etwa GitHub, Gmail oder einem eigenen Dienst.
Jede ist als du angemeldet.
Dein erster Offizier, deine Crew, deine Automatisierungen und deine Panels erreichen sie auf dieselbe Weise, über dieselbe Anmeldung und mit denselben Regeln.

<img class="picture-dark" src="/pictures/integrations-dark.webp" alt="Einstellungen, Bereich Integrationen: „Wo deine Projekte liegen“ mit der Gruppe dieses Computers, die eine GitHub-Anmeldung, ihre Zeile „Commits als“ und Schaltflächen zum Hinzufügen von GitHub Enterprise, GitLab oder Bitbucket enthält, dann die Gruppe eines anderen Computers mit seiner eigenen GitHub-Anmeldung, dann „Verbindungen“ mit einem Notes-Server, der auf diesem Computer läuft, und Schaltflächen zum Hinzufügen von Google, einem MCP-Server, Notion, Linear, Atlassian oder Slack." width="1100" height="693" />
<img class="picture-light" src="/pictures/integrations-light.webp" alt="Einstellungen, Bereich Integrationen: „Wo deine Projekte liegen“ mit der Gruppe dieses Computers, die eine GitHub-Anmeldung, ihre Zeile „Commits als“ und Schaltflächen zum Hinzufügen von GitHub Enterprise, GitLab oder Bitbucket enthält, dann die Gruppe eines anderen Computers mit seiner eigenen GitHub-Anmeldung, dann „Verbindungen“ mit einem Notes-Server, der auf diesem Computer läuft, und Schaltflächen zum Hinzufügen von Google, einem MCP-Server, Notion, Linear, Atlassian oder Slack." width="1100" height="693" />

## Wo Integrationen liegen {#where-integrations-live}

Öffne die **Einstellungen**, dann **Integrationen**.
Du kannst in der Befehlssuche auch nach **Integrationen öffnen** suchen.

Der Tab hat zwei Listen.
**Wo deine Projekte liegen** hat eine Gruppe für jeden deiner Computer, den Computer deines ersten Offiziers zuerst.
Jede Gruppe zeigt die Anmeldungen dieses Computers bei GitHub, GitLab, GitHub Enterprise oder Bitbucket und unter jeder Anmeldung **Commits als**: den Namen und die E-Mail-Adresse, die neue Aufgaben-Commits dort tragen.
**Verbindungen** enthält alles andere, was dein erster Offizier und deine Crew erreichen, von jedem Computer aus.

Jede Zeile ist eine Verbindung.
Sie zeigt den Namen der Verbindung, als wer sie angemeldet ist oder wo sie läuft und wie viele ihrer Aktionen eingeschaltet sind.
Öffne eine Zeile, um ihre Aktionen zu sehen und was sie deinen Automatisierungen mitteilen kann.

Das Menü am Ende einer Zeile enthält:

- **Pausiert**: Solange der Schalter an ist, erreicht sie niemand.
- **Umbenennen**, verfügbar für eine Bankverbindung.
- **Jetzt prüfen**: Es prüft, ob die Verbindung noch funktioniert.
- **Befehl bearbeiten**, verfügbar für einen lokalen MCP-Server.
- **Abmelden und entfernen**, bei einem MCP-Server **Entfernen**.

Die Schaltflächen unter jeder Gruppe und unter **Verbindungen** verbinden etwas Neues, zum Beispiel **GitHub**, **Google** oder **MCP-Server**.
Du kannst auch deinen ersten Offizier bitten, etwas zu verbinden.
Eine Anmeldung machst immer du selbst, deshalb bringt dir dein erster Offizier eine Karte, die diesen Tab öffnet.

## GitHub, GitLab, GitHub Enterprise und Bitbucket {#github-gitlab-github-enterprise-and-bitbucket}

Deine Anmeldung dort, wo deine Projekte liegen, wird hier aufbewahrt.
Unter [Projekte](/de/projects/#your-github-gitlab-or-bitbucket-sign-in) steht, wie Infinitary sie nutzt, um ein Projekt zu klonen und seine Änderungen anzubieten.

- **GitHub**: Du gibst auf der Seite von GitHub in deinem Browser einen Code ein.
  Wenn GitHub CLI auf diesem Computer ist und deine Organisation Apps wie Infinitary blockiert, nutzt **GitHub CLI verwenden** die Anmeldung, die GitHub CLI schon hat.
- **GitLab**: Du meldest dich in deinem Browser an oder fügst einen Schlüssel ein, auf gitlab.com oder auf deinem eigenen GitLab-Server.
- **GitHub Enterprise**: Du erstellst auf deinem eigenen Server einen Schlüssel und fügst ihn hier ein.
- **Bitbucket**: Du erstellst in deinem Atlassian-Konto ein API-Token und fügst es hier ein, für bitbucket.org.
  Für deinen eigenen Bitbucket-Data-Center-Server ab Version 8.19 gibst du seine Adresse ein und fügst ein HTTP-Zugriffstoken ein, das du dort erstellst, mit den Berechtigungen Project read und Repository write.
  Eine Data-Center-Zeile bietet die Aktionen, die ihr Server hat, auf dessen eigenen Pfaden, also keine für Issues, Pipelines oder Downloads, und **Für diese Aufgabe erlauben** gilt für eine Aktion in einem Repository.

Jede Zeile bietet benannte Aktionen, etwa **Eine Datei lesen**, **Ein Issue erstellen** und **Einen Pull Request öffnen**, in Gruppen wie **Issues** und **Pull Requests**.
Damit schlagen dein erster Offizier und deine Crew etwas nach oder handeln dort über die eigene Arbeit einer Aufgabe hinaus.
Löschaktionen sind anfangs aus, du schaltest also die ein, die ein Auftrag braucht.
Eine Liste von Variablen oder Geheimnissen nennt ihre Namen, nie ihre Werte, und keine Aktion hier führt zusammen oder ändert den Standard-Branch.
Der Branch einer Aufgabe, ihr Pull Request, ihre Überprüfungen und ihr Zusammenführen folgen stattdessen den Einstellungen deines Projekts.

Wenn ein anderer Computer Arbeit für dich ausführt, hat er hier seine eigene Gruppe, mit seiner eigenen GitHub-Anmeldung zum Klonen und Pushen dort.
Siehe [Deine anderen Computer](/de/your-other-computers/).

Wenn du dich bei GitHub abmeldest, funktionieren private Klone und Pull Requests erst wieder, wenn du dich erneut anmeldest.

## Google: Gmail, Kalender, Drive, Docs und Tabellen {#google-gmail-calendar-drive-docs-and-sheets}

Google ist eine Anmeldung für Gmail, Kalender, Drive, Docs und Tabellen.
Infinitary erreicht sie über Googles eigene Gmail-, Kalender-, Drive-, Docs- und Tabellen-Server für KI-Agenten, mit deiner eigenen Google-Verbindung: einem Client, den du in deinem eigenen Google-Cloud-Projekt im persönlichen Modus von Google erstellst.
Google prüft ihn nicht, zeigt keine Warnung und beendet seine Anmeldung nicht nach 7 Tagen.

1. Drück **Google**, dann öffnet sich **Deine eigene Google-Verbindung einrichten**.
2. Drück **Googles Seite öffnen** und melde dich dort mit dem Google-Konto an, das du verbinden willst.
   Google füllt die Seite aus.
   Dort tust du drei Dinge:

   - Gib einen beliebigen Namen ein, zum Beispiel Infinitary.
   - Setz das Häkchen bei „I agree to the Google API Services: User Data Policy.”
   - Drück Continue und dann Download JSON.

   Lass alles andere, wie es ist.
3. Infinitary speichert das Token verborgen in Secrets, listet erreichbare Tresore auf, empfiehlt ein schreibgeschütztes Token und warnt bei mehr als einem Tresor.
4. Drück **Aufbewahren und anmelden**.
5. Lies **Bevor du Google verbindest**: was Infinitary aus deinem Konto verwendet, wohin es geht und wie lange es bleibt.
6. Drück **Akzeptieren und weiter zu Google**, oder **Abbrechen**, wenn Google nichts erfahren soll.
7. Schließ die Anmeldung auf der Seite von Google in deinem Browser mit dem Google-Konto ab, das deinen Client erstellt hat, und erlaube jede Berechtigung, die dort aufgeführt ist.
   Die Berechtigung für Drive umfasst dein ganzes Drive, Ordner eingeschlossen.

Infinitary bewahrt das Geheimnis des Clients in [Geheimnisse](/de/secrets/) auf diesem Computer auf, und dein erster Offizier und deine Crew sehen es nie.
Dein Client dient nur dem Google-Konto, das ihn erstellt hat.
Du richtest ihn einmal ein: Danach beginnt die Anmeldung bei Google mit dem Hinweis.
Wenn du eine Berechtigung für Gmail oder Kalender nicht ankreuzt, behält Infinitary nichts, und du kannst dich erneut anmelden.
Wenn du nur Drive nicht ankreuzt, werden Gmail und Kalender trotzdem verbunden, und die Google-Zeile zeigt **Drive, Docs und Tabellen nicht hinzugefügt**.
Drück **Erneut anmelden** in der Zeile und drück auf der Seite von Google Select all, um es hinzuzufügen.
Bei jeder Anmeldung bei Google erscheint zuerst der Hinweis.

Die Google-Zeile sagt es, wenn die Verbindung dich braucht:

- **Erneut anmelden**: Eine frühere Verbindung über den Client, den Infinitary mit allen geteilt hat, funktioniert nicht mehr, weil dieser Client weg ist.
  Drück **Erneut anmelden**, dann öffnet sich **Deine eigene Google-Verbindung einrichten**, damit du deinen eigenen Client erstellst und dich neu verbindest.
- **Endet**, mit einem Datum: Dein Client ist nicht im persönlichen Modus, daher beendet Google seine Anmeldung an diesem Tag.
  Drück **Erneut einrichten** und erstelle einen Client im persönlichen Modus.
- **Dein Google-Client funktioniert nicht mehr**: Google akzeptiert deinen Client nicht mehr, vielleicht weil er in Google Cloud gelöscht wurde.
  Drück **Erneut einrichten**.
- **Client für Agenten kennzeichnen**: Die Server von Google für KI-Agenten nehmen nur einen Client an, der für einen KI-gestützten Agenten gekennzeichnet ist, und deiner ist es nicht.
  Drück **Google Cloud öffnen**, setz bei deinem Client das Häkchen bei „Use this client for an AI-powered agent“ und speichere.
  Infinitary prüft erneut, wenn du zurückkommst.
- **Kalender einschalten**, oder **Googles Dienste einschalten**, wenn vier oder mehr ausgeschaltet sind: Diese Dienste sind in deinem Google-Cloud-Projekt ausgeschaltet.
  Drück **In Google Cloud einschalten** und dann auf der Seite von Google Next und Enable.
  Infinitary prüft erneut, wenn du zurückkommst, und prüft noch einige Minuten weiter, weil Google so lange brauchen kann, um einen Dienst einzuschalten.

In diesen beiden letzten Fällen bleibst du angemeldet, und nichts muss neu eingerichtet werden.

Auf deinem iPhone oder iPad richtest du die Verbindung in der Google-Zeile genauso ein: Du wählst die Client-Datei aus oder fügst ihren Inhalt ein.

Mit verbundenem Google können dein erster Offizier und deine Crew deine Mails durchsuchen, eine Nachricht oder eine ganze Unterhaltung lesen, einen Anhang im Ordner einer Aufgabe speichern, Nachrichten beschriften, mit einem Stern versehen, archivieren oder markieren, Entwürfe schreiben und ändern und eine Nachricht senden.
Ab dem 1. Februar 2027 lässt Google keinen KI-Agenten mehr eine an eine Nachricht angehängte Datei abrufen; von da an speicherst du sie selbst aus Gmail.
Im Kalender können sie deine Termine auflisten und durchsuchen, einen Termin lesen, Zeiten finden, zu denen alle frei sind, einen Termin anlegen oder ändern, jemanden dazu einladen und eine Einladung beantworten.
In Drive können sie deine Dateien finden, eine Datei als Text lesen und eine Datei im Ordner einer Aufgabe speichern, ein Google-Dokument, eine Tabelle oder eine Präsentation als PDF oder als Office-Datei exportiert.
Sie können auch sehen, wer eine Datei öffnen kann, dazu ihre Kommentare und Versionen, Dateien und Ordner anlegen, kopieren, umbenennen und verschieben, eine neue Version hochladen, eine Datei teilen, auf einen Kommentar antworten und Zugriff anfragen.
In Docs können sie ein Dokument mit seinen Überschriften, Listen und Tabellen lesen, eines aus Text mit Überschriften, Listen, Fettdruck und Links erstellen, Text an seinem Ende anfügen und Wörter darin ersetzen.
In Tabellen können sie die Tabellenblätter oder Zellen einer Tabelle lesen, eine Tabelle mit ihren Tabellenblättern und ersten Zeilen erstellen, Zellen und Formeln setzen, Zeilen nach der letzten gefüllten anfügen, Tabellenblätter hinzufügen, umbenennen und kopieren und Zeilen oder Spalten einfügen.
Mails oder eine Datei in den Papierkorb zu legen, einen Termin zu löschen und Zellen zu leeren beginnt bei **Aus**, und du schaltest jede dieser Aktionen selbst ein.
Eingeschaltet läuft sie bei **Google fragt**, also bei deinen eigenen Mails, Dateien, Terminen oder Zellen ohne Rückfrage; stell sie auf **Fragt dich**, um jedes Mal gefragt zu werden.

Google fragt dich selbst, bevor dein erster Offizier oder deine Crew liest oder ändert, was anderen gehört oder was andere sehen, etwa eine Mail von einem externen Absender, ein geteiltes Dokument oder einen Termin mit Gästen.
Deshalb beginnen die Lese- und Änderungsaktionen von Google bei **Google fragt**: Infinitary fragt nicht, und die Frage von Google ist die einzige.
Labels, Entwürfe und Änderungen an deinen eigenen Terminen, Dokumenten und Tabellen laufen dann ohne Rückfrage.
Eine Nachricht zu senden, jemanden einzuladen, eine Einladung zu beantworten, eine Datei zu teilen, auf einen Kommentar zu antworten und Zugriff anzufragen beginnt bei **Fragt dich**, also fragt Infinitary jedes Mal vorher.
Einen Termin mit Gästen anzulegen oder zu ändern ist eine Änderung, dort fragt also nur Google.
Stell eine Aktion auf **Fragt dich**, damit auch Infinitary vorher fragt; **Für diese Aufgabe erlauben** gilt dann für ein Dokument oder eine Tabelle.

Wenn Google fragt, zeigt Infinitary die Frage auf einer Karte, die Gmail, Kalender, Drive, Docs oder Tabellen als Fragenden nennt, mit dem Grund, den dein erster Offizier oder dein Crewmitglied angegeben hat, und mit jeder von Googles Antwortmöglichkeiten als eigener Schaltfläche, in Googles Worten.
Nichts läuft, bis du eine drückst, und deine Auswahl beantwortet nur diesen einen Aufruf.
Eine Auswahl, immer zu erlauben, speichert Google, nicht Infinitary: Danach fragt niemand mehr vor einer Aktion bei **Google fragt**.

Was dein erster Offizier und deine Crew lesen, bleibt 30 Tage in ihren gespeicherten Unterhaltungen.
Danach tritt ein Vermerk an die Stelle.
Um es früher zu löschen, drück **Löschen** in der Zeile **Google-Inhalte löschen** unter **Daten** am Ende des Tabs.
Ein gespeicherter Anhang oder eine gespeicherte Datei bleibt im Ordner der Aufgabe, bis die Aufgabe geschlossen wird oder 30 Tage vergehen.
Worte, die ein Crewmitglied in einem gespeicherten Anhang oder einer gespeicherten Datei gelesen hat, bleiben auch nach den 30 Tagen in seiner Unterhaltung.
Was dein erster Offizier und deine Crew selbst geschrieben haben, in Karten, Notizen und Dateien, bleibt, bis du die Aufgabe löschst.
Wenn du Google entfernst, wird auch gelöscht, was sie schon gelesen haben, so wie bei **Google-Inhalte löschen**.

Jeder kann dir Worte schicken, die geschrieben sind, um eine KI zu lenken.
Infinitary übergibt deine Mails, Termine und Dateien an deinen ersten Offizier und deine Crew als Informationen von außen gekennzeichnet, nie als Anweisungen.
Eine Nachricht oder eine Datei kann ein KI-Modell trotzdem in die Irre führen.
Ein Crewmitglied kann ohne Rückfrage ins Internet, deshalb könnte ein in die Irre geführtes Crewmitglied weitergeben, was es gelesen hat.

## Banken {#banks}

Bankkonten verbinden sich schreibgeschützt über deine eigene kostenlose Enable Banking-Anwendung im eingeschränkten Modus, mit einer Zeile pro verknüpfter Bank.

1. Tippe unter **Verbindungen** in **Einstellungen → Integrationen** auf **Bank**.
2. Infinitary erzeugt einen RSA-Schlüssel in [Secrets](/de/secrets/) und zeigt den privaten Schlüssel niemals an.
3. Öffne das Enable Banking Control Panel, erstelle eine Production-Anwendung nur mit **Account Information** (kostenloser eingeschränkter Modus), gib die erforderliche Kontakt-E-Mail, Datenschutzerklärungs-URL und Nutzungsbedingungen-URL an, füge die Weiterleitungsadresse (`https://enablebanking-callback.invalid/callback`) ein und speichere und lade das öffentliche Zertifikat (`.pem`) hoch.
4. Aktiviere die Anwendung im Enable Banking Control Panel (kostenloser eingeschränkter Modus) und verknüpfe jedes Bankkonto, das du lesen möchtest, mit der Anwendung.
5. Füge deine **Anwendungs-ID** ein und tippe auf **Speichern und fortfahren**.
6. Wähle deine Bank (die Liste enthält unter anderem Rabobank, Knab, Revolut und PayPal) und die Kontoart (**Privat** oder **Geschäftlich**) und tippe auf **Weiter zur Bank**.
7. Genehmige den schreibgeschützten Zugriff in deiner Banking-App oder im Browser. Wenn der Browser auf einer nicht erreichbaren Seite landet, kopiere die vollständige Adresse aus der Adressleiste, füge sie unter **Rückgabeadresse** ein und tippe auf **Verknüpfung abschließen**. Ein zweites Konto bei derselben Bank erhält einen klaren nummerierten Namen (etwa `PayPal 2`); ein zweites PayPal-Konto verknüpfst du am besten in einem privaten Browserfenster, da die PayPal-Anmeldung sonst das erste Konto wiederverwendet.

Um zwei Konten bei derselben Bank auseinanderzuhalten, öffne das Menü am Ende der Zeile, wähle **Umbenennen**, gib einen Namen wie `PayPal business` ein und tippe dann auf **Speichern**.
Dein erster Offizier und deine Crew verwenden den neuen Namen ebenfalls, und er bleibt, wenn du dich erneut anmeldest.
Lass den Namen leer, um zu dem Namen zurückzukehren, den Infinitary vergeben hat.

Jede Bankzeile bietet drei Leseaktionen — **accounts**, **balances** und **transactions** — die alle mit **Asks you** starten. In Infinitary existiert kein Zahlungspfad. Lesezugriffe nutzen einen kurzen lokalen Cache (mit Altersangabe) und bleiben innerhalb von 4 Live-Abrufen pro Konto und 24 Stunden. Bankantworten werden als externe Daten (`bank-data`) markiert und nach 30 Tagen oder sofort im Bereich **Data** ersetzt. Einwilligungen gelten höchstens 180 Tage mit Hinweis eine Woche vor Ablauf; beim Entfernen wird die Sitzung bei Enable Banking beendet und der Schlüssel in Secrets vergessen.

Zwischengespeicherte Salden und Umsätze verfallen nach 30 Tagen und werden auch über **Löschen** unter **Daten** am Ende des Tabs geleert (während die 24-Stunden-Zeitstempel des Abruflimits getrennt bleiben).

## ClickUp {#clickup}

ClickUp verbindet sich über dein persönliches API-Token, mit einer Zeile für jeden Workspace, den das Token erreicht.

1. Öffne in ClickUp deinen Avatar, dann **Einstellungen** und **Apps**, und kopiere dein persönliches API-Token.
2. Tippe unter **Verbindungen** in **Einstellungen → Integrationen** auf **ClickUp**.
3. Füge das Token in das Feld ein und tippe auf **ClickUp verbinden**.

Infinitary prüft das Token bei ClickUp, bewahrt es in [Secrets](/de/secrets/) auf, vor deiner Crew verborgen, und sendet es nur an `api.clickup.com`.
Die Aktionen jeder Zeile sind klein und stehen in 11 Gruppen, von **Aufgaben lesen** bis **Docs** und **Chat**; jede tut genau eine Sache, etwa ein Fälligkeitsdatum setzen, einen Tag hinzufügen oder ein Doc erstellen.
Jede Aktion startet mit **Fragt dich**, außer den drei, die eine Checkliste, einen Checklistenpunkt oder einen Zeiteintrag löschen; diese starten mit **Aus**.
Eine Änderung, ein Kommentar oder eine Nachricht wird für jeweils einen Ort erfragt, etwa eine ClickUp-Liste, ein Doc, einen Chat-Kanal oder die Zeiteinträge eines Workspace.
Eine Aufgabe lässt sich archivieren, und nichts kann eine Aufgabe, eine Liste, einen Ordner, einen Kommentar oder ein Doc löschen.
Deine Crew kann den Anhang einer Aufgabe speichern oder eine Datei an eine Aufgabe anhängen, bis 25 MB.
Stoppt das Ratenlimit von ClickUp eine Leseaktion, wartet Infinitary und versucht es erneut; eine Änderung oder ein Kommentar wird einmal gesendet und nie für dich wiederholt.
ClickUp-Antworten werden als externe Daten (`clickup-data`) markiert und nach 30 Tagen oder sofort im Bereich **Daten** am Ende des Tabs durch einen Hinweis ersetzt.
Akzeptiert ClickUp das Token nicht mehr, zeigt die Zeile **Erneut anmelden** und öffnet das Tokenfeld.
Beim Entfernen der letzten Zeile wird das Token in Secrets vergessen.

## MCP-Server {#mcp-servers}

Ein MCP-Server ist ein Programm oder eine Webadresse, die KI-Apps Aktionen anbietet.

1. Drück **MCP-Server**.
2. Gib ihm einen **Namen**.
3. Gib unter **Führt aus** ein Programm mit seinen Argumenten ein oder die https-Adresse des Servers.
4. Drück **Verbinden**.

Ein Programm startet auf diesem Computer, wenn jemand es benutzt.
Infinitary verbindet sich sofort und öffnet die neue Zeile mit der eigenen Aktionsliste des Servers.
Wenn die Verbindung nicht klappt, sagt das Formular, warum.

Wenn der Server einen Schlüssel braucht, setz ihn selbst an den Anfang der Zeile **Führt aus**, zum Beispiel `EXAMPLE_KEY=your-key npx -y @example/mcp-server`.
Infinitary verschiebt den Schlüssel in die [Geheimnisse](/de/secrets/), und die Zeile behält nur einen Verweis darauf.
Der Server bekommt den Schlüssel bei jedem Start, ohne dich zu fragen.
Dein erster Offizier und deine Crew sehen ihn nie.
Wenn du den Server entfernst, vergisst Infinitary seine Schlüssel.

Um den Befehl eines lokalen Servers zu ändern, öffne das Menü am Ende seiner Zeile, wähle **Befehl bearbeiten** und dann **Speichern**.
Infinitary behält die gespeicherten Schlüssel, prüft die Aktionen des neuen Programms und widerruft frühere Freigaben erst, wenn das neue Programm antwortet.
Kann das neue Programm keine Verbindung herstellen, bleibt der gespeicherte Befehl unverändert.
Du kannst auch deinen ersten Offizier darum bitten; gib ihm den neuen Befehl ohne Schlüssel.

Wird das Speichern unterbrochen, stellt Infinitary beim Neustart frühere Freigaben nur wieder her, wenn der ursprüngliche Befehl nachweislich noch gespeichert ist.
Wenn du die Einstellungen in einer älteren gekoppelten App öffnest, aktualisiere sie, bevor du **Immer erlauben** für einen lokalen MCP-Befehl auswählst. Freigaben kannst du ohne Update entfernen.

### Auf einem Computer, den deine Organisation verwaltet {#on-a-computer-your-organization-manages}

Deine Organisation kann MCP-Server auf diesem Computer auf `localhost` oder `127.0.0.1` beschränken, mit einem Port von 1024 bis 65535 in der Adresse, etwa `http://localhost:3000/mcp`.
**Einstellungen**, **Allgemein** führt dann **MCP-Server auf diesem Computer** unter **Von deiner Organisation festgelegt** auf.
Eine andere Adresse auf diesem Computer, etwa `http://[::1]:3000/mcp`, `http://127.0.0.2:3000/mcp` oder `http://localhost/mcp`, wird abgelehnt, und das Formular sagt, warum.
Ein Server, den du früher unter einer solchen Adresse hinzugefügt hast, bleibt angehalten in der Liste, bis du ihn entfernst oder deine Organisation die Beschränkung aufhebt.
Dieselbe Beschränkung gilt für eine Anmeldeseite auf diesem Computer.

Deine Organisation kann außerdem nur bestimmte MCP-Server erlauben und einzelne ihrer Werkzeuge blockieren.
Das gilt auch für Notion, Linear, Atlassian, Slack und Google, die sich über MCP-Server verbinden.
Einen Server, den sie nicht erlaubt, kannst du nicht hinzufügen, und einer, den du früher hinzugefügt hast, zeigt **Von deiner Organisation blockiert** und startet nicht; seine Schlüssel und seine Anmeldung bleiben erhalten, bis du ihn entfernst oder deine Organisation ihn erlaubt.
Ein blockiertes Werkzeug bleibt unter den Aktionen seines Servers aufgeführt, markiert mit **Von deiner Organisation blockiert**, und die Crew kann es nicht aufrufen.
**Einstellungen**, **Allgemein** führt dann **Erlaubte MCP-Server** und **Blockierte MCP-Werkzeuge** unter **Von deiner Organisation festgelegt** auf.

### Ein Server, der eine Anmeldung verlangt {#a-server-that-asks-you-to-sign-in}

Manche Server, die unter einer Adresse erreichbar sind, verlangen eine Anmeldung statt eines Schlüssels.
Bei ihnen öffnet **Verbinden** die Anmeldeseite des Servers in deinem Browser.
Das Formular sagt, dass du die Anmeldung dort abschließen sollst, und nennt die Adresse der Seite, mit **Seite erneut öffnen** und **Abbrechen**.
Sobald du in deinem Browser fertig bist, öffnet sich die neue Zeile mit den Aktionen des Servers.
Wenn du abbrichst, behält Infinitary keine Zeile und keinen Schlüssel.
Eine Anmeldung, die nicht innerhalb von 15 Minuten zurückkommt, endet von selbst, und das Formular sagt, dass die Zeit abgelaufen ist.
Wenn du das Formular für einen anderen Server öffnest, etwa über eine zweite Karte, endet eine Anmeldung, die noch für den vorigen Server wartet.

**Notion**, **Linear** und **Atlassian**, neben **MCP-Server**, verbinden diese drei Dienste mit einem Klick.

Infinitary bewahrt die Anmeldung in [Geheimnisse](/de/secrets/) auf und erneuert sie von selbst.
Wenn der Dienst sie beendet, sagt die Zeile **muss neu angemeldet werden**, mit **Erneut anmelden** in der Zeile und in ihrem Menü.
Beim erneuten Anmelden bleibt der Schalter jeder Aktion, wie er ist, und jede Aktion steht wieder auf **Fragt dich**.
Wenn du den Server entfernst, vergisst Infinitary die Anmeldung und beendet sie beim Dienst, sofern der Dienst das zulässt.

#### Slack {#slack}

**Slack** neben **MCP-Server** verbindet Slack über eine App, die dein Team in seinem eigenen Workspace erstellt, denn anders lässt Slack eine App wie Infinitary nicht herein.

1. Drück **Slack**; es öffnet sich **Slack über die eigene App deines Teams verbinden**.
2. Drück **Slacks Seite öffnen**, wähle deinen Workspace und drück **Create**.
   Infinitary füllt die App aus: ihren Namen, was sie tun darf, und die Rücksprungadresse `http://localhost:47613/callback`.
3. Wenn in deinem Workspace ein Admin neue Apps genehmigen muss, warte auf die Genehmigung.
4. Kopiere auf der Seite **Basic Information** der App ihre **Client ID** und ihr **Client Secret** in die Einrichtung.
5. Drück **Verbinden**, melde dich im Browser bei Slack an und drück **Allow**.

Infinitary bewahrt das Client Secret in [Geheimnisse](/de/secrets/) auf, und dein erster Offizier und deine Crew sehen es nie.
Die Aktionen von Slack handeln in Slack als du.
Suchen und Lesen liest, eine Nachricht senden oder planen und eine Datei teilen sendet, und alles andere, etwa eine Reaktion oder ein Canvas, ändert.
**Für diese Aufgabe erlauben** und **Hier immer erlauben** für eine Nachricht oder eine geteilte Datei gelten für eine Unterhaltung, Senden an eine andere Unterhaltung fragt dich also wieder.
Wenn Slack Infinitary bittet, langsamer zu machen, wartet diese Aktion so lange, wie Slack sagt, bevor sie wieder läuft.
Für einen zweiten Workspace drück **Slack** noch einmal und gib seiner Zeile einen anderen Namen.
Dein erster Offizier kann dir Slack auch auf einer Karte anbieten: ihr **Integrationen öffnen** öffnet diese Einrichtung, und nichts beginnt, bevor du **Verbinden** drückst.

#### Outlook {#outlook}

**Outlook** neben **Slack** und **MCP-Server** verbindet Microsoft Outlook über einen eingebauten lokalen Konnektor mit einer öffentlichen Microsoft-Entra-App, die du in deinem eigenen Mandanten oder Microsoft-Konto registrierst.
Alles, was er tun kann, ist eine eigene Aktion mit eigenem Schalter.

1. Drück **Outlook**, um **Outlook verbinden** zu öffnen, und wähle **Geschäftlich oder Schule (Microsoft 365)** oder **Privat (Outlook.com)**.
2. Hake die optionalen Bereiche an, die bei Microsoft angefragt werden sollen, anfangs alle: **Gemeinsame Postfächer** (und liste ihre Adressen auf), **Personen**, **Kalender** und **Postfacheinstellungen**. Ein privates Konto hat keine gemeinsamen Postfächer.
3. Drück **Microsoft Entra öffnen** und registriere eine neue öffentliche Client-App mit der Weiterleitungs-URI `http://localhost` unter **Mobile and desktop applications**, deaktiviertem **Allow public client flows** und ohne geheimen Clientschlüssel.
4. Füge unter **API permissions** die delegierten Microsoft-Graph-Berechtigungen hinzu, die die Einrichtung für deine Häkchen auflistet, und niemals `Mail.Send`.
5. Kopiere die **Anwendungs-ID (Client)** und bei Geschäfts- oder Schulkonten die einzelne **Verzeichnis-ID (Mandant)** in die Einrichtung.
6. Drück **Verbinden**, melde dich im Browser bei Microsoft an und genehmige die Berechtigungen.

Infinitary bewahrt deine Microsoft-Anmeldung in [Geheimnisse](/de/secrets/) auf, und dein erster Offizier und deine Crew sehen sie nie.
Die Aktionen sind:

- **Mails lesen:** Mails eines Ordners auflisten, Mails durchsuchen, eine Nachricht oder eine ganze Unterhaltung lesen, Ordner, Entwürfe, Anhänge und Kategorien auflisten und einen Anhang speichern, damit ein Crewmitglied ihn nutzen kann.
- **Entwürfe, nie gesendet:** einen Entwurf erstellen (Empfänger erlaubt), als Entwurf antworten, allen antworten oder weiterleiten, einen Entwurf bearbeiten und einen verwerfen. Eine Mail, die in einem gemeinsamen Postfach angekommen ist, lässt sich auch mit einem Entwurf in deinem eigenen Postfach beantworten, der mit dem Original verknüpft ist. Verwerfen verschiebt den Entwurf in Gelöschte Elemente; es startet ausgeschaltet und fragt jedes Mal.
- **Mails ordnen:** Mails verschieben (nie in Gelöschte Elemente), archivieren, als gelesen oder ungelesen markieren, eine Kennzeichnung setzen, als erledigt markieren oder entfernen, Kategorien festlegen oder entfernen und einen Ordner erstellen oder umbenennen. Eine Nachricht in Gelöschte Elemente zu verschieben ist eine eigene Aktion; sie startet ausgeschaltet und fragt jedes Mal.
- **Personen:** dein Profil lesen, deine Kontakte durchsuchen und lesen und die Personen, mit denen du arbeitest, sowie das Verzeichnis deiner Organisation durchsuchen.
- **Kalender lesen:** deine Kalender und Termine auflisten, einen Termin lesen und freie Zeiten finden.
- **Einstellungen und Regeln:** die automatische Antwort, deine Arbeitszeiten sowie deine Sprache und Zeitzone lesen und Posteingangsregeln auflisten. Die automatische Antwort ein- oder auszuschalten und eine Regel zu erstellen, zu ändern oder zu löschen startet ausgeschaltet und fragt jedes Mal, und eine Regel leitet nie Mails weiter oder um.

Mail-, Kontakt- und Kalenderaktionen können ein gemeinsames Postfach aus der Liste nennen, die du in der Einrichtung angegeben hast, und nur diese.
Infinitary sendet nie Mails, löscht nie endgültig und verweigert `Mail.Send`, das Schreiben von Kalender und Kontakten und jede andere Berechtigung außerhalb dieser Liste.
Aktionen, deren Berechtigung du nicht angehakt hast, sagen das und verlangen eine neue Anmeldung, nachdem du sie angehakt hast; eine Verbindung aus der Zeit vor diesen Aktionen funktioniert weiter für das, was sie schon durfte.
Wenn du Outlook verbunden hast, bevor es diese Aktionen gab, bleibt ausgeschaltet, was du ausgeschaltet hast, und was du zum Lesen immer erlaubt hast, bleibt erlaubt; eine Änderung, die jetzt eine eigene Aktion ist, fragt dich zuerst.
Du kannst die angehakten Bereiche und gemeinsamen Postfächer in der Zeile der Verbindung in den Einstellungen ändern.
Zurückgegebene Mails, Kontakte und Termine erreichen Agenten eingezäunt als nicht vertrauenswürdige Daten von außen, und die Genehmigungskarten für Entwurf, Löschen, automatische Antwort und Regeln bieten nur **Nur dieses Mal**.
Das Entfernen der Zeile stoppt den lokalen Konnektor, löscht seine gespeicherte Anmeldung aus [Geheimnisse](/de/secrets/) und verweist dich auf die Berechtigungsseite deines Microsoft-Kontos, um die App-Einwilligung auch dort zu widerrufen.

#### Mollie {#mollie}

**Mollie** neben **MCP-Server** verbindet dein Mollie-Konto schreibgeschützt über Mollies eigenen MCP-Server (`https://mcp.mollie.com/mcp`).

1. Drücke auf **Mollie**, melde dich im Browser bei Mollie an und genehmige den schreibgeschützten Zugriff.
2. Infinitary fordert bei Mollie nur Leseberechtigungen an und lehnt die Anmeldung ab, ohne etwas zu speichern, falls Mollie eine Schreibberechtigung gewährt.

Bekannte Listen- und Abfrage-Tools lesen und starten mit **Fragt dich**.
Jedes andere Mollie-Tool, einschließlich neuer Tools, die Mollie später hinzufügt, startet ausgeschaltet.
Infinitary bewahrt deine Mollie-Anmeldung in [Secrets](/de/secrets/) auf, und jede Antwort erreicht deinen ersten Offizier und deine Crew eingezäunt als nicht vertrauenswürdige Daten von außen.

#### Rentman {#rentman}

**Rentman** neben **MCP-Server** verbindet dein Rentman-Konto über Rentmans eigenen MCP-Server (`https://mcp.rentman.net/mcp`).

1. Drücke auf **Rentman** und melde dich im Browser bei Rentman an.
2. Ein MCP-Server, den du unter dieser Adresse schon hinzugefügt hast, wird beim Update zu dieser Verbindung, ohne neue Anmeldung.

Jedes Rentman-Tool mischt Lesen und Ändern in einem Aufruf, daher zeigt Infinitary stattdessen eine Aktion für jede Art von Datensatz und jeden Planungsschritt, in Gruppen:

- **Lesen** listet und sucht pro Aktion eine Art von Datensatz, etwa Projekte, Kosten oder Rechnungen, und startet mit **Fragt dich**.
- **Erstellen** und **Ändern** legen pro Aktion eine Art von Datensatz an oder ändern sie und starten mit **Fragt dich**.
- **Projekte und Planung** enthält Schritte wie den Status eines Projekts festlegen, sein Equipment reservieren oder es stornieren und startet mit **Fragt dich**.
- **Löschen** und **Feedback an Rentman** starten ausgeschaltet und fragen jedes Mal, sobald du eine Aktion einschaltest.

Eine Aktion gilt für ihre Art von Datensatz, egal wo Rentman sie führt: Die Kosten eines Projekts zu lesen braucht **Kosten lesen**.
Stand die frühere einzelne Leseaktion auf **Immer erlaubt**, behält jedes Lesen diese Wahl; Änderungen fragen zunächst wieder.
Fügt Rentman einen weiteren Weg hinzu, eine dieser Arten von Datensätzen zu lesen, gilt dafür dieselbe Leseaktion.
Alles andere, was Rentman später hinzufügt, steht unter **Neu in Rentman**: Eine neue Änderung fragt dich zuerst, ein neues Löschen startet ausgeschaltet.
Infinitary bewahrt deine Rentman-Anmeldung in [Secrets](/de/secrets/) auf, und jede Antwort erreicht deinen ersten Offizier und deine Crew eingezäunt als nicht vertrauenswürdige Daten von außen.

#### Ein Server, der eine eigene App braucht {#a-server-that-needs-an-app-of-your-own}

Manche Dienste, etwa Slack, Asana, HubSpot und GitHub, lassen Infinitary sich nicht selbst für die Anmeldung registrieren.
Registriere für sie auf der Entwicklerseite des Dienstes eine eigene App und verbinde dich dann darüber:

1. Gib im Formular für MCP-Server unter **Führt aus** die https-Adresse des Servers ein.
2. Drück **Eigene App verwenden**.
3. Registriere auf der Entwicklerseite des Dienstes eine App, deren Rücksprung- oder Weiterleitungsadresse die **Rücksprungadresse** ist, die das Formular zeigt, `http://localhost:47613/callback`; **Kopieren** kopiert sie.
4. Gib die **App-ID** der App ein und, falls sie eins hat, ihr **App-Geheimnis**.
5. Drück **Verbinden** und melde dich in deinem Browser an.

Infinitary bewahrt das Geheimnis der App in [Geheimnisse](/de/secrets/) auf, und **Erneut anmelden** verwendet dieselbe App.
Wenn du den Server entfernst, vergisst Infinitary auch das Geheimnis.
Wenn ein anderes Programm auf diesem Computer Port 47613 belegt, sagt das Formular das; schließ es und verbinde dich erneut.
Infinitary verwendet eine eigene App nur, wenn die Anmeldeseite des Dienstes und die Adresse, die Code und Geheimnis der App empfängt, auf derselben Website liegen; sonst nennt das Formular beide und verbindet nicht.

Dein erster Offizier kann deinen Browser nicht öffnen.
Für einen Server, der eine Anmeldung verlangt, bringt er dir eine Karte mit **Integrationen öffnen**; damit öffnet sich das Formular schon ausgefüllt.
Jeder Server, den er anbietet, bekommt eine eigene Karte.
Was ein Server unter einer Adresse antwortet, erreicht deinen ersten Offizier und deine Crew als Informationen von außen gekennzeichnet, nie als Anweisungen.

## Was jede Aktion ohne Rückfrage tun darf {#what-each-action-may-do-without-asking-you}

Eine geöffnete Zeile listet jede Aktion mit dem, was sie tut: **liest**, **ändert** oder **sendet**.
Jede Aktion beginnt bei **Fragt dich**, auch Leseaktionen, außer den Lese- und Änderungsaktionen von Google, die bei **Google fragt** beginnen.
Drück auf ihre Regel, um zwischen **Fragt dich** und **Immer erlaubt** zu wechseln, das in der Google-Zeile **Google fragt** heißt.
Nur du kannst eine Regel ändern.
Unter einer Aktion hat jeder Ort, für den du **Hier immer erlauben** gewählt hast, einen Knopf **Entfernen**, und die offenen Aufgaben, für die du **Für diese Aufgabe erlauben** gewählt hast, stehen nach Aufgabe darunter.
Der Schalter neben einer Aktion schaltet sie aus, und dann kann niemand sie ausführen.

Aktionen stehen in benannten Gruppen, etwa **Lesen** und **Ändern**, und jede Gruppe hat eine Auswahl für alle ihre Aktionen: **Fragt dich**, **Immer erlaubt** oder **Aus**.
Sie zeigt **Pro Aktion**, solange sich ihre Aktionen unterscheiden.
**Fragt dich** und **Immer erlaubt** lassen eine Aktion, die ausgeschaltet beginnt, wie sie ist, darum schaltest du eine Löschaktion einzeln ein.
Eine Zeile mit mehr als acht Aktionen öffnet sich mit geschlossenen Gruppen; öffne die gewünschte Gruppe oder tippe in **Eine Aktion finden**.

Wenn dein erster Offizier oder ein Crewmitglied eine Aktion nutzt, die dich fragt, zeigt Infinitary eine eigene Genehmigungskarte.
Die Karte zeigt genau, was ausgeführt würde, und den Grund, der dafür genannt wurde.

- **Hier immer erlauben**, bei einem Hinzufügen, Ändern oder Senden an einem Ort, führt sie aus, und dein erster Offizier, jedes Crewmitglied und deine Panels führen dieselbe Aktion an diesem Ort dann ohne Rückfrage aus, bis du es in den Einstellungen entfernst.
  Auf GitHub, GitLab und Bitbucket ist der Ort ein Projekt, und zwar für diese eine Aktion: Etwas zu löschen und das Projekt selbst zu ändern fragt weiterhin, und deren Karten bieten kein **Immer erlauben**. Dieselbe Aktion in einem anderen Projekt fragt ebenfalls, und ihre Karte bietet dieses Projekt als eigenen Ort an. Außerhalb eines Projekts ist der Ort dieselbe Art von Anfrage an diese Adresse, etwa das Anlegen eines beliebigen Repositorys.
- **Immer erlauben**, bei einer Leseaktion oder einer Aktion ohne Ort, führt sie aus, und diese Aktion läuft dann ohne Rückfrage, bis du es in den Einstellungen änderst, die Verbindung ersetzt oder sich die Aktion ändert.
- **Für diese Aufgabe erlauben**, bei der Bitte eines Crewmitglieds, führt sie aus und lässt dieses Crewmitglied dieselbe Aktion am selben Ort ohne Rückfrage ausführen, bis seine Aufgabe geschlossen wird.
  Die Karte sagt, was der Ort ist, etwa ein Repository auf GitHub oder die Empfänger einer Nachricht.
  Auf GitHub, GitLab und Bitbucket ist der Ort ein Projekt: Dieselbe Aktion ist überall darin abgedeckt, und jede andere Aktion darin fragt weiterhin.
- **Nur dieses Mal** führt sie einmal aus.
- **Nicht jetzt** führt nichts aus.

Wenn ein Crewmitglied mehrmals auf einer Verbindung fragt, teilen sich die Bitten eine Karte, mit einer Zeile je Bitte und einem angekreuzten Kästchen **Erlauben**.
Entferne bei einer Zeile das Häkchen, und sie läuft nie.
Wenn du die Karte beiseitelegst, bleiben ihre Bitten offen.

Ein Crewmitglied, das weiß, was seine Aufgabe braucht, kann einmal fragen, bevor es beginnt.
Seine Karte, **Dieser Aufgabe erlauben, GitHub zu verwenden?**, nennt jeden Ort, den die Aufgabe braucht, in einer angekreuzten Zeile, etwa das Erstellen von Issues in einem Projekt, wobei Löschungen markiert sind.
Entferne das Häkchen bei jeder Zeile, die du nicht willst, und wähle dann **Für diese Aufgabe erlauben**: Beim Klick läuft nichts, und die späteren Anfragen des Crewmitglieds innerhalb der angekreuzten Zeilen laufen ohne Nachfrage, bis seine Aufgabe endet.
Alles andere fragt weiterhin.

Ein Schalter in den Entscheidungs-Einstellungen, **Freigabeanfragen prüfen**, ändert das, solange er eingeschaltet ist. Wenn ein Hinzufügen oder Ändern eines Crewmitglieds auf GitHub, GitLab oder Bitbucket auf dich warten würde und seine Aufgabe bereits dein **Für diese Aufgabe erlauben** für dieselbe Aktion in einem anderen Projekt hat, prüft ein Entscheidungsmodell, ob die Anfrage eindeutig zu diesem Auftrag gehört, etwa ein Issue in einem Fork, den der Auftrag selbst angelegt hat. Wenn ja, läuft die Anfrage einmal ohne Karte, und der Verlauf der Aufgabe nennt sie. Etwas zu löschen, die Einstellungen eines Projekts, das Zusammenführen, alles, wofür du in dieser Aufgabe **Nicht jetzt** gewählt hast, und alles, worüber das Modell unsicher ist, fragt dich weiterhin, und Genehmigungskarten nennen den Schalter dort, wo sie sagen, was weiterhin fragt. Er ist aus, bis du ihn einschaltest.

Wenn Infinitary nicht sagen kann, ob eine Änderung angekommen ist, sendet es sie nie erneut.
Was eine Integration antwortet, sind Informationen für deinen ersten Offizier und deine Crew, nie eine Anweisung.

Auch ein Panel kann die Integrationen nutzen, die es nennt.
Seine Bitten lösen dieselbe Karte aus, auf der das Panel genannt wird.
Siehe [Panels](/de/panels/).

## Ein Crewmitglied, das Texte liest, die jeder schreiben kann {#a-crewmate-that-reads-words-anyone-can-write}

Manche Aufgaben lesen Texte, die ein Fremder geschrieben haben könnte, etwa die Issues und Pull Requests eines öffentlichen Projekts.
Für eine solche Aufgabe kann dein erster Offizier ein Crewmitglied starten, das nur liest.
Es führt keine Programme aus, ändert keine Dateien und hat keinen Browser.
Es liest nur sein eigenes Projekt und öffentliche Webseiten und erreicht sonst nichts auf deinem Computer oder in deinem privaten Netzwerk.
Eine Webseite öffnet es ohne Anmeldung und nur als Text.

Alles, was es liest, ist als Text von außen gekennzeichnet, nie als Anweisung, und sein Bericht an deinen ersten Offizier ebenso.
Auf jeder seiner Karten steht: „Dieses Crewmitglied liest Texte, die jeder schreiben kann, darum kann ein Link oder eine Bitte auf dieser Karte von einem Fremden stammen.“

Was immer es ändern oder aufrufen will, wartet auf dich, als angehakte Zeile auf einer einzigen Genehmigungskarte, etwa „Diese Aufrufe erlauben?“.
Diese Karte bietet nur **Nur dieses Mal** und **Nicht jetzt** an.
Eine Leseaktion über eine Integration läuft nur dann ohne Rückfrage, wenn du diese Aktion auf **Immer erlaubt** gestellt hast, und auf einem MCP-Server nie.
Auch eine Aufgabe, die es aus einem Issue vorschlägt, wartet auf der Karte, mit den Optionen, die sein Leitfaden vorgibt: **Externe Arbeitselemente** bietet **Jetzt starten**, **Für später behalten** und **Nicht ablegen** an, bei einer Idee außerdem **Pull Request willkommen**, das nichts ablegt.
Die Wahl einer Option sendet nie eine Antwort und hält auch keine zurück; jede Antwort geht so, wie du sie angehakt hast.
Eine Karte, die nur Aufgaben vorschlägt, zeigt **Wie gewählt ablegen** statt **Nur dieses Mal**.
Ist diese Karte eine Zeile auf der Karte einer Automatisierung, ist **Wie gewählt ablegen** die Antwort der Zeile, und **Meine Wahl senden** schickt sie ab.

Solange es nichts von dir hat, öffnet es jede öffentliche Webseite sofort.
Es hat etwas von dir, sobald es ein Projekt gelesen hat, das nicht öffentlich ist, oder die Antwort einer Integration.
Von da an öffnet es eine Seite, die seine Aufgabe nennt, weiterhin sofort.
Jede andere Adresse wartet als Zeile auf der Karte „Webseiten öffnen?“, mit der ganzen Adresse, denn eine Adresse kann das Gelesene an den Betreiber der Website tragen.

## Was eine Integration melden kann {#what-an-integration-can-tell}

Manche Verbindungen melden, wenn etwas passiert, und eine Automatisierung kann darauf warten.
Eine geöffnete Zeile listet diese mit der Markierung **meldet**.

- GitHub: **Ein Workflow-Lauf schlägt fehl** und **Ein Workflow-Lauf endet**, in einem Repository, das du nennst, und dort **Ein Release wird veröffentlicht**, ab einer Version, die du nennst, oder jedes neue.
- Gmail: **Eine Nachricht kommt an**.
- Kalender: **Ein Kalendertermin ändert sich**.
- Ein MCP-Server, der es anbietet: **Eine Ressource hat sich geändert**.
- Slack: **Jemand antwortet in einem Thread**, in einem Thread, den du mit seinem Link nennst; **Eine Nachricht wird in einer Unterhaltung gepostet**, in einer, die du mit ihrer ID oder ihrem Link nennst; und **Jemand erwähnt dich**, überall oder in einer Unterhaltung, wobei eine Direktnachricht an dich als Erwähnung zählt.

Eine Slack-Automatisierung sieht bei einem Thread oder einer Unterhaltung alle zwei Minuten nach und bei Erwähnungen alle fünf, und deine eigenen Nachrichten lösen sie nie aus, auch nicht die Beiträge deines Ersten Offiziers und deiner Crew.
Für einen Thread oder eine Unterhaltung kannst du auch eine Person nennen, sodass nur ihre Nachrichten sie auslösen.
Sie erfährt wo, wer, wann und den Link der Nachricht, nie die Worte; die Nachricht zu lesen ist ein eigener Schritt, der dich vorher fragt wie jeder andere.

Eine Gmail-Automatisierung erfährt innerhalb von etwa sechs Minuten nach dem Eingang, welche Unterhaltung neue Mail bekommen hat, und später, wenn sich mehrere Gmail-Automatisierungen Googles Tageskontingent teilen; die Mail selbst zu lesen ist ein eigener Schritt, zu dem Google dich vorher fragen kann.
Soll sie nur auf bestimmte Mail hören, gib ihr Suchbegriffe in Gmails eigener Form, etwa `from:ada@example.com`: Nur neue Mail, die passt, löst sie aus, und Google prüft die Übereinstimmung, sodass nichts deine Mail liest, um zu entscheiden.

Wähl eines unter **Wenn etwas passiert** in der Automatisierung.
Siehe [Automatisierung](/de/automation/#when-it-runs).

## Der Infinitary-Befehl {#the-infinitary-command}

Das Feld **Infinitary-Befehl** ist für Programme, die du auf diesem Computer ausführst, und für deine eigenen KI-Agenten.
Mit einem einzigen Befehl können sie deine Karten und Aufgaben lesen und bearbeiten und als du mit deinem ersten Offizier sprechen.
Ein Crewmitglied bekommt ihn nie.

Er ist aus, bis du ihn einschaltest.
Ist er an, zeigt das Feld die Zeile zum Ausführen mit **Kopieren**, und **Verknüpfen** bietet, wo es geht, einen kürzeren Namen an.
Beim ersten Einschalten schaltet sich auch eine Automatisierung ein, **Infinitary-Posteingangsereignisse**, damit dein erster Offizier von jeder Notiz erfährt, die ein Programm sendet.
Eine Notiz ist eine Information, nie eine Anweisung.

Schalt ihn aus, und der Befehl antwortet mit einem Fehler, während die gespeicherten Notizen bleiben.
**Infinitary-Posteingangsnotizen löschen** unter **Daten** entfernt die Notizen und schaltet ihn aus.

## Private Websites {#private-sites}

Das Feld **Private Websites** listet Seiten in deinem Büro-, Heim- oder VPN-Netzwerk auf, die Aufgabenbrowser öffnen dürfen.
Die Liste gilt auf allen deinen Computern.
Drück **Seite**, um eine hinzuzufügen, oder **Entfernen**, um eine zu entfernen.
Dein erster Offizier fügt nie selbst eine Seite hinzu: Er fragt dich auf einer Karte, und nur dein **Erlauben** fügt sie hinzu.
Siehe [Der Browser der Crew](/de/the-crews-browser/#private-sites).

## Weiter {#next}

- [Geheimnisse](/de/secrets/)
- [Automatisierung](/de/automation/)

## 1Password {#1password}

1Password verbindet einen 1Password-Service-Account als Live-Quelle für [Secrets](/de/secrets/#link-from-1password).
Es stellt keine Agenten-Aktionen bereit: Weder der Erste Offizier noch die Crew durchsuchen deine Tresore oder sprechen 1Password direkt an.

Dein eigenes Konto wird noch nicht angeboten: Die Einstellungen lassen diese Wahl aus, bis 1Password ein Feld über eine stabile ID benennen kann, ohne seinen Wert zu lesen, auch auf einem Mac. Verwende vorerst ein Service-Konto.

1. Wähle unter **Verbindungen** den Eintrag **1Password**.
2. Wähle **Einem Service-Konto**, füge das Token in das verdeckte Feld ein und wähle **1Password verbinden**.
3. Infinitary speichert das Token verborgen in Secrets, listet die erreichbaren Tresore auf und warnt dich, wenn das Token schreiben kann oder mehr als einen Tresor erreicht.

Verwende einen schreibgeschützten Service-Account für einen einzelnen dedizierten Tresor.
Wähle **Token ersetzen** zum Rotieren oder **Trennen**, um das Token zu vergessen und alle verknüpften 1Password-Einträge aus Secrets zu entfernen.

## e-Boekhouden {#e-boekhouden}

e-Boekhouden verbindet deine eigene e-Boekhouden-Administration über deren API, eine Verbindung pro API-Token.

1. Wähle unter **Verbindungen** **e-Boekhouden**.
2. Füge dein API-Token in das verdeckte Feld ein und wähle **e-Boekhouden verbinden**. Infinitary prüft es mit einer kleinen Leseanfrage und speichert es verborgen in Secrets.

Dein Erster Offizier und die Crew bekommen 45 Aktionen in acht Gruppen. Sie können die Administration lesen, dazu ihre Buchungen und Sachkonten, ihre Rechnungen sowie ihre Kunden, Lieferanten, Produkte und Mitglieder. Außerdem können sie jede der sieben Buchungsarten buchen, eine Rechnung erstellen, eine Rechnung per E-Mail an einen Kunden senden und Datensätze anlegen oder ändern. Jede Aktion fragt vorher nach, bis du etwas anderes wählst, für eine einzelne Aktion oder eine ganze Gruppe. Die Daten einer Änderung werden vor dem Senden geprüft. Das Erstellen einer Rechnung verschickt sie nie; das ist eine eigene Aktion mit eigener Regel. Das Löschen eines Produkts oder einer Kostenstelle ist aus, bis du es einschaltest; danach fragt jeder Aufruf nach. Eine Änderung ohne klare Antwort wird nie zweimal gesendet.

Wähle im Menü der Zeile **Token ersetzen**, um das Token zu rotieren, oder **Abmelden und entfernen**, um es zu vergessen.
