# Hinweise für KI-Agenten (HA Library Tracker)

## Arbeitsweise: zwei KIs (Entscheidung von Mads, 2026-12-30)

Google hat Jules eingestellt. Keine Issues, Labels oder `@jules`-Kommentare mehr für Jules anlegen.

1. **KI 1 schreibt:** eigener Branch, Checks laufen lassen, PR gegen `main` öffnen. Nicht direkt auf `main` pushen.
2. **KI 2 prüft:** eine andere KI als die, die geschrieben hat. Sie liest den ganzen Diff, prüft ihn gegen Issue und Checks und verlässt sich nicht auf die PR-Beschreibung.
3. **Freigabe:** KI 2 hält das Ergebnis als PR-Kommentar mit dem geprüften Head-SHA fest. Jede spätere Änderung am PR braucht eine neue Freigabe, auch wenn KI 2 sie selbst gemacht hat; dann prüft KI 1.
4. **Merge:** KI 2 merged nach ihrer Freigabe. Kann sie das nicht, merged KI 1, aber nur mit ausdrücklicher Freigabe von KI 2 für genau diesen Head-SHA. Ohne Freigabe kein Merge.

Bei fachlichen Unklarheiten entscheidet Mads. Welche KI schreibt und welche prüft, darf von PR zu PR wechseln.

## Versionierung

`custom_components/library_tracker/manifest.json` → `version`; eine Änderung auf `main` erzeugt automatisch ein Release:

- **PATCH:** kleine Änderungen und Fixes.
- **MINOR:** neue Features.
- Reine Doku-Änderungen (README, `docs/`) bekommen keinen Versions-Bump.

Ideen und offene Punkte: `docs/backlog.md`.
