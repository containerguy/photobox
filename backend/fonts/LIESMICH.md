# Schriften für die Banner

Diese Schriften liegen im Repository und werden vom Backend selbst geladen (`backend/src/fonts.js`). Es wird nichts aus dem Internet nachgeladen, auch nicht im Browser: Die Vorschau der Banner rendert der Server.

| Schrift | Datei | Design | Lizenz |
| --- | --- | --- | --- |
| Poppins | `Poppins_600SemiBold.ttf`, `Poppins_700Bold.ttf` | Klassisch, Farbverlauf | SIL Open Font License 1.1 |
| Montserrat | `Montserrat_400Regular.ttf`, `Montserrat_600SemiBold.ttf` | Dunkel, Feine Linie | SIL Open Font License 1.1 |
| Caveat | `Caveat_700Bold.ttf` | Sofortbild | SIL Open Font License 1.1 |
| Fredoka | `Fredoka_600SemiBold.ttf` | Geburtstag | SIL Open Font License 1.1 |
| Great Vibes | `GreatVibes_400Regular.ttf` | Hochzeit | SIL Open Font License 1.1 |
| Mountains of Christmas | `MountainsofChristmas_700Bold.ttf` | Weihnachten | Apache License 2.0 |
| Limelight | `Limelight_400Regular.ttf` | Silvester | SIL Open Font License 1.1 |
| Creepster | `Creepster_400Regular.ttf` | Halloween | SIL Open Font License 1.1 |

Die Lizenztexte mit den Urheberangaben stehen im Ordner `lizenzen/`. Die Dateien stammen unverändert aus den npm-Paketen `@expo-google-fonts/*` (Quelle: Google Fonts).

Eine weitere Schrift: TTF-Datei hier ablegen, Lizenztext nach `lizenzen/`, Eintrag in `FONTS` in `backend/src/designs.js`. Der Test `designs.test.js` schlägt fehl, wenn eine eingetragene Schrift nicht gefunden wird.
