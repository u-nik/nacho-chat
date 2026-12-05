# Keycloak für Nacho: das offizielle Image mit dem Theme der Login-Seiten und E-Mails, für PostgreSQL
# vorgebaut. Kein User-Storage-SPI und kein eigener Java-Code (AGENTS.md); fremde Erweiterungen nur mit
# Entscheidung in der Spezifikation.
ARG KEYCLOAK_IMAGE=quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3

FROM ${KEYCLOAK_IMAGE} AS build
# Build-Optionen: Sie stehen danach fest im Image, und der Chart startet mit --optimized ohne Neubau.
ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=true
COPY themes/ /opt/keycloak/themes/

# Captcha der Registrierung: ALTCHA, selbst gehostet (docs/spezifikation.md 5.3). Die Erweiterung für
# Keycloak und das Widget sind die einzigen fremden Bausteine im Image. Beide stehen mit Version und
# Prüfsumme fest; ein anderer Inhalt unter derselben Adresse bricht den Build. Vor einer neuen Version den
# Quelltext der Erweiterung lesen (eine Klasse) und das JAR mit ihm vergleichen, siehe Spezifikation.
#   keycloak-altcha 2.0.0  https://git.lacontrevoie.fr/lacontrevoie/keycloak-altcha (MIT)
#   altcha 3.0.11          https://github.com/altcha-org/altcha (MIT)
ADD --chown=1000:0 --chmod=0644 \
    --checksum=sha256:78ccf6b9927b8100c5dcd1f1defd35eb86adf59a518652db5e11ca30fc70d559 \
    https://git.lacontrevoie.fr/lacontrevoie/keycloak-altcha/releases/download/2.0.0/keycloak-altcha-jar-with-dependencies.jar \
    /opt/keycloak/providers/keycloak-altcha.jar
ADD --chown=1000:0 --chmod=0644 \
    --checksum=sha256:8c9f48071aed102577302e6c079bbdd59567a03175603e877ff5a53091b0c761 \
    https://cdn.jsdelivr.net/npm/altcha@3.0.11/dist/main/altcha.min.js \
    /opt/keycloak/themes/nacho/login/resources/js/altcha.min.js
RUN /opt/keycloak/bin/kc.sh build

FROM ${KEYCLOAK_IMAGE}
COPY --from=build /opt/keycloak/ /opt/keycloak/
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]
