# HA Library Tracker

Custom Home Assistant integration (HACS-kompatibel) zur Verwaltung der
eigenen Buchsammlung: Katalogisieren per ISBN-Scan oder Textsuche,
Status- und Bewertungsverwaltung, Serien, Wunschliste und ein
periodischer Check auf Neuerscheinungen favorisierter Autoren.

## Funktionsumfang

- **Bücher katalogisieren** per ISBN-Scan (Kamera), ISBN-Eingabe oder
  Textsuche; Metadaten über die Google Books API (optional mit eigenem
  API-Key) mit Fallback auf Open Library.
- **Status** pro Buch: gelesen / ungelesen / Wunschliste, dazu
  Bewertungen für Bücher und Autoren.
- **Serien**: Zuordnung über Serien-ID und Bandnummer, plus
  KI-gestützter Serien-Lookup über die HA `ai_task`-Infrastruktur.
- **Duplikat-Prüfung** gegen den eigenen Bestand (ISBN, sonst
  Titel + Autor).
- **Cover**: per URL oder als Datei-Upload (lokal abgelegt).
- **Autoren-Check**: periodischer Hintergrund-Job (Intervall
  einstellbar, 1–168 h) sucht neue Titel favorisierter Autoren und
  legt sie in die dauerhafte Liste "Neu entdeckt" im Panel (mit
  "Ignorieren"-Funktion). Es werden bewusst keine Push-
  Benachrichtigungen verschickt.
- **Eigenes Panel** ("Library Tracker" in der Seitenleiste) mit den
  Tabs Bücher, Autoren, ISBN-Scanner und Neu entdeckt.

Die Daten liegen in der SQLite-Datenbank `library_tracker.db` im
Home-Assistant-Konfigurationsverzeichnis (`<config>`).

## Installation (Entwicklung)

1. Repo-Ordner `custom_components/library_tracker` nach
   `<config>/custom_components/library_tracker` kopieren bzw. verlinken.
2. Home Assistant neu starten.
3. Einstellungen → Geräte & Dienste → Integration hinzufügen →
   "HA Library Tracker" suchen und einrichten.
4. In der Seitenleiste erscheint der Menüpunkt "Library Tracker".

Beim Einrichten lassen sich ein optionaler Google Books API-Key und
das Intervall für den Autoren-Check setzen.

## Nach einem Update (HACS oder manuell)

Ein Datei-Update allein (z. B. über HACS) wird von Home Assistant nie
automatisch übernommen — das gilt für jede Integration, nicht nur diese.
Danach reicht ein einfaches **Neuladen der Integration** (Einstellungen
→ Geräte & Dienste → HA Library Tracker → ⋮ → Neu laden), ein voller
HA-Neustart ist nicht nötig: Beim Neuladen wird auch das Panel mit einer
frischen, versionsabhängigen Cache-Bust-Kennung neu registriert (siehe
`_async_register_panel` in `__init__.py`), damit Browser/WebViews nicht
weiter eine alte, zwischengespeicherte Version von
`library-tracker-panel.js` verwenden. Anschließend die App/den Browser-
Tab einmal neu laden, damit die neue Panel-Registrierung dort ankommt.

## Hinweis zum Kamera-Scanner

Der Barcode-Scanner nutzt `getUserMedia` und benötigt daher einen
"secure context" – also HTTPS (z. B. via Nabu Casa oder eigenes
Zertifikat) oder `localhost`. Über reines HTTP im lokalen Netzwerk wird
der Browser den Kamerazugriff blockieren – bestätigt betroffen: iOS/
Safari (inkl. HA Companion App) bei Zugriff über eine lokale IP ohne
SSL. Das ist unabhängig von der Panel-Architektur (auch nach der
`panel_custom`-Migration ab v0.7.0) und kann nicht von der Integration
aus umgangen werden – nötig ist HTTPS-Zugriff auf Home Assistant selbst,
am einfachsten über [Nabu Casa](https://www.nabucasa.com/). Ein
kostenloses Zertifikat direkt für eine private/lokale IP-Adresse (z. B.
`192.168.x.x`) gibt es nicht – auch Let's Encrypts neue
IP-Zertifikate (seit 2025) gelten nur für öffentliche IPs. Kostenlose
Alternative: eigene (Sub-)Domain (z. B. via DuckDNS) + HAs
Let's-Encrypt-Add-on.

## Entwicklungsprozess

Eine KI schreibt die Änderung als Pull Request, eine zweite prüft sie, gibt
sie frei und merged. Regeln: [`AGENTS.md`](AGENTS.md).
