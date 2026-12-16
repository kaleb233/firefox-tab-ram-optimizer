# Shop-Angaben für addons.mozilla.org – Version 0.8.0

Zum Kopieren ins Einreichformular. Hauptsprache des Addons ist Englisch (`default_locale: en`); die deutschen
Texte kommen als Übersetzung dazu (im Developer Hub auf der Shop-Seite die Sprache umschalten).

## Allgemein

| Feld | Eintrag |
| --- | --- |
| Name | `RAM Optimizer` (kommt aus dem Manifest) |
| Adresse der Shop-Seite | `ram-optimizer` |
| Kategorie | `Tabs` |
| Tags (freiwillig) | `tabs, memory, performance, tab suspender, discard` |
| Support-E-Mail | leer lassen |
| Support-Website | `https://github.com/kaleb233/firefox-tab-ram-optimizer/issues` – erst eintragen, wenn das Projekt öffentlich auf GitHub liegt |
| Homepage | `https://github.com/kaleb233/firefox-tab-ram-optimizer` – ebenso |
| Lizenz | `MIT License` |
| Datenschutzerklärung | keine – das Addon sammelt und sendet keine Daten |
| Quellcode einreichen | Nein – nicht minifiziert, kein Build-Schritt |
| Plattform | nur Firefox, nicht Android |

## Zusammenfassung (höchstens 250 Zeichen)

**English** (193 Zeichen)

> Puts tabs you haven't used for a while to sleep and frees their memory. Important tabs stay active, unsaved input is protected, and scroll position and video time come back when a tab wakes up.

**Deutsch** (224 Zeichen)

> Legt Tabs schlafen, die du eine Weile nicht benutzt hast, und gibt ihren Arbeitsspeicher frei. Wichtige Tabs bleiben aktiv, ungespeicherte Eingaben sind geschützt, Scrollposition und Videostelle kommen beim Aufwachen zurück.

## Beschreibung

### English

```text
RAM Optimizer puts tabs you haven't used for a while to sleep. Sleeping tabs free their memory but stay in the tab bar and reload when you click them – Firefox stays lean even after days without a restart.

PUT TABS TO SLEEP
• After a time you choose (default 30 minutes, your own value in minutes or hours)
• Stay active automatically: tabs playing audio, tabs using the camera, microphone or screen sharing, tabs with unsaved input and pinned tabs (each can be turned off)
• Two modes: only tabs from an inclusion list (default, starts with YouTube) – or all tabs except an exception list
• When a tab wakes up, its scroll position and video time come back (can be turned off)

KEEP TABS ACTIVE
• One click in the overview, a right-click on the tab or Alt+Shift+P
• Protected tabs are also safe from Firefox's own tab unloading – across restarts
• Choose how protected tabs are marked: ring or dot on the tab icon, a sign before the title, a Firefox tab group, the colour of the selected tab or a sidebar with all tabs

OVERVIEW
• All tabs with a countdown, filters for active, sleeping and protected tabs
• Put single tabs or all other tabs to sleep right away, pause the automation

ALSO
• Maximum number of active tabs
• Reload protected tabs while you are away (for mail and chat pages that grow over days)
• Export and import the exception and inclusion list as CSV (opens directly in Excel)
• Optional reminder to restart Firefox after a few days
• English and German

PRIVACY
The add-on does not collect or send any data. Everything stays in your Firefox.

NOTE
An add-on cannot measure memory use – Firefox offers no interface for it. That's why RAM Optimizer works with time and a maximum number of active tabs.
```

### Deutsch

