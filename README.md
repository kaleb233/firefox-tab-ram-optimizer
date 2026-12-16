# RAM Optimizer (Arbeitstitel)

Firefox-Addon gegen wachsenden Speicherverbrauch: Es legt Tabs schlafen, die eine einstellbare Zeit nicht
benutzt wurden, hält wichtige Tabs aktiv und markiert sie sichtbar. Schlafende Tabs geben ihren
Arbeitsspeicher frei, bleiben in der Tableiste und laden beim Anklicken neu (technisch: Firefox entlädt sie,
„discard“).

## Funktionen

**Schlafen legen**
- Nach einstellbarer Zeit seit der letzten Nutzung (Standard 30 Min., eigener Wert in Minuten oder
  Stunden bis 7 Tage, auch „nie automatisch“)
- Bleiben immer aktiv: sichtbarer Tab je Fenster (auch in geteilter Ansicht), ladende Tabs und –
  einzeln abschaltbar – Tabs mit ungespeicherten Eingaben, Kamera/Mikrofon/Bildschirmfreigabe, Ton, angepinnte Tabs
- Zwei Modi (Einstellungen → Schlafen legen → „Was schläft ein?“):
  - **Nur Tabs von der Einschlussliste** (Standard, greift am wenigsten ein): nur diese Seiten schlafen ein
    (Standardzeit oder eigenes Zeitlimit), alle anderen bleiben aktiv. Neu installiert ist die Liste leer – bis
    man Seiten einträgt (z. B. youtube.com), schläft kein Tab von selbst ein. „Andere Tabs schlafen legen“
    betrifft dann nur Tabs von der Liste; der Mond-Knopf in der Übersicht fragt bei Tabs außerhalb der Liste nach.
  - **Alle Tabs – außer der Ausnahmeliste**: Ausnahmeliste mit „immer aktiv halten“ oder eigenem Zeitlimit
  - Beide Listen gelten für Domain und Subdomains (ein führendes „www.“ fällt beim Eintragen und beim CSV-Import
    weg) und bleiben beim Umschalten erhalten. Wer schon Einstellungen gespeichert hat, behält seinen Modus.
    Schnellschalter in Übersicht und Tab-Rechtsklick je Modus: „immer aktiv halten“ bzw. „schlafen legen lassen“.
  - CSV-Export und -Import je Liste (Knöpfe oben rechts in der Karte): Semikolon als Trennzeichen, UTF-8 mit BOM,
    Spalten Domain;Verhalten;Minuten – öffnet per Doppelklick in Excel. Der Import liest auch Excels
    „CSV (Trennzeichen-getrennt)“ (Windows-Zeichensatz), Komma oder Tab und eine reine Domain-Spalte; ungültige
    Zeilen werden mit Zeilennummer gemeldet. Danach „Zur Liste hinzufügen“ (gleiche Domain: Wert aus der Datei)
    oder „Liste ersetzen“.
- Beim Aufwachen kommt der Zustand zurück: Scrollposition (mit Textanker, auch bei nachladenden Seiten und
  inneren Scrollbereichen von Web-Apps) und die Stelle von Videos; YouTube bekommt sie zusätzlich als `t=…`
  in die Adresse. Scrollt man selbst, lässt das Addon sofort los. Beides lässt sich in den Einstellungen
  abschalten („Scrollposition merken“, „Videostelle merken“).
- Sparsam: kein Minutentakt – das Addon wacht nur auf, wenn der nächste Tab fällig wird, eine Pause endet
  oder Firefox eine relevante Änderung meldet (zur Sicherheit spätestens stündlich)

**Tabs schützen**
- Klick auf den Mond in der Symbolleiste öffnet die Übersicht mit dem Knopf „Diesen Tab aktiv halten“;
  ist der Tab geschützt, trägt der Mond unten rechts ein kleines grünes Schild;
  die Zahlen „Aktiv“, „Schlafend“ und „Geschützt“ filtern die Liste (Geschützt kombinierbar)
- Schneller: Rechtsklick auf den Mond („Diesen Tab aktiv halten“), Rechtsklick auf einen Tab („Aktiv halten“)
  oder Alt+Umschalt+P. In den Einstellungen lässt sich der Klick auf „Schutz umschalten“ umstellen.
- Geschützte Tabs sind auch vor Firefox' eigenem Entladen sicher; der Schutz bleibt über Neustarts erhalten
- Rechtsklick auf den Mond außerdem: alle anderen Tabs schlafen legen, Pause (1 Std. / bis zum Neustart),
  Einstellungen

**Markierung geschützter Tabs** (in den Einstellungen wählbar, kombinierbar)
- Ring ums Tab-Logo (Standard), Punkt am Logo, Zeichen „●“ vor dem Titel
- Firefox-Tabgruppe „Aktiv“, Farbe des ausgewählten Tabs (Theme)
- Echter Rahmen um den Tab per `userChrome.css` – einmalige Einrichtung, Anleitung und CSS zum Kopieren
  in den Einstellungen
- Eigene Tab-Liste in der Seitenleiste: beim Überfahren eines Logos erscheint ein Schild zum Schützen

