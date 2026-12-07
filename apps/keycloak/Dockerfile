# Keycloak für Nacho: das offizielle Image mit dem Theme der Login-Seiten und E-Mails, für PostgreSQL
# vorgebaut. Kein User-Storage-SPI und kein eigener Java-Code (AGENTS.md); fremde Erweiterungen nur mit
# Entscheidung in der Spezifikation.
ARG KEYCLOAK_IMAGE=quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3

FROM ${KEYCLOAK_IMAGE} AS build
# Build-Optionen: Sie stehen danach fest im Image, und der Chart startet mit --optimized ohne Neubau. Anmeldungen
# und andere Ereignisse zählt Keycloak als Metrik keycloak_user_events_total, je Realm, Art und Fehler, ohne
# Person; darauf beruht ein Alarm (docs/spezifikation.md 4.4, 5.3).
ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=true \
    KC_FEATURES=user-event-metrics \
    KC_EVENT_METRICS_USER_ENABLED=true
COPY themes/ /opt/keycloak/themes/

# Captcha der Registrierung: ALTCHA, selbst gehostet (docs/spezifikation.md 5.3). Die Erweiterung für
# Keycloak und das Widget sind die einzigen fremden Bausteine im Image. Beide liegen mit ihrer Lizenz unter
# vendor/ (vendor/README.md), damit der Build an keinem fremden Server hängt. Version und Prüfsumme stehen
# hier: Der Build bricht, wenn eine Datei nicht die veröffentlichte ist.
#   keycloak-altcha 2.0.0  https://git.lacontrevoie.fr/lacontrevoie/keycloak-altcha (MIT)
#   altcha 3.0.11          https://github.com/altcha-org/altcha (MIT)
ARG ALTCHA_EXTENSION=keycloak-altcha-2.0.0.jar
ARG ALTCHA_EXTENSION_SHA256=78ccf6b9927b8100c5dcd1f1defd35eb86adf59a518652db5e11ca30fc70d559
ARG ALTCHA_WIDGET=altcha-3.0.11.min.js
ARG ALTCHA_WIDGET_SHA256=8c9f48071aed102577302e6c079bbdd59567a03175603e877ff5a53091b0c761
COPY --chown=1000:0 --chmod=0644 vendor/${ALTCHA_EXTENSION} /opt/keycloak/providers/keycloak-altcha.jar
COPY --chown=1000:0 --chmod=0644 vendor/${ALTCHA_WIDGET} /opt/keycloak/themes/nacho/login/resources/js/altcha.min.js
RUN echo "${ALTCHA_EXTENSION_SHA256}  /opt/keycloak/providers/keycloak-altcha.jar" | sha256sum -c - \
    && echo "${ALTCHA_WIDGET_SHA256}  /opt/keycloak/themes/nacho/login/resources/js/altcha.min.js" | sha256sum -c -

# Das Theme bringt eine eigene register.ftl mit: die Vorlage von Keycloak, ergänzt um das Captcha. Die Kopie
# stammt aus genau diesem JAR. Mit einer neuen Keycloak-Version ändert es sich, und der Build bricht hier, bis
# jemand die neue Vorlage mit der Kopie verglichen und die Prüfsumme nachgezogen hat (vendor/README.md).
ARG KEYCLOAK_THEMES_JAR=org.keycloak.keycloak-themes-26.8.2.jar
ARG KEYCLOAK_THEMES_SHA256=aac68019d43417fbc23d822e440b470bdcf90565db6c7adfd44cba79bdb0dbe9
RUN echo "${KEYCLOAK_THEMES_SHA256}  /opt/keycloak/lib/lib/main/${KEYCLOAK_THEMES_JAR}" | sha256sum -c -

RUN /opt/keycloak/bin/kc.sh build

FROM ${KEYCLOAK_IMAGE}
COPY --from=build /opt/keycloak/ /opt/keycloak/
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]
