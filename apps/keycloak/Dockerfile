# Keycloak for Nacho: the official image with the theme for the login pages and emails, prebuilt for
# PostgreSQL. No User Storage SPI and no custom Java code (AGENTS.md); third-party extensions only with a
# decision in the specification.
ARG KEYCLOAK_IMAGE=quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3

FROM ${KEYCLOAK_IMAGE} AS build
# Build options: they are then fixed in the image, and the chart starts with --optimized without a rebuild. Keycloak
# counts sign-ins and other events as the metric keycloak_user_events_total, per realm, type and error, without the
# person; an alert relies on it (docs/specification.md 4.4, 5.3).
ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=true \
    KC_FEATURES=user-event-metrics \
    KC_EVENT_METRICS_USER_ENABLED=true
COPY themes/ /opt/keycloak/themes/

# Registration captcha: ALTCHA, self-hosted (docs/specification.md 5.3). The Keycloak extension and the
# widget are the only third-party components in the image besides a few of Lucide's icons in the theme
# (themes/nacho/login/resources/img/icons/, with Lucide's license). Extension and widget are kept with their
# license under vendor/ (vendor/README.md), so the build does not depend on any third-party server. Version
# and checksum are set here: the build fails if a file is not the published one.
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

# The theme ships its own register.ftl and login-otp.ftl: Keycloak's templates with three changes each (their header
# comments name them). The copies come from exactly this JAR. With a new Keycloak version the JAR changes, and the
# build fails here until someone has compared the new templates with the copies, looked at the sign-in pages
# (nacho.css relies on keycloak.v2's markup) and updated the checksum (vendor/README.md).
ARG KEYCLOAK_THEMES_JAR=org.keycloak.keycloak-themes-26.8.2.jar
ARG KEYCLOAK_THEMES_SHA256=aac68019d43417fbc23d822e440b470bdcf90565db6c7adfd44cba79bdb0dbe9
RUN echo "${KEYCLOAK_THEMES_SHA256}  /opt/keycloak/lib/lib/main/${KEYCLOAK_THEMES_JAR}" | sha256sum -c -

RUN /opt/keycloak/bin/kc.sh build

FROM ${KEYCLOAK_IMAGE}
COPY --from=build /opt/keycloak/ /opt/keycloak/
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]