```text
RAM Optimizer legt Tabs schlafen, die du eine Weile nicht benutzt hast. Schlafende Tabs geben ihren Arbeitsspeicher frei, bleiben aber in der Tableiste und laden beim Anklicken neu – so bleibt Firefox auch nach Tagen ohne Neustart schlank.

SCHLAFEN LEGEN
• Nach einer Zeit deiner Wahl (Standard 30 Minuten, eigener Wert in Minuten oder Stunden)
• Bleiben automatisch aktiv: Tabs mit Ton, mit Kamera, Mikrofon oder Bildschirmfreigabe, mit ungespeicherten Eingaben und angepinnte Tabs (jeweils abschaltbar)
• Zwei Modi: nur Tabs von einer Einschlussliste (Standard, anfangs mit YouTube) – oder alle Tabs außer einer Ausnahmeliste
• Beim Aufwachen kommen Scrollposition und Videostelle zurück (abschaltbar)

TABS AKTIV HALTEN
• Ein Klick in der Übersicht, ein Rechtsklick auf den Tab oder Alt+Umschalt+P
• Geschützte Tabs sind auch vor Firefox' eigenem Entladen sicher – über Neustarts hinweg
• Wählbare Markierung geschützter Tabs: Ring oder Punkt am Tab-Logo, Zeichen vor dem Titel, Firefox-Tabgruppe, Farbe des ausgewählten Tabs oder eine Seitenleiste mit allen Tabs

ÜBERSICHT
• Alle Tabs mit Countdown, Filter für aktive, schlafende und geschützte Tabs
• Einzelne oder alle anderen Tabs sofort schlafen legen, Automatik pausieren

AUSSERDEM
• Höchstzahl aktiver Tabs
• Geschützte Tabs neu laden, während du weg bist (für über Tage gewachsene Mail- und Chat-Seiten)
• Ausnahme- und Einschlussliste als CSV exportieren und importieren (öffnet direkt in Excel)
• Auf Wunsch Erinnerung an einen Neustart nach einigen Tagen
• Deutsch und Englisch

DATENSCHUTZ
Das Addon sammelt und sendet keine Daten. Alles bleibt in deinem Firefox.

HINWEIS
Ein Addon kann den Arbeitsspeicher nicht messen – Firefox bietet dafür keine Schnittstelle. Deshalb arbeitet RAM Optimizer mit Zeit und einer Höchstzahl aktiver Tabs.
```

## Versionshinweise 0.8.0

- **English:** First public version – test phase before 1.0.
- **Deutsch:** Erste öffentliche Version – Testphase vor 1.0.

## Notiz für die Prüfer (Feld „Notes to Reviewer“, englisch)

```text
RAM Optimizer puts inactive tabs to sleep (tabs.discard) after a configurable time and keeps chosen tabs active. No remote code, no network requests, no data collection – all data stays in storage.local / storage.session. The code is plain, unminified JavaScript (ES modules); the package is the addon/ folder as is (web-ext build), no build step.

Permissions:
- tabs: read tab URL, title and state to decide which tabs may sleep and to show the overview.
- <all_urls> + content script: detects unsaved form input (such tabs are never put to sleep), tells the background when a page has loaded (to restore its scroll position) and draws the optional markers for protected tabs (ring/dot on the favicon, sign before the title).
- scripting: saves the scroll position and video time of a tab right before it sleeps and restores them when it wakes up (executeScript with a self-contained function; only while the user has these options on).
- storage: settings and lists.
- alarms: wakes the background only when the next tab is due.
- menus: entries in the tab and toolbar context menus.
- sessions: remembers per tab across browser restarts whether it is protected (sessions.setTabValue), plus two small bookkeeping values (time of the last idle reload, tab-group marker).
- theme: optional marker that colours the selected tab when it is protected.
- idle: optional reload of protected tabs while the user is idle.
- notifications: optional restart reminder (off by default).
- tabGroups (optional permission, requested only when the user turns the marker on): marker via a Firefox tab group.

How to test: open a few websites and click the moon icon (toolbar or Extensions menu) to see the overview. In the settings set "Put tabs to sleep after" to a custom value of 1 minute and switch to another tab – after a minute the inactive tabs go to sleep (the overview shows it). "Keep this tab active" protects a tab: it is never put to sleep.
```

## Bildschirmfotos (1280 × 800)

Im Shop gelten die Bilder für alle Sprachen, nur die Bildunterschriften gibt es je Sprache. Vorschlag: die
englischen Bilder aus `store/screenshots/en/` hochladen (die deutschen liegen in `store/screenshots/de/`).
Neu erzeugen: `node tools/store-shots.mjs`.

| Datei | Bildunterschrift English | Bildunterschrift Deutsch |
| --- | --- | --- |
| `1-uebersicht.png` | Overview: all tabs with countdown – protect a tab or put it to sleep with one click | Übersicht: alle Tabs mit Countdown – Tabs schützen oder schlafen legen mit einem Klick |
| `2-schlafen-legen.png` | Choose what goes to sleep, after how long, and what comes back when a tab wakes up | Was schläft ein, nach welcher Zeit – und was beim Aufwachen zurückkommt |
| `3-ausnahmeliste.png` | Exception list with own time limits, CSV export and import | Ausnahmeliste mit eigenem Zeitlimit, CSV-Export und -Import |
| `4-markierung.png` | Mark protected tabs the way you like | Geschützte Tabs so markieren, wie du willst |
