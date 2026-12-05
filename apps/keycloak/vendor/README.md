# Fremde Bausteine im Keycloak-Image

Hier liegt, was das Image außer Keycloak selbst und dem Theme enthält: das Captcha der Registrierung
(`docs/spezifikation.md`, Abschnitt 5.3). Die Dateien liegen im Repository, damit der Build an keinem fremden
Server hängt und im Review steht, was ins Image kommt.

| Datei                       | Was                                   | Version | Quelle                                                    | Lizenz                          |
| --------------------------- | ------------------------------------- | ------- | --------------------------------------------------------- | ------------------------------- |
| `keycloak-altcha-2.0.0.jar` | Erweiterung für Keycloak (Captcha)    | 2.0.0   | https://git.lacontrevoie.fr/lacontrevoie/keycloak-altcha  | MIT (`LICENSE.keycloak-altcha`) |
| `altcha-3.0.11.min.js`      | Widget, das die Aufgabe im Browser löst | 3.0.11  | https://github.com/altcha-org/altcha (npm-Paket `altcha`) | MIT (`LICENSE.altcha`)          |

Das JAR ist die veröffentlichte Datei `keycloak-altcha-jar-with-dependencies.jar` des Release 2.0.0. Es enthält
neben der einen Klasse der Erweiterung (`RegistrationAltcha`) die Bibliotheken `org.altcha:altcha` 2.0.1 (MIT) und
`org.json:json` 20260522 (gemeinfrei). In seinen Maven-Angaben (`pom.properties`) nennt es sich noch 1.3.4: Das
Projekt hat die Version dort nicht angehoben; maßgeblich sind Release und Prüfsumme. Das Widget ist
`dist/main/altcha.min.js` aus dem npm-Paket.

Version und Prüfsumme der veröffentlichten Dateien stehen im `Dockerfile` (`AGENTS.md`). Der Build des Images
prüft sie und bricht ab, wenn eine Datei nicht dazu passt.

## Neue Version

1. Quelltext der Erweiterung lesen (eine Klasse, `RegistrationAltcha`) und mit dem Inhalt des
   JAR vergleichen; die Erweiterung greift auf interne Klassen von Keycloak zu und muss zur Keycloak-Version passen.
2. Widget und Erweiterung gehören zusammen: Das Format der Aufgabe und der Lösung muss auf beiden Seiten dasselbe
   sein. Beide Versionen gemeinsam anheben und die Registrierung im Browser-Test laufen lassen
   (`tests/e2e/onboarding.spec.ts`).
3. Dateien hier ersetzen (Version im Dateinamen), Dateinamen und Prüfsummen im `Dockerfile`, diese Tabelle und
   Abschnitt 5.3 und 6 der Spezifikation nachziehen.

## Vorlage der Registrierung

Das Theme bringt eine eigene `register.ftl` mit (`themes/nacho/login/register.ftl`): die Vorlage von Keycloak,
ergänzt um das Captcha. Sie stammt aus `theme/keycloak.v2/login/register.ftl` im Themes-JAR von Keycloak 26.8.2
(SHA-256 der Vorlage: `75661cb29cd3139aa7b8bcfed5bad9192cb3a2f4788f88c98777f0888725dc24`). Der Build prüft die
Prüfsumme des Themes-JAR: Mit einer neuen Keycloak-Version bricht er, bis jemand die neue Vorlage mit der Kopie
verglichen, die beiden Änderungen wieder eingesetzt und die Prüfsumme im `Dockerfile` nachgezogen hat.
