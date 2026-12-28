![FliptheBar Banner](assets/banner.jpg)

# FliptheBar (Sync-sicher für Windows & Mac)

Eine schlanke Chrome-/Chromium-Erweiterung (Manifest V3), mit der du schnell und **sync-sicher zwischen Windows und Mac** verschiedene Lesezeichenleisten wechseln kannst – ohne dass Ordnerstrukturen verworfen oder Leisten vermischt werden.

## Warum diese Version bei Windows/Mac-Sync nicht durcheinanderkommt

Klassische Bookmark-Bar-Switcher speichern die aktive Leiste lokal über die numerische Lesezeichen-ID (`chrome.storage.local`). Da Chrome Sync auf Windows und Mac unterschiedliche interne IDs vergibt und lokalen Speicher nicht synchronisiert, vermischen andere Erweiterungen beim Wechseln auf dem zweiten Gerät die Ordner.

**Diese Erweiterung verzichtet komplett auf lokalen Zustand:**

1. **In-Tree-Marker statt Geräte-IDs:** Die aktuell aktive Leiste wird direkt durch einen kleinen Marker-Eintrag (`● Aktive Leiste (FliptheBar)`) in ihrem eigenen Unterordner unter `Weitere Lesezeichen / Lesezeichenleisten` markiert.
2. **Atomarer Browser-Sync:** Dieser Marker reist direkt im Lesezeichen-Baum per Chrome Sync mit. Wechselt man auf dem Mac von *Standard* auf *Arbeit*, erkennt Windows beim nächsten Klick sofort, dass *Arbeit* aktiv ist – selbst nach einer Neuinstallation oder dem Umbenennen von Ordnern.
3. **Unterordner bleiben 100 % erhalten:** Alle Lesezeichen und verschachtelten Ordnerstrukturen werden nativ über `chrome.bookmarks.move` verschoben (niemals kopiert oder neu aufgebaut).
4. **Selbstheilung bei Sync-Konflikten:** Falls Offline-Nutzung auf zwei Geräten doppelte leere `Lesezeichenleisten`-Ordner oder doppelte Marker erzeugt, bereinigt die Erweiterung diese automatisch anhand des Inhalts und Zeitstempels.
5. **Abbruchsicherer Wechsel:** Der Wechsel läuft im Service Worker und nicht im Popup. Wird er trotzdem unterbrochen (z. B. weil der Browser beendet wird), zeigt ein zweiter Marker (`○ Wechsel läuft (FliptheBar)`) das Ziel an, und die Erweiterung schließt den Wechsel später korrekt ab.

## Installation im Browser (Entwicklermodus)

1. Öffne in Chrome, Edge, Brave oder Vivaldi die Seite `chrome://extensions/`.
2. Aktiviere oben rechts den **Entwicklermodus**.
3. Klicke auf **Entpackte Erweiterung laden** und wähle diesen Projektordner aus.
4. Pinne das Icon von **FliptheBar** in der Symbolleiste an.

## Projektstruktur

- `manifest.json` – Erweiterungs-Konfiguration (Manifest V3, benötigt nur `bookmarks`)
- `src/bookmarkManager.js` – Zustandslose, sync-sichere Umschalt- und Selbstheilungslogik
- `src/background.js` – Service Worker für Initialisierung, Leistenwechsel und Live-Update des Tooltips bei Sync-Änderungen
- `src/popup.html`, `src/popup.css`, `src/popup.js` – Popup-Benutzeroberfläche (inkl. Light-/Dark-Mode)
- `icons/` – Erweiterungs-Icons (16×16, 48×48, 128×128)
- `tests/bookmarkManager.test.mjs` – Automatisierte Unit-Tests inkl. Windows/Mac-Sync-Simulation
