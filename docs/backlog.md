# Backlog

Ideen und Anforderungen, die bewusst noch nicht umgesetzt wurden — zur
Berücksichtigung bei der nächsten passenden Erweiterung (Ablauf:
`AGENTS.md`). Kein Roadmap-Dokument mit Reihenfolge/Priorität,
nur eine Merkliste, damit nichts verloren geht.

## Erledigt

- ~~Stabilisierung v0.19.1~~ — umgesetzt 2026-12-30: Panel-Registrierung
  gegen erneutes Laden im selben Dokument abgesichert (Browser-Fehler
  "CustomElementRegistry: name already used"), alte lokale Cover-Datei
  wird auch beim Ändern/Leeren von `cover_url` über das Bearbeiten-
  Formular gelöscht (Restlücke aus PR #36), wirkungslose Einstellung
  `notify_service` entfernt, zwei rote Tests im Autoren-Check repariert.
- ~~Autoren-Neuerscheinungen: Push-Benachrichtigung durch dauerhafte
  Liste ersetzt~~ — umgesetzt 2026-11-18 via Issue #41, v0.19.0. Nutzer-
  Feedback nach dem ersten Live-Einsatz von PR #40: Push-Benachrichtigung
  störte, stattdessen gewünscht: dauerhafte Liste im Panel, die sich
  selbst aufräumt, sobald das Buch normal erfasst wurde, plus manuelles
  "Ignorieren". **Jules ist zweimal mit einem internen Fehler
  abgebrochen** (2026-11-03 10:19 UTC direkt nach Start, nach einem
  Retry-Kommentar am 2026-11-04 07:23 UTC keine Reaktion mehr — kein
  bekanntes No-Op-/Revert-Muster wie sonst in diesem Repo, sondern ein
  echter Ausführungsfehler bei Jules selbst) — direkt selbst umgesetzt,
  Spezifikation aus Issue #41 unverändert. `async_check_author_releases()`
  ruft `notify_service` nicht mehr auf, Hintergrund-Job/Scheduler
  unverändert. Neue Spalte `AuthorReleaseNotifications.ignored`,
  `db.get_author_release_recommendations()` gleicht gegen
  `find_duplicate_books()` ab und löscht dabei gleich erledigte
  Einträge (kein unbegrenztes Wachstum), `set_author_release_
  notification_ignored()`. Neue WS-Commands `author_releases/list`
  und `.../ignore`. Neuer Panel-Tab "🔔 Neu entdeckt" mit Zähler-Badge.
- ~~Automatischer Check auf neue Bücher favorisierter Autoren~~ —
  umgesetzt 2026-10-31 via Jules-PR #40 (Issue #39, v0.18.0): Periodischer
  Hintergrund-Job (`async_track_time_interval`, Intervall aus dem
  bereits vorhandenen, bis dahin ungenutzten `CONF_AUTHOR_CHECK_INTERVAL`,
  1–168h/einstellbar bis wöchentlich) prüft favorisierte Autoren
  (`Authors.is_favorite`) über Google-Books-`inauthor:`-Suche mit
  Open-Library-Fallback auf neue Titel. Dedup gegen die eigene
  Bibliothek über das bestehende `find_duplicate_books()`-Kriterium
  (ISBN, sonst Titel+Autor) sowie gegen bereits gemeldete Titel (neue
  Tabelle `AuthorReleaseNotifications`), damit dasselbe neue Buch nicht
  bei jedem Lauf erneut gemeldet wird. Benachrichtigung über den
  konfigurierten `notify_service`; keine automatische Übernahme ins
  Regal (bewusste Nutzerentscheidung bei der Spezifikation). Beim
  Review zwei reale Bugs gefunden und direkt selbst gefixt: (1)
  `isinstance(entry.options, dict)`/`isinstance(entry.data, dict)` ist
  in echtem Home Assistant immer `False` (beide sind `MappingProxyType`,
  kein `dict`) — das konfigurierte Intervall wurde dadurch nie gelesen,
  der Job lief immer mit dem 24h-Default, unabhängig von der
  Nutzereinstellung; nur in Jules' eigenen Tests (echte `dict`-Mocks)
  fiel das nicht auf. (2) `entry.async_on_unload(unsub_check)` zusätzlich
  zum bereits vorhandenen manuellen Unsub-Aufruf in `async_unload_entry`
  hätte den Interval-Timer beim Entladen doppelt abgemeldet — doppelte
  Registrierung entfernt.
- ~~HACS zeigte keinen Changelog beim Update an~~ — gefixt 2026-10-31
  (direkter Fix, kein Jules-Issue, kein Versions-Bump — reine
  HACS-Katalog-Metadatenänderung, kein Integrationscode): Nutzer
  meldete, dass die Repository-Infoseite in HACS keine Release-Notes
  zeigt. Root Cause per Screenshot bestätigt: `hacs.json` hatte
  `render_readme: true` gesetzt, wodurch HACS dort bewusst das README
  statt der automatisch generierten Ansicht (inkl. Changelog-/Release-
  Infos) anzeigt — die GitHub-Releases selbst enthalten durchgehend
  echte Inhalte (`--generate-notes` via `.github/workflows/release.yml`
  seit v0.2.0). `render_readme` entfernt (Default ist `false`); README
  bleibt über die GitHub-Repo-Seite weiterhin einsehbar.
- ~~Live-Kamera-Stream für Buch-Cover-Foto in der HA Companion App~~ —
  umgesetzt 2026-10-11 via Jules-PR #38 (Issue #37, v0.17.0): Nutzer
  meldete nach v0.16.0, dass `<input type="file" capture="environment">`
  im normalen Browser die Kamera öffnet, in der HA Companion App aber
  nur die Galerie-Auswahl anbietet — bestätigt per Browser-vs-App-
  Vergleichstest, echte WebView-Einschränkung der App, kein Bug. Auf
  explizite Nutzerentscheidung hin per Issue #37 einen Live-Kamera-Weg
  nachgerüstet, der denselben bereits bewährten `getUserMedia({ video:
  { facingMode: "environment" } })`-Mechanismus des ISBN-Scanners
  wiederverwendet. Klick auf das Cover öffnet jetzt eine Auswahl
  "📷 Kamera" / "🖼️ Aus Galerie wählen"; die Kamera-Option zeigt eine
  Live-Vorschau mit Schnappschuss-Button, die bisherige
  Resize/Komprimierungs-Pipeline (max. 800px, JPEG 0.8) wurde in eine
  gemeinsame Funktion extrahiert und von Datei- und Kamera-Pfad geteilt.
  Beim Review direkt selbst gefixt: `_startCoverCamera()` zeigte den
  Dialog vor dem defensiven `_stopCoverCamera()`-Aufruf an, der am Ende
  `dialog.hidden` wieder auf `true` setzt — das Kamera-Overlay (inkl.
  Fehlermeldungen) wurde dadurch nie tatsächlich sichtbar. Reihenfolge
  getauscht, sodass der Cleanup vor dem Öffnen läuft.
- ~~Nach "Gelesen"-Markierung optional zur Bewertung einladen~~ —
  umgesetzt 2026-10-11 (v0.16.1, direkter Fix, kein Jules-Issue —
  Detail-Popup hatte bereits ein interaktives Sterne-Rating, nur der
  Button schloss das Popup vorher sofort): "✓ Gelesen"-Button im
  Detail-Popup schließt den Dialog nicht mehr automatisch, sondern
  rendert ihn mit aktualisiertem Status neu — die bereits vorhandenen
  Bewertungssterne sind damit sofort sichtbar/bedienbar, Schließen
  bleibt jederzeit möglich (keine Pflicht).
- ~~Eigenes Foto als Buch-Cover aufnehmen~~ — umgesetzt 2026-10-11 via
  Jules-PR #36 (Issue #34, v0.16.0): Klick auf das Cover im
  Detail-Popup öffnet die Kamera (`<input type="file" capture=
  "environment">`, bewusst **nicht** `getUserMedia`/Live-Stream wie der
  ISBN-Scanner — kein HTTPS nötig), Vorschau mit "Verwenden"/"Erneut
  aufnehmen", clientseitig auf max. 800px verkleinert/komprimiert.
  Fotos liegen in `hass.config.path("library_tracker_covers")`
  (überlebt HACS-Updates, nicht im Integrations-Ordner) mit eindeutigem
  Dateinamen pro Upload. Beim Review den vom Nutzer vorab angesprochenen
  Punkt bestätigt und direkt selbst nachgezogen: alte Foto-Dateien
  wurden weder beim Ersetzen noch beim Löschen des Buchs entfernt
  (unbegrenztes Wachstum bei häufigem Gebrauch) — jetzt werden sie beim
  Ersetzen und beim Buch-Löschen automatisch mitentfernt. Bekannte,
  bewusst nicht geschlossene Restlücke: manuelles Ändern/Leeren von
  `cover_url` über das normale Bearbeiten-Formular räumt die alte Datei
  noch nicht auf (seltener Pfad).
- ~~Sortier-Umschalter für die Bücherliste~~ — umgesetzt 2026-10-11 via
  Jules-PR #35 (Issue #33, v0.15.0): Dropdown "Zuletzt hinzugefügt"
  (Standard) / "Titel (A-Z)" / "Autor (A-Z)" / "Erscheinungsdatum",
  clientseitig, `localeCompare` mit deutschem Locale für Umlaute,
  automatisch ausgeblendet im Duplikate-/Serien-Filter. Beim Review
  gefunden und direkt selbst gefixt: Jules hatte beim Platzieren der
  Sortierbox `.lt-filter-chips`' `flex: 1 1 100%` auf `flex: 1 1 auto`
  geändert und damit den Chip-Umbruch-Fix aus v0.12.3 regressiert
  (Duplikate-Chip auf schmalen Screens wieder abgeschnitten) — per
  Playwright-Screenshot bei 360px/1000px verifiziert und zurückgesetzt,
  Sortierbox fällt jetzt sauber auf eine eigene Zeile.
- ~~Live-Fortschritt bei "Fehlende Cover nachladen"~~ — umgesetzt
  2026-10-01 via Jules-PR #32 (Issue #31, v0.14.6): Button zeigt während
  des Laufs laufend "X von Y geprüft …" statt nur Start-/End-Toast.
  `ws_books_backfill_covers` auf HAs WebSocket-Subscription-Pattern
  umgestellt (`connection.send_event`/`hass.connection.subscribeMessage`
  — von Jules korrekt gegen die echte HA-API verifiziert, nicht nur die
  in Issue #31 genannte unverifizierte Annahme übernommen). PR hatte
  Merge-Konflikt (Basis vor fünf Zwischenfixes), direkt aufgelöst
  (0.14.6) — beide Änderungssätze (Live-Fortschritt + mein
  ISBN-Popup-Fix) blieben beim automatischen Merge von
  `library-tracker-panel.js` sauber erhalten.
- ~~ISBN fehlt im Buch-Detail-Popup~~ — umgesetzt 2026-10-01 (v0.14.5,
  direkter Fix): einzeilige Ergänzung (`#detail-isbn`) unter dem
  Status/Datum-Block im Detail-Popup, nur sichtbar wenn eine ISBN
  vorhanden ist.
- ~~Google Books 503 während Cover-Nachladung führte sofort zum
  Fallback~~ — gefixt 2026-10-01 (v0.14.4, direkter Fix via Debug-Logs
  diagnostiziert): Nutzer hatte bereits einen Google-Books-API-Key
  hinterlegt (per Code-Review bestätigt korrekt eingebunden), trotzdem
  wiederholt `status 503` in den Logs — Googles Kurzzeit-Burst-Limit ist
  unabhängig vom Tageskontingent eines Keys und kann beim schnellen
  Durchlauf vieler Bücher trotzdem greifen. Fix: bis zu zwei kurze
  Wiederholungsversuche bei 503/429 direkt in
  `_async_query_google_books`, bevor auf Open Library zurückgefallen
  wird; andere Status-Codes (z. B. 404) lösen weiterhin sofort wie
  bisher den Fallback aus.
- ~~Buchtitel in der Kartenansicht unsichtbar~~ — gefixt 2026-10-01
  (v0.14.3, direkter Fix, kein Jules-Issue): per DevTools-Hilfe des
  Nutzers diagnostiziert — `computed color` von `.lt-book-card__title`
  war `rgb(255, 255, 255)` (weiß auf weißer Karte). `.lt-book-card` ist
  seit der Android-Klick-Fix-Umstellung (v0.10.2) ein `<button>`, der
  Reset dort hat nie eine eigene `color` gesetzt — Browser geben nativen
  Formularelementen bei OS-Dunkelmodus teils eine eigene, vom restlichen
  Seiten-Farbschema unabhängige Standard-Textfarbe, unabhängig von
  `prefers-color-scheme` der Seite selbst. Der Autor-Text blieb
  unberührt (eigene `color` gesetzt), daher fiel nur der Titel weg.
  Reproduktion in isoliertem Playwright-Test zeigte zunächst
  unauffälliges Schwarz — das eigentliche Verhalten ließ sich nur über
  die DevTools des Nutzers (PC **und** Handy betroffen) zweifelsfrei
  bestätigen. Fix: `color: var(--lt-text-primary)` explizit gesetzt.
- ~~Cover-Nachladung wirkte wie gehängt, fand weiterhin kaum Cover~~ —
  gefixt 2026-10-01 (v0.14.2, direkter Fix via Debug-Logs des Nutzers
  diagnostiziert, kein Jules-Issue): `session.head()` an den direkten
  Open-Library-Cover-Endpunkt folgte Redirects nicht (`aiohttp`s `.head()`
  hat `allow_redirects=False` als Default, anders als `.get()`) — ein
  302 (Cover existiert, Redirect zum Bild) wurde fälschlich als "kein
  Cover" gewertet. Fix: `allow_redirects=True` explizit gesetzt. Kein
  echter Hänger: laut Log-Zeitstempeln ~1,3s pro Buch, bei ~300 Büchern
  realistisch mehrere Minuten ohne sichtbaren Fortschritt (Issue #31
  dazu weiterhin offen).
- ~~Cover-Nachladung fand fast nichts ("0 von über 100")~~ — gefixt
  2026-09-29 (v0.14.1, direkter Fix, kein Jules-Issue): `async_find_
  cover_url()` nutzte denselben strikten ISBN-Mismatch-Check wie die
  volle Metadaten-Suche (`async_lookup_isbn`, siehe v0.12.2-Fix) — der
  lehnt einen Google-Books-Treffer ab, wenn dessen eigene ISBN von der
  angefragten abweicht. Für eine reine Cover-Suche zu streng: Bücher
  ohne Cover sind überproportional genau die, deren gespeicherte ISBN
  schon beim ursprünglichen Hinzufügen nicht sauber zu Googles Index
  passte. `_async_query_google_books()` hat jetzt einen Parameter
  `require_isbn_match` (Default weiterhin `True` für die volle
  Metadaten-Suche), Cover-Suche ruft mit `False` auf.
- ~~Fehlende Cover nachträglich für bestehende Bücher suchen~~ —
  umgesetzt 2026-09-29 via Jules-PR #30 (Issue #29, v0.14.0): Button in
  den Einstellungen, geht gedrosselt (0,3s Pause) durch alle Bücher ohne
  Cover, Fallback-Kette Google Books → Open Library → Open Librarys
  direkter Cover-Endpunkt (`?default=false`, HEAD-Request). Bücher ohne
  ISBN werden übersprungen. Bewusst **kein** `ai_task`/Gemini-Einsatz
  (Nutzer-Entscheidung: zu hohes Risiko erfundener/toter Bild-URLs).
  Kleiner Fund beim Review, direkt selbst gefixt: neuer Button nutzte
  eine nirgends definierte CSS-Variable (`--lt-border-color` statt
  `--lt-divider`).
- ~~"+Buch hinzufügen"-Button entfernt, Freitextsuche ins
  ISBN-Scanner-Feld integriert~~ — umgesetzt 2026-09-25 via Jules-PR #28
  (Issue #27, v0.13.0): Ein Eingabefeld im ISBN-Scanner-Tab für ISBN
  **und** Freitext, automatische Erkennung anhand des Inhalts
  (10/13-stellig digit-only → ISBN-Lookup, sonst Google-Books-
  Freitextsuche). Bei keinem Treffer bzw. Fehler öffnet sich das
  Hinzufügen-Formular trotzdem (mit dem Suchtext als Titel-Vorbefüllung)
  für die manuelle Eingabe — kein separater Button mehr nötig. Freitext-
  Feld im Formular selbst (`#book-dialog`) entfernt, da jetzt redundant.
  Kein Merge-Konflikt, sauberer Review.
- ~~Anzahl-Anzeige + Gruppierung im Duplikate-Filter~~ — umgesetzt
  2026-09-25 via Jules-PR #26 (Issue #25, v0.12.4): "X Bücher"-Anzeige
  über der Liste bei jedem Filter, im Duplikate-Filter zusätzlich
  Gruppen-Anzahl ("X Bücher in Y Gruppen") sowie visuelle Gruppierung mit
  Überschrift pro Duplikat-Gruppe (clientseitig, spiegelt exakt die
  Backend-Gruppierungsregel aus PR #24). PR hatte einen Merge-Konflikt
  in `manifest.json` (Jules startete auf v0.12.1, main war zwischenzeitlich
  durch zwei Soforteinsätze — siehe unten — schon bei v0.12.3): direkt
  aufgelöst (0.12.4), `style.css` mergte automatisch sauber.
- ~~ISBN-Scan zeigte teils falsches Buch~~ — gefixt 2026-09-25 (v0.12.2,
  direkter Fix, kein Jules-Issue): Googles `q=isbn:{isbn}`-Endpunkt ist
  eine Textsuche, kein Exakt-Lookup — bei schlecht indexierten ISBNs kam
  dadurch teils ein komplett anderes Buch zurück, dessen eigene ISBN von
  der angefragten abwich, und wurde ungeprüft übernommen. Fix: Treffer
  wird verworfen (Fallback auf Open Library), wenn seine eigene ISBN von
  der angefragten abweicht.
- ~~Filter-Chip-Zeile lief auf schmalen Screens aus dem Rahmen~~ —
  gefixt 2026-09-25 (v0.12.1 erster Versuch unvollständig, v0.12.3
  vollständiger Fix, beide direkt): `.lt-filter-chips` brauchte als
  verschachtelter Flex-Container eine erzwungene `flex-basis: 100%`,
  damit das eigene `flex-wrap` überhaupt greifen konnte.
- ~~Duplikat-Erkennung beim Hinzufügen + Duplikate-Filter~~ — umgesetzt
  2026-09-25 via Jules-PR #24 (Issue #23, v0.12.0): Hinweis mit Abfrage
  ("trotzdem als zusätzliches Exemplar speichern?") statt automatischer
  Übernahme, neuer Filter-Chip "Duplikate" in der Hauptliste. Kriterium:
  ISBN-Vergleich, wenn beide Bücher eine haben, sonst Titel+Autor
  (case-insensitiv). Beim Review festgestellt und direkt selbst gefixt
  (Ein-Datei-Fix in `db.py`, kein Grund für eine Jules-Runde): Jules'
  `get_duplicate_books()` gruppierte ISBN- und Titel+Autor-Duplikate nur
  getrennt voneinander, sodass ein Buchpaar mit nur einseitig
  vorhandener ISBN beim Hinzufügen korrekt als Duplikat gemeldet, aber
  anschließend nicht in der Duplikate-Liste angezeigt wurde — jetzt
  einheitlich mit dem Add-Zeit-Check (`find_duplicate_books()`)
  abgeglichen.
- ~~Autorenliste: Autoren ohne Bücher ausblenden~~ — umgesetzt
  2026-09-10 (`db.get_authors()`, Favoriten bleiben sichtbar wegen der
  geplanten Autoren-Tracking-Funktion aus Session 4).
- ~~Einstellungen: Bücherliste-Layout (Spaltenanzahl) pro Gerät~~ —
  umgesetzt 2026-09-10 (Einstellungsdialog, `--lt-books-columns`).
- ~~Serien-Verknüpfung bereits erfasster Bücher~~ — umgesetzt 2026-09-10
  via Jules-PR #11 (Issue #10, v0.6.0): `series_id`/`series_order` auf
  `Books`, Google-Books-`seriesInfo`-Parsing, Serien-Badge/-Filter im
  Frontend. Weiterhin nur Verlinkung bereits selbst erfasster Bücher
  möglich (siehe Einschränkung unten) — Issue #12 (KI-gestützte
  Serien-Vorschläge via `ai_task`, ergänzend) adressiert genau diese
  Lücke, siehe direkt unten.
- ~~KI-gestützte Serien-Vorschläge~~ — umgesetzt 2026-09-10 via Issue
  #12, v0.10.0. Jules-PR #21 hatte einen echten Bug (`ai_task.
  async_generate_data()` gibt ein `GenDataTaskResult`-Objekt zurück,
  kein dict — `isinstance(result, dict)`-Check griff nie, Funktion
  landete immer im leeren Fallback); Jules hat auf das
  `REQUEST_CHANGES`-Review mit einem inhaltsleeren Commit reagiert
  (identischer Tree-Hash, bekanntes Muster). Auf Nutzer-Autorisierung
  hin selbst gefixt (`result.data` statt `result`) und über PR #22
  gemergt. **Live gegen echten `ai_task`-Provider (Gemini) auf iOS
  bestätigt funktionierend** (2026-09-11).
- ~~Buch hinzufügen: Teilangaben reichen, Rest wird automatisch
  ergänzt~~ — umgesetzt 2026-09-10 via Jules-PR #19 (Issue #17,
  v0.8.0): Google-Books-Freitextsuche im Buch-hinzufügen-Dialog,
  Pflichtfelder entfernt, Trefferliste zur Auswahl. Bewusst kein
  Gemini/`ai_task`-Fallback (Nutzer-Entscheidung).
- ~~Bücherliste: Klick auf Bucheintrag öffnet Detail-Popup~~ —
  umgesetzt 2026-09-10 via Jules-PR #20 (Issue #18, v0.9.0): Karten
  kompakt (Cover/Titel/Autor), Detail-Popup mit allen Infos+Aktionen.
- ~~iOS-Kamera-Scanner defekt (Root Cause: iframe-Sandbox)~~ —
  umgesetzt 2026-09-10 via Migration auf `panel_custom` (Issue #13,
  PR #16, v0.7.0) plus Nachfixes für Asset-Pfade/Dialoge/Banner (v0.7.1
  bis v0.7.3, siehe Commit-Historie). Verbleibende Blockade bei dir war
  keine Code-Ursache mehr, sondern die `getUserMedia`-Secure-Context-
  Anforderung (HTTPS) — gelöst durch Einrichtung von Nabu Casa auf
  deiner Seite. README enthält den Hintergrund für künftige Nutzer mit
  demselben Problem. **Kamera-Scanner auf iOS bestätigt funktionierend**
  (2026-09-11).
- ~~Buchkarten-Klick öffnete Detail-Popup nicht in der HA Companion
  App (Android)~~ — umgesetzt 2026-09-11 (v0.10.2): Karte war ein
  `<div>` mit nur `addEventListener("click", ...)`, kein natives
  interaktives Element — manche Android-WebViews liefern synthetische
  Klick-Events darauf unzuverlässig. Fix: Karte ist jetzt ein echtes
  `<button type="button">`. Funktionierte bereits vorher im normalen
  mobilen Browser, nur die App-WebView war betroffen. Bestätigt
  funktionierend (2026-09-14).
- ~~Design: kantige Elemente, moderneres/weicheres Erscheinungsbild
  gewünscht~~ — umgesetzt 2026-09-11 (v0.11.0): einheitliche
  Radius-Skala (`--lt-radius-sm/md/lg`, 8/12/18px) statt verstreuter
  2–8px-Einzelwerte, weichere zweischichtige Schatten statt harter
  Einzelschatten, in hellem und dunklem Theme konsistent. Bestätigt
  gefallen (2026-09-14).

## Offen

- **Export/Backup (CSV/JSON)** — Vorschlag, noch nicht beauftragt:
  Die Bibliothek (Bücher, Autoren, Status/Bewertungen) als CSV- oder
  JSON-Datei exportieren, sodass die Sammlung gesichert und bei Bedarf
  migriert werden kann.
- **Serien-seriesId-API-Einschränkung** (Ursprungs-Recherche vom
  2026-09-10, weiterhin relevant für Issue #12): kein Google-Books-API-
  Endpunkt, um nach allen Büchern einer `seriesId` zu suchen, keine
  automatische Lückenerkennung fehlender Bände.
- **Regalfoto → KI-Massenerkennung/-Import** — **auf Eis gelegt**
  (Nutzer-Entscheidung 2026-09-14, kein Zeitplan). Nutzerwunsch vom
  2026-09-10: Foto eines ganzen Bücherregals aufnehmen, KI erkennt einzelne Bücher
  (Titel/Autor anhand Buchrücken) und schlägt sie zum Import vor.
  Technisch grundsätzlich machbar, verifiziert am HA-Core-Quellcode
  (`ai_task/task.py`): `async_generate_data()` akzeptiert einen
  `attachments`-Parameter (Liste von `media_content_id`s, aufgelöst zu
  Kamera-/Image-Entity-Snapshots oder Media-Source-Dateien) — Gemini
  (`ai_task.google_ai_task`) ist multimodal, kann Bilder also
  grundsätzlich verarbeiten. Nutzt dieselbe `ai_task`-Infrastruktur wie
  Issue #12, daher sinnvollerweise **nach** #12 angehen (Fehlerbehandlung
  „kein ai_task-Provider konfiguriert" und das „KI-Vorschlag,
  ungeprüft"-UI-Muster lassen sich wiederverwenden statt neu zu bauen).
  Offene Punkte, die vor einem Issue-Zuschnitt geklärt werden müssen:
  - **Bildquelle**: Datei-Upload aus dem Panel (`<input type="file"
    accept="image/*" capture="environment">`, funktioniert auch als
    iframe-Aufnahme-Dialog, ist also **nicht** vom iOS-Kamera-Bug
    betroffen — anders als der Live-Video-Stream des ISBN-Scanners) vs.
    Ablage in `media_source`, damit `ai_task` per `media_content_id`
    darauf zugreifen kann. Muss noch recherchiert werden, wie ein von
    der Integration selbst hochgeladenes Bild (nicht aus `media_source`)
    am saubersten an `async_generate_data` übergeben wird.
  - **Erkennungsqualität ist eine echte Grenze, kein Implementierungs-
    detail**: Buchrücken-Text ist oft klein, vertikal gedreht oder
    schlecht beleuchtet — realistisch mit falsch erkannten/erfundenen
    Titeln rechnen (Halluzination), nicht nur mit Lücken. Ergebnis daher
    zwingend als ungeprüfte Vorschlagsliste mit Review-Schritt vor dem
    eigentlichen Hinzufügen (kein Auto-Import), idealerweise mit
    anschließendem Abgleich pro Titel über die bestehende Google-Books-
    Suche (echte ISBN/Cover/Metadaten statt reiner KI-Vermutung).
  - **Kostenaspekt**: Mehrere erkannte Bücher pro Foto bedeuten
    potenziell mehrere Folge-Abfragen (KI-Erkennung + je Titel eine
    Google-Books-Suche) — Nutzer sollte das vorher absehen können
    (Rate-Limits/Kosten seines KI-Providers).
