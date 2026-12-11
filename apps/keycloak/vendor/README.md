# Third-party components in the Keycloak image

This directory holds what the image contains apart from Keycloak itself and the theme: the registration captcha
(`docs/specification.md`, section 5.3). The files are in the repository so that the build depends on no third-party
server and the review shows what goes into the image. The theme itself uses a few icons of Lucide (ISC, the icon set
of the web client); they are in `themes/nacho/login/resources/img/icons/` together with Lucide's license.

| File                        | What                                            | Version | Source                                                      | License                         |
| --------------------------- | ----------------------------------------------- | ------- | ----------------------------------------------------------- | ------------------------------- |
| `keycloak-altcha-2.0.0.jar` | Keycloak extension (captcha)                    | 2.0.0   | https://git.lacontrevoie.fr/lacontrevoie/keycloak-altcha    | MIT (`LICENSE.keycloak-altcha`) |
| `altcha-3.0.11.min.js`      | Widget that solves the challenge in the browser | 3.0.11  | https://github.com/altcha-org/altcha (npm package `altcha`) | MIT (`LICENSE.altcha`)          |

The JAR is the published file `keycloak-altcha-jar-with-dependencies.jar` of release 2.0.0. Besides the single class of
the extension (`RegistrationAltcha`), it contains the libraries `org.altcha:altcha` 2.0.1 (MIT) and `org.json:json`
20260522 (public domain). In its Maven metadata (`pom.properties`) it still calls itself 1.3.4: the project did not
bump the version there; release and checksum are what count. The widget is `dist/main/altcha.min.js` from the npm
package.

Version and checksum of the published files are in the `Dockerfile` (`AGENTS.md`). The image build verifies them and
aborts if a file does not match.

## New version

1. Read the source code of the extension (one class, `RegistrationAltcha`) and compare it with the contents of the
   JAR; the extension accesses internal Keycloak classes and must match the Keycloak version.
2. Widget and extension belong together: the format of the challenge and of the solution must be the same on both
   sides. Bump both versions together and run the registration in the browser test (`tests/e2e/onboarding.spec.ts`).
3. Replace the files here (version in the file name), and update the file names and checksums in the `Dockerfile`, this
   table and sections 5.3 and 6 of the specification.

## Registration template

The theme ships its own `register.ftl` (`themes/nacho/login/register.ftl`): the Keycloak template, extended with the
captcha and with the note under the email address that a link to set the password follows. It comes from
`theme/keycloak.v2/login/register.ftl` in the themes JAR of Keycloak 26.8.2 (SHA-256 of the template:
`75661cb29cd3139aa7b8bcfed5bad9192cb3a2f4788f88c98777f0888725dc24`). The build verifies the checksum of the themes JAR:
with a new Keycloak version it fails until someone has compared the new template with the copy, re-applied the three
changes (the template's header comment names them) and updated the checksum in the `Dockerfile`. The stylesheet
`themes/nacho/login/resources/css/nacho.css` relies on keycloak.v2's markup too (classes, IDs, the order of elements):
before updating the checksum, look at the sign-in pages in light, in dark and on a phone, with the new Keycloak and with
the oldest one an existing installation may run (`keycloakMinimumVersion` in `.infra/Chart.yaml`).
