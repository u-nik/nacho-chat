---
title: Settings of an installation
description: Who may register, how people sign in, and which functions reach the internet, for Helm and for Docker Compose.
---

An installation works without any of these settings. This page names those that most installations want to change, for both ways to install Nacho.

- With Helm, they stand in `values.yaml` and take effect with [`helm upgrade`](./kubernetes.md#decide-who-may-register).
- With Docker Compose, they stand in `nacho.env` next to `compose.yaml`, one `NAME=value` per line, and take effect with `docker compose up --detach --wait`.

## Accounts and spaces

| What | Helm | Docker Compose |
| --- | --- | --- |
| Who may register: `open` (default), `domains` or `off` | `registration.mode` | `NACHO_REGISTRATION` |
| The domains, with `domains` | `registration.domains: [example.com, example.org]` | `NACHO_REGISTRATION_DOMAINS=example.com,example.org` |
| Who may create spaces: `everyone` (default) or `platform-admins`, who then have to be named in the next row | `spaces.creation` | `NACHO_SPACE_CREATION` |
| The administrators of the installation, by address | `platformAdmins: [admin@example.com]` | `NACHO_PLATFORM_ADMINS=admin@example.com` |
| The name under which browsers install Nacho | `appName` | `NACHO_APP_NAME` |

With `off`, nobody registers: [you create the accounts](./maintenance.md#accounts). With `domains`, accounts that already exist keep working.

## Sign-in through a provider

Besides a password, people can sign in through Google, Microsoft or any provider that speaks OpenID Connect, such as Keycloak. Create a confidential client there with the redirect address `https://chat.example.com/auth/callback/<id>`. The `<id>` is `google`, `microsoft` or the one you choose for your provider.

### Helm

```yaml
signIn:
  password:
    enabled: true      # false: only the providers sign in
  google:
    enabled: true
    clientId: 1234.apps.googleusercontent.com
  microsoft:
    enabled: true
    clientId: 00000000-0000-0000-0000-000000000000
    tenant: organizations   # or common, consumers, the ID of your tenant
  providers:
    - id: company
      name: Company login   # the text of the button
      issuer: https://sso.example.com/realms/acme
      clientId: nacho
      emailTrusted: true
      accounts: all
```

The client secrets stand in the Secret `nacho-identity-providers`. Create it before the upgrade, with a field for each provider you use:

```sh
kubectl create secret generic nacho-identity-providers --namespace nacho \
  --from-literal=googleClientSecret='…' \
  --from-literal=microsoftClientSecret='…' \
  --from-literal=company='…'
```

### Docker Compose

The providers are one line of JSON, and every client secret has a line of its own:

```sh
NACHO_SIGN_IN_PASSWORD=true
NACHO_SIGN_IN_PROVIDERS='[{"id":"google","name":"Google","kind":"google","clientId":"1234.apps.googleusercontent.com","emailTrusted":true,"accounts":"registration"},{"id":"company","name":"Company login","issuer":"https://sso.example.com/realms/acme","clientId":"nacho","emailTrusted":true,"accounts":"all"}]'
NACHO_SIGN_IN_PROVIDER_SECRET_GOOGLE='…'
NACHO_SIGN_IN_PROVIDER_SECRET_COMPANY='…'
```

For Microsoft, the entry has `"kind":"microsoft"`, `"issuer":"https://login.microsoftonline.com/organizations/v2.0"`, `"emailTrusted":false` and `"accounts":"registration"`. Without the last one, everybody with a work account at Microsoft gets an account.

### What the fields of a provider mean

| Field | Meaning |
| --- | --- |
| `emailTrusted` | `true`: the provider has confirmed the addresses. `false`: Nacho sends a link to the address first. |
| `accounts` | `all` (default): everybody the provider lets in gets an account. `registration`: only those who may register, as set above. |
| `followSession` | `true`: a session in Nacho ends when the session at the provider ends. Off by default. The provider must let Nacho use a refresh token more than once; in Keycloak, "Revoke Refresh Token" stays off. |

With `followSession`, Keycloak can also report the end of a session at once. It has to run in the same cluster: enter `http://nacho-api.nacho.svc:9090/auth/backchannel-logout/<id>` as its back-channel logout URL. With NetworkPolicies, let its namespace in:

```yaml
signIn:
  backchannelFrom:
    - namespaceSelector:
        matchLabels: { kubernetes.io/metadata.name: keycloak }
```

Passkeys belong to the host name. If the address of the installation changes, nobody can use their passkey anymore; tell people before to keep their recovery codes at hand.

## Functions that reach other systems

All of them are on by default, except connected applications with Docker Compose.

| What | Helm | Docker Compose |
| --- | --- | --- |
| [Link previews](../messages/write.md#link-previews) | `linkPreviews.enabled` | `NACHO_LINK_PREVIEWS` |
| Custom commands, event subscriptions and web requests of workflows | `outboundIntegrations.enabled` | `NACHO_OUTBOUND_INTEGRATIONS` |
| [Connected applications](../integrations/ai-assistants.md) such as AI assistants | `mcp.enabled` | `NACHO_MCP_ENABLED` |
| Error reports of the web client to your installation, never to others | `clientErrorReports.enabled` | `NACHO_CLIENT_ERROR_REPORTS` |

Nacho calls addresses that members enter only on ports 80 and 443, and never in a private network. These settings change that:

| What | Helm | Docker Compose |
| --- | --- | --- |
| Systems in the private network that may be called, by their exact name | `outbound.internalHosts` | `NACHO_OUTBOUND_INTERNAL_HOSTS` |
| The only hosts that are called | `outbound.allowHosts` | `NACHO_OUTBOUND_ALLOW_HOSTS` |
| Hosts that are never called | `outbound.denyHosts` | `NACHO_OUTBOUND_DENY_HOSTS` |
| Further address ranges to refuse, for example public addresses of your cluster | `outbound.blockedRanges` | `NACHO_OUTBOUND_BLOCKED_RANGES` |
| A proxy for these calls; it then has to protect the private network itself | `outbound.proxy` | `NACHO_OUTBOUND_PROXY` |

Lists are YAML lists with Helm, and separated by commas with Docker Compose.

Most applications introduce themselves: Nacho fetches a document about them from their provider. One that has no such document has to be named in `mcp.applications`. If Nacho has no way to the internet, that goes for all of them, for example Claude Code:

```yaml
mcp:
  applications:
    - clientId: claude-code
      name: Claude Code
      redirectUris: [http://localhost/callback]
```

With Docker Compose, the same list stands as JSON in `NACHO_MCP_APPLICATIONS`. Each space also has to [allow applications](../integrations/ai-assistants.md#open-a-space-to-applications).

## Search for parts of words

By default, PostgreSQL searches the messages, for whole words and the beginning of the last one. With OpenSearch, the search also finds other [parts of words](../messages/search.md#parts-of-words) and stays fast with many millions of messages.

| What | Helm | Docker Compose |
| --- | --- | --- |
| The OpenSearch of the chart, which needs 2 GB of memory | `opensearch.enabled` | Not available |
| Or an [OpenSearch you already run](./production.md#an-opensearch-you-already-run), by its address | `externalOpensearch.url` | `NACHO_OPENSEARCH_URL` |
| The user and the password for yours | the Secret `nacho-opensearch` | `NACHO_OPENSEARCH_USER`, `NACHO_OPENSEARCH_PASSWORD` |
| What the names of its indexes begin with, if several installations share it: `nacho` (default) | `externalOpensearch.indexPrefix` | `NACHO_OPENSEARCH_INDEX_PREFIX` |

You can switch it on and off at any time. Nacho fills it by itself, a million messages in one to two minutes; right after an update to a version that brings OpenSearch, it begins 15 minutes later. Until then, and whenever OpenSearch does not run, PostgreSQL searches.

## All settings

Every value of the chart is described in its [values.yaml](https://github.com/u-nik/nacho-chat/blob/main/.infra/values.yaml).

## Related pages

- [Calls](./calls.md)
- [Production on Kubernetes](./production.md)
- [Updates and maintenance](./maintenance.md)
