# Keycloak für Nacho: das offizielle Image mit dem Theme der Login-Seiten, für PostgreSQL vorgebaut.
# Kein User-Storage-SPI und kein eigener Java-Code (AGENTS.md); fremde Erweiterungen nur mit Entscheidung in
# der Spezifikation.
ARG KEYCLOAK_IMAGE=quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3

FROM ${KEYCLOAK_IMAGE} AS build
# Build-Optionen: Sie stehen danach fest im Image, und der Chart startet mit --optimized ohne Neubau.
ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=true
COPY themes/ /opt/keycloak/themes/
RUN /opt/keycloak/bin/kc.sh build

FROM ${KEYCLOAK_IMAGE}
COPY --from=build /opt/keycloak/ /opt/keycloak/
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]
