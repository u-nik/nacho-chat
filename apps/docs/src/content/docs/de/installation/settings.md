---
title: Einstellungen einer Installation
description: Wer sich registrieren darf, wie sich Leute anmelden und welche Funktionen das Internet erreichen, für Helm und Docker Compose.
---

Eine Installation funktioniert ohne eine einzige dieser Einstellungen. Diese Seite nennt die, die die meisten Installationen ändern wollen, für beide Wege, Nacho zu installieren.

- Mit Helm stehen sie in `values.yaml` und wirken nach [`helm upgrade`](./kubernetes.md#festlegen-wer-sich-registrieren-darf).
- Mit Docker Compose stehen sie in `nacho.env` neben `compose.yaml`, ein `NAME=Wert` je Zeile, und wirken nach `docker compose up --detach --wait`.

## Accounts und Spaces

| Was | Helm | Docker Compose |
| --- | --- | --- |
| Wer sich registrieren darf: `open` (Standard, alle), `domains` (nur bestimmte Domains) oder `off` (niemand) | `registration.mode` | `NACHO_REGISTRATION` |
| Die Domains bei `domains` | `registration.domains: [example.com, example.org]` | `NACHO_REGISTRATION_DOMAINS=example.com,example.org` |
| Wer Spaces anlegen darf: `everyone` (Standard, alle) oder `platform-admins`, die dann in der nächsten Zeile stehen müssen | `spaces.creation` | `NACHO_SPACE_CREATION` |
| Die Administratoren der Installation, nach Adresse | `platformAdmins: [admin@example.com]` | `NACHO_PLATFORM_ADMINS=admin@example.com` |
| Der Name, unter dem Browser Nacho installieren | `appName` | `NACHO_APP_NAME` |

Mit `off` registriert sich niemand: [Du legst die Accounts an](./maintenance.md#accounts). Mit `domains` funktionieren vorhandene Accounts weiter.

## Anmeldung über einen Anbieter

Außer mit einem Passwort können sich Leute über Google, Microsoft oder jeden Anbieter anmelden, der OpenID Connect spricht, zum Beispiel Keycloak. Lege dort einen vertraulichen Client („confidential“) mit der Weiterleitungsadresse `https://chat.example.com/auth/callback/<id>` an. Die `<id>` ist `google`, `microsoft` oder die, die du für deinen Anbieter wählst.

### Helm

```yaml
signIn:
  password:
    enabled: true      # false: nur die Anbieter melden an
  google:
    enabled: true
    clientId: 1234.apps.googleusercontent.com
  microsoft:
    enabled: true
    clientId: 00000000-0000-0000-0000-000000000000
    tenant: organizations   # oder common, consumers, die ID deines Tenants
  providers:
    - id: company
      name: Firmenkonto     # der Text auf dem Button
      issuer: https://sso.example.com/realms/acme
      clientId: nacho
      emailTrusted: true
      accounts: all
```

Die Client-Secrets stehen im Secret `nacho-identity-providers`. Lege es vor dem Upgrade an, mit einem Feld für jeden Anbieter, den du benutzt:

```sh
kubectl create secret generic nacho-identity-providers --namespace nacho \
  --from-literal=googleClientSecret='…' \
  --from-literal=microsoftClientSecret='…' \
  --from-literal=company='…'
```

### Docker Compose

Die Anbieter sind eine Zeile JSON, und jedes Client-Secret hat eine eigene Zeile:

```sh
NACHO_SIGN_IN_PASSWORD=true
NACHO_SIGN_IN_PROVIDERS='[{"id":"google","name":"Google","kind":"google","clientId":"1234.apps.googleusercontent.com","emailTrusted":true,"accounts":"registration"},{"id":"company","name":"Firmenkonto","issuer":"https://sso.example.com/realms/acme","clientId":"nacho","emailTrusted":true,"accounts":"all"}]'
NACHO_SIGN_IN_PROVIDER_SECRET_GOOGLE='…'
NACHO_SIGN_IN_PROVIDER_SECRET_COMPANY='…'
```

Für Microsoft hat der Eintrag `"kind":"microsoft"`, `"issuer":"https://login.microsoftonline.com/organizations/v2.0"`, `"emailTrusted":false` und `"accounts":"registration"`. Ohne das Letzte bekommen alle einen Account, die ein Geschäftskonto bei Microsoft haben.

### Was die Felder eines Anbieters bedeuten

| Feld | Bedeutung |
| --- | --- |
| `emailTrusted` | `true`: Der Anbieter hat die Adressen bestätigt. `false`: Nacho schickt zuerst einen Link an die Adresse. |
| `accounts` | `all` (Standard): Alle, die der Anbieter anmeldet, bekommen einen Account. `registration`: nur die, die sich nach der Einstellung oben registrieren dürfen. |
| `followSession` | `true`: Eine Sitzung in Nacho endet, wenn die Sitzung beim Anbieter endet. Standardmäßig aus. Der Anbieter muss zulassen, dass Nacho ein Refresh Token mehrmals benutzt; in Keycloak bleibt „Revoke Refresh Token“ aus. |

Mit `followSession` kann Keycloak das Ende einer Sitzung auch sofort melden. Es muss dafür im selben Cluster laufen: Trage dort `http://nacho-api.nacho.svc:9090/auth/backchannel-logout/<id>` als Back-Channel-Logout-URL ein. Mit NetworkPolicies lass seinen Namespace herein:

```yaml
signIn:
  backchannelFrom:
    - namespaceSelector:
        matchLabels: { kubernetes.io/metadata.name: keycloak }
```

Passkeys gehören zum Hostnamen. Ändert sich die Adresse der Installation, kann niemand mehr seinen Passkey benutzen; sag den Leuten vorher, dass sie ihre Wiederherstellungscodes bereithalten sollen.

## Funktionen, die andere Systeme erreichen

Alle sind standardmäßig an, außer den verbundenen Anwendungen mit Docker Compose.

| Was | Helm | Docker Compose |
| --- | --- | --- |
| [Vorschauen für Links](../messages/write.md#vorschauen-für-links) | `linkPreviews.enabled` | `NACHO_LINK_PREVIEWS` |
| Eigene Slash-Commands, Event-Abonnements und Web-Requests von Workflows | `outboundIntegrations.enabled` | `NACHO_OUTBOUND_INTEGRATIONS` |
| [Verbundene Anwendungen](../integrations/ai-assistants.md) wie KI-Assistenten | `mcp.enabled` | `NACHO_MCP_ENABLED` |
| Fehlerberichte des Web-Clients an deine Installation, nie an andere | `clientErrorReports.enabled` | `NACHO_CLIENT_ERROR_REPORTS` |

Adressen, die Mitglieder eingeben, ruft Nacho nur auf den Ports 80 und 443 auf und nie in einem privaten Netz. Diese Einstellungen ändern das:

| Was | Helm | Docker Compose |
| --- | --- | --- |
| Systeme im privaten Netz, die erlaubt sind, mit ihrem genauen Namen | `outbound.internalHosts` | `NACHO_OUTBOUND_INTERNAL_HOSTS` |
| Die einzigen Hosts, die aufgerufen werden | `outbound.allowHosts` | `NACHO_OUTBOUND_ALLOW_HOSTS` |
| Hosts, die nie aufgerufen werden | `outbound.denyHosts` | `NACHO_OUTBOUND_DENY_HOSTS` |
| Weitere gesperrte Adressbereiche, zum Beispiel öffentliche Adressen deines Clusters | `outbound.blockedRanges` | `NACHO_OUTBOUND_BLOCKED_RANGES` |
| Ein Proxy für diese Aufrufe; er muss das private Netz dann selbst schützen | `outbound.proxy` | `NACHO_OUTBOUND_PROXY` |

Listen sind mit Helm YAML-Listen und mit Docker Compose durch Kommas getrennt.

Die meisten Anwendungen stellen sich selbst vor: Nacho holt ein Dokument über sie bei ihrem Anbieter. Eine ohne solches Dokument muss in `mcp.applications` stehen. Hat Nacho keinen Weg ins Internet, gilt das für alle, zum Beispiel für Claude Code:

```yaml
mcp:
  applications:
    - clientId: claude-code
      name: Claude Code
      redirectUris: [http://localhost/callback]
```

Mit Docker Compose steht dieselbe Liste als JSON in `NACHO_MCP_APPLICATIONS`. Außerdem muss jeder Space [Anwendungen zulassen](../integrations/ai-assistants.md#einen-space-für-anwendungen-öffnen).

## Suche nach Wortteilen

Ohne weitere Einstellung durchsucht PostgreSQL die Nachrichten, nach ganzen Wörtern und dem Anfang des letzten. Mit OpenSearch findet die Suche auch andere [Wortteile](../messages/search.md#wortteile) und bleibt mit vielen Millionen Nachrichten schnell.

| Was | Helm | Docker Compose |
| --- | --- | --- |
| Das OpenSearch des Charts, das 2 GB Arbeitsspeicher braucht | `opensearch.enabled` | Nicht verfügbar |
| Oder ein [OpenSearch, das du schon betreibst](./production.md#ein-opensearch-das-du-schon-betreibst), mit seiner Adresse | `externalOpensearch.url` | `NACHO_OPENSEARCH_URL` |
| Benutzer und Passwort für deines | das Secret `nacho-opensearch` | `NACHO_OPENSEARCH_USER`, `NACHO_OPENSEARCH_PASSWORD` |
| Womit die Namen seiner Indizes beginnen, falls mehrere Installationen es sich teilen: `nacho` (Standard) | `externalOpensearch.indexPrefix` | `NACHO_OPENSEARCH_INDEX_PREFIX` |

Du kannst es jederzeit ein- und ausschalten. Nacho füllt es von selbst, eine Million Nachrichten in ein bis zwei Minuten. Direkt nach einer Aktualisierung auf eine Version, die OpenSearch mitbringt, beginnt es 15 Minuten später. Bis dahin, und immer wenn OpenSearch nicht läuft, sucht PostgreSQL.

## Alle Einstellungen

Alle Werte des Charts beschreibt seine [values.yaml](https://github.com/u-nik/nacho-chat/blob/main/.infra/values.yaml) (auf Englisch).

## Verwandte Seiten

- [Anrufe](./calls.md)
- [Produktion auf Kubernetes](./production.md)
- [Aktualisieren und warten](./maintenance.md)
