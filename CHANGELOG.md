# Changelog

Alle veröffentlichten Änderungen am ioBroker-Adapter **EMS-Light** (`iobroker.ems`).

Format basiert auf [Keep a Changelog](https://keepachangelog.com/). Versionierung folgt [SemVer](https://semver.org/).

---

## [Unreleased]

- Korrektur zu 0.4.180: Der PV-Klartext hat einen Fehler im Lernlauf ausgelöst. Bitte 0.4.181 installieren.

- Preisgrafik: Die gestrichelte Prognoselinie ist jetzt die Mischung, mit der die Planung rechnet (Legende mit Anteilen). Energyforecast und Akkudoktor sind dünn zum Vergleich eingezeichnet.
- Preisgrafik: Unter der Grafik steht der Status der Preisprognose (Aufschlag, Fehler, Mischung).
- PV-Prognose: Unter der Grafik steht ein kurzer Klartext, zum Beispiel „heute 8,0 kWh, morgen 5,7 kWh — Solcast 50 % und Bright Sky 50 % gemischt, nach ihrem Fehler der letzten 20 Tage“ (neuer Datenpunkt learning.pv_bias.status_de).
- Statistik: Der laufende Tag zeigt den E-Auto-Betrag jetzt sofort. Bisher wurde die Bewertung der Ladung jede Minute wieder verworfen, deshalb stand „—“ da.

- Statistik: neue Karte „Gesamtersparnis“ für jeden Zeitraum (Tag, Monat, Jahr …). Sie zeigt, was Strom (ganzer Hausverbrauch zum Festtarif) und Sprit (Verbrenner für dieselben km) ohne PV, Speicher und E-Auto gekostet hätten, und was tatsächlich bezahlt wurde (Tibber − Einspeisung − Grid Rewards + Schnelllader). Die Differenz ist die Ersparnis.
- Statistik: ab 28 Tagen zusätzlich eine grobe Hochrechnung aufs Jahr.
- Statistik: Fehlen Verbrauchsmessungen im Zeitraum, zeigt die Karte keine Summe, weil sie sonst zu niedrig wäre. Sie nennt die gemessenen Tage.

- PV-Vorhersage: Der gelernte Fehler nimmt jetzt bis zu 90 Tage, ältere Tage zählen weniger (Halbwertszeit 30 Tage). Er folgt so der Jahreszeit, aber nicht einzelnen Tagen. Ein Ausreißertag verschiebt kaum etwas.
- PV-Vorhersage: Solcast und Bright Sky werden ab 7 verglichenen Tagen gemischt, gewichtet nach ihrem Fehler. Das ersetzt das harte Absenken auf die niedrigere Quelle (Fall 1.1.: 6,2 kWh vorhergesagt, 13 kWh gekommen).
- PV-Vorhersage: Liegt die Messung am Tag klar und dauerhaft über der Vorhersage, darf die Nachkorrektur bis Faktor 2 gehen (bisher 1,25).
- Preisprognose: Energyforecast und Akkudoktor werden gemischt statt umgeschaltet, gewichtet nach ihrem Fehler über mehrere Wochen (jede Quelle mindestens 20 %). Die Anzeige zeigt die Anteile.
- Preisprognose: Bundesweite Feiertage zählen für die gelernte Korrektur wie Sonntag.
- Netzladen: Kein eigener Mini-Ladeblock mehr unter 0,5 kWh, außer zum Volladen über 95 % (Fall 1.1.: zweiter Block 40 → 43 %).
- Log: Gleiche Warnungen der Lernläufe erscheinen nur noch einmal am Tag. Die Klima-Diagnosezeile steht nur noch im Debug-Log.

- Batterie: Netzladung wurde komplett verworfen, wenn die Rechnung vor dem eigentlichen Ladeblock eine winzige Viertelstunde mit ein paar Wattstunden einplante („Netzladung zu klein für eine Ladesequenz“ → nur Halten). Jetzt zählt der erste ausreichend große Ladeblock (Fall 1.1.2027: mittags 15 ct, abends 30 ct, trotzdem kein Netzladen geplant).

- VIS-Preisgrafik: zeigt jetzt auch die Batterie — Ladestand gemessen (durchgezogen) und geplant (gestrichelt) auf eigener Achse rechts, dazu ein Band für Netzladen (blau) und Halten (grau); im Hinweis beim Antippen/Darüberfahren stehen Ladestand und Modus.
- VIS-Preisgrafik: „Groß anzeigen“ öffnet sie als großes Fenster, passend für PC, Tablet und Handy (am Handy Vollbild, quer am besten). Am PC öffnet auch ein Klick auf die Grafik. Schließen mit ×, Klick daneben, Esc oder Zurück.

- Batterie: Tageswechsel um Mitternacht — der Plan von gestern gilt weiter bis zur ersten Neuplanung; vorher fiel die Steuerung um 00:00 eine Viertelstunde auf Eigenverbrauch zurück und die Batterie entlud.
- Batterie: Halten → Eigenverbrauch höchstens an der Viertelstundengrenze (kein Hin- und Herschalten des Backup-Puffers innerhalb einer Viertelstunde).
- Klartext (VIS): zeigt die Ersparnis des Plans gegenüber normalem Eigenverbrauch.
- Statistik: „Eingestellter Festtarif“ heißt jetzt „Festtarif (Verivox, automatisch, Stand …)“.
- Tagessimulation: neue Prüfungen für Mitternacht und Hin- und Herschalten.

- Batterie: Keine Aussetzer mehr beim Netzladen. Gestoppt wird erst am Ziel des ganzen Ladeblocks (mit 2 % Spielraum), nicht mehr an jedem Viertelstunden-Zwischenziel — die Sonnen bleibt den ganzen Block im Lademodus, ohne Hin- und Herschalten. Die Menge je Viertelstunde steuert weiter die Ladeleistung.
- Tagessimulation: prüft jetzt auch Batterien, die besser (0,97) oder schlechter (0,88) laden als gerechnet, und meldet jede Unterbrechung im Ladeblock als Fehler.

- Batterie: Sicherheitsabstand für Netzladen korrigiert — der Verschleiß wurde doppelt gezählt (2,9 ct statt 2 ct je kWh bei 15 ct Nachtpreis). Vorhergesagte Preise zählen 1,5 ct weniger als echte Tibber-Preise.

- Neu: Tagessimulation „Plan gegen Ausführung“ als Test — Planung und Steuerung laufen mit dem echten Code Viertelstunde für Viertelstunde über ganze Tage (Nachladung, Nachtladung, Halten, Pflege-Volladung mit hängendem BMS) und jede Abweichung ist ein Fehler.
- Batterie: Gefundene Abweichungen behoben: Laufende Viertelstunde wurde als volle Viertelstunde eingerechnet (Ziel-Ladestände bis 10 % zu hoch); nach Erreichen des Ladeziels kurz Eigenverbrauch statt Halten; Zwischen-Replan ohne Preisrechnung hob „Halten“ mitten in der Viertelstunde auf; eingefrorene Viertelstunde übernahm das Ziel des neuen Plans.

- Batterie: Geplantes Netzladen hört auf, sobald der Ladestand erreicht ist, den der Plan für die Viertelstunde vorsieht; danach wird gehalten statt weitergeladen. Neuer Datenpunkt „Netzladen dieser Viertelstunde bis“. Pflege-Volladung und manuelles Laden sind ausgenommen.

- Batterie: Geplantes Netzladen lädt nur noch so viel, wie der Plan für die Viertelstunde vorsieht (vorher immer volle Leistung, dadurch über das Ziel hinaus). Pflege-Volladung und manuelles Laden bleiben bei voller Leistung.

- Netzladung wird wirklich ausgeführt: Neu geplant wird bis zu 90 s vor Viertelbeginn; „jetzt laden“ landete in der gerade endenden Viertelstunde und wurde nie ausgeführt (Fall 27.12.: alle 15 Minuten „Netzladen 07:00–07:15“ geplant, ohne zu laden). Jetzt zählt in diesem Fall die nächste Viertelstunde als „jetzt“.
- Bei fast gleichen Preisen (Zehntel-Cent) wandert die geplante Nachladung nicht mehr von Neuplanung zu Neuplanung (06:00 → 04:15 → 03:00 → 06:00 …): Ist die nächste Viertelstunde höchstens 0,3 ct teurer als die gewählte (bis 6 h voraus), wird gleich geladen.

- Akkudoktor: Tibber-Aufschlag wird nur aus den neuesten 24 Stunden gelernt. Ändern sich Netzentgelte, Umlagen oder Steuern (1. Januar: 15,29 → 17,37 ct laut Tibber; spätere Stromsteuer-Senkung), stimmt die Prognose ab dem ersten Tag und mischt nicht alten und neuen Aufschlag.
- Batteriestrategie: „Netzladen geplant“ oder „PV-Laden geplant“ statt immer „Laden geplant“ (stand auch da, wenn keine Netzladung geplant war).
- Grafiken auf dem Handy: Antippen oder mit dem Finger darüberwischen zeigt die Werte (Preis, PV usw.), die am PC beim Darüberfahren mit der Maus erscheinen.

- Datenpunkt `addons.battery.runtime.price_topoff_until_iso` wurde beim Start vom Aufräumen gelöscht (Warnung „has no existing object“). Er bleibt jetzt; ein neuer Test stellt sicher, dass das Aufräumen keinen öffentlichen Batterie-Datenpunkt löscht.

- Halten zur vollen Viertelstunde zuverlässig: Der Plan entsteht bis zu 90 s vor Viertelbeginn; die Steuerung las um Viertelbeginn evtl. noch „nicht halten“ (Fall 24.12., 05:00:03: Eigenverbrauch, Puffer 10 % → Entladen bei 16 ct). Halten der nächsten Viertelstunde gilt jetzt schon bis zu 2 Minuten vorher.
- Viertelstunden-Sperre gegen Flattern greift nicht mehr direkt nach dem Ende einer Ladung: „halten“ darf in derselben Viertelstunde auf ein falsches „normal“ folgen (vorher erst 05:15).

- Pflege-Volladung lädt ohne Unterbrechung: Ab der ersten geplanten Ladeviertelstunde lädt die Steuerung durch, bis das BMS 100 % meldet — auch wenn es lange bei 99 % ausgleicht. Vorher legte die Rechnung den Rest in eine spätere billigere Viertelstunde; in der Pause entlud die Batterie bei 16 ct (Fall 24.12., 05:00–05:25).
- Rest bis 100 %: Steht die Batterie bei 98–99 %, lädt das EMS weiter, solange der Strom jetzt noch günstig ist — auch wenn die Prognose später eine noch günstigere Nacht zeigt.
- Netzladung ohne Lücken: Ladeviertelstunden, die nur um Zehntel-Cent teurer sind, werden nicht mehr ausgelassen (Fall 24.12., 03:30–03:45); die Ladung beginnt nicht mehr Viertelstunde für Viertelstunde später.
- Ladestand-Verlauf (Klartext „zum Tagesende“, Grafik) folgt jetzt der Preisrechnung, die auch steuert (vorher „27 % → 27 %“, obwohl die Batterie entlud).
- Batteriefeld: Nach Sonnenuntergang steht die Prognose für morgen („Morgen voraussichtlich … % bei PV-Ende“) statt „keine belastbare Prognose“.
- Neuer Test: spielt die Nacht Viertelstunde für Viertelstunde durch (Planung, Steuerung, Ladekurve, BMS bis 110 min bei 99 %).

- Vorgezogene Volladung: Die Batterie soll eine Stunde vor Ende des günstigen Fensters voll sein. So hat das BMS Zeit, bei 99 % die Zellen auszugleichen, bevor es 100 % meldet — und das noch zum günstigen Preis.
- Schonendes Netzladen genauer gerechnet: Die Drosselung zählt nach dem Ladestand in der Mitte jeder Viertelstunde, nicht am Anfang. Die geplante Ladezeit stimmt damit besser mit der Wirklichkeit überein (oben gedrosselte Viertelstunden).

- Netzladung im Plan folgt je Viertelstunde der Rechnung, auch der Ladekurve „schonend“: Oben (ab 90 %) sind die Viertelstunden gedrosselt eingeplant, das Ladefenster stimmt damit mit der Wirklichkeit überein.
- Vorgezogene Volladung: Auch der kleine Rest bis 100 % wird noch geladen (vorher hätte sie bei 98–99 % aufhören können und die Pflege-Volladung wäre nicht gezählt worden).

- Neu (Admin → Batterie): „Volladung bei sehr günstigem Strom vorziehen“. Ist die Pflege-Volladung in der zweiten Hälfte des Top-Off-Intervalls, rechnet das EMS selbst: Ist die kommende Nacht der günstigste bekannte Preis bis zur Fälligkeit und ist der Strom nach Verlusten und Verschleiß günstiger als der mittlere Preis danach, lädt es dort auf 100 %. Die Ladung zählt als Pflege-Volladung; schonendes Netzladen gilt weiter.
- Plan in Klartext und Batteriestrategie sagen ausdrücklich „Pflege-Volladung vorgezogen … auf 100 %, weil der Strom dann besonders günstig ist“ mit Preis, Preis nach Verlusten und mittlerem Preis danach.

- Preisgrafik: Energyforecast und Akkudoktor im Vergleich. Für die Zukunft beide Prognosen als Linien, dazu das 80-%-Band von Akkudoktor; in der Legende steht, welche Prognose die Planung nutzt.
- Preisgrafik Rückblick: neben der früheren Energyforecast-Prognose jetzt auch die frühere Akkudoktor-Prognose (füllt sich ab dieser Version Tag für Tag). Der Tooltip zeigt beide Werte und die Abweichung zum echten Preis.
- Akkudoktor-Status: „Planung nutzt …“ zeigt die gewählte Quelle sofort und hinkt nicht mehr eine Runde hinterher.

### Neu
- **Akkudoktor-Strompreisprognose als zweite Quelle:** Für Stunden, deren Börsenpreis noch nicht veröffentlicht ist, kann die Planung jetzt die Prognose von tools.akkudoktor.net nutzen (frei, ohne Konto). Der persönliche Tibber-Aufschlag wird aus den echten Tibber-Preisen gelernt (Endpreis = Börse × 1,19 + Aufschlag). Neue Einstellung „Preisprognose für die Planung“ (Admin → Energyforecast-Bereich): Automatisch (Standard, nimmt die Quelle mit dem kleineren Fehler der letzten 14 Tage), Energyforecast oder Akkudoktor. Stand und genutzte Quelle: `learning.energyforecast.akkudoktor_status_de`.
- Akkudoktor liefert 4 Tage stündlich; die Genauigkeit wird aus dem öffentlichen Archiv von Akkudoktor berechnet (Vorlauf 1 Tag, brutto).

### Geändert
- **Log aufgeräumt:** Meldungen des alten, nur simuliert mitlaufenden Batterie-Ablaufs („battery stop“, „safe restore completed“, „charge sequence started (dryrun)“), Lern-Meldungen (Weather-Horizon, Battery-Runtime-Learning) und Klima-Trockenlauf-Meldungen stehen nur noch im Debug-Log. Im normalen Log bleiben echte Schreibbefehle, Ereignisse, Warnungen und Fehler.

### Behoben
- **Halte-Puffer nie über dem Ladestand:** Fiel der Ladestand während des Haltens unter den gesetzten Backup-Puffer (z. B. weil die Batterie entlud, bevor die Sonnen den Puffer bestätigt hatte), blieb der höhere Puffer stehen – die Sonnen hätte dann bis dahin aus dem Netz nachgeladen (Fall 19.12.: Puffer 57 % bei 55 %). Jetzt wird der Puffer in diesem Fall auf den Ladestand gesenkt; das gibt keine Entladung frei. Außerdem wird der Ladestand für den Puffer abgerundet statt gerundet.

### Behoben
- **Kein Hin und Her mehr zwischen „halten“ und „Eigenverbrauch“:** Lag die PV ungefähr beim Hausverbrauch, sprang die Batterie Viertelstunde für Viertelstunde zwischen Halten und Eigenverbrauch (Fall 19.12.); bei einer Wolke entlud sie dann zum günstigen Preis. Jetzt wird auch in PV-Viertelstunden gehalten, wenn die Rechnung dort nicht entladen will und die Batterie bis zur nächsten Entladephase nicht ohnehin voll wird (Winter: Puffer wird mit der PV nachgezogen). Wird sie voll (Sommer), bleibt es beim Eigenverbrauch.

### Behoben
- **Netzausgleich entlädt nicht mehr unter den Backup-Puffer:** Der Netzausgleich gibt der Sonnen einen eigenen Entladebefehl und hat dabei den Ladestand nicht geprüft – am 17.12. lief die Batterie abends bei 40 ct auf 8 %, obwohl der Puffer 10 % ist. Jetzt stoppt der Netzausgleich, sobald der Ladestand den im Admin eingestellten „Backup-Puffer im Normalbetrieb“ erreicht (bzw. den Hardware-Mindest-SOC, wenn der höher ist), und gibt den Entladebefehl mit 0 W frei. Ist der Ladestand unbekannt, entlädt er ebenfalls nicht.

### Behoben
- **Batterie folgt jetzt Viertelstunde für Viertelstunde der Preisrechnung:** Die Rechnung entscheidet für jede Viertelstunde „aus dem Netz laden“, „halten“ oder „normal“ (Eigenverbrauch). Bisher wurde das auf ein einziges Haltefenster zusammengefasst – dadurch wurde in der Nacht 16./17.12. zweimal bei 28 ct geladen und gleich wieder bei 28 ct ins Haus entladen, statt die Energie für die teuren Stunden aufzuheben.
- Halten gilt, solange es sich rechnet: im Winter (wenig PV) wird bei günstigem Preis gehalten, im Sommer entlädt die Batterie nachts normal, weil die PV sie am nächsten Tag ohnehin füllt.
- Rundungsreste bei PV-Überschuss (0,01 kWh) zählen nicht mehr als Netzladung; sie hatten das Haltefenster auf die Mittagszeit verschoben.
- Lohnt sich die Netzladung nicht, wird ohne Netzladung neu gerechnet – das Halten allein kann sich trotzdem lohnen.
- Netzladung wird jetzt immer im Ladefenster der Preisrechnung eingeplant. Bei gleich teuren Viertelstunden wurde vorher eine außerhalb des Fensters gewählt und dann gar nicht geladen.
- Die Halte-Entscheidung des laufenden Viertels bleibt wie zu Viertelbeginn geplant (wie die Zuteilung) und wird ab Viertelbeginn angewendet, auch ohne Neuplanung.

### Behoben
- **PV „heute erwartet“ nicht mehr absurd niedrig:** Die Schutzregel mit der Zweitquelle (BrightSky) senkt die PV-Prognose höchstens noch auf die Hälfte des Hauptforecasts. Am 14.12. hatte ein Ausreißer der Zweitquelle (0,146 statt 1,83 kWh) die Erwartung auf 0,1 kWh gedrückt, tatsächlich kamen über 1,7 kWh.
- „Heute erwartet“ ist nie kleiner als der bereits erzeugte PV-Ertrag.
- **Tagesbericht Auto:** Der Hinweis „Bitte bis … anstecken“ erscheint nur noch, wenn Laden empfohlen ist und das Fenster noch bevorsteht. Liegt es nicht heute, steht der Wochentag dabei (z. B. „Di. 02:15 Uhr“). Kein Widerspruch mehr zu „Laden nicht nötig“.

### Geändert
- **Keine Fehlalarme mehr beim Sonnen-Neustart:** Die Störungsmeldung „Der Adapter meldet den Zustand …“ kommt erst, wenn der Zustand länger als 10 Minuten nicht „ok“ ist. Kurze Aussetzer (z. B. der tägliche Neustart der Sonnen um ~00:12, ca. 1 Minute) lösen keine Push-Nachricht mehr aus.
- Die Meldung nennt jetzt, welcher Wert fehlt, und wie lange schon.

### Geändert
- **Batterie und Wallbox nur noch im Viertelstunden-Takt:** Kurz vor jeder Viertelstunde (hh:00/15/30/45) wird einmal fest neu geplant. Innerhalb eines laufenden Viertels bleibt die Zuteilung für Batterie und Wallbox unverändert – Zwischen-Neuplanungen (Heizstab, Klima, Preisnachträge) können eine laufende Netzladung nicht mehr mitten im Viertel abbrechen (Fall 13.12. um 06:06 Uhr) und auch keine neue Ladung mitten im Viertel einschieben.
- Ausnahmen: Auto abgesteckt (Wallbox-Zuteilung fällt sofort weg), manueller Eingriff oder Wechsel der Ausführungsart (neuer Plan gilt sofort).

### Behoben (0.4.152)
- Planer: Auto und Batterie gleichzeitig laden funktionierte nur, solange das Auto noch nicht lud. Sobald das Auto Netzstrom zog, strich der nächste Replan das geplante Batterie-Laden wieder (Planer-Ergebnis „Imp=0“, keine Allokation), die Batterie ging auf Halten. Ursache: Ohne eingetragene Netzbezugsgrenze in den Richtlinien blieb Auto-Netzladen und Batterie-Netzladen getrennt. Jetzt gilt als Grenze ersatzweise die in den Planungs-Slots geführte maximale Netzbezugsleistung (bei dir 30 kW), so dass beide zusammen laden können.

### Behoben (0.4.151)
- Batterie (direkte Steuerung): Der Ladebefehl wird nicht mehr zeitgesteuert alle 5 Minuten wiederholt (0.4.150). Stattdessen zählt der Zeitstempel von `control.charge`: Der Befehl gilt nur, wenn er neuer ist als der letzte Moduswechsel und der letzte Sonnen-Neustart; sonst wird er einmal neu gesendet. Ein alter Wert vom letzten Laden (z. B. 4200 W von gestern) gilt damit nicht mehr als gesetzt.

### Behoben (0.4.150)
- Batterie (direkte Steuerung): Netzladen startete nicht, wenn im Datenpunkt `control.charge` noch der Wert vom letzten Laden stand (z. B. 4200 W). Das EMS hielt den Befehl für gesetzt („Netzladen läuft mit 4200 W“) und sendete nichts, obwohl die Sonnen den Befehl nach dem nächtlichen Neustart oder Moduswechsel längst verloren hatte. Der Datenpunkt ist ein Befehl, kein Messwert. Jetzt wird der Ladebefehl nach EMS-Start, nach jedem Moduswechsel und alle 5 Minuten erneut gesendet.

### Behoben (0.4.149)
- Planer: Auto und Batterie dürfen im selben Zeitfenster aus dem Netz laden. Bisher schloss der Planer das gegenseitig aus (Auto hat Netzstrom reserviert → Batterie sperrt). Jetzt gilt die in den Einstellungen eingetragene maximale Netzbezugsleistung (kleinere von Hausanschluss- und Netzimport-Grenze): Die Batterie bekommt in jeder Viertelstunde nur, was nach Auto und Haus noch unter der Grenze bleibt. Ist keine Grenze eingetragen, bleibt es getrennt (sicherer Standard). Neuer Test mit Auto-Hold + Preisbrücke prüft das Zusammenladen und die Einhaltung der Grenze.

### Behoben (0.4.148)
- Planer: Ursache für „Batterie lädt nicht, obwohl Strom heute günstig und morgen teuer ist“. War das Auto angesteckt und der Fahrzeug-Hold aktiv (z. B. Tibber Grid Rewards), schaltete der Planer die Preisbrücke komplett ab und sperrte jedes geplante Laden der Batterie („Imp=0“). Der Fahrzeug-Hold sperrt jetzt nur das Entladen; die Preisbrücke plant Netzladung wie sonst und die direkte Steuerung führt sie zusammen mit der Autoladung aus (0.4.147). Geplantes Netzladen bleibt in Zeitfenstern gesperrt, in denen das Auto bereits Netzstrom reserviert hat.

- Batterie: Auto laden und Batterie aus dem Netz laden gleichzeitig. Will der Plan die Batterie laden, während das Auto lädt oder auf Grid Rewards wartet, wird trotzdem geladen: Hold sperrt nur das Entladen. Die Ladeleistung wird auf den Rest des Hausanschlusses begrenzt (Hausanschluss- bzw. Netzimport-Grenze minus Autoleistung minus 1500 W Haus-Reserve, unter 300 W kein Laden, dann Hold). Ohne eingestellte Grenze keine Kürzung.

### Behoben (0.4.146)
- Batterie (direkte Sonnen-Steuerung): Sagte die Planung oder die Wallbox „Batterie halten“ (Constraint `battery_hold_active`, Wallbox-Hold für EV-Laden wie Tibber Grid Rewards, Hold-Absicht), wurde das nur ausgeführt, wenn das Auto schon wirklich lud. Wartete das Auto auf Grid Rewards, stand EMS auf „Normal“ und die Sonnen entlud ins Haus, obwohl die Planung Hold zeigte. Jetzt wird jedes Hold-Signal sofort an die Sonnen geschrieben (Puffer auf Ladestand, nur nach oben nachgezogen).

### Behoben (0.4.145)
- Batterie: Die Viertelstunden-Regel aus 0.4.142 konnte ein kurzes Halten ganz verschlucken. Meldete der Plan das Halten erst ein paar Minuten nach Viertelstunden-Beginn, wurde es bis zur nächsten Viertelstunde aufgeschoben, also bis zum Ende des Haltens. Jetzt gilt: Der erste Wechsel in einer Viertelstunde wirkt sofort, erst ein zweiter in derselben Viertelstunde wartet.

### Neu (0.4.144)
- Tagesbericht statt Tagesausblick: Die Morgen-Nachricht enthält jetzt den Plan in Klartext, was das Auto bis zum evcc-Ladelimit noch braucht (kWh, Kosten im günstigsten Fenster, bis wann anstecken), das Haus gestern (PV vom Dach, Hausverbrauch, Netzbezug mit Kosten, Einspeisung mit Vergütung, Eigenverbrauch, Autarkie) und die Autoladung für gestern, Woche, Monat und Jahr (kWh, Kosten, Ø ct/kWh, PV-Anteil). Zeiträume enden immer mit dem gestrigen Tag.
- Neuer Datenpunkt `statistics.report_json` mit diesen Zahlen.
- Pushover-Nachrichten werden bei 1024 Zeichen sauber gekürzt; für den vollen Bericht Telegram verwenden.

### Geändert (0.4.143)
- Benachrichtigungen: Telegram wird unterstützt. Steht als Instanz `telegram.0` drin, sendet EMS im Telegram-Format (Feld `text`, fetter Titel, bis 4096 Zeichen). Vorher kam bei Telegram „message text is empty“. Admin-Feld heißt jetzt „Nachrichten-Instanz“.

### Geändert (0.4.142)
- Batterie (direkte Sonnen-Steuerung): Halten und Normalbetrieb wechseln nur noch zum Beginn einer Viertelstunde, passend zu den viertelstündlichen Tibber-Preisen. Ein Wechsel mitten in der Viertelstunde wird bis zur nächsten aufgeschoben; so wird der Backup-Puffer höchstens einmal je Viertelstunde umgeschrieben. Laden beginnt und endet weiter sofort; Auto-Netzladen, manuelles Laden und Störungen wirken ebenfalls sofort.
- Klartext: Geplantes späteres Halten wird als „Von … bis …“ beschrieben (aus 0.4.141).

### Geändert (0.4.141)
- Klartext: Liegt das geplante Halten noch in der Zukunft, steht jetzt „Von … bis … Uhr wird die Batterie gehalten … Bis dahin versorgt sie das Haus normal.“ Vorher stand „wird bis … gehalten“, obwohl die Batterie gerade normal lief (Puffer 10 %). Hält die Steuerung tatsächlich nicht, behauptet der Text das auch nicht mehr.

### Geändert (0.4.140)
- Batterie/EV-Schutz: Lädt das Auto wegen eines evcc-Ladeplans oder einer Smart-Cost-Grenze (auch im PV-Modus) aus dem Netz, zählt das jetzt wie der Modus „Jetzt“: EMS hält die Batterie und der Netzausgleich bleibt gesperrt. Vorher wurde nur „Jetzt“, Boost und Tibber-Rewards erkannt.

## [0.4.139] – 2026-12-12

### Behoben
- Sonnen direkt, Halten: Der Backup-Puffer wird jetzt mit dem Ladestand **nach oben nachgezogen**, wenn PV die Batterie beim Halten weiter lädt (nie nach unten). Bisher blieb er wie bei evcc auf dem Startwert stehen, und die tagsüber dazugekommene Energie wäre wieder entladen worden.
- Klartext: PV heute ist jetzt derselbe Wert wie in der VIS (bisher erzeugt + noch erwarteter Rest mit Tageskorrektur), mit „davon schon erzeugt“. Vorher stand dort die Tagesprognose vom Morgen.

### Neu
- Klartext nennt das Halten der Batterie: bis wann und warum (Energie für teurere Stunden, Sonnenstrom lädt weiter). „Kein Netzladen nötig“ statt der irreführenden Verlust-Begründung, wenn der Plan gültig ist.

## [0.4.138] – 2026-12-12

### Geändert
- Admin: „Steuerung der Hausbatterie“ (Sonnen direkt / evcc), „Schonendes Netzladen“ und Backup-Puffer stehen jetzt im Reiter **Batterie / Sonnen** (eigener Abschnitt vor „Sonnen-EM-Mapping“) statt versehentlich im Reiter Wallbox.

## [0.4.137] – 2026-12-12

### Geändert
- Admin: Beschriftung „Kapazität (kWh oder Wh)“ mit Hinweis, dass Werte über 200 als Wh gelesen werden.

## [0.4.136] – 2026-12-12

### Neu
- **Sonnen-Neustart lernen und vorhersagen:** EMS erkennt den täglichen Neustart der Sonnen (Verbindung weg oder keine frischen Daten), merkt sich Uhrzeit und Dauer der letzten 14 Ausfälle und sagt ab drei ähnlichen Beobachtungen (±20 min) das Fenster voraus. Im Fenster und 3 Minuten davor schreibt „Sonnen direkt“ nichts. Ausfälle über 15 Minuten zählen nicht als Neustart. Stand unter `addons.battery.evcc_out.sonnen_restart_de` / `_json`; das Lernen läuft unabhängig vom Schreibweg schon jetzt mit.
- **Auto-Nutzung lernen** (`learning.car_usage.*`): Anstecken und Abstecken werden mit Uhrzeit und Ladestand mitgeschrieben. Daraus: übliche Abfahrt an Arbeitstagen (Median, ab 3 Beobachtungen), Ladestand beim Anstecken, Verbrauch in Prozent pro Tag. Nur Beobachtung — die Abfahrt im Admin bleibt maßgeblich.

## [0.4.135] – 2026-12-12

### Geändert
- Batteriekapazität aus einem Datenpunkt („Kapazität: gemappt“) darf jetzt auch in Wh vorliegen (Werte über 200 werden als Wh gelesen und in kWh umgerechnet). Damit lässt sich z. B. die von der Sonnen gemeldete volle Ladekapazität (9400 Wh) direkt verwenden.

## [0.4.134] – 2026-12-12

### Geändert
- Batterie-Preisbrücke ruhiger: Netzladung braucht jetzt zusätzlich mindestens 2 ct Vorteil je geladener Netz-kWh (nach Verlusten, Verschleiß und Sicherheitsmarge). Bisher reichten 3 ct über das ganze Fenster — der Plan kippte bei kleinen Änderungen am Wirkungsgrad zwischen „fast nichts“ und „Batterie voll“ (Nacht 10./11.12.).
- Mit „Sonnen direkt“ und „Schonendes Netzladen“ rechnet die Planung die Ladekurve mit: Je Viertelstunde wird nur so viel Netzladung eingeplant, wie die Kurve beim jeweiligen Ladestand zulässt. Ladedauer und Ladefenster stimmen damit mit dem echten Laden überein.

## [0.4.133] – 2026-12-12

### Neu
- **Plan in Klartext** (`operator.plain_text_de`): wenige Sätze aus festen Bausteinen und echten Plan-Zahlen — PV heute, Batterie jetzt und zum Tagesende, Netzladen ja/nein mit Menge, Zeit und Ziel, Auto-Hinweis, Trockenlauf-Hinweis. Keine KI, es wird nichts geraten. Steht in der VIS ganz oben auf „Betrieb“ und ersetzt in der Morgen-Nachricht die bisherige Zahlenliste.
- **Anstecken-Tipp fürs Auto** (`operator.car_advice_json`, Push „EMS · Auto anstecken?“): einmal am Tag ab 18:00 (einstellbar), nur wenn das Auto nicht angesteckt ist. Unter 40 % Ladestand immer, darüber nur, wenn das günstigste 3-Stunden-Fenster mindestens 8 ct/kWh unter dem Durchschnitt liegt (beides einstellbar).
  - Arbeitstag = Montag bis Freitag ohne Urlaub (Kalender `ical.1.events.N.Urlaub`) und ohne Feiertag (`feiertage.0`). Dann muss das Fenster 30 Minuten vor der Abfahrt (Standard 05:45) enden. An anderen Tagen gilt das günstigste Fenster der nächsten 24 Stunden — die Abfahrt wird nicht geraten.
  - Einstellungen unter Benachrichtigungen.

## [0.4.132] – 2026-12-12

### Neu
- Hausbatterie: neuer Schreibweg **„Sonnen direkt“** (Admin → Batterie → „Steuerung der Hausbatterie“). EMS steuert die Sonnen selbst, evcc gibt die Batterie ab (evcc-Optimizer dann ausschalten). Standard bleibt „evcc-Batteriemodus“, für bestehende Installationen ändert sich ohne Umstellung nichts.
  - Netzladen: erst Betriebsmodus Manuell, dann Ladeleistung in `control.charge`. Die eingestellte maximale Ladeleistung ist harte Obergrenze. Ziel-SOC und Obergrenze beenden das Laden.
  - **Schonendes Netzladen** (Haken, Standard an): Ladekurve nach Ladestand (0–5 % → 20 %, 5–10 % → 50 %, 10–90 % → voll, 90–95 % → 50 %, 95–98 % → 30 %, 98–100 % → 20 %).
  - Halten: Eigenverbrauch und Backup-Puffer (`EM_USOC`) = Ladestand bei Beginn. PV darf weiter laden, die Batterie entlädt nicht. Danach Puffer zurück auf den Normalwert (Einstellung, Standard 10 %, nie darunter).
  - Lädt das Auto aus dem Netz (Schnellladen, Tibber Grid Rewards), wird die Hausbatterie gehalten. PV-Überschussladen bleibt frei.
  - Zurückstellen setzt nur Modus und Puffer — `control.charge`/`control.discharge` werden nicht zusätzlich beschrieben.
  - Abgleich über Rücklesen mit Mindestabstand 30 s. Ist die Sonnen nicht erreichbar (täglicher Neustart), schreibt EMS nichts; nach dem Wiederverbinden 45 s Wartezeit, dann wird der Sollzustand wiederhergestellt. Dauer des Ausfalls steht im Log.
  - Störung an der Batterie (`dcShutdownReason` ≠ Running oder nicht OnGrid): kein Laden, kein Halten, nur Eigenverbrauch.
  - Adapter-Stopp, Verlassen von Live und Failsafe: Sonnen zurück auf Eigenverbrauch, Puffer auf Normalwert.
  - Trockenlauf schreibt nichts auf die Sonnen (Test vorhanden); Status unter `addons.battery.evcc_out.*`.

## [0.4.131] – 2026-12-11

### Behoben
- PV-Prognose nach Mitternacht: Der eingefrorene Forecast wurde erst beim nächsten Freeze (ca. 06:00) auf den neuen Tag umgestellt. Von Mitternacht bis dahin galt der Wert von gestern als „heute“ (z. B. 1,9 statt 6,4 kWh) und der von heute als „morgen“. Die Planung rechnete nachts mit viel zu wenig PV und lud zu viel Strom nach. Jetzt rückt der gestern eingefrorene „morgen“-Wert nach dem Tageswechsel auf „heute“; fehlende Werte kommen aus dem Live-Rohforecast.

## [0.4.130] – 2026-12-11

### Geändert
- Batterie-Bericht: Das Log speichert jetzt bei jeder Änderung die Begründung des Tagesplans (Ziel-SOC, Netzladung in kWh, Preisspanne, Verluste). Damit lässt sich nachvollziehen, warum der Plan nachts von 1 kWh auf rund 9 kWh gewachsen ist.

## [0.4.129] – 2026-12-11

### Behoben
- Netzausgleich blieb nach einem beendeten Ladevorgang auf `controller_not_grid_balance` stehen (Preis und Freigabe passten, `requested_discharge_w` > 0, aber keine Aktion). Die Pause des Netzausgleichs durch den Ladeablauf wird jetzt aufgehoben, sobald kein Ladeablauf mehr läuft (Zustand idle/completed/rejected) und keine EMS-Ownership besteht.

## [0.4.128] – 2026-12-11

### Behoben
- evcc-Schreibweg: zusätzliche Sicherung beim Netzladen. Der evcc-Modus „charge“ wird nur noch geschrieben, solange der Ladestand unter dem Ziel-SOC des Intents liegt; Neustart erst 2 Prozentpunkte darunter. (Die Ursache für das Laden bis 95 % in der Nacht auf 11.12. ist damit nicht geklärt, siehe nächsten Eintrag.)

## [0.4.127] – 2026-12-10

### Geändert
- Wirkungsgrad-Lernen: Wenn die Regression (Zyklus-η gegen Eigenverbrauch) nicht gilt, nennt `eta_reason_de` jetzt den Grund (zu wenige Tage, zu wenig Streuung oder Passung, η, Eigenverbrauch), statt nur die Gesamtbilanz zu zeigen.

## [0.4.126] – 2026-12-10

### Geändert
- Wirkungsgrad: Die feste Untergrenze von 85 % (0.4.121/0.4.123) entfällt, sie war geschätzt. Stattdessen trennt das Lernen jetzt den Zyklus-Wirkungsgrad vom festen Eigenverbrauch des Speichers (Standby, Wechselrichter-Leerlauf): Regression entladen = η · (geladen − Zunahme des Speicherinhalts) − Eigenverbrauch je Tag. Die Gesamtbilanz (bisher 75 %) enthält den Eigenverbrauch, der nicht von der zusätzlich geladenen kWh abhängt. Die Regression braucht mindestens 10 lückenlose Tage, genug Streuung und eine Passung von mindestens 60 %; sonst gilt weiter die Gesamtbilanz. Begründung (Zyklus-η, Eigenverbrauch, Gesamtbilanz) steht in `learning.grid_balance_economics.eta_reason_de`.

## [0.4.125] – 2026-12-10

### Behoben
- Netzausgleich: Ersatzkosten der Batterie. Geplantes günstiges Netzladen (Ladepreis ÷ Wirkungsgrad) hat jetzt Vorrang vor dem Spitzenpreis; Preise zählen nur für die nächsten 24 Stunden. Vorher setzte der höchste Preis mehrerer Tage die Schwelle auf rund 50 ct und der Netzausgleich blieb dauerhaft blockiert.
- Die wirksame Preisschwelle (dynamisch, aus dem Tagesplan) steht jetzt in `planner.battery_discharge.min_price_ct`. Karte „Netzausgleich“, Tibber-Preisgrafik (Linie „Preisschwelle Netzausgleich“) und die Freigabeprüfung im Batterie-Add-on benutzen diesen Wert statt des festen Admin-Mindestpreises.

## [0.4.124] – 2026-12-10

### Behoben
- Netzausgleich schreibt nichts mehr auf `control.discharge`, solange die Batterie nicht im Normalbetrieb ist (evcc-Modus charge/hold/holddischarge/holdcharge oder Sonnen im Manuellmodus ohne EMS-Besitz). Auch die Freigabe mit 0 W entfällt dann. Die Sperr-Warnung „battery write blocked (ownership_invalid)“ kann dadurch nicht mehr entstehen.

## [0.4.123] – 2026-12-10

### Behoben
- Netzausgleich, dynamische Preisschwelle: Die Ersatzkosten der Batterie rechneten „PV füllt die Batterie wieder“ mit der PV-Prognose des gesamten Planungsfensters (mehrere Tage) statt nur mit der PV, die heute noch kommt. Dadurch lagen die Ersatzkosten bei etwa 12 ct (Einspeisewert) und der feste Mindestpreis von 25 ct blieb allein maßgeblich. Jetzt zählt nur die PV des heutigen Tages, danach gilt bei geplantem Netzladen der Ladepreis geteilt durch den Wirkungsgrad (rund 35 ct).
- Log: „battery write blocked (ownership_invalid) …“ kam im Sekundentakt, solange evcc die Batterie lud (Sonnen im Manuellmodus, nicht vom EMS besessen). Gleiche Sperrmeldungen erscheinen jetzt höchstens alle 10 Minuten als Warnung, sonst als Debug.
- Der gelernte PV-Pfad-Wirkungsgrad wird wie der Netzpfad für Preisentscheidungen auf mindestens 85 % begrenzt.

## [0.4.122] – 2026-12-10

### Neu
- Manuelles Netzladen für die VIS: `addons.battery.manual.grid_charge` (Schalter) und `addons.battery.manual.target_soc_pct` (Ladeziel, Standard 80 %). Solange der Schalter an ist und der Ladestand unter dem Ziel liegt, fordert das EMS über evcc den Modus „laden“ an, also über denselben Weg wie der Tagesplan. Bei Ziel erreicht oder ungültigem Ziel springt der Schalter zurück. Status in `manual.status_de`. Störung/Sperre hat Vorrang, im Dryrun wird nur simuliert.

## [0.4.121] – 2026-12-09

### Behoben
- Batterie-Preisplanung: Der gelernte Wirkungsgrad (Gesamtbilanz entladen/geladen, bei dir 75 %) enthält Standby-Verluste des Speichers und machte Netzladung zu 32 ct rechnerisch unrentabel. Für Preisentscheidungen gilt jetzt mindestens 85 %.

## [0.4.120] – 2026-12-08

### Hinzugefügt
- **Batterie-Bericht** (Plan gegen Ergebnis): Das EMS sichert alle ~15 Minuten Ladestand, evcc-Modus, EMS-Entscheidung, Preis, geplante Netzladung, Schnee-Faktor, PV-Ertrag und Tage bis zur Pflege-Volladung (48 h Verlauf) und schreibt daraus eine kurze Zusammenfassung: Stand jetzt, was das EMS für die Nacht geplant hatte, was tatsächlich passiert ist (Ladestand, Ladezeiten von evcc) und was aktuell geplant ist. Datenpunkte: `operator.report.battery_summary_de` (lesbar, zum Kopieren) und `operator.report.battery_log_json` (Verlauf). Damit lässt sich die Nacht auch später und vom Handy aus prüfen, obwohl der Plan ständig neu berechnet wird.

### Geändert
- **Pflege-Volladung (Top-Off)**: Das Ziel 100 % gilt jetzt schon im Vorlauf von 2 Tagen vor Ablauf des Intervalls. Im Vorlauf darf ausreichend vorhergesagte PV den Bedarf decken, sonst plant das EMS die Netzladung in den günstigsten Slots des Planungsfensters. Nach Ablauf des Intervalls wird immer aus dem Netz geladen (günstigster Preis). Die Begründung im Plan nennt die Fälligkeit und nicht mehr eine falsche Zahl „Tage überfällig“.

## [0.4.119] – 2026-12-08

### Hinzugefügt
- Schnee-/Abdeckungserkennung für die PV-Prognose: Liefert die Anlage im Tagesverlauf weniger als 15 % der bis dahin erwarteten Energie (Summe seit Tagesbeginn, mindestens 0,8 kWh erwartet), vermutet das EMS Schnee auf den Modulen. Es setzt `ems_mirror.snow_cover_suspected` selbst und senkt die PV-Prognose für morgen (voll) und übermorgen (halb) um den gemessenen Faktor (mindestens 0,05). Der Zustand bleibt über die Nacht bestehen und endet erst, wenn die Anlage wieder mindestens 50 % der erwarteten Energie liefert. Neue Datenpunkte: `learning.pv_bias.snow_factor`, `learning.pv_bias.snow_status_de`.

## [0.4.118] – 2026-12-07

### Behoben
- Batterie-Preisplanung (Netzladung/Entladesperre nach Tibber-Preisen) war grundlos abgeschaltet: Hatte der heutige Wochentag für einzelne Tagesabschnitte noch zu wenige Messwerte, nutzt die Hauslast-Prognose den Durchschnitt gleichen Tagestyps (Werktag) derselben Jahreszeit. Das wurde fälschlich als stark eingeschränkte Prognose gewertet, und der Plan enthielt dadurch nur PV-Überschuss, keine Preisentscheidung. Dieser Fallback gilt jetzt als belastbar. Geladen wird weiterhin nur, wenn sich der Preisunterschied nach Verlusten und Verschleiß lohnt.

## [0.4.117] – 2026-12-05

### Behoben
- Schreibweg evcc an die neue ha-evcc-Version (ab 2026.11.5, evcc 0.320) angepasst: Der Select heißt jetzt `evccunknown` (statt `unknown`) und `holddischarge` (statt `hold`). EMS liest die Optionen des Selects aus dem Objekt und schreibt den passenden Namen; sind sie nicht lesbar, gelten die neuen Namen, ältere Namen bleiben für alte Versionen erhalten. Damit funktioniert die Freigabe aus 0.4.113/0.4.114 auch mit der neuen Integration. Der Lesepfad versteht `evccunknown` als „unknown“.

## [0.4.116] – 2026-12-05

### Hinzugefügt
- Tarif-Tab: neues Feld **„Tibber Netzentgelt / Tag“** (€/Tag brutto, z. B. 0,3213). Das Netzentgelt ist tagesabhängig; der bisherige Monatswert war nur für Monate mit gleicher Länge richtig (Beispiel: 9,96 € aus einem 31-Tage-Monat statt 9,64 € im November). Ist der Tagesbetrag gesetzt, hat er Vorrang und die Monatsgebühr ergibt sich aus Tagesbetrag × Tage im Monat. Ohne Tagesbetrag gilt unverändert der alte Monatswert. Die Statistik zeigt „Tibber-Netzgebühr pro Tag“, sobald der Tagesbetrag gesetzt ist.

## [0.4.115] – 2026-12-05

### Behoben
- VIS/Admin-Diagramme: Eingabefelder (z. B. Grid-Rewards-Monatsabrechnung im Tab „Statistik“) ließen sich nur kurz bedienen und waren nach etwa zwei Sekunden gesperrt. Ursache: Die Seite wurde bei jeder Live-Aktualisierung neu gezeichnet und das Feld verlor dabei Fokus und Cursor. Fokus und Cursorposition bleiben jetzt beim Neuzeichnen erhalten.

## [0.4.114] – 2026-12-05

### Geändert
- Batterie über evcc: Der gesetzte evcc-Modus (z. B. „charge“) wird jetzt auch dann real freigegeben („unknown“), wenn Live endet (Add-on auf Dryrun/Aus, Governance aus), beim Adapter-Stopp (bis zu 4 s abgewartet) und im Failsafe bei nicht erreichbarem EMS. Vorher wäre der Modus dort nur simuliert freigegeben worden bzw. hätte bis zum evcc-Auto-Reset gestanden. Freigegeben wird nur, wenn EMS zuvor real geschrieben hat.

## [0.4.113] – 2026-12-05

### Geändert
- Schreibweg evcc: Die Freigabe der Batterie schreibt jetzt „unknown“ statt „normal“ in den evcc-Batteriemodus. Nur „unknown“ hebt die externe Vorgabe wieder auf; ein stehengebliebenes „normal“ kann dem evcc-Optimizer Netzladen sperren. Wirkt erst im Live-Betrieb, im Trockenlauf wird nichts geschrieben.

## [0.4.112] – 2026-11-29

### Behoben
- evcc 0.320.0 hat den Batteriemodus `hold` in `holddischarge` umbenannt. EMS hat den neuen Namen als ungültig verworfen, der Batteriemodus stand deshalb auf „unknown“ und `evcc_battery_hold` blieb falsch. `holddischarge` wird jetzt gelesen und wie ein Halten behandelt. `hold` und `holdcharge` bleiben für ältere evcc-Versionen gültig.

### Hinweis
- Der Schreibweg zu evcc (`evcc_output`) ist unverändert. Er bleibt im Trockenlauf, bis die Batteriesteuerung über evcc gemeinsam im Live-Betrieb geprüft wird.

## [0.4.111] – 2026-11-17

### Geändert
- Batterie-Preisbrücke nutzt für noch nicht veröffentlichte Viertelstunden die (verzerrungskorrigierte) Energyforecast-Preisprognose, um die spätere Entladung zu bewerten. So fließt eine teure Phase am übernächsten Tag in die Ladeentscheidung ein (bisher endete der Blick mit dem letzten veröffentlichten Tibber-Preis). Netzladung wird weiterhin nur in veröffentlichten Slots geplant, und der Plan wird bei jedem Preis-Update neu gerechnet.

## [0.4.110] – 2026-11-17

### Geändert
- Meldung „Batterie fast leer“: Liegt die Entladegrenze der Batterie unter der Warnschwelle, nennt der Text jetzt die echte Grenze („entlädt noch bis 10 %, danach kommt der Haus-Strom aus dem Netz“) statt zu behaupten, der Strom komme schon jetzt aus dem Netz.

## [0.4.109] – 2026-11-17

### Behoben
- Geplante Netzladung der Batterie fehlte im Tagesplan: Die Frist war auf den Beginn der Entladung gesetzt, dadurch erfüllte der spätere PV-Überschuss das Ladeziel rechnerisch und die Ladung in der günstigen Nachtphase entfiel. Frist ist jetzt das Ende des Ladefensters, die Menge entspricht der berechneten Netzladung.
- Strategietext der Preisbrücke zeigt Netto-Bedarf, gewichtete PV und Preisspanne, damit die Rechnung nachvollziehbar ist.

## [0.4.108] – 2026-11-17

### Geändert
- Batterie-Preisbrücke komplett neu: Statt einer einzigen „teuersten Viertelstunde“ (0.4.105/0.4.106 mit 24-h-Grenze) optimiert sie jetzt über **alle veröffentlichten Preise** (bis zu zwei Tage). Für jede Viertelstunde wird zwischen Laden, Halten und Entladen gewählt, mit Ladeverlusten, Verschleiß (leer = 0), Einspeisevergütung (8 ct) und einer Sicherheitsmarge. Die Batterie versorgt nur den Hausverbrauch, nicht Auto oder andere geplante Verbraucher (die Auto-Ladung hat Vorrang und wird als feste Last geplant). Netzladung nur bei erlaubten Fenstern und mindestens 0,2 kWh, Plan nur bei mindestens 3 ct Vorteil gegenüber reiner Eigenverbrauchsregelung.
- Halten wird aus dem Plan abgeleitet (Entladung aussetzen, wenn die gespeicherte Energie später mehr wert ist); es beginnt nach dem Laden und endet, wenn der Plan die Energie nutzt. Keine feste 24-Stunden-Grenze mehr, aber auch keine 2-Tage-Sperre durch eine einzelne Preisspitze.

## [0.4.107] – 2026-11-17

### Geändert
- Speicher: Der Lernschritt „Netzausgleich-Wirtschaft“ parste bei jedem Lauf bis zu 45 Tagesdateien komplett (rund 185 MB Heap-Spitze, beim Start RSS 183 → 358 MB). Jetzt werden je abgeschlossenem Tag (älter als 2 Tage) nur die abgeleiteten Werte in `learning/grid_balance_economics/days_cache_v1.json` gehalten; gelesen werden nur noch die letzten Tage. Der erste Lauf nach der Installation füllt den Cache und hat noch die alte Spitze.

## [0.4.106] – 2026-11-17

### Geändert
- Batterie-Preisbrücke: Sie nahm die teuerste Viertelstunde im ganzen Planungsfenster als „Hochpreisphase“ und den Gesamtbedarf bis zur PV-Erholung als Ziel. Folge: 100 % Ziel-SOC (8 kWh Netzladung) und eine Haltezeit bis zu dieser Spitze, im Beispiel fast zwei Tage. Jetzt zählt nur der nächste Preiszyklus (24 Stunden oder bis zur PV-Erholung, falls früher); danach wird mit neuen Preisen neu geplant.
- Das Halten beginnt bei geplanter Netzladung erst nach dem Laden (bisher sofort), damit der Speicher bis dahin normal Haus-Strom liefert. Ohne Netzladung bleibt es bei „ab sofort bis zur Hochpreisphase“.

## [0.4.105] – 2026-11-17

### Behoben
- PV-Stundenwerte (Kurve „gemessen“): Beim Bilden der Stundenmittel wurden Rohwerte unter 100 automatisch als kW gedeutet und mit 1000 multipliziert. Fronius-Werte in der Dämmerung (z. B. 2,4 W) wurden so zu 2400 W; im Diagramm erschien um 8 Uhr eine Spitze von 2,4 kW, obwohl der Wechselrichter erst ab etwa 9 Uhr lieferte. Die Heuristik gilt jetzt nur noch für Hauslast/Verbrauch, nicht mehr für PV-Leistung und Wallbox-Ladeleistung.
- Einmalige Reparatur: Die bisher gespeicherten PV-/Wallbox-Stundenwerte werden beim nächsten Start verworfen und aus der History neu berechnet (`learning/power_rollup`, Merker `smallValueScalingFixed`). Dadurch ändern sich PV-Profil und Anzeige „gemessen“ rückwirkend; bis die History gelesen ist, kann das PV-Profil kurz „keine Stundenwerte“ melden.

## [0.4.104] – 2026-11-17

### Behoben
- Batterie: Reiner PV-Überschuss im Tagesplan (z. B. 317 W) startete eine aktive Ladesequenz „charge“. Bei jeder Planneuberechnung kippte die Absicht dadurch zwischen „charge“ und „hold“ (Preisbrücke), im Log alle 2–3 Minuten „intent_revoked“ / „safe restore“. Die Ladung aus PV-Überschuss übernimmt die Eigenverbrauchsregelung der Batterie von selbst; eine aktive Ladesequenz entsteht nur noch bei Netzladung (oder gemischter Quelle mit Netzanteil).

## [0.4.103] – 2026-11-17

### Behoben
- Batterie-Netzladeplanung: Das Admin-Feld „Pauschaler Batterieverschleiß“ ist laut Hilfetext optional (leer = Verschleiß nicht bewerten), die Preisplanung behandelte „leer“ aber als „fehlt“ und meldete „Noch nicht berechenbar, es fehlt: Verschleißkosten“. Dadurch wurde nie eine Netzladung geplant. Leer zählt jetzt als 0 ct je kWh.

## [0.4.102] – 2026-11-17

### Behoben
- PV „bisher erzeugt“ am frühen Morgen: Der Tageszähler des Wechselrichters springt erst beim Aufwachen auf 0 und zeigte bis dahin den Vortagswert (z. B. 8,8 kWh um 06:53). Der Adapter übernahm ihn als „heute“ und rechnete damit die Tagesprognose („Erwartet 9,2 kWh“). Ein Zählerstand von einem früheren Kalendertag zählt jetzt als 0 kWh und wird nicht mehr in den Tageswert übernommen.

## [0.4.101] – 2026-11-17

### Geändert
- Speicher: Der Lernschritt „Netzausgleich-Wirtschaft“ liest bis zu 45 Tagesdateien und kostete jede Stunde rund 150 MB Spitze. Er läuft im Intervall jetzt nur noch etwa alle 6 Stunden (beim Start weiterhin nur, wenn das letzte Ergebnis älter als 3 Stunden ist).

## [0.4.100] – 2026-11-16

### Geändert
- Speicher: Das Batterie-Laufzeit-Lernen parste für den Netzausgleich jedes Mal alle 91 Tagesdateien der Telemetrie vollständig (gemessen +235 MB Heap, 1,9 s), obwohl nur etwa 96 Werte pro Tag gebraucht werden. Die fertigen Netzausgleich-Punkte abgeschlossener Tage (älter als 2 Tage) liegen jetzt in `learning/battery_runtime/grid_balance_days_v1.json`; nur die jüngsten Tage werden neu gelesen. Ergebnis unverändert, mit Test.

## [0.4.99] – 2026-11-16

### Hinzugefügt
- Speicher-Diagnose: Das Batterie-Laufzeit-Lernen meldet in `app.memory_json` (`learningTick`) jetzt je Abfrage (SOC, Leistung, Netzausgleich, PV/Haus, Rechnen) Dauer und Speicher. Reine Messung als Grundlage, die 660 MB Spitze des Moduls gezielt zu senken.

## [0.4.98] – 2026-11-16

### Geändert
- Speicher: Das Batterie-Laufzeit-Lernen lief stündlich und lud jedes Mal 91 Tage Rohdaten (gemessen: Heap-Spitze +660 MB, RSS bis 1,1 GB, 6 s). Es läuft im Intervall jetzt nur noch alle 6 Stunden. Das Ergebnis (Nachtbedarf, Reserve) ändert sich nur langsam, ein neuer Tag fließt spätestens 6 Stunden nach Mitternacht ein. Beim Start gilt weiter die 3-Stunden-Regel.

## [0.4.97] – 2026-11-16

### Hinzugefügt
- Speicher-Diagnose: `app.memory_json` enthält jetzt `learningTick` mit dem letzten stündlichen Lernlauf Schritt für Schritt (Dauer, Speicher, Spitzenwert RSS/Heap je Modul). Damit lässt sich zeigen, welches Lernmodul die Speicherspitze von rund 1,1 GB zur vollen Stunde verursacht. Reine Messung, keine Verhaltensänderung.

## [0.4.96] – 2026-11-15

### Geändert
- VIS Statistik: Die Karten stehen in Spalten (ab ca. 330 px Breite je Spalte) und füllen die Lücken darunter, statt in einem starren Zwei-Spalten-Raster mit Leerraum. Auf breiten Bildschirmen entstehen so bei Bedarf mehr Spalten.

## [0.4.95] – 2026-11-15

### Geändert
- VIS Statistik: Karte „Smart Meter“ kompakter. Netzbezug und Einspeisung stehen nebeneinander (auf schmalen Anzeigen untereinander), die Zählerstände heißen jetzt „Zähler erste/letzte Ablesung“, damit sie nicht mit Tagesmengen verwechselt werden.

## [0.4.94] – 2026-11-15

### Geändert
- VIS Batterie-Seite: Die Zeile „Zeitraum PV-Anteil“ entfällt. Sie blieb bei unklarer Ladequelle leer und bringt dort wenig; die Aufteilung des Verbrauchs nach PV, Netz und Batterie steht in der Statistik.

## [0.4.93] – 2026-11-15

### Behoben
- Batterie: Die Aufräumroutine beim Start löschte `addons.battery.limits` samt der Hardware-Grenzen wieder. Diese vier Datenpunkte und der Kanal sind jetzt von der Bereinigung ausgenommen, die Warnungen „has no existing object“ entfallen.

## [0.4.92] – 2026-11-15

### Behoben
- Batterie: Die Hardware-Grenzen (`addons.battery.limits.hardware_*`) werden jetzt als Objekte angelegt. Vorher schrieb 0.4.91 die Werte ohne Objekt und erzeugte im Log Warnungen „has no existing object“.

## [0.4.91] – 2026-11-15

### Behoben
- Batterie-Seite: „Nachtreserve als Ziel (gelernt)“ blieb leer, weil der Datenpunkt nicht in der Anzeige-Liste stand.
- Batterie-Seite: „Tiefster Wert, den das Gerät zulässt“ blieb leer, weil die Hardware-Grenzen (Min-/Max-SOC, Max-Lade-/Entladeleistung) nie als Datenpunkte veröffentlicht wurden (`addons.battery.limits.*`).
- Statistik: „Zeitraum PV-Anteil“ der Batterie blieb leer, sobald nur ein Zeitfenster eine gemischte/unklare Ladequelle hatte. Bis zu 25 % unklare Ladeenergie werden jetzt nach dem Verhältnis der eindeutigen Fenster verteilt, darüber bleibt der Anteil unbekannt.
- PV-Wochenansicht: Heute/Morgen zeigen die Tagesgesamtwerte (nicht mehr Teilsummen seit Start); Brightsky heute = Rest des Tages + bisher Erzeugtes.

## [0.4.90] – 2026-11-15

### Behoben
- Speicher: Die größten Verursacher kurzlebiger Objekte im Planlauf sind entschärft (laut Allokationsprofil ca. 11 GB pro 11 Minuten): Ortszeit→UTC-Umrechnung (`isoAtTimezoneLocal`) rechnet direkt statt per Minutensuche (Ergebnis für Berlin geprüft identisch, auch an Zeitumstellungstagen), Zeitgrenzen der Prognosequellen werden je Planlauf einmal berechnet, Prognose-Revisionen der Tagestelemetrie bauen ihre Basis-Zeitreihe nur einmal je Revision.

## [0.4.89] – 2026-11-15

### Geändert
- Preisgrafik: Rückblick bis 48 Stunden mit den echten Preisen (werden jetzt gespeichert) und – bei Energyforecast – der früher festgehaltenen Prognose zum Vergleich; Ansicht „Gesamter Zeitraum“ zeigt Rückblick und Vorausschau, so weit Tibber/Energyforecast liefern (bei Energyforecast-Abo mit mehr Tagen automatisch länger).
- PV-Grafik: neue Ansicht „Woche“ mit Tagessummen (EMS-Prognose, Brightsky, gemessen); Brightsky-Tagesschätzungen reichen so weit, wie der Wetterdienst liefert (bis 14 Tage).

## [0.4.88] – 2026-11-15

### Geändert
- Betriebsseite: PV-Prognose jetzt wie die Preisgrafik – Linien für EMS-Prognose (an die Anlage angepasst), Brightsky-Stundenprognose und gemessene Erzeugung, Umschalter „Heute & morgen“ / „Mit Rückblick“.
- Brightsky-Stundenkurve und Messwerte werden gespeichert (Rückblick wächst ab jetzt täglich).

## [0.4.87] – 2026-11-15

### Behoben
- Batterie-Wirkungsgrad wurde nie gelernt: Die bisherige Methode verglich Laden und Entladen innerhalb eines Kalendertags. Abends und nachts wird aber nach Mitternacht entladen, daher kamen unplausible Werte heraus und alles wurde verworfen. Neu: Wirkungsgrad aus der Gesamtbilanz mehrerer lückenloser Tage (entladen ÷ (geladen − Zunahme des Speicherinhalts laut Ladestand)). Greift, solange die Pfad-Methode keinen belastbaren Wert liefert; der Grund steht in `learning.grid_balance_economics.eta_reason_de`.
- Admin → Backup: ungültige Schaltflächenfarbe (`error`) in der Backup-Verwaltung ersetzt; der Admin hatte die Konfiguration beanstandet. „Vorhandene Backups anzeigen“ gibt die Dateiliste direkt als Meldung aus.

## [0.4.86] – 2026-11-15

### Hinzugefügt
- Diagnose: In den ersten ca. 25 Minuten nach dem Adapterstart misst der Adapter, welche Funktionen am meisten Arbeitsspeicher anfordern (Datenpunkt `app.alloc_profile_json`, alle 5 Minuten aktualisiert). Danach stoppt die Messung von selbst. Dient dazu, den wiederkehrenden Speicher-Müll (Heap-Sägezahn) gezielt zu verringern.

## [0.4.85] – 2026-11-15

### Geändert
- Backups (`.emsbackup`) werden jetzt komprimiert: ein typisches Backup schrumpft von rund 4,2 MB auf etwa 0,3 MB. Das Einlesen akzeptiert weiterhin die älteren unkomprimierten Backups. Beim Entpacken gelten feste Größenlimits (Schutz vor Zip-Bomben); Support-Pakete bleiben unverändert.

## [0.4.84] – 2026-11-15

### Behoben
- Admin → Backup: Die Backup-Verwaltung aktiviert nicht mehr den Speichern-Button (und löst damit keinen Adapter-Neustart mehr aus). Statt einer Auswahlliste gibt es jetzt Buttons: neuestes Backup herunterladen, vorhandene Backups anzeigen, ältestes löschen, alle außer den 3 neuesten löschen.

## [0.4.83] – 2026-11-15

### Hinzugefügt
- Admin → Backup: neuer Bereich „Vorhandene Backups verwalten“. Ein Backup aus der Liste wählen und **herunterladen** (Browser-Download, kein Konsolenzugang nötig), **löschen** oder **alle außer den 3 neuesten löschen** (jeweils mit Rückfrage). Gelöscht wird auch die Kopie in den Adapter-Dateien. Es werden nur eigene `.emsbackup`-Dateien akzeptiert.

## [0.4.82] – 2026-11-15

### Geändert
- Statistik: Der Vergleichstarif (Preis und Grundpreis) wird jetzt mit Verlauf gespeichert. Ändert sich der Preis (von Hand oder automatisch), gilt er ab dem Änderungstag; vergangene Tage und Monate behalten den Preis, der damals galt. Liegt ein Zeitraum über einer Änderung, wird tagesgewichtet gerechnet.

## [0.4.81] – 2026-11-15

### Hinzugefügt
- Admin → Statistik: Haken „Vergleichstarif einmal pro Woche automatisch aktualisieren“. Der Adapter liest dann den Neukunden-Durchschnittspreis von der öffentlichen Verivox-Seite, rechnet Ihren Grundpreis heraus und nutzt das als Arbeitspreis des Vergleichstarifs. Schlägt der Abruf fehl oder ist der Wert älter als 21 Tage, gilt der manuell eingetragene Preis. Standardmäßig aus.

## [0.4.80] – 2026-11-15

### Geändert
- Betriebsseite lässt sich jetzt scrollen; der Preisverlauf wird nicht mehr zusammengedrückt, sobald oben mehr Inhalt steht.
- PV-Prognose-Block kompakter (niedrigere Grafik, kleinere Überschriften).

## [0.4.79] – 2026-11-15

### Behoben
- Betriebsseite: Die PV-Grafik (Stundenwerte heute/morgen) blieb leer, weil der Datenpunkt nicht in die Ladeliste der Seite aufgenommen war.

## [0.4.78] – 2026-11-15

### Geändert
- Backup/Wiederherstellung deckt jetzt alle Einstellungen ab (Benachrichtigungen, Statistik, Energieprognose, Einspeisung, VIS, Winterbetrieb); Zugangsdaten und Tokens bleiben weiterhin ausgeschlossen. Neuer Test prüft, dass jede Admin-Einstellung erfasst oder bewusst ausgenommen ist.

### Sicherheit
- Hochgeladene Wiederherstellungsdateien werden auf maximal 32 MB begrenzt (vor dem Dekodieren geprüft).

## [0.4.77] – 2026-11-15

### Hinzugefügt
- Betriebsseite: PV-Prognose mit Grafik. Stundenbalken für heute und morgen (gelb = erwartet, grün = gemessen, Linie = jetzt), darunter ein kurzer Text. Rohwert und Anpassung stehen jetzt in den aufklappbaren Berechnungsdetails.
- Neuer State `operator.vis.pv_hourly_json` (Stundenwerte aus dem Tagesplan und den gemessenen Stundenwerten, höchstens alle 5 Minuten aktualisiert).

## [0.4.76] – 2026-11-15

### Hinzugefügt
- `app.memory_json` enthält einen Minutenverlauf (`series`: Minuten seit Start, RSS, Heap; letzte 3 Stunden), um Speichersprünge im Dauerbetrieb zeitlich zuzuordnen.

## [0.4.75] – 2026-11-15

### Behoben
- Batterie-Preisplanung blieb dauerhaft abgeschaltet („es fehlt: Wirkungsgrad"): Der Entladewirkungsgrad kam nur aus dem Lernen, das ohne ausreichend eindeutige Lade-/Entladeabläufe nie fertig wird. Ohne gelernten Wert gilt jetzt der Standard-Gesamtwirkungsgrad von 92 %; gelernte Werte haben weiterhin Vorrang.

### Geändert
- VIS: Statt „Noch kein belastbarer Lernwert" steht „92 % (Standardwert, noch nichts gelernt)"; Wirkungsgrade nach PV-/Netzladung erscheinen in Prozent.

## [0.4.74] – 2026-11-15

### Geändert
- Tagesausblick per Push enthält keinen Batterieplan-Absatz mehr (technischer, abgeschnittener Text). Er nennt Sonne heute/morgen, Batteriestand, Strompreis und Auto.

## [0.4.73] – 2026-11-15

### Behoben
- Push-Testnachricht lief nach 20 Sekunden in eine Zeitüberschreitung: Der Pushover-Adapter antwortet nicht auf Sendeaufträge, das EMS wartete darauf. Nachrichten werden jetzt ohne Warten auf eine Antwort übergeben.

## [0.4.72] – 2026-11-15

### Hinzugefügt
- Push-Nachrichten (z. B. Pushover): neuer Admin-Tab „Benachrichtigungen" mit Hauptschalter, Instanz, Testknopf und Ruhezeiten (Uhrzeiten einstellbar).
- Einzeln schaltbare Nachrichten: Tagesausblick am Morgen (Uhrzeit einstellbar), Batterie fast leer (Grenze einstellbar), Autoladung beginnt/endet, Störungen (höchstens alle 6 Stunden je Ursache, auch in Ruhezeiten).
- Neue States `notify.state_json` und `notify.last_message_de` (zuletzt gesendete Nachricht).

## [0.4.71] – 2026-11-15

### Geändert
- Arbeitsspeicher beim Start: Batterie-Lernen und Netzausgleich-Wirtschaftlichkeit rechnen beim Neustart nicht sofort neu, wenn ihr letztes Ergebnis jünger als 3 Stunden ist. Beide lasen dabei Telemetrie- und History-Daten von bis zu 90 Tagen und trieben den Speicher in wenigen Sekunden um rund 300 MB nach oben. Im normalen Lernintervall laufen sie unverändert.

## [0.4.70] – 2026-11-15

### Hinzugefügt
- Speichermessung je Modul des Start-Lernlaufs. Messung in 0.4.69: Der Speicherbedarf springt während der ersten ~8 s nach dem Start von 54 auf 238 MB Heap; der gleichzeitig startende Lernlauf (History-Abfragen bis 90 Tage) ist der Hauptverdächtige.

## [0.4.69] – 2026-11-15

### Hinzugefügt
- Speichermessung im Startschritt „ems-light runtime" je Teilschritt (Rollups, PV-Lernen, Wetter, Policy, erster Tick, Statistik). Messung in 0.4.68: Dieser Schritt hebt den Gesamtspeicher von 153 auf 626 MB.

## [0.4.68] – 2026-11-15

### Hinzugefügt
- `app.memory_json` enthält jetzt `startupPhases`: Heap- und Gesamtspeicher nach jedem Startschritt. Damit lässt sich der Startschritt finden, der den Speicherbedarf nach oben treibt (gemessen: ~570 MB schon 77 s nach dem Start).

## [0.4.67] – 2026-11-15

### Hinzugefügt
- Neuer State `app.memory_json` (alle 5 Minuten): Gesamtspeicher, JavaScript-Heap, Puffer, Spitzenwert und ein Klartext-Hinweis. Damit lässt sich klären, warum der Adapter deutlich mehr Arbeitsspeicher belegt als sein Heap erklärt.

## [0.4.66] – 2026-11-15

### Geändert
- Verständlichere Texte in der Visualisierung: „Netzausgleich" statt „GB", „Testbetrieb" statt „Dry-Run", „Sicherheit" statt „Confidence", „Vergleichszeitraum" statt „Vorzeitraum".
- Die irreführende Aussage „Mindestladung 43 % (darunter entlädt die Batterie nicht)" entfällt: Die 43 % sind das Planungsziel für das Ende der PV-Zeit, keine Entladegrenze.
- Widersprüchliche Anzeigen „Plan-Ziel" / „Ziel bei PV-Ende (Plan)" entfernt; angezeigt wird nur der erwartete Ladestand am Ende der PV-Zeit.
- Meldung bei fehlenden Eingangsdaten der Batterieplanung nennt jetzt genau, was fehlt.

## [0.4.65] – 2026-11-14

### Behoben
- PV-Profil: Der Lernstand wurde nicht an die Status-Anzeige weitergereicht (Feld fehlte in den PV-Details).

## [0.4.64] – 2026-11-14

### Behoben
- PV-Profil: Der Status-State bleibt nicht mehr leer, sondern nennt den Grund (z. B. keine Stundenwerte gefunden, erst x von 5 Tagen).

## [0.4.63] – 2026-11-14

### Neu
- **Hausbatterie über evcc steuern (optional):** Neues Admin-Feld „Batteriemodus setzen“ (`hass.0…select.evcc_battery_mode.select_option`) im Bereich „EVCC — Hausbatterie“. Ist es ausgefüllt, setzt EMS statt der Sonnen-Ladesequenz den evcc-Batteriemodus: `charge` bei geplantem Netzladen, `hold` beim Halten, sonst nichts (Normalbetrieb). Der Modus wird alle ca. 25 s erneuert (evcc setzt ihn nach 60 s selbst zurück) und beim Ende einmal auf `normal` gestellt. Steuert evcc/Tibber die Batterie gerade selbst oder liegt eine Störung vor, schreibt EMS nichts. Die Sonnen-Schreibbefehle der Ladesequenz werden in diesem Modus nur simuliert; der Netzausgleich bleibt direkt an der Sonnen.
- Kein neuer Schalter: Trockenlauf oder Live bestimmt allein der Modus des Batterie-Addons. Leeres Feld = bisheriges Verhalten.
- Neue States `addons.battery.evcc_out.*` (gewünschter und zuletzt geschriebener Modus, „würde schreiben“, Begründung).

## [0.4.62] – 2026-11-14

### Behoben
- Wallbox: Die Fahrzeuggröße wurde zwar gelesen, aber nicht an den Planer weitergereicht (fehlte in den Details des Wallbox-Beitrags). „Bis Ziel · Fahrzeugbatterie“ und der Energiebedarf aus SOC × Größe zeigen jetzt Werte statt „Fahrzeuggröße im Admin eintragen“.

## [0.4.61] – 2026-11-14

### Behoben
- Wallbox: Die Fahrzeuggröße (und max. AC-Ladeleistung) aus dem Admin-Feld „Batteriekapazität (kWh)“ im EV-Fundament wird jetzt auch für „Bis Ziel · Fahrzeugbatterie“ verwendet, wenn die Fahrzeug-Tabelle keinen Eintrag hat. Vorher kam „Fahrzeuggröße im Admin eintragen“ trotz eingetragener 77 kWh.

## [0.4.60] – 2026-11-14

### Neu
- VIS: Lernstand des PV-Profils als Zeile in der Heute-Kachel der PV-Prognose.

## [0.4.59] – 2026-11-14

### Neu
- State `learning.pv_bias.profile_status_de`: zeigt den Lernstand des PV-Stundenprofils (z. B. „erst 3 von 5 brauchbaren Tagen gelernt“).

## [0.4.58] – 2026-11-14

### Geändert
- **Netzausgleich ohne Opportunity-Sperre:** Die Sperre „Batterie später voraussichtlich wertvoller“ gilt nicht mehr für den Netzausgleich (es geht nur um den Rest von ca. 35 W). Entscheidend ist die Preisschwelle (dynamisch aus den Ersatzkosten oder fest). Anlass: Live-Befund, dass der Netzausgleich bei 37,7 ct wegen einer Opportunity-Cost von 47,1 ct zurückgestellt wurde.

## [0.4.57] – 2026-11-14

### Neu
- **Gelerntes PV-Stundenprofil:** Aus den gespeicherten Stundenwerten der PV-Leistung lernt der Adapter je Ortsstunde einen Dach-Faktor (Verschattung, Ausrichtung, Wechselrichter-Grenze) und gleicht damit die Tagesform der PV-Prognose an. Der Faktor ist der Median über bis zu 45 Tage, wird zu 1 hin gedämpft und greift erst ab 5 brauchbaren Tagen; vorher bleibt die reine Sonnenstand-Form. Die Tages-kWh ändern sich dadurch nicht, nur ihre Verteilung über den Tag.

## [0.4.56] – 2026-11-14

### Geändert
- **Netzausgleich dynamisch:** Die Preisschwelle richtet sich nach den Ersatzkosten der Batterie (plus Marge) statt nach festen 25 ct; der Admin-Wert bleibt Untergrenze. Der Netzausgleich wird nicht mehr durch die Nacht-Reserve gesperrt (er gleicht nur den kleinen Rest von ca. 35 W aus); es gelten nur Preis und das Hardware-Minimum. Der Haken im Admin zum Abschalten bleibt unverändert. Neuer Admin-Schalter „Preisschwelle dynamisch“ (Standard an): aus = nur der feste Mindeststrompreis gilt.

## [0.4.53] – 2026-11-14

### Behoben
- Statistik/Mobilität: Der Verbrenner-Vergleich je einzelner Ladung nutzt den Spritpreis des Ladetags statt des heutigen Live-Preises (Tankerkönig). Tages-, Wochen- und Monatssummen nutzten schon die Tagespreise.

## [0.4.52] – 2026-11-14

### Geändert
- Batterieseite: „Ziel bei PV-Ende (Plan)" und „Erwartet bei PV-Ende" stehen nebeneinander statt der missverständlichen „Reserve-SOC bei PV-Ende 100 %"; der gelernte Wert heißt „Nacht-Reserve (gelernt)". Das Ziel 100 % entsteht bewusst aus mehreren PV-schwachen Tagen.
- Statistik: Abdeckung mit Dezimalkomma.

## [0.4.51] – 2026-11-14

### Geändert
- Auto / Wallbox: Fehlt die Fahrzeuggröße im Admin, steht „Fahrzeuggröße im Admin eintragen"; „An der Wallbox benötigt" nutzt dann den evcc-Wert (inkl. Ladeverluste). „Verbleibend" heißt jetzt „Noch zu laden (laut evcc)".

## [0.4.50] – 2026-11-14

### Geändert
- Die Energyforecast-Auswertung nimmt die echten Tibber-Preise direkt aus der Planung, statt auf den nächsten Energyforecast-Abruf zu warten. Dadurch liegt das erste Vergleichspaar (Prognose von heute Vormittag gegen echte Sonntagspreise) sofort vor.

## [0.4.49] – 2026-11-14

### Hinzugefügt
- Energyforecast-Prognosepreise werden um den gelernten Fehler korrigiert: je Stunde und Tagestyp (Werktag, Samstag, Sonntag), getrennt nach Vorlauf (1, 2, ≥3 Tage). Erst ab 4 verglichenen Tagen aktiv; bei wenig Daten zum Tagestyp zählt das Gesamtmittel stärker; Abzug höchstens 12 ct. Der Verlauf wird 150 Tage aufbewahrt (`learning/energyforecast/bias_history_v1.json`). Die Grafik zeigt weiter die unkorrigierte frühere Prognose.
- `compare_json` enthält den Korrekturstatus; die Planungsseite nennt, ob die Korrektur aktiv ist oder wann sie startet.

## [0.4.48] – 2026-11-14

### Hinzugefügt
- Preisgrafik: Wurde ein Tag inzwischen von Tibber veröffentlicht, bleibt die früher festgehaltene Energyforecast-Prognose als dünne gepunktete Linie hinter dem echten Preis stehen („früher prognostiziert"), so sieht man die Abweichung direkt.
- Preisgrafik besser lesbar: höher, Achse eng am Preisbereich (statt viel Leerraum), Gitterlinien mit ct-Werten, Tiefst- und Höchstpreis beschriftet, Mouseover zeigt Zeit, Preis und Abweichung zur früheren Prognose.
- Planungsseite: Satz zur Energyforecast-Genauigkeit (durchschnittliche Abweichung, Anteil richtig getroffener günstigster Stunden) aus der bestehenden Auswertung.

## [0.4.47] – 2026-11-14

### Behoben
- PV-Kachel: Die Tageskorrektur („Rest des Tages × Faktor") samt Begründung wird jetzt angezeigt; die Oberfläche hatte die Datenpunkte nicht abonniert. Begründungstext mit Dezimalkomma.

## [0.4.46] – 2026-11-14

### Behoben
- Batterie-Entscheidung: Der Text nannte die Summe über 72 Stunden („2,7 kWh ab heute 14:00") samt Wunschziel 100 %. Jetzt steht dort die Ladung von heute, die Drei-Tage-Summe separat; das irreführende Ziel entfällt.

## [0.4.45] – 2026-11-14

### Behoben
- Batterie-Plan rechnet den PV-Überschuss jetzt mit dem tageskorrigierten PV-Wert (neuer Datenpunkt `learning.pv_bias.expected_today_kwh` = bisher erzeugt + Rest). Vorher zeigte die Batterieseite „lädt 2,8 kWh, Ziel 100 %", während die Planung 81 % bei PV-Ende auswies.
- Planungsseite: „PV ganzer Tag" passt jetzt zur PV-Kachel.
- Wallbox: „Aktuell zuständig" zeigt „Tibber Grid Rewards (Start und Pause durch Tibber)", wenn die Übergabe an Tibber eingerichtet ist.
- Texte: Dezimalkomma bei Temperaturen und Batterie-Reserve, „Erfassung seit" als lesbares Datum, „none" nicht mehr sichtbar, „Day-Telemetry" durch verständliche Worte ersetzt.

## [0.4.44] – 2026-11-14

### Behoben
- Batterie-Einschätzung: „Heute X kWh PV erwartet" zeigt jetzt denselben Wert wie die PV-Kachel (bisher erzeugt + Rest laut Plan) statt des unkorrigierten Modellwerts.
- Temperaturangabe als „−5 bis 5 °C" statt „-5–5 °C"; „Lern-Korrektur" statt „angewendete Korrektur".

## [0.4.43] – 2026-11-14

### Hinzugefügt
- Preisachse (Betrieb): zeigt alle bekannten Preise inkl. Energyforecast-Tage (2/6/12 Tage je nach Tarif), Prognose gestrichelt gelb mit Legende; weit entfernte Zeiten stündlich verdichtet, Tagesbeschriftung bei langem Zeitraum.
- PV-Kacheln: „erwartet" = bisher erzeugt + noch erwarteter Rest (inkl. Tageskorrektur), Hinweis „Rest des Tages × Faktor".

### Geändert
- Tibber Grid Rewards: Ist die Übergabe an Tibber eingerichtet oder das Signal aktiv, gilt die Autoladung als extern gesteuert; der Planner plant dafür keine Netz-/PV-Ladung (Start und Pause bestimmt Tibber).
- Texte der Planungsseite und der Planner-Entscheidungen in einfaches Deutsch umgeschrieben (u. a. „heute 11:45" statt Datum mit Jahr, keine internen Begriffe).

## [0.4.42] – 2026-11-14

### Geändert
- PV-Korrektur im Tagesverlauf: zusätzlich zur Tagessumme zählt der Ertrag der letzten Stunde (50 %, aus gemerkten Zählerständen; nach Neustart erst nach ~1 h verfügbar). Toleranz 8 % statt 3 %.

## [0.4.41] – 2026-11-14

### Behoben
- PV-Tagesverlauf (15-Min-Form): Bright-Sky-Stundenwerte (Einstrahlung/Solar-Schätzung) gelten für die Stunde **vor** dem Zeitstempel. Der Verlauf lag bisher eine Stunde zu spät (Spitze ~14 Uhr statt ~13 Uhr, PV-Ertrag noch nach Sonnenuntergang geplant). Verifiziert gegen Ist-Ertrag und Sonnenscheindauer.

## [0.4.40] – 2026-11-14

### Behoben
- Preisslots: die laufende Viertelstunde bleibt im Plan (Preis „jetzt" fehlte, weil der Slot-Start vor dem aktuellen Zeitpunkt lag).

## [0.4.39] – 2026-11-14

### Behoben
- Power-Rollup: kein History-Backfill für die EMS-eigene Wallbox-Ladeleistung mehr (Log-Warnung „History query: 0 rows … 180× leer").

## [0.4.38] – 2026-11-14

### Hinzugefügt
- States `learning.pv_bias.intraday_factor` und `intraday_status_de`: zeigen die PV-Korrektur im Tagesverlauf (die Planner-JSON-States mit den Details werden vom Surface-Cleanup bewusst entfernt).

### Behoben
- Hauslast-Lernen: History-Abfrage der Wallbox-Ladeleistung entfernt (0 Zeilen, 180 leere Abfragen, Warnung im Log); es zählt nur noch der eigene Stunden-Rollup.

## [0.4.37] – 2026-11-14

### Geändert
- Stunden-Rollup (power_rollup) schreibt zusätzlich die EVCC-Wallbox-Ladeleistung mit; das Hauslast-Lernen rechnet daraus die Autoladung der Vergangenheit heraus (Vorrang vor History).

## [0.4.36] – 2026-11-14

### Behoben
- Planungsseite: Tage, deren Preise nur aus der Energyforecast-Prognose stammen, standen als „vollständig veröffentlicht". Jetzt „Prognose (Energyforecast), noch nicht veröffentlicht" bzw. „teilweise veröffentlicht, Rest Prognose".

### Geändert
- Hauslast-Lernen: historische Wallbox-Ladeleistung (stündlicher Mittelwert aus der History, falls der Datenpunkt dort geloggt wird) wird aus den Hauslast-Samples herausgerechnet.

## [0.4.35] – 2026-11-14

### Geändert
- Hauslast-Lernen: Profilwerte (Jahreszeit/Wochentag/Segment) nutzen den Median statt des Mittelwerts. Einzelne Tage mit Wallbox-/Heizstab-/Batterieladung in der Historie überhöhten z. B. den Samstag-Mittag (3258 W) und damit den geplanten Hausverbrauch.

## [0.4.34] – 2026-11-14

### Hinzugefügt
- PV-Prognose-Korrektur im Tagesverlauf: Der Rest des heutigen PV-Verlaufs wird mit dem Verhältnis Ist-Ertrag/erwartet (seit Tagesbeginn, Gewicht steigt mit der erwarteten Energie, Faktor 0,25–1,25) skaliert. Details in `pv_forecast`-Beitrag (`intradayFactor` …).

### Geändert
- Admin: Überschrift „Tibber Preis-Prognose-Lernen“.

## [0.4.33] – 2026-11-14

### Added

- Energyforecast (energyforecast.de) direkt im Adapter: Im Admin (Learning-Tab) „Energyforecast-Abruf aktiv“ und API-Token (verschlüsselt gespeichert, nie im Log). Der Adapter ruft die Strompreis-Prognose (Viertelstunden, `total_ct_kwh`) alle 6 Stunden selbst ab; der Tarif (Free 2 / Pro 6 / Business 12 Tage) wird aus der Antwort erkannt. Fehler/Tageslimit führen zu Wartezeit statt Dauerabrufen; ein Zwischenspeicher in `learning/energyforecast/` hält die letzten Daten.
- Preisquelle: Tibber-Preise haben Vorrang, Energyforecast füllt nur Zeiten ohne Tibber-Preis auf (Prognose-Slots tragen `origin: "forecast"`); ohne Tibber liefert Energyforecast die Preise.
- Festhalten und Lernen: Jeder geänderte Prognosestand wird mit Zeitpunkt gespeichert und später gegen den echten Preis (`price_origin: "market"`) verglichen — Fehler/Bias je Vorlauf (Tage), Spreizung und Trefferquote der 16 günstigsten Viertelstunden (`learning.energyforecast.compare_json`).

## [0.4.32] – 2026-11-14

### Fixed

- PV-Quellenvergleich: Fehlende Ist-Werte vergangener Tage kommen aus dem Energie-Tages-Rollup (wie bei der Bias-Paarbildung). Der 23:58-Snapshot greift bei stündlichem Lernintervall meist nicht, dadurch blieb `compare_json` leer.

## [0.4.31] – 2026-11-13

### Fixed

- PV-Zweitquellen-Guard: Für „heute“ wird nur noch der zur Freeze-Zeit eingefrorene Zweitquellen-Wert verwendet. Der Live-Tageswert (BrightSky `daily.00`) schrumpft im Tagesverlauf auf den Resttag und hatte abends `corrected_today_kwh` fälschlich auf 1,35 kWh gesetzt. Ohne eingefrorenen Wert greift der Guard für heute nicht.

## [0.4.30] – 2026-11-13

### Added

- PV-Zweitquelle (Standard: BrightSky `daily.00/01.solar_estimate`, in Admin änderbar): wird zur Freeze-Zeit eingefroren und in `pv_bias_daily_v1.json` neben Hauptforecast und Ist abgelegt. `learning.pv_bias.compare_json` zeigt mittleren Fehler und Bias je Quelle.
- Guard: Ist das Bias-Modell schwach belegt (Confidence < 60 % oder < 5 gültige Tage in 14d) und liegt der korrigierte Hauptforecast mehr als 25 % über der Zweitquelle, rechnet die Planung mit dem niedrigeren Wert (`corrected_*_kwh`; Status in `learning.pv_bias.guard_status`, abschaltbar in Admin). Nur Dryrun-sichere Planungswerte, keine Geräte-Writes.

## [0.4.29] – 2026-11-12

### Fixed

- Wallbox-Status: „Ziel erreicht“ wird nur noch angezeigt, wenn wirklich kein Ladebedarf besteht. Bei extern geführter Ladung (EVCC) oder nicht verbundenem Fahrzeug mit offenem Bedarf erscheint stattdessen „Keine EMS-Ladeplanung“ (VIS: „Extern“).

## [0.4.28] – 2026-11-12

### Fixed

- Die Statistik rechnet die Zählerdifferenz einer längeren Adapter-Pause (mehr als 30 Minuten seit der letzten Ablesung) nicht mehr dem laufenden Tag zu. Nach einem langen Stillstand erschien sonst der gesamte Zählerzuwachs als Tages- und Monatsverbrauch, einschließlich falschem Tarifvergleich. Die Pause wird in der Statistik vermerkt, der Zählerstand dient nur als neuer Ausgangswert.

## [0.4.27] – 2026-09-27

### Fixed

- Der Speicherbericht zählt jetzt sowohl die temporären EMS-Laufzeitdateien als auch die dauerhaften Instanzdateien, einschließlich der Tages-Telemetrie im Learning-Ordner. Bisherige Wachstumswerte werden nach der Korrektur neu aufgebaut, damit der zusätzliche Datenbestand nicht fälschlich als Tageswachstum gilt.

## [0.4.26] – 2026-09-27

### Fixed

- Restore-Validierung und Wiederherstellung kennen jetzt alle vom Backup exportierten Learning-Dateien, einschließlich Klima-Lernen, Tagesauswertung, Wirtschaftlichkeit und KI-Override-Ledger. Ein durchgängiger Export-/Restore-Test prüft sämtliche Dateizuordnungen.

## [0.4.25] – 2026-09-27

### Fixed

- Vollständige Sicherungen erlauben wachsende Learning- und Statistikdaten bis 8 MiB je Datei. Die Statistik liegt nur noch in `selected_state_data.json`, damit das Backup die Historie nicht doppelt speichert. Das Gesamtsicherungslimit beträgt 32 MiB; Wiederherstellung prüft dieselben Grenzen.

## [0.4.24] – 2026-09-27

### Changed

- Statistik dauerhaft in prüfsummengesicherten Monatsdateien mit atomarem Index gespeichert. Die ursprüngliche v1-Datei bleibt einschließlich Migrationssicherung erhalten. Alte Tage werden nicht automatisch gelöscht; Monatsdateien werden bedarfsgerecht geladen. Backup, Restore, manuelle Korrekturen und Auswertungen verwenden das aktive Archiv.
- 32 feste Statistik-Datenpunkte ergänzen die JSON-Ansichten: Tages-/Zeitraumenergien sowie gemessener Batterie-Tiefststand mit Zeitpunkt. Kein wachsender Datenpunktbaum und keine InfluxDB erforderlich.
- Smart-Meter-Ansicht zeigt gespeicherte Ablesungen, Vorperiodenwerte und Änderungen in kWh und Prozent. Netzbezug erscheint rot, Einspeisung grün. Laufende Zeiträume werden ausdrücklich als nicht uhrzeitgleich mit abgeschlossenen Vortagen gekennzeichnet.
- Kompaktere Statistik mit zweispaltigen Karten, gemeinsamen Überschriften und Kennzahlen sowie aufklappbaren Eingaben. Klima und Heizstab zeigen bei Aus/Winter einen kompakten Zustand mit vorhandenen Messwerten.
- Batterie erklärt den erwarteten Ladezustand bei PV-Ende aus dem gemeinsamen Plan. Gemessene Ladung, geplante Fenster, Eigenverbrauchsregelung und Nachtreserve sind getrennt. Fehlende Lernwerte werden nicht als vorhandene Messwerte ausgegeben.
- Wallbox zeigt Energie bis zum Ladeziel aus Fahrzeugkapazität und SOC, mit gesondertem Ladeverlustbedarf bei bekanntem Wirkungsgrad. Externe Steuerung durch EVCC/Tibber wird ohne konkurrierenden EMS-Ladeplan dargestellt.
- Rollierende 72 Stunden berücksichtigen angebrochene Zeitabschnitte anteilig. Teilzeiträume und verfügbare Ganztagesprognosen sind gekennzeichnet. Preise der nächsten Stunde erscheinen in Viertelstundenabschnitten mit den Diagrammfarben.

### Fixed

- Beschädigte oder unbekannte Statistikversionen führen nicht mehr stillschweigend zu leerer Historie. Tageswechsel erhalten kumulative Zählerbaselines; nicht exakt beobachtete Tagesgrenzen bleiben vorläufig.
- Planfenster werden nicht als tatsächlich laufende Ladung ausgegeben. Ausgeschaltete Klima-/Heizstabsteuerung und Heizsaison haben Vorrang vor Bedarfsbeschreibungen und pausieren das zugehörige Lernen.
- Negative Stromkosten und abgerechnete Rewards-Gutschriften werden ohne Nullbegrenzung bilanziert; geschätzte Rewards werden nicht vorzeitig abgezogen.
- Saisonsteuerung liest konfigurierte Fremd-Datenpunkte korrekt und behält bei Ausfall den letzten bestätigten Zustand.

## [0.4.23] – 2026-09-26

### Fixed

- Ältere Lade-Tagesmengen aus der bereits vorhandenen EMS-Statistik werden in Monats- und Jahreswerten wieder sichtbar, wenn für den Tag noch keine Viertelstunden-Ladeenergie vorliegt. Die Monatsansicht zeigt solche Tagesmengen separat ohne erfundene Sitzungsuhrzeiten oder Kosten.
- Fehlen bei einem gemessenen Ladeabschnitt zeitgleiche Preise, PV- oder Hausdaten, bleiben seine gemessenen kWh und die Ladezeit erhalten. Nur PV-Anteil und Geldbetrag bleiben offen; Summen mit fehlenden Beträgen werden nicht als Null ausgewiesen.

## [0.4.22] – 2026-09-26

### Changed

- Jahres- und Quartalsauswahl zeigen jetzt Monatszeilen mit Netzbezug, Haus-Tarifvorteil, geladener Autoenergie und Mobilitätsvergleich, statt sämtliche Ladeabschnitte aufzulisten. Ein Klick auf den Monat öffnet die Detailansicht seiner gemessenen Ladevorgänge.
- Jeder Monatswert verwendet seinen eigenen belegten Zeitraum. Fehlende Daten bleiben als unbekannt erkennbar, unvollständige Abrechnungen als vorläufig.

## [0.4.21] – 2026-09-26

### Fixed

- Hausersparnis wird für alle auswählbaren Zeiträume aus zusammengehörigem Tibber-Verbrauch und Kosten berechnet; Monatswerte und Tageswerte werden ohne Doppelzählung kombiniert. Nicht belegte Monate werden gekennzeichnet und leere Tibber-Felder nicht als Nullbeträge behandelt.
- Der vorläufige Mobilitätsvergleich verwendet zeitgleiche EMS-Viertelstundenwerte für Wallboxladung, Hausverbrauch, PV, Einspeisung und Tibber-Preis. Fehlende Messwerte bleiben offen; der Vergleich wird erst nach dem Zeitraum und den einschlägigen Abrechnungen endgültig.
- Die Statistik zeigt EMS-Ladeabschnitte mit Energie, direktem PV-Anteil, Dauer, rechnerischen Kosten und Verbrennervergleich. EVCC-Ladehistorie wird nicht als Statistikquelle verwendet.

## [0.4.20] – 2026-09-26

### Fixed

- Der Hausvergleich zeigt für den laufenden Monat wieder einen vorläufigen Tibber-gegen-Festtarif-Wert, wenn Tibber Monatsenergie und Monatskosten zusammen liefert. Bei abweichender Smart-Meter-Menge erscheinen beide Messmengen getrennt; der Festtarif wird auf Tibbers Menge berechnet.
- Einspeisevergütung wird für den gewählten Zeitraum aus der Smart-Meter-Einspeisung und dem konfigurierten Vergütungssatz berechnet.
- Die Mobilitätskarte zeigt bei fehlender genauer Ladequellen-Zuordnung eine ausdrücklich gekennzeichnete Kostenschätzung aus gemessener Wallboxenergie, PV-Anteil, Einspeisevergütung und mittlerem Tibber-Preis. Sie zieht nicht abgerechnete Grid Rewards nicht als gesicherte Gutschrift ab und lässt unbekannte Batterieanteile offen.

## [0.4.19] – 2026-09-26

### Fixed

- Wenn Klima auf „Aus“ steht und das Gerätefeedback „aus“ meldet, wird eine alte Laufzeit-Session geschlossen. Die Tageslaufzeit läuft damit nicht mehr trotz ausgeschaltetem Gerät weiter. Die Messwerte des gemeinsamen Außengeräts bleiben unverändert.

## [0.4.18] – 2026-09-26

### Fixed

- EVCC-`hold` und `holdcharge` bei Sonnen-Modus 1 werden beim Start als externe Steuerung erkannt. Das EMS setzt keinen dauerhaften Fremdsteuerungsfehler und schreibt keine eigenen Sonnen-Sollwerte, solange Modus 1 ohne EMS-Steuerhoheit aktiv ist. Nach EVCC-Freigabe und Rückkehr in Modus 2 kann die normale Planung wieder übernehmen.

## [0.4.17] – 2026-09-26

### Fixed

- Die drei neuen Laufzeit-States der Batterie-Preisbrücke werden vor dem ersten Zugriff angelegt und bleiben bei der Oberflächenbereinigung erhalten. Dadurch entfallen die entsprechenden Objektwarnungen beim Start.

## [0.4.16] – 2026-09-26

### Changed

- Der 72-Stunden-Ausblick benennt den SOC vor PV-Beginn, bei PV-Ende und um Mitternacht; fehlende Prognosewerte bleiben unbekannt.
- Die Statistik zeigt Energieflüsse, Bilanzgrenzen und fehlende Messwerte verständlicher. Mobilität verwendet dieselbe gemessene Autoladung wie die Energiebilanz; widersprüchliche Kostenvergleiche bleiben offen.
- Die Batterieplanung prüft bei veröffentlichten dynamischen Preisen Netto-PV-Überschuss, Nachtbedarf, Ladeverluste und Verschleiß, bevor sie eine Teil-Netzladung vor einer Hochpreisphase einplant. Der Ziel-SOC wird an die Sonnen-Laufzeitsteuerung übergeben; ein geplanter Batterie-Hold schreibt im manuellen Modus den Entlade-Sollwert null, prüft die Rückmeldung und stellt anschließend den Eigenverbrauch wieder her. Netzausgleich und EV-Konflikte bleiben vorrangig gesperrt.

## [0.4.14] – 2026-09-19

### Added

- Grid-Rewards-Monatsabrechnungen und manuelle Schnelllader-Rechnungen können nun über verständliche Formulare direkt im VIS-Tab „Statistik“ erfasst werden; der errechnete Schnellladepreis je kWh wird sofort angezeigt.
- Neuberechnung sowie das Zurücksetzen des heutigen Tages oder eines ausgewählten Monats sind ebenfalls in der VIS verfügbar. Löschende Aktionen verlangen eine Sicherheitsbestätigung.

### Changed

- Die bisherigen JSON-Anweisungen im Admin-Bereich wurden durch einen Verweis auf die VIS ersetzt. Für Abrechnungen und Nachträge ist kein Admin-Zugriff mehr nötig.

## [0.4.13] – 2026-09-19

### Fixed

- Der Sieben-Tage-Preisausblick liest konfigurierte Tibber-JSON-States nun korrekt als fremde ioBroker-States; veröffentlichte Tibber-Preise erscheinen dadurch wieder verbindlich im Horizont.
- Zeitgleiche Tibber-Endpreise und SMARD-Börsenpreise werden über 180 Tage als Vergleichspaare gespeichert. Der daraus robust gelernte Endpreisaufschlag wird für Tag 3–7 verwendet und zusammen mit den übrigen Lerndaten gesichert.
- Anzahl und Schwankung der verwendeten Vergleichswerte werden als Diagnosewerte veröffentlicht; die Benutzerbegründung nennt den tatsächlich gelernten Aufschlag statt nur ein allgemeines SMARD-Muster.

## [0.4.12] – 2026-09-19

### Fixed

- Ein aktuell als `Manual` oder unbekannt gemeldeter Sonnen-Betriebsmodus friert die 72-Stunden-SOC-Projektion nicht mehr ein. Nach dem laufenden Slot nimmt die Prognose wieder Eigenverbrauch an; nur ein ausdrücklicher Benutzer-Hold sperrt auch zukünftige Slots.

## [0.4.11] – 2026-09-19

### Fixed

- Der geöffnete Bereich `Berechnungsdetails` auf der Betriebsseite bleibt bei der regelmäßigen Live-Aktualisierung geöffnet und klappt nicht mehr nach etwa fünf Sekunden selbstständig zu.

## [0.4.10] – 2026-09-19

### Fixed

- Ein aus EVCC-Telemetrie zusammengeführter `batteryMode=hold` wird nicht mehr fälschlich als ausdrücklicher, dauerhafter Benutzer-Hold behandelt.
- Die 72-Stunden-SOC-Projektion nimmt nach einem vorübergehenden EVCC-Hold wieder Eigenverbrauch an und sinkt bei nächtlichem Hausbedarf realistisch unter 100 %, während echte Benutzer-Holds weiterhin respektiert werden.

## [0.4.9] – 2026-09-19

### Fixed

- Vorübergehende eigene EMS-Batteriehoheit beziehungsweise ein aktueller EV-Hold sperren nicht mehr die passive Eigenverbrauchsprojektion aller zukünftigen 72-Stunden-Slots; ein ausdrücklicher Benutzer-Hold bleibt weiterhin gesperrt.
- Ein zeitlich aktuelles Wallbox-Planfenster wird ohne bestätigte EVCC-Ladung als freigegeben/geplant und nicht mehr fälschlich als laufende Fahrzeugladung bezeichnet.

## [0.4.8] – 2026-09-19

### Fixed

- Ein nur aktuell aktiver EV-/Grid-Rewards-Batterie-Hold friert die SOC-Projektion nicht mehr für den gesamten 72-Stunden-Horizont ein; der laufende Slot bleibt weiterhin sicher gesperrt.
- Reale EVCC-Ladung wird in der EMS-Einschätzung auch bei einem kurz verzögerten Plan-Snapshot als aktiv gemeldet.
- Wallbox-Planfenster zeigen die Ladeleistung positiv und verständlich statt als signierten Rohwert.
- Die Klima-Tagesübersicht zeigt `KÜHLEN`, `HEIZEN` oder `ENTFEUCHTEN` nur bei tatsächlich laufendem Gerät.

## [0.4.4] – 2026-09-14

### Fixed

- Gemischte PV-, Hauslast- und Tarifintervalle werden für den gemeinsamen Planner auf genau ein lückenloses 15-Minuten-Raster projiziert; überlappende Mehrstunden-Segmente zählen nicht mehr als zusätzliche Planzeit oder Energie.
- Live-PV und Live-Hauslast überschreiben weiterhin ausschließlich den aktuellen Viertelstunden-Slot.
- 72-Stunden-Abdeckung, Planner-Bilanz, Batterieprojektion und Geräteallokation verwenden dieselbe korrigierte Zeitachse.


## [0.4.3] – 2026-09-14

### Changed

- Der Netzausgleich regelt wieder die tatsächlich gemessene gesamte Hauslast bis zur zentral wirtschaftlich und technisch erlaubten Entladegrenze; laufende Verbraucher werden nicht mehr künstlich herausgerechnet.
- Die einzelnen Batterie-Freigaben und festen SOC-Böden für Heizstab, Klima und Wallbox wurden durch einen gemeinsamen Automatik-Schalter ersetzt.
- Die Verbraucherplanung verwendet die zentrale Netzausgleichs-Leistungsgrenze; SOC-Schutz und Entladefreigabe kommen aus der dynamischen Nachtreserve, Preis-/Opportunity-Bewertung und dem Hardware-Minimum.

### Fixed

- Ein mit PV gestarteter Heizstab verursacht bei kurzen PV-Einbrüchen nicht mehr deshalb Netzbezug, weil seine Leistung aus der Netzausgleichslast entfernt wird.
- Alte gespeicherte Verbraucher-Haken, SOC-Böden und das separate 2-kW-Verbraucherbudget können die neue Automatik nicht unbemerkt wieder überschreiben.

## [0.4.2] – 2026-09-14

### Fixed

- Gültiges ioBroker-`confirm`-Objekt für die LIVE-Schaltfläche in der Admin-jsonConfig.
- Price-Learning-States `avg_price_90d`, `volatility_30d` und `coverage_pct` bleiben bei der Oberflächenbereinigung erhalten und erzeugen keine Warnungen wegen fehlender Objekte mehr.

## [0.4.1] – 2026-09-13

### Changed

- Add-on-Modi sind auf jeder Fachseite und im Admin eindeutig als `Aus`, `Dry-run` oder `Live` sichtbar und weiterhin ohne Adapterneustart schaltbar.
- Der Tibber-Preisgraph zeigt standardmäßig die nächsten zwölf Stunden größer an; der gesamte verfügbare Zeitraum ist per Umschalter erreichbar.
- Planung, Heizstab, Klima und Auto/Wallbox wurden aus Nutzersicht verdichtet: weniger Scrollen, verständliche Lauf-/Restzeitangaben, ein gemeinsamer Klima-Leistungswert und klare Ladehoheit zwischen EMS und Grid Rewards.
- Technische Klima-Lerntexte und die wiederholte Außengeräte-Kombinationsstatistik wurden aus den normalen Ansichten entfernt.

### Fixed

- Historische Nachtmessungen mit fälschlich gespeicherter voller Batterieentladung werden auf den tatsächlich konfigurierten Netzausgleichs-Offset begrenzt; der reale 3,6-kWh-Nachtfall ergibt damit rund 3,3 kWh statt 1,6 kWh.
- Die elektrische Leistung des gemeinsamen Klima-Außengeräts wird ausschließlich über den dafür gemessenen Gerätekanal ermittelt und nur einmal als Systemverbrauch dargestellt.
- Der Wallbox-Status behauptet keine Tibber-Übergabe mehr: Er zeigt eindeutig `Grid Rewards aktiv`, `EMS steuert`, `Ladeziel erreicht`, `nicht angesteckt` oder `keine Ladung aktiv`.

## [0.4.0] – 2026-09-13

### Added

- Reale Smart-Meter-Kachel und Zählerabgleich über Netzbezug 1.8.0, Einspeisung 2.8.0 und Live-Netzleistung.
- Sichtbarer Speicherbericht mit Datenarten, Haltezeiten, freiem Speicher, Wachstumsrate und belastbarer Hochrechnung erst nach drei Messtagen.
- Direkte Schnelllader-Eingabemaske sowie Batterieanzeige und grafischer Sieben-Tage-Preis-/PV-Ausblick.

### Changed

- Pro Add-on gibt es nur noch einen unmittelbaren Laufzeit-Umschalter; `Aus`, `Dry-run` und `Live` werden ohne Speichern der Native-Konfiguration und ohne Adapterneustart übernommen.
- Planung zeigt die 72-Stunden-Abdeckung getrennt für Zeitachse, PV, Hausverbrauch und Preise; unbekannte Werte bleiben unbekannt.
- Statistik verwendet genau den gewählten Zeitraum und wiederholt Auto-Ladevergleich, Reserveprüfung und Sieben-Tage-Ausblick nicht mehr.
- Klima weist die Leistung eines gemeinsamen Außengeräts nur einmal aus; sichtbare technische Begriffe wurden weiter ins Deutsche übersetzt.

### Fixed

- Nachtverbrauch zieht beim Netzausgleich nur dessen zusätzliche Ausgleichsenergie ab. Historische Telemetrie wird beim Lesen korrigiert; 25 W über 12 Stunden ergeben 0,3 kWh statt mehrerer kWh.
- Ungültige oder schnell aufeinanderfolgende Moduswechsel werden sicher serialisiert; beim Wechsel von Live auf Dry-run werden EMS-Aktionen kontrolliert beendet.

## [0.3.1] – 2026-09-13

### Fixed

- Doppelten Block „Laufzeitmodi – ohne Adapterneustart“ aus dem Global-Tab entfernt. Die vorhandenen globalen und Add-on-Modusschalter bleiben die einzigen Konfigurationsfelder; die Laufzeit-States können weiterhin ohne Adapterneustart umgeschaltet werden.

## [0.3.0] – 2026-09-13

### Added

- Laufzeitumschaltung des globalen Modus ohne Native-Config-Schreibzugriff und ohne Adapterneustart; Admin-Bedienung mit bestätigter Rückmeldung.
- Optionaler externer Winterbetrieb: Klima und Heizstab werden sicher aus Planung und Geräte-Writes genommen; der letzte bestätigte Zustand bleibt bei Quellenausfall erhalten.
- Erklärter Pauschalwert für Batterieverschleiß sowie Admin-Übersicht für Speicher und unterschiedliche Aufbewahrungsfristen.
- Eigene Seite „Planung / 72 Stunden“, gegliederte PV-Rohwert-/Bias-Anzeige und verständlicher Sieben-Tage-PV-/Preisausblick.

### Changed

- Tab-Reihenfolge auf die morgendliche Schnellübersicht ausgerichtet; Statistik steht am Ende, Netzausgleich ist in die Batterieseite integriert.
- Statistik zeigt genau den gewählten Zeitraum statt „Heute“ doppelt; Schnellader-Eingabe nur bei offenen Vorgängen.
- Auto-Ladevergleich zieht Grid Rewards ab und berücksichtigt Einspeisevergütung, Batterieverluste und optionalen Verschleiß.
- Policy- und Ladeauftragsfelder wurden fachlich nach Global, Tarif und Wallbox verschoben; Plan-Vergleich wurde entfernt.
- Technische Begriffe in den normalen Batterie-, Planungs- und Statistikansichten durch deutsche Erklärungen ersetzt.

### Removed

- Normale VIS-Kacheln für Tagesbewertung, pauschale Wirtschaftlichkeit und theoretischen Vergleich „ohne EMS“.
- Eigenständige Admin-Tabs „Policy“, „Intent“ und „Plan-Vergleich“ sowie der separate VIS-Tab „Grid Balance“.

## [0.2.28] – 2026-09-12

### Added

- Betrieb und Auto/Wallbox heben Tibber Grid Rewards als eigenes Banner hervor: aktiv, Übergabe wartet/läuft, eingerichtet/bereit oder gesperrt.
- Auto/Wallbox fasst den aktuellen Tibber-Status, vorläufige beziehungsweise bestätigte Rewards, heutigen Auto-Netzbezug und erfasste Kosten sowie die Schnellladeanteile aus Sonnen-Batterie und PV/lokal in Alltagssprache zusammen. Abgeleitete Beträge werden ehrlich als `Netzstromwert` statt als gemessene PV-/Batteriekosten bezeichnet.

### Changed

- Die im EV-Fundament konfigurierte Grid-Rewards-Aktiv-Zuordnung ist jetzt die gemeinsame Quelle für EV-Modell, Batterie-Hold, Statistik und VIS; die ältere Wallbox-Zuordnung bleibt als kompatibler Fallback erhalten.
- Die „Warum?“-Blöcke der Geräteansichten zeigen kurze Planentscheidungen und verständliche Bezeichnungen statt langer interner Unified-Plan-Diagnosezeilen.

### Fixed

- Die Startbereinigung leitet ihren Schutz nun direkt aus dem öffentlichen EV-Fundament-Vertrag ab. Dadurch werden `grid_rewards_active` sowie `tibber_now_handoff_enabled`, `tibber_now_handoff_status` und `tibber_now_handoff_due_at` nicht mehr gelöscht und anschließend ohne Objekt beschrieben.
- Ein historischer EV-Zielwert `0` wird in Einschätzung, 72-Stunden-Ausblick und Auto-Seite als „nicht gesetzt“ beziehungsweise „extern verwaltet“ behandelt und nicht mehr als erreichtes `0 %`-Ziel ausgegeben.

## [0.2.27] – 2026-09-12

### Added

- Nachtreserve-Einzelbefunde mit Start-/Tief-SOC, Brutto-/Netto-kWh, Grid-Balance-Abzug, Recency-Gewicht und Ausschlussgrund; separater Median und expliziter `recency_weighted_average`-Schätzer.
- Maschinenlesbarer rollierender `operator.outlook_72h.json` samt deutscher Kurzsicht für Betrieb-VIS und spätere lokale App-Clients.
- Hersteller-/Geräteprofil-Katalog aus den tatsächlich kompilierten Batterie-, Klima-, EVCC- und Heizstab-Templates.
- Energetische Tages-, Monats- und Zeitraumstatistik mit Eigenverbrauch, Autarkie, Netzbezug/-einspeisung, Batterieflüssen und gemessenen PV-Anteilen von Heizstab, Wallbox und Klima; EVCC-Schnell/`now` weist Sonnen-Batterie, Netz und PV/lokal separat aus; nicht messbarer Nutzen bleibt unmonetarisiert.
- Read-only App-Core-Vertrag und lokaler `app.core_snapshot_json` für Planner, Profile, Geräte, Learning, Statistik, Datenqualität und Safety-Diagnose.
- Eng gegatete passive Batteriebrücke für Soft-Heizstab bei expliziter Policy, thermischer Lücke, geschützter Reserve und günstiger PV-Recovery.

### Changed

- Day-Telemetry hält nur heute und gestern im Runtime-RAM, weiterhin 90 Tage als atomare Tagesdateien auf SSD.
- Konkrete Retention: Wetter/PV-Bias 120 Tage, Energy Daily 730 Tage, Statistik/Economics 3.660 Tage; offene Ladebelege bleiben erhalten.
- Shadow Engine `shadow_v4` führt den kontrafaktischen Batterie-SOC über Mitternacht fort; Economics bucht bei Modellwechsel reproduzierbar neu.
- KI-`defer_tomorrow` bleibt im Compare beratend und besitzt keinen versteckten Rückkanal mehr in den produktiven Unified Plan.
- VIS in sieben klare Bereiche gegliedert: Betrieb, Statistik, Batterie, Heizstab/Wärme, Klima, Auto/Wallbox und Grid Balance; jede Geräteseite zeigt Ist-Zustand, Learning, nächste Aktion und Begründung.
- Ist Grid Rewards über Fahrzeug oder Wallbox eingerichtet, setzt EMS nach einer echten Ansteckkante und der konfigurierten Wartezeit EVCC einmalig auf Schnell/`now`; das aktuelle Rewards-Aktivsignal ist dafür keine Voraussetzung. Normaler EMS-PV-/min+PV-Dispatch bleibt während dieser Übergabe zurückgenommen.
- Teststarter verwendet standardmäßig `Europe/Berlin`, damit lokale Kalender-/DST-Verträge auf UTC-CI-Hosts reproduzierbar bleiben.

### Fixed

- Die konfigurierte Tibber-Wartezeit konnte bislang nie zu Schnell/`now` führen, sobald der Planner PV/min+PV anforderte; zusätzlich blockierte das allgemeine EVCC-Feature-Gate den vorbereiteten Write. Die eng begrenzte Plug-in-Übergabe besitzt nun einen eigenen `now`-only Vertrag mit Feedback, Retry, Absteck-Abbruch und Fail-safe.

### Safety

- Keine direkte Wallbox-/go-e-Schreibstrecke und keine allgemeine LIVE-Batterieentladung. Die neue automatische Freigabe ist ausschließlich der einmalige EVCC-Button `control.now` nach expliziter Grid-Rewards-Konfiguration; Fault, Restore, Governance, Add-on-Freigabe, EVCC-Readiness und Feedback bleiben maßgeblich.
- Planner-Budget und Economics können Batterie-Netzladen, EVCC-`now`/Schnellladen, Hold, Fault oder Restore nicht öffnen; eine fehlende Verbraucher-Batteriefreigabe bleibt `null` und wird sicher geschlossen behandelt.

## [0.2.10] – 2026-08-30

### Fixed

- **Nachtbrücke-Methode:** `fixed_clock` / Astro nur noch Fallback, wenn PV-/Batterie-Brücken keine belastbaren Nächte liefern — nie mehr über Nachtanzahl-Dominanz. Keine feste 22–06-Erweiterung mehr (nur Astro, falls aktiv). `avg_night_load_w` aus `predicted_night_consumption_kwh / bridge_hours` abgeleitet.

---

## [0.2.9] – 2026-08-30

### Fixed

- **Nachtreserve-Learning:** `predicted_night_consumption_kwh` (Planner-Boden) nicht mehr nur Hauslast-Integration — pro Nachtfenster `max(Hauslast, Batterie-Entladeintegration, SOC-Delta×Kapazität)`, Beobachtung erweitert um Uhr-/Astro-Hülle. Ladenächte (SOC steigt) und extreme EV-/Sonderlasten werden ausgefiltert bzw. auf den Batteriebedarf begrenzt. Kein neuer pauschaler Sicherheitsaufschlag.

---

## [0.2.8] – 2026-08-30

### Added

- **Block A — Daily Evaluator:** retrospektive Findings/Scores je Domäne, diagnostischer `learning_state_v1.json` (u. a. `thermalPriceTimingScore`, `batteryReserveAccuracyPct`); Backup-Inventar; Learning-Tick-Verdrahtung.
- **Block B — Learned Planner:** zentrales Learning Gate; Thermal-Opportunity-Kalibrierung und restriktivere Battery-Opportunity-Marge aus Block-A-Metriken; Explainability-States `planner.learning.thermal_explanation` / `battery_explanation` (`baselineDecision` / `adjustedDecision` / `changedByLearning`).

### Changed

- **Day Telemetry Persistenz:** `forecastSnapshots` speichern Preis-/PV-Horizonte als Basis-Revisionen + kleine Deltas (`forecastRevisions`); Rehydrate beim Lesen für Point-in-Time; alte Tagesdateien weiterhin lesbar. Deutlich kleinere Tagesdateien bei realistischer Replan-Last.

---

## [0.2.7] – 2026-08-30

### Fixed

- **Live-Slot-Override:** Live-PV-/Hauslast-Override nur auf den exakten aktuellen Slot (kein Timestamp-Doppel in `forecastSnapshots.pvSlotKwh`).

---

## [0.2.6] – 2026-08-30

### Fixed

- **Measured Consumers Tauchpumpe-Migration:** `tauchpumpe_wh_reset_v1` entfernt den fehlerhaften Persist-Slot und schreibt den Stand **sofort atomar** beim Hydrate (nicht erst beim 20‑s-Tick). Marker nur nach erfolgreichem Write; andere Slots unverändert.

---

## [0.2.5] – 2026-08-30

### Fixed

- **Day Telemetry PV:** liest `live.battery.pv_ac_power_w` / `live.pv.power_w` (nicht ungeschriebenes `grid_balance.pv_power_w`).
- **Quality/Coverage:** unobserved Slots = `qualityMask: null`; neu beobachtete Slots starten mit Domänen `n/a`; Missing bei fehlendem Eingang; `complete` (Kalender) getrennt von `coveragePct` / `evaluable`.
- **Plan-Snapshots/Replans:** Phase-1-Tick-Host mit `getAbsolutePath` — `forecastSnapshots` und `replanEvents` persistieren; `snapshotIdRef` auflösbar.
- **Measured Consumers:** Hauslast über lokalen `getStateAsync`; Tauchpumpe-Persistenz (Wh-Fehlbuchung) einmalig zurücksetzen; Admin-Beschriftung + Wh-Einheiten-Warnung (keine stille Umrechnung).

### Changed

- **Tagesdateien:** `learning/day_telemetry/YYYY-MM-DD.json` statt Monolith; Einmalmigration aus `day_telemetry_v1.json`; 90-Tage-Retention; atomische Writes mit Mode `0644`.

---

## [0.2.4] – 2026-08-29

### Added

- **Day Telemetry Phase 1:** DST-sichere 15-Minuten-Buckets (92/96/100), 90-Tage Rolling-Historie (`day_telemetry_v1.json`, `support_only`), Frozen Plan-/Replan-Historie, kompakte Planner-Knowledge-Snapshots, Climate Run Segments, Domain-Quality-Maske, präzise Energie-Integration über Slotgrenzen.
- **Telemetrie-Preisquelle:** realer Tarif aus Grid-Supply-Slots / `live.price.now_ct_per_kwh` — unabhängig vom Daily-Plan-`plan_json`.
- **Shared-AC-Gruppen:** unbekannte `sharedPowerGroupId` bleiben `null` (kein `"default"`-Merge für Learning).

### Fixed / Maintenance

- Backup/Bootstrap/Boiler-Tests an legitimen Ist-Stand angepasst (u. a. Statistik in `selected_state_data`, State-Surface-Budget, Boiler-Learning `nowMs`).
- Day-Telemetry in Unit-Test-Allowlist und Persistenz-Inventar aufgenommen.

Hinweis: Shared-AC-Planner, Measured Consumers inkl. Energy-State-Delta-Fix und Admin-Tab-Fixes sind bereits in 0.2.2/0.2.3 enthalten; 0.2.4 bündelt die Telemetrie-Schicht und Rest-Wartung.

---

## [0.2.3] – 2026-08-29

### Fixed

- **Admin-Konfiguration leer:** Verschachtelte Tabs (Allgemein/Geräte/EMS) rendern in ioBroker jsonConfig keinen Inhalt — wieder flache Top-Level-Tabs; `tabsStyle.flexWrap` bleibt für Umbruch bei vielen Tabs.

---

## [0.2.2] – 2026-08-29

### Fixed

- **AC Shared Power im Unified Planner:** Units mit gleicher `sharedPowerGroupId` belasten PV/Batterie elektrisch nur einmal (`max` der Schätzungen bzw. eine Systemmessung) — keine Summe 850+700.
- **Admin-Tabs:** Gruppierung Allgemein / Geräte / EMS plus `tabsStyle` mit Wrap — nutzbar bei 100 % Zoom.
- **Policy Engine Startup:** Timeout nach 8 s als `info` (Init läuft asynchron weiter), Abschluss wird nachgeloggt — keine irreführende Warnung mehr.
- **Measured Consumers Periodenstatistik:** Bei `source_mode=energy_state` werden positive Rohzähler-Deltas wieder in die Tages-Map gebucht (kein Baseline-Creep unter der round3-Schwelle) — `energy_today/month/year/yesterday_kwh` bleiben nicht mehr bei 0.

---

## [0.2.1] – 2026-08-29

### Fixed

- **Grid-Balance Diagnose-States:** `policy_excluded_load_w` / `policy_excluded_reason_de` werden nach `ensure` nicht mehr vom Surface-Cleanup als Ballast gelöscht (ioBroker-Warnung „has no existing object“).

---

## [0.2.0] – 2026-08-29

Konsolidiert die Unified-Energy-Planning-Arbeit seit 0.1.119 (Batterie, Klima, Ownership, gemessene Verbraucher). Details je Zwischenversion siehe Git-Historie/`io-package.json` News.

### Added

- **Battery Discharge Authority (zentral):** Der Unified Planner entscheidet, ob/wie viel Batterieentladung wirtschaftlich zulässig ist (`allowed`, `maxDischargeW`, Reason/Diagnostics); `grid_balance.ts` führt nur noch aus und begrenzt nie mehr, als der Planner erlaubt.
- **Dynamische Batterie-Reserve:** `predictedNightConsumptionKwh` (gelernt aus Nachtlänge + realem Verbrauch/SOC-Verlauf) und daraus abgeleitetes `requiredSocAtPvEndPct` ersetzen die feste 50 %-Policy-Grenze; konservativer Fallback bei fehlenden Lerndaten.
- **Batterie-Diagnostik:** `estimatedBatteryEmptyAtIso`, `energyToTargetKwh`/`estimatedChargeTimeToTarget` für Restlaufzeit- und Ladezeit-Transparenz.
- **Thermal-/Immersion-PV-Precharge:** reale Reichweiten-/PV-Betrachtung (`nextPvHeatOpportunityIso`, Reserve-Diagnostik) statt starrer Zeitfenster.
- **AC Hard-Off im Unified Planner:** `hardStopMs` je Klima-Unit fließt in die Slot-Allokation ein; `hard_off_worth_it` bewertet Start-Sinnhaftigkeit anhand Restlaufzeit und Komfort-Dringlichkeit (`demandUrgency01`) statt starrer Minutengrenze.
- **Shared AC Outdoor Unit Power:** gemeinsames Außengerät (Wohnzimmer + Josef Zimmer) wird als eine Systemleistung modelliert — keine Doppelzählung, wenn beide Innengeräte laufen.
- **Device Ownership / Manual Override:** generisches Modell (`ems`/`user`/`external`) für Klima und Heizstab; manuelle Bedienung erzeugt einen zeitlich begrenzten Override, EMS schreibt währenddessen nicht zurück; Safety/Fault übersteuert den Override immer.
- **Measured Consumers (neu, rein messend):** bis zu 20 konfigurierbare Verbraucher (Admin-Tabelle `ems_measured_consumers_map`) für Anzeige/Statistik/Learning-Vorbereitung — werden von EMS **nie** geschaltet und **nie** zum Hausverbrauch addiert. Leistungs-/Energie-Datenpunkt-Mapping, Start-/Übernahmewert, zählerreset-sicherer Gesamtstand, Tages-/Monats-/Jahres-/Gesamt-Statistik, `unknown_house_load_w` (bekannte vs. unbekannte Restlast), generische `consumers_json` als Vorbereitung für künftige ems-charts-Visualisierung.

### Changed

- Battery-Consumer-Policies (`mayUseBattery`, `onlyWhenCritical`) wirken jetzt auch gegen indirekte Batterienutzung über Netzausgleich.

### Known limitations

- Vorbestehend, nicht Teil dieses Releases: Backup-Export-Testfall `selected_state_data`/`v0.1.141`, Objekt-Oberflächen-Budget-Test (leere Config über 550 States), Boiler-Learning-Testfall (`runThermalBoilerLearning`).

---

## [0.1.119] – 2026-07-05

### Added

- **Planner Klima (Phase B-light):** `planCooling()` — erwartete kWh/Peak-W aus Admin-Config + Consumer-Stats-Learning (Median-W); Batterie reserviert Verbraucher-Last (`consumerAllocatedW`); States unter `planner.intent.cooling.*`.
- **Consumer-Stats-Learning:** generische `resolveConsumerEffectivePowerW()` für alle EMS-Verbraucher (Config-Fallback, gelernt ab 3 Tagen).

---

## [0.1.118] – 2026-07-05

### Changed

- **Klima-Reinigung:** Ende primär über SmartThings `progress = 100 %` (Josef-Mapping); `operatingState`/`autoCleaningMode` nur noch Fallback.

---

## [0.1.117] – 2026-07-05

### Fixed

- **Klima-Reinigung:** Feedback-Ende nach wenigen Sekunden — `operatingState=ready` ist auch der Idle-Zustand vor Start; Ende erst nach bestätigtem `autoClean` (≥ 60 s) und Mindestlaufzeit 5 min (oder `autoCleaningMode=off`).

---

## [0.1.116] – 2026-07-05

### Changed

- **Klima-Reinigung:** Ende über SmartThings-Feedback (`operatingState = ready` oder `autoCleaningMode = off` nach `autoClean`); `cleaning_duration_min` nur noch Timeout-Fallback; Refresh alle 30 s während Reinigung.
- **Admin/Mapping:** Odor-Controller (`cmd_cleaning_mode`) entfernt; neue Rückmeldungen `feedback_cleaning_state`, `feedback_cleaning_mode`, `feedback_cleaning_progress` (Josef/Wohnzimmer vorbefüllt).

---

## [0.1.115] – 2026-07-05

### Fixed

- **Consumer-Statistik (Klima/Heizstab):** `session_runtime_sec` blieb bei 0, obwohl `device_active`/`tracking` stimmten — Runtime-Host hatte kein `getAbsolutePath`, Persistenz wurde jeden Tick neu angelegt (`wasActive` nie fortgeschrieben).

---

## [0.1.114] – 2026-07-05

### Fixed

- **Klima-Statistik:** `session_runtime_sec` zählt auch im Dryrun und wenn `feedback_switch` noch aus ist — solange EMS die Session nach Start-Sequenz offen hat (nicht erst bei Feedback `on`).

---

## [0.1.113] – 2026-07-04

### Fixed

- **Klima-Statistik:** Laufzeit/kWh zählen live ab Start-Sequenz (nicht erst wenn `feedback_switch` nachzieht); Nennleistung 0 im Admin → Fallback 700 W für Verbrauchsberechnung.

---

## [0.1.112] – 2026-07-04

### Fixed

- **Klima Reinigung:** Timer in Persistenz (überlebt Neustart), nur einmal planen (nicht bei jedem Stop-Retry), Info-Logs (`cleaning scheduled/started/finished`); Samsung `setAutoCleaningMode` → `on` (wie Blockly autoClean).

---

## [0.1.111] – 2026-07-04

### Fixed

- **Klima Stopp:** Stop-Sequenz maximal einmal pro 60 s, solange `feedback_switch` noch `on` (SmartThings braucht Zeit wie beim Start).

---

## [0.1.110] – 2026-07-04

### Fixed

- **Klima-Start:** Nach SmartThings-Sequenz `feedback_switch` bis zu 18 s pollen (refresh → Status kommt oft verzögert); Warnung erst danach inkl. letztem Feedback-Wert.

---

## [0.1.109] – 2026-07-04

### Fixed

- **Klima / SmartThings 422:** Startsequenz schickt kein `cmd_cleaning_mode` mehr an Odor-Controller; Reinigung über `setAutoCleaningMode` mit gültigen Werten (`off`, `speedClean`) statt `autoClean`.
- **Statistik:** Laufzeit/kWh für Klima und Heizstab zählen bei aktivem Gerät auch im Dryrun (nicht nur live + Feedback).

---

## [0.1.108] – 2026-07-04

### Fixed

- **Klima / SmartThings:** Toggle-Impuls — vor `switch-on`/`refresh` ioBroker-Spiegel per `ack:true` auf `false` (kein Gerätebefehl), damit hängende `ON`-States den Impuls nicht schlucken; 3 s Wartezeit vor Feedback-Prüfung nach Startsequenz.

---

## [0.1.107] – 2026-07-04

### Fixed

- **Admin:** `jsonConfig` — Heizstab-Felder `ih_stage_count` / `ih_stage_1_nominal_power_w`: `helpText` → `help` (Schema-Validierung).

---

## [0.1.106] – 2026-07-04

### Fixed

- **Klima / SmartThings:** 429 Too Many Requests — keine State-Change-Abos mehr auf Schreib-/Impuls-States (`switch-on`, `refresh`, …); Toggle-Spiegel-Reset entfernt (nur noch `force`-Impuls); parallele Runtime-Ticks abgefangen.

---

## [0.1.105] – 2026-07-04

### Changed

- **Logging:** ioBroker-konforme Level — `info` nur noch für relevante Betriebsereignisse; Init-Schritte, Learning, History, Intent, Dryrun und Skip-Meldungen auf `debug`.

---

## [0.1.104] – 2026-07-04

### Fixed

- **Klima live (SmartThings):** `switch-on`/`switch-off`/`refresh` immer senden (`force`), hängende Toggle-States im Objektbaum nach Sequenz zurücksetzen, Start-Retry wenn Feedback noch `off`.
- **Klima Admin:** Josef Zimmer OG (Unit 2) Mapping vorbefüllt; Wohnzimmer Unit 1 für Live-Test standardmäßig deaktiviert.

---

## [0.1.72] – 2026-07-01

### Fixed

- **Battery-Runtime:** `secondsSinceFullCharge` nicht mehr hardcodiert — neue Mapping-Rolle `addons.battery.mapping.seconds_since_full_charge` (`bat_seconds_since_full_*` in Admin). Learning nutzt Mapping; optionaler Override im Learning-Tab.

---

## [0.1.71] – 2026-07-01

### Fixed

- **Battery-Runtime:** Vollladung/Top-Off nutzt primär **Sonnen `secondsSinceFullCharge`** (Geräte-Counter, echte Zelloptimierung bei 100 %). SOC-History nur Fallback. `days_since_full` zählt Kalendertage; neue States `seconds_since_full_charge`, `full_charge_source`.

---

## [0.1.70] – 2026-07-01

### Fixed

- `history.0`-Absturz bei parallelen EMS-`getHistory`-Anfragen: History-Queries laufen jetzt **serialisiert** (eine nach der other), Aggregate-Reihenfolge `none` vor `onchange`, kleineres Bulk-`count`-Limit, Exceptions werden abgefangen statt den history-Adapter zu reißen.

---

## [0.1.69] – 2026-07-01

### Fixed

- **PV-Bias:** `DAY_ENERGY` wurde fälschlich als Tages-**Maximum** aus der Historie gelesen. Nach dem Morgen-Reset des Zählers blieben alte Werte im Fenster und verfälschten Ist/Forecast-Paare (z. B. +141 % Bias bei ~7 kWh statt ~32 kWh).
- Vergangene Tage werden beim Start aus der Historie nachgezogen (**letzter Tageswert**, kein MAX).
- **`corrected_today_kwh`** nutzt jetzt den **7-Tage-Bias** (Fallback 30d), nicht den intraday `bias_today`.
- Unvollständiger heutiger Tag fließt nicht mehr in 7d/30d-Mittelwerte ein.

### Added

- Täglicher **Ist-Snapshot** um **23:58** (konfigurierbar): speichert `DAY_ENERGY` in `pv_bias_daily_v1.json`.
- Forecast wird beim **Freeze** (~06:00) zusätzlich in derselben Tagesdatei persistiert.
- Admin: Ist-Snapshot aktiv + Zeit; Backup-Spiegel unter `learning.persistence.pv_bias_daily_json`.

---

## [0.1.68] – 2026-06-28

### Fixed

- Adapter-Start blockierte ~30s, weil `subscribeForeignStatesAsync` mit einem Callback-Argument aufgerufen wurde — ioBroker interpretierte die Funktion als internen Completion-Callback, sodass das Promise nie auflöste. Betraf Wallbox-EVCC- und User-Intent-EVCC-Subscriptions. Foreign-Änderungen laufen weiterhin über `onStateChange`.

---

## [0.1.67] – 2026-06-28

### Fixed

- Adapter-Startdiagnose erweitert: Jeder Init-Schritt loggt Start/OK und bekommt einen Timeout. Hängende ioBroker-Aufrufe blockieren den restlichen Start nicht mehr; im Log ist der betroffene Schritt sichtbar.

---

## [0.1.66] – 2026-06-28

### Fixed

- Adapter-Start ist robust: Jeder Modul-Init (Wallbox, Batterie, Heizstab, Tarif, Learning) läuft isoliert — ein Fehler in einem Add-on blockiert nicht mehr das Anlegen des Learning-Objektbaums oder anderer Module.

### Added

- Backup-Spiegel der Learning-Zusammenfassungen als JSON-States unter `learning.persistence.*` (in ioBroker-Backups enthalten). Fehlt die Persist-Datei im Instanzordner (z. B. nach Adapter-Neuanlage), wird sie beim Start aus dem Spiegel-State wiederhergestellt.

---

## [0.1.65] – 2026-06-28

### Changed

- Batterieintegration vollständig neu aufgebaut: profilbasierte Architektur (`generic_readonly`, `sonnen_em`) mit Read-only, Dryrun und Live über **eine gemeinsame FSM**
- Neuer Batterie-Core: normalisierte Telemetrie (Vorzeichenkonvention), Kapazitäts-/Energieableitung, technische Hardwaregrenzen, Capability-Modell, neutraler Batterie-Intent
- Genau **eine** zentrale, gegatete Write-Funktion für alle realen Batterie-Writes; Feedbackprüfung, Ownership-Schutz, Safe Restore, Fault/Lockout
- Optionaler Sonnen-Netzausgleich läuft über dieselben Ausführungs- und Safety-Gates (Dryrun simuliert, Live nur nach allen Gates)
- Neue Admin-Seite Batterie (Hardware, Steuerprofil, Telemetrie-Mapping, Hardwaregrenzen, Sonnen-Mapping/Sequenz/Netzausgleich, Diagnose); Aktivierung/KI-Freigabe weiterhin nur unter GLOBAL

### Removed

- Alte herstellerspezifische Batterie-Geräteanbindung (Modus-Orchestrator, direkte Modus-/Charge-Writes, verstreute Gates, alte Failsafe-/Status-Module)

### Preserved

- Battery Runtime Learning und zentrale Add-on-Governance bleiben unverändert; globaler Ausführungsmodus bleibt `dryrun` (keine realen Geräte-Writes)

---

## [0.1.64] – 2026-06-28

### Added

- Zentrale Add-on-Governance unter Admin-Reiter **GLOBAL** (Aktiv + KI-Optimierung erlaubt) für Wallbox, Heizstab, Batterie und Klima
- Governance-Modul (`src/addons/governance/`) mit Registry, Konfigurationslesern und Runtime-States `addons.<id>.governance.*`
- Frühe Steuerungs-Gates (Intent/FSM) und finales Live-Write-Gate in Pipeline und Heizstab-Runtime
- KI-Freigabe standardmäßig aus (opt-in, noch ohne KI-Wirkung)

---

## [0.1.63] – 2026-06-28

### Fixed

- EVCC `plan_time` und `effective_plan_time` Spiegelstates werden bei null/ungültigem Wert auf `""` gesetzt (kein stale Deadline mehr)
- Go-Null-Zeit-Sentinel (`0001-01-01T00:00:00Z`) wird als „kein Plan" behandelt

---

## [0.1.62] – 2026-06-28

### Changed

- Wallbox vollständig auf EVCC read-only Mappings umgestellt
- Neue `addons.wallbox.evcc.*` States und Live-Cache aus EVCC
- Legacy go-e Write-Mappings in Config erhalten, von Runtime nicht mehr genutzt

---

## [0.1.61] – 2026-06-27

### Fixed

- Heizstab liest echtes Stage-Feedback statt Befehl zu spiegeln
- Dryrun zeigt Fremdbetrieb ohne Fault; `power_when_off` nur im Live nach EMS-AUS-Schreibung
- Intent-Requests werden nicht mehr anhand von `issued_at` als abgelaufen abgewiesen

---

## [0.1.60] – 2026-06-27

### Fixed

- Wallbox-Intent-Revision zählt nicht mehr bei jedem Poll hoch (volatile `observed_at` aus semantischem Hash ausgeschlossen)

---

## [0.1.58] – 2026-06-26

### Added

- Heizstab vollständige Anbindung: Runtime FSM, Mehrstufen-Ausführung, Safety, Fault Lockout (Live-Writes)

---

## [0.1.57] – 2026-06-26

### Added

- Add-on Intent Binding: Thermal (Heizstab) und Batterie User Intent Domains
- Gesamtvertrag `user_intent.resolved_all_json`

---

## [0.1.51] – 2026-06-25

### Added

- User Intent Foundation: read-only Erfassung Wallbox-Intent aus EVCC, ioBroker JSON, Admin-Defaults

---

## [0.1.46] – 2026-06-24

### Added

- Global Modes (`off`/`eco`/`balanced`/`comfort`/`forced`)
- Policy Engine Foundation (configured/effective, Merge, Validierung, Provenance)

---

## [0.1.0] – 2026-05-24

### Changed

- **Breaking:** Objektbaum unter `addons.<id>.mapping|dryrun|status`, global `execution_mode`
- Live-Writes nur wenn `global.live ∧ addon.live`

---

## [0.0.1] – 2026-05-23

### Added

- Erstversion: `ems.0` States, Command Inbox, Dryrun-only Pipeline

---

Ältere Versionen 'en'/'de' News-Einträge: siehe `io-package.json` → `common.news`.