**Zusatzfunktionen**
- Höchstzahl aktiver Tabs (die am längsten ungenutzten schlafen zuerst ein)
- Geschützte Tabs im Leerlauf neu laden (setzt über Tage gewachsene Mail-/Chat-Seiten zurück)
- Neustart-Erinnerung nach X Tagen Laufzeit (standardmäßig aus)

Ein reines Addon kann den Arbeitsspeicher nicht messen (Firefox bietet Erweiterungen dafür keine
Schnittstelle). Statt einer Speicherschwelle begrenzt deshalb die Höchstzahl aktiver Tabs den Verbrauch. Wie viel
jeder Tab braucht, zeigt about:processes. Die Einstellungen nennen die Seite als Kopier-Link: Firefox lässt Addons
about:-Seiten wie diese oder about:addons nicht öffnen, ein Klick kopiert deshalb die Adresse.

Deutsch und Englisch.

## Entwicklung

Voraussetzungen: Node.js 20+ und Firefox 140+.

```sh
npm install      # einmalig
npm test         # Tests: Entscheidungslogik, Zustandstexte, Übersetzungen
npm run lint     # Prüfung wie bei addons.mozilla.org
npm start        # Firefox mit eigenem Testprofil und temporär installiertem Addon
npm run build    # ZIP für die Signierung nach dist/
```

### Oberflächentests

```sh
npm run test:ui                                  # Funktionstest aller Oberflächen (unsichtbarer Firefox); VISIBLE=1 für sichtbar
npm run shots                                    # echte Bildschirmfotos (hell) nach out/: Übersicht, Seitenleiste, Einstellungen
node tools/real-shots.mjs out/x dark             # dunkel; TABS=20 für viele Tabs, LOCALE=en für Englisch
node tools/real-overlay.mjs out light            # Übersicht + Firefox-Menü ☰ zum Vergleich
node tools/store-shots.mjs                        # Shop-Bildschirmfotos 1280 × 800 (de, en) → store/screenshots/
npm run test:sleep                               # Zustand über das Schlafen: Scrollen, Videos, YouTube (unsichtbar)
```

Die Foto-Werkzeuge öffnen einen sichtbaren Firefox mit eigenem Profil, holen ihn in den Vordergrund
(`tools/topmost.ps1`) und setzen den Mauszeiger (`tools/mouse.ps1`) – währenddessen nicht klicken.
Unter Windows zeigen die Ecken jedes Addon-Popups einen etwas dunkleren Saum als Firefox' eigenes Menü
(auch bei uBlock Origin und Bitwarden); das kommt von Firefox, nicht vom CSS des Addons.

Ohne `npm start`: `about:debugging#/runtime/this-firefox` öffnen, „Temporäres Add-on laden …“ und
`addon/manifest.json` auswählen. Temporäre Add-ons sind nach einem Neustart von Firefox wieder weg; ihre
Einstellungen bleiben nur erhalten, wenn in `about:config` `extensions.webextensions.keepStorageOnUninstall`
auf `true` steht.

### Signieren (später; nur für dich, nicht öffentlich gelistet)

Mit API-Schlüsseln von addons.mozilla.org (Entwicklerbereich → „API-Schlüssel verwalten“) in deinem
Terminal (PowerShell), nie im Repo speichern:

```powershell
$env:WEB_EXT_API_KEY = "user:..."; $env:WEB_EXT_API_SECRET = "..."; npm run sign
```

Die signierte `.xpi` landet in `dist/` und lässt sich in Firefox dauerhaft installieren. Die Add-on-ID
(`ram-optimizer@kaleb233`) sollte sich danach nicht mehr ändern, sonst gilt es als neues Add-on.

## Aufbau

```
addon/
  manifest.json
  background/   main.js (Events), policy.js (reine Logik), settings.js, state.js, unloader.js,
                ui.js (Symbol, Menüs), markers.js (Markierungen), extras.js,
                pagestate.js (Scrollposition und Videostelle über das Schlafen)
  content/      content.js (ungespeicherte Eingaben, Logo-/Titel-Markierung)
  popup/        Übersicht (Linksklick auf das Schild)
  options/      Einstellungen (eigener Tab); rulescsv.js liest und schreibt die Listen als CSV
  sidebar/      Tab-Liste in der Seitenleiste
  shared/       ui.css (Farben/Formen hell+dunkel), page.js (Hilfen), rowstate.js (Zustandstexte),
                i18n.js
  _locales/     de, en
store/          Shop-Angaben für addons.mozilla.org (listing.md) und Bildschirmfotos (screenshots/de, screenshots/en)
tests/          Tests (node --test): Logik, Zustandstexte, gleiche Schlüssel in beiden Sprachen
tools/          Oberflächentest (ui-check.mjs), Schlaf-Zustandstest (sleep-check.mjs) und echte
                Bildschirmfotos (real-shots.mjs, real-overlay.mjs); make-icons.mjs erzeugt die Symbolleisten-Bilder
                (Mond hell/dunkel, geschützt mit Schild) und das Logo in 16 px – nach neuer Vorlage mit --write
```

## Lizenz

MIT – siehe [LICENSE](LICENSE).
