# Fonts for the banners

These fonts live in the repository and are loaded by the backend itself (`backend/src/fonts.js`). Nothing is fetched from the internet, not even in the browser: the server renders the banner previews.

| Font | File | Design | License |
| --- | --- | --- | --- |
| Poppins | `Poppins_600SemiBold.ttf`, `Poppins_700Bold.ttf` | Classic, Gradient | SIL Open Font License 1.1 |
| Montserrat | `Montserrat_400Regular.ttf`, `Montserrat_600SemiBold.ttf` | Dark, Fine line | SIL Open Font License 1.1 |
| Caveat | `Caveat_700Bold.ttf` | Instant photo | SIL Open Font License 1.1 |
| Fredoka | `Fredoka_600SemiBold.ttf` | Birthday | SIL Open Font License 1.1 |
| Great Vibes | `GreatVibes_400Regular.ttf` | Wedding | SIL Open Font License 1.1 |
| Mountains of Christmas | `MountainsofChristmas_700Bold.ttf` | Christmas | Apache License 2.0 |
| Limelight | `Limelight_400Regular.ttf` | New Year's Eve | SIL Open Font License 1.1 |
| Creepster | `Creepster_400Regular.ttf` | Halloween | SIL Open Font License 1.1 |

The license texts with the copyright notices are in the `licenses/` folder. The files come unchanged from the npm packages `@expo-google-fonts/*` (source: Google Fonts).

The fonts keep their own licenses. The project license (see `LICENSE` in the repository root) does not apply to them.

To add a font: put the TTF file here, the license text into `licenses/`, and add an entry to `FONTS` in `backend/src/designs.js`. The test `designs.test.js` fails if a listed font cannot be found.
