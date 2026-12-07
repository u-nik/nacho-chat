# Specification: Nacho

Nacho ("Not another chat, obviously") is a multi-tenant chat platform. It is open source under the Apache License 2.0 and can be self-hosted; the maintainer also runs it as a hosted service.

Status: v0.7, agreed except for section 10 and the points marked as proposed; milestone M0 implemented · As of: 2026-12-07

This document describes what is built (sections 1 to 4) and how (sections 5 to 9). Section 10 collects what is still to be decided. Working rules for the implementation are in [`AGENTS.md`](../AGENTS.md) and [`apps/web/AGENTS.md`](../apps/web/AGENTS.md).

## Changes

**v0.7** (open source and self-hosting)

- Nacho is open source under the Apache License 2.0 and can be self-hosted; in addition, the maintainer runs a hosted service. The entire source is open (1).
- Documentation is in English.
- One Helm chart for local development, the hosted service and self-hosted installations, published with every release (7.6).
- Keycloak is bundled by default; an existing Keycloak from version 26.8 on can be used instead. Other identity providers are not supported (5.3).
- The chart fits into existing clusters; every data store can be replaced by an external service (7.1, 7.6). Proposed: names from the release, Gateway API besides Ingress, how releases are published (7.6).
- Upgrades may skip releases; seamless and lossless is only the step to the next release (7.6).
- No OpenShift support for now (1.2, 7.6). Proposed: no Kubernetes operator.
- Proposed: settings of an installation for registration, sign-in through Google and Microsoft, creating Spaces and plan limits (3.17).
- New open decision: when the repository becomes public (10).

**v0.6** (implementation of M0)

- Registration: Keycloak asks only for the email address; the password is set after confirmation (5.3).
- Realm settings defined: password length, session duration, link validity, event retention (5.3). Proposed.
- Signing out: the sign-out at Keycloak is a job in the transaction that deletes the session (5.3).
- The application's login in PostgreSQL is always named `nacho_app` (7.4).
- Migrations are short; long-running changes run as a job (6).
- New subject `sess.<session>.ended` (5.8).
- Versions and the tools added during implementation are in 6.
- Local: hostnames under `nacho.localhost` on port 8443; `task deploy` instead of Tilt (7.2).
- Section 8 lists the locations as implemented.
- What M0 contains and what deliberately comes later is in 9.

**v0.5**

- Confirmed: Go, Vite instead of Next.js, sign-in through the Go backend, virus scan in M5, no registry of its own, captcha from the EU as a third-party Keycloak extension.
- Only what is in section 10 remains open.

**v0.4**

- NATS instead of Valkey for distributing events and for presence (5.8); rate limits without a separate store (5.7).
- Review skill `nacho-review` added (8).

**v0.3**

- Keycloak holds the users itself; the SPI to the application database is dropped (5.3).
- Everything runs in the cluster, including PostgreSQL and object storage; backup and restore described (7.4).
- The observability stack exists and is not part of the project (4.4).
- URLs stay path-based; subdomains and custom domains are prepared (5.13).
- Virus scan described technically (5.10).
- Own design system (5.12).
- Confirmed: Markdown input field, built-in slash commands, Spaces for everyone, Google and Microsoft for sign-in, what happens to messages of deleted accounts, targets.
- Product name Nacho.

**v0.2**

- Slash commands, multiple owners, multiple default channels, typing indicator.
- Web client and infrastructure revised.

## Decision status

"Confirmed" means: specified or chosen this way by the maintainer. "Proposed" means: a recommendation that can still be overturned.

| # | Topic | Decision | Status |
|---|---|---|---|
| 1 | Product type | Open source for self-hosting; in addition, a hosted service run by the maintainer for many unrelated tenants | confirmed |
| 2 | Clients | Web only at first | confirmed |
| 3 | Identity provider | Keycloak with its own user store, without SPI; bundled by default, alternatively an existing Keycloak from 26.8 on; no other identity providers | confirmed |
| 4 | Sign-in model | One realm, one account per email address, one sign-in for all Spaces; email and password, Google, Microsoft | confirmed |
| 5 | Tenant SSO | Not in v1, but prepared | confirmed |
| 6 | Scope of v1 | Core plus threads/reactions/mentions, files, search, presence/notifications, built-in slash commands | confirmed |
| 7 | Creating Spaces | Every account with a confirmed email address | confirmed; restriction per installation proposed (3.17) |
| 8 | Deleted accounts | Messages remain in the Space, the author becomes "Deleted user" | confirmed |
| 9 | Targets | As in 4.1 | confirmed |
| 10 | URL scheme | Path-based; subdomains and custom domains prepared | confirmed |
| 11 | Operations | Kubernetes, kind locally; one Helm chart for local development, the hosted service and self-hosting; data stores in the cluster by default, each replaceable by an external service (7.6) | confirmed |
| 12 | Observability | Nacho brings no stack; the hosted service uses an existing one (4.4) | confirmed |
| 13 | Design system | Own, built on roles and tokens with a check script; no registry of its own as long as there is only one frontend | confirmed |
| 14 | Input field | Markdown text field | confirmed |
| 15 | Backend language | Go (reasoning in 6.1) | confirmed |
| 16 | Web client | React 19, TypeScript, Vite, TanStack Router/Query/Virtual/Hotkeys; no Next.js (5.12) | confirmed |
| 17 | Data storage | PostgreSQL, shared schema, `space_id` plus row-level security | proposed; takes effect with the first tenant tables in M1 |
| 18 | Real time | WebSocket service, fan-out through NATS | confirmed |
| 19 | Web sign-in | The Go backend runs the sign-in, the browser gets only a session cookie | confirmed |
| 20 | Structure | Modular monolith with three separately scalable roles | proposed; implemented this way in M0 |
| 21 | Virus scan | ClamAV, added in M5 before the first paying customer (5.10) | confirmed |
| 22 | Captcha | Alternative from the EU as a third-party extension in the Keycloak image; product choice in M1 | confirmed |
| 23 | License | Apache License 2.0; the entire source is open. Private additions of the hosted service connect through interfaces in the core, added when needed (1) | confirmed |
| 24 | Distribution | Self-hosting with the Helm chart; OpenShift not supported for now (7.6) | confirmed; how releases are published proposed (7.6) |
| 25 | Kubernetes operator | None; reconsidered when the hosted service offers dedicated instances per customer (7.6) | proposed |
| 26 | Upgrades | Releases may be skipped, with the risks in 7.6 and no guard against it; seamless and lossless only between consecutive releases | confirmed |
| 27 | Language | English for all documentation; code comments and the other texts outside the documentation as well (9); code, identifiers and commit types were English already | confirmed for documentation; the rest proposed |
| 28 | Settings of an installation | Registration, sign-in through Google and Microsoft, creating Spaces and plan limits configurable per installation (3.17) | proposed |

## 1. Goal and scope

A team chat platform modeled on Slack. Every tenant gets its own Space with its own members, channels and content. A person signs in once and uses a Space switcher to move between all Spaces in which they are a member.

**Open source and hosted service.** Nacho is open source under the Apache License 2.0. Anyone can run it in their own Kubernetes cluster with the published Helm chart (7.6). In addition, the maintainer runs Nacho as a hosted service for many tenants on their own infrastructure, with the same chart and the same images. The code has no features reserved for the hosted service. Whatever the hosted service connects beyond that, billing for example, attaches through interfaces in the core; they are added when the need arises.

### 1.1 Included in v1

- Registration, sign-in, account management
- Creating Spaces, Space switcher, invitations, roles
- Public and private channels, direct messages (1:1 and groups)
- Messages in real time, editing, deleting
- Threads, reactions, mentions
- Slash commands (built-in)
- File uploads with thumbnails
- Full-text search
- Presence, typing indicator, read state with unread counters
- Notifications in the browser, via Web Push and via email

### 1.2 Not in v1

- Audio and video calls, screen sharing
- Bots, webhooks, public API, custom slash commands of tenants (extension point in 3.10)
- Shared channels between Spaces
- Native desktop and mobile clients (the web client and API are built so that such clients can connect later)
- Tenant-owned identity provider (prepared, see 5.3)
- Identity providers other than Keycloak (not planned; an existing Keycloak can replace the bundled one, 5.3)
- OpenShift; a Kubernetes operator (proposed) (7.6)
- Subdomain or custom domain per Space (prepared, see 5.13)
- Billing (plan field and limits per Space are prepared)
- End-to-end encryption (conflicts with server-side search and notifications)
- Guest access, link previews, custom emoji, user groups, scheduled messages, pinned messages

## 2. Terms

| Term | Meaning |
|---|---|
| Account | Global identity of a person, unique by email address. |
| Space | A tenant. A self-contained area with its own members, channels, messages and files. |
| Membership | Link between an account and a Space, with a role and a Space-specific profile. Within a Space, a person always appears as a member, never as an account. |
| Conversation | Umbrella term for everything that holds messages: public channel, private channel, direct message, group direct message. |
| Thread | Replies to a message, one level deep. |
| Installation | One deployment of Nacho with its own database, Keycloak realm and hostnames. The hosted service is one installation; every self-hosted deployment is another. |
| Platform admin | Role of whoever runs an installation, across all its Spaces. Not a member of any Space. |

## 3. Functional requirements

### 3.1 Account and sign-in

- Registration with email and password or through Google or Microsoft (where the installation has set them up, 3.17). The email address must be confirmed before a Space can be created or an invitation accepted.
- Registration is protected against abuse: captcha, rate limit per IP address, protection against password guessing. With an existing Keycloak, captcha and rate limit depend on how it is set up (5.3); the rate limit also depends on the Ingress controller (7.6).
- Password reset, email address change and two-factor sign-in (TOTP, passkeys) run through Keycloak.
- One sign-in applies to all Spaces. Signing out ends the session in all Spaces and all tabs.
- The account has a global profile (name, avatar, language). The application asks for the name at the first sign-in. Display name and avatar can be overridden per Space.
- Members of a Space do not see in which other Spaces a person is a member.
- Deleting an account: removes all memberships, the profile and the login. Messages remain in the Space; the author shows as "Deleted user". If the person is the last owner of a Space, they must first appoint another owner or delete the Space.

### 3.2 Spaces and Space switcher

- Every account with a confirmed email address can create Spaces and becomes their first owner, unless the installation restricts this (3.17, proposed). The number of new Spaces per account and day is limited.
- A Space has a name, an icon and a unique slug for the URL. The slug is a valid DNS name (lowercase letters, digits, hyphen, at most 63 characters) and none of the reserved names (`app`, `auth`, `api`, `www`, `admin`, `files`, `mail`, `status` and similar), so that it can later serve as a subdomain.
- The Space switcher shows all Spaces of the account with their icon and a counter for unread messages and mentions. The counters update live, including for Spaces that are not currently open.
- Switching happens without signing in again and without reloading the page. The last opened Space and the last opened conversation per Space are remembered.
- From the switcher: create a new Space, accept open invitations.
- Deleting a Space: owners only, with confirmation. 30-day restore period, then final deletion including files.

### 3.3 Roles and permissions

| Action | Owner | Admin | Member |
|---|---|---|---|
| Delete the Space | yes | no | no |
| Appoint and demote owners | yes | no | no |
| Change Space settings | yes | yes | no |
| Assign the roles Admin and Member, deactivate or remove members | yes | yes, except for owners | no |
| Invite members | yes | yes | configurable per Space |
| Create channels | yes | yes | configurable per Space |
| Set default channels | yes | yes | no |
| Join public channels, write messages | yes | yes | yes |
| Archive or delete channels | yes | yes | no |
| Delete other people's messages | yes | yes | no |
| Use `@channel` and `@here` | yes | yes | configurable per Space |

**Multiple owners.** A Space has one or more owners with equal rights, so that someone can still act in case of illness or absence.

- Every owner can appoint further owners and demote owners, including others.
- A Space always has at least one owner: the last one can neither be demoted nor removed and cannot leave the Space.
- Protection against abuse among owners with equal rights: appointment, demotion and deletion of the Space go out as an email to all owners and into the audit log; any owner can undo the deletion for 30 days.

The role "Guest" (access only to explicitly granted channels) is provided for in the data model but is not part of v1.

### 3.4 Invitations

- Invitation by email: single-use link, valid for 7 days, bound to the invited address. It can be accepted only by the account with exactly this confirmed address.
- Invitation link: reusable, with an expiry date and an optional limit, revocable at any time. Can be disabled per Space.
- Anyone who does not have an account yet is sent to registration at Keycloak (email address prefilled) and then returns to the invitation.
- Admins see open invitations and can withdraw or resend them.

### 3.5 Channels

- Public channels can be found and joined by all members of the Space. Private channels are visible only to their members; joining only by being added.
- Channel names are unique per Space (lowercase letters, digits, hyphen).
- Create, rename, set topic and description, archive (stays readable and searchable, accepts no more messages), delete.
- Channel directory for browsing, joining and leaving.
- A private channel cannot be converted into a public one; the reverse is possible.

**Default channels.** Owners and admins can mark any number of public channels as default channels.

- New members join all default channels automatically.
- If a channel becomes a default channel later, one can choose whether the existing members are added as well.
- Exactly one of the default channels is the main channel. All members always belong to it; nobody can leave it. It is created when the Space is created; owners and admins can make another default channel the main channel.
- The other default channels can be left.
- As long as a channel is a default channel, it can be neither archived nor deleted nor made private.

### 3.6 Direct messages

- 1:1 and groups of up to 8 people, always within one Space. The same two people have two separate conversations in two Spaces.
- Between the same participants there is exactly one conversation per Space.

### 3.7 Messages

- Send, edit own messages (with an "edited" marker) and delete them.
- Input as Markdown in a text field. Allowed subset: bold, italic, strikethrough, inline code, code block with syntax highlighting, quote, lists, links. No HTML.
- Unicode emoji with a picker dialog.
- Maximum length 10,000 characters.
- History is loaded backwards on demand; every message has a permalink.
- One draft per conversation is kept in the browser.
- Duplicate sending on network errors is prevented by an ID assigned by the client.

### 3.8 Threads

- Replies to a message form a thread, one level deep. The thread opens in a side panel.
- The parent message shows the number of replies, the time of the last reply and the participants.
- Anyone who writes in a thread or is mentioned in it follows it automatically and is notified about new replies. Following can be switched off and on per thread.
- Replies in threads do not count toward the channel's unread counter.

### 3.9 Reactions and mentions

- Reactions: Unicode emoji, once per member and emoji per message, with a counter and a list of who reacted.
- Mentions: `@member`, `@channel` (all members of the conversation), `@here` (everyone who is currently online). Autocomplete in the input field.
- References to channels with `#channel`.
- Mentions and channel references are stored as IDs so that renames do not break old messages.

### 3.10 Slash commands

- If the input starts with `/`, the input field shows the available commands with their description and expected arguments. Selection with the arrow keys and Enter.
- A command is never sent as a message. An unknown command reports an error at the input field instead of ending up as text in the channel. Text that is meant to start with `/` is prefixed with `//`.
- The result is one of three: an effect without output (such as joining), a reply that only the person who ran the command sees and that is not stored, or a normal message.
- Every command checks the same permissions as the corresponding action in the UI.

Built-in commands in v1:

| Command | Effect |
|---|---|
| `/join #channel` | Join a public channel |
| `/leave` | Leave the current conversation |
| `/invite @member` | Add a member to the current conversation |
| `/remove @member` | Remove a member from the current conversation |
| `/topic text` | Set the channel topic |
| `/rename name` | Rename the channel |
| `/archive` | Archive the channel |
| `/dm @member [text]` | Open a direct message, optionally send right away |
| `/mute`, `/unmute` | Mute or unmute notifications of the conversation |
| `/away`, `/active` | Set own status |
| `/who` | Show the members of the conversation (visible only to me) |
| `/search term` | Open search with a term |
| `/me text`, `/shrug [text]` | Send a message in a special form |
| `/help` | Show all commands (visible only to me) |

Extension point, not v1: tenants define their own commands that call an external URL. That needs outgoing calls with a signature, protection against calls into the internal network and an identity for replies, that is, the foundation of an integration platform. The command list therefore already comes from the server in v1, so that custom commands can later appear without a change to the client.

### 3.11 Files

- One or more files per message, by picker, drag and drop or pasting from the clipboard.
- At most 100 MB per file; storage quota per Space (later depending on the plan).
- Images are shown inline with a thumbnail, other files as a card with name, type and size.
- Only those who may read the conversation in which a file was shared have access to it.
- A file can be retrieved only once it is cleared. Until then the message shows "scanning"; a blocked file shows "blocked" and cannot be retrieved by anyone. Process in 5.10.

### 3.12 Search

- Full-text search across the messages and file names of a Space.
- Results only from conversations the searching member may read.
- Filters: conversation, author, time range, "has file".
- Quick switcher (Cmd/Ctrl+K) for channels, people and Spaces.

### 3.13 Presence, typing indicator, read state

- Status per member: online, away (after 10 minutes without activity or set manually), offline.
- Typing indicator per conversation and thread: "Anna is typing …", with more than three people "Several people are typing …". Technical details in 5.8.
- Read state per member and conversation, in sync across all devices and tabs. It yields the unread marker, the mention counter and the "New" divider in the history.
- Mark a conversation as unread.

### 3.14 Notifications

- Default triggers: direct messages, mentions, replies in threads one follows. Other channel messages only produce the unread marker.
- Configurable per conversation: everything, mentions only, muted.
- Delivery channels: browser notification when the tab is open but not focused; Web Push when the tab is closed; email when something is still unread after 15 minutes and no client was active (batched, not one email per message).
- Each delivery channel can be switched off per account.

### 3.15 Space administration

- Member list with role and status; change roles, deactivate, remove.
- Settings: name, icon, default channels, who may invite, who may create channels, who may use `@channel`.
- Audit events (role changes, invitations, deletions, settings changes, blocked files) are recorded from v1 on. A UI for them comes later.

### 3.16 User interface

- Layout: Space rail on the far left, next to it the sidebar with channels and direct messages, in the middle the history with the input field, on the right a thread or details when needed. The column widths are adjustable.
- German and English from the start, texts kept in separate catalogs.
- Light and dark color scheme.
- Fully operable by keyboard, keyboard shortcuts can be viewed and customized; target WCAG 2.1 AA.
- Supported are the current versions of Chrome, Firefox, Safari and Edge. Usable at tablet width; not optimized for smartphones.

### 3.17 Settings of an installation

Proposed. The hosted service and a self-hosted installation differ mainly in who may register and who may create Spaces. Both are settings of the installation in the chart values; the code has no separate paths for the hosted service.

| Setting | Options | Default |
|---|---|---|
| Registration | Open; limited to listed email domains; off (accounts are then created in Keycloak by whoever runs the installation, and invitations reach only existing accounts) | Open |
| Sign-in through Google and Microsoft | On where the installation provides client credentials for them | Off |
| Creating Spaces | Every account with a confirmed email address; platform admins only | Every account |
| Plan limits per Space (plan field, 1.2) | Only where configured | None |

The storage quota per Space (3.11) and the rate limits of the application (5.7) apply in every installation; their values are settings of the installation. Captcha and the rate limit per IP address at the Ingress depend on the setup (5.3, 7.6). Platform admins are assigned through the realm role in Keycloak (5.4), with an existing Keycloak as well.

Each setting arrives with the feature it governs: registration, Google and Microsoft and creating Spaces in M1, the storage quota with files in M4, plan limits with billing.

## 4. Non-functional requirements

### 4.1 Load assumptions and targets

The values are confirmed and determine what load tests and operations are designed for.

| Metric | Target v1 |
|---|---|
| Concurrently connected clients | 10,000; more through additional pods, without restructuring |
| Members per Space | up to 10,000 |
| Members per channel | up to 10,000 |
| Delivery time from sending to display for recipients (p95) | under 300 ms |
| Response time of read API calls (p95) | under 200 ms |
| Availability | 99.9% per month |
| Maximum data loss / recovery time | 5 minutes / 1 hour |
| Rolling update | without visible interruption between consecutive releases (7.6); clients reconnect on their own |

### 4.2 Security and tenant isolation

- No call may return data of a Space in which the caller is not a member. This is enforced twice: in the application and by row-level security in the database.
- For every endpoint there are automated tests that attempt access across tenant boundaries.
- No tokens in the browser; session cookie with `HttpOnly`, `Secure`, `SameSite`, bound to exactly one hostname.
- Markdown is rendered without HTML; strict Content Security Policy with a nonce per document.
- Object storage is never public; access only through short-lived signed URLs after a permission check. Uploaded files are served from a different hostname than the application and, except for harmless image formats, always as a download, so that an uploaded HTML or SVG file never runs in the context of the application.
- Rate limits per account and member for sending, inviting, searching, commands, uploads and creating Spaces.
- TLS for every connection from outside; in the cluster, NetworkPolicies and the Pod Security Standard "restricted".
- The application's database user may not bypass row-level security. Migrations run under a separate user, Keycloak has its own database.

### 4.3 Data protection

- The hosted service runs in the EU. A self-hosted installation runs wherever its operating team decides.
- Access requests and export per account and per Space; deletion of account and Space with grace periods (see 3.1, 3.2).
- Logs and traces contain no message content, credentials or personal data.
- Encryption of data at rest at the level of database volumes and object storage; backups are encrypted.
- Required for sales, but outside this document: data processing agreement, list of subprocessors, technical and organizational measures.

### 4.4 Operations

- Nacho brings no observability stack. The hosted service uses an existing one (Prometheus, Grafana, Loki, Tempo); a self-hosted installation uses its own or none. Nacho supplies only what such a stack collects: metrics under `/metrics` with a PodMonitor, alert rules and dashboards in the chart, traces via OpenTelemetry, logs on stdout.
- Health and readiness endpoints; graceful shutdown of all roles.
- If NATS fails, sending and reading remain possible; live delivery pauses, and clients catch up as soon as they are connected again.
- Backup and rehearsed restore of all persistent data (7.4).
- Schema and format changes follow expand/contract, so that old and new pods run side by side during a rollout.

## 5. Architecture

### 5.1 Overview

```mermaid
flowchart LR
  B[Browser<br/>React SPA] -->|HTTPS| IN[Ingress]
  IN -->|app: /, /api, /auth| API[api<br/>REST, sign-in, index.html]
  IN -->|app: /ws| RT[realtime<br/>WebSocket]
  IN -->|auth| KC[Keycloak]
  API --> PG[(PostgreSQL<br/>databases nacho, keycloak)]
  API -->|Events| NA[[NATS]]
  NA --> RT
  RT --> PG
  W[worker] -->|Jobs| PG
  W --> S3[(Object storage)]
  W --> AV[ClamAV]
  W --> OUT[SMTP, Web Push]
  API -->|OIDC| KC
  W -->|Sign-out| KC
  KC --> PG
  PG -.->|WAL, full backup| BK[(Backup object storage)]
  S3 -.->|Sync| BK
  B -.->|signed URLs| S3
```

### 5.2 Components

One Go program (`nacho`), one container image, three roles that run as separate deployments and scale independently:

| Role | Task | Scales by |
|---|---|---|
| `api` | REST API, sign-in flow, permission checks, all writes, serving the web client | CPU, requests per second |
| `realtime` | Holds WebSocket connections, distributes events to clients, manages presence and the typing indicator | Number of open connections |
| `worker` | Notifications, emails, thumbnails, file scanning, sign-out at Keycloak, cleanup | Backlog of the job queue |

No role holds state that has to survive a pod restart. Microservices with their own databases are deliberately not planned: they would make tenant isolation, transactions and local development harder, without solving a team or load problem at this size.

### 5.3 Identity and sign-in

**One realm for all.** One Keycloak realm serves all accounts. Keycloak answers only the question of who someone is. Spaces, memberships and roles are not in the token, so that invitations, role changes and removals take effect immediately.

**Who holds what.** Every attribute has exactly one owner:

| System | Holds |
|---|---|
| Keycloak | Email address, password, second factors, links to Google and Microsoft, sessions |
| Application | Everything else: name, avatar, language, settings, memberships. Per account, the Keycloak ID and a copy of the email address |

- At registration, Keycloak asks only for the email address. The person sets the password after confirming the address through the link in the email. Keycloak behaves this way from 26.8 on, as soon as confirmation is required: nobody can set a password for someone else's address. The application asks for the name at the first sign-in; with Google and Microsoft it is prefilled.
- The account in the application is created at the first sign-in from the claims of the ID token.
- `api` syncs the copy of the email address on every token refresh: a few minutes after a change while the person is using the application, otherwise with their next request. It is needed for invitations and notifications; whoever changes their address at Keycloak and does not open Nacho afterwards receives both at the old address until then. Syncing without any action by the person comes with notifications (M4).
- The person changes their email address, password and second factors on Keycloak's pages, linked from the settings.
- Deleting an account is a retryable job: first remove the user in Keycloak through its admin API, then anonymize the account in the application. If the job aborts, it runs again.

A user storage SPI on the application database is rejected: without an existing user base it would only add security-critical Java code for registration and password changes, and Keycloak would still need its own database for second factors and sessions.

**Google and Microsoft.** Both are set up as identity providers in Keycloak. If someone signs in through one of them and an account with the same email address already exists, Keycloak links the two only after confirmation through a link sent to that address. The email claim of an external provider is not trusted unchecked.

**Captcha.** Keycloak ships only Google's reCAPTCHA. Nacho instead uses an alternative that is operated in the EU or self-hosted, included as a third-party extension in the Keycloak image: pinned to a version and reviewed before it is adopted. The ban on custom extensions applies only to the user storage SPI. Which product is decided in M1.

**Sign-in on the web.** The role `api` is registered with Keycloak as a confidential client and runs the OIDC flow (authorization code with PKCE) itself. The browser receives only a session cookie. The benefits:

- Tokens cannot be reached by scripts in the browser.
- The WebSocket connection authenticates with the same cookie.
- Images and files can be embedded through normal URLs; `<img>` cannot send an Authorization header.

Consequences: write calls need CSRF protection (origin check and a mandatory header), and the WebSocket handshake checks the origin. The session is stored server-side in PostgreSQL. If Keycloak reports a sign-out or the token refresh fails, the session ends and the WebSocket connection is closed.

Later native clients sign in as public OIDC clients and send bearer tokens; the API then accepts both ways.

**Preparation for tenant SSO.** Later, a Space with SSO gets a Keycloak organization with an email domain and its own identity provider. So that this works without restructuring, the following applies from v1 on:

- The session records through which identity provider the sign-in ran.
- Access to a Space goes through a central check function. The rule "this Space requires sign-in through its IdP" can be added there later, including signing in again when switching into such a Space.
- The Space has an empty field for the associated organization.

**Configuration as code.** Realm, clients, identity providers and flows live in the repository and are applied with keycloak-config-cli; the sign-in pages get their own theme.

**Bundled or existing Keycloak.** The chart brings its own Keycloak by default. Instead, an installation can use a Keycloak that already exists, from version 26.8 on: registration relies on the behavior of 26.8 described above. Identity providers other than Keycloak are not supported; registration, deleting accounts through the admin API, the theme and the later tenant SSO through organizations depend on Keycloak. Browsers and pods must reach an existing Keycloak under the same name, as the bundled one (7.2). The minimum version rises only in a release whose release notes say so.

How it works with an existing Keycloak (proposed):

- Nacho gets a realm of its own there. keycloak-config-cli applies it as with the bundled Keycloak, using an admin account of that Keycloak.
- The theme is published with every release as a JAR for Keycloak's `providers` folder. Without it, the sign-in pages use Keycloak's default theme.
- The captcha extension is installed the same way; without it, registration runs without captcha. Registration and sign-in do not pass Nacho's Ingress either, so the rate limit per IP address (3.1, 5.7) is up to whoever runs that Keycloak. Brute-force protection is part of the realm and stays.
- CI tests against the bundled version and the minimum version; newer versions than the bundled one are not tested.

**Realm settings** (proposed, implemented this way in M0; all are in `.infra/templates/keycloak-realm.yaml`):

| Setting | Value |
|---|---|
| Password | At least 10 characters, not the email address |
| Failed attempts | After 10 in a row, a one-minute lockout, then increasing up to at most 15 minutes |
| Links in emails (confirm address, reset password) | Valid for 30 minutes. A sign-in that has been started stays open in `api` for one hour, so that a registration including email and password fits into it |
| Events | Keycloak records for 30 days who signed in when and from which IP address, and what was changed through the admin console. Both fall under access requests and deletion (4.3) |
| Tokens | Contain only who someone is; realm roles are in no token |
| Session | Ends after 30 days without activity, at the latest after 90 days. The session in Nacho is valid for as long |
| Access token | 5 minutes; on refresh, `api` syncs the email address |
| Refresh token | Reusable: several `api` pods refresh the same session |

**Session in the application.** The cookie carries a random token; PostgreSQL stores only its hash, with the encrypted refresh token next to it. The keys for this can be rotated while the system is running, over three releases, because pods of two releases run side by side during a rollout: the new key is first added at the end of the list so that every pod can read it, then moves to the front and encrypts, and finally the old one is removed. The last step waits as long as a session lives without activity (30 days): a refresh token is re-encrypted only at its next refresh. Removing the old key earlier signs out everyone whose token is still encrypted with it, and their session at Keycloak only expires there later.

**Signing out.** `api` deletes the session and, in the same transaction, enqueues a job that ends the session at Keycloak through the back channel. `worker` runs it immediately and retries until Keycloak has answered. In Nacho the person is thus signed out immediately, even if Keycloak is not answering at that moment, and the session there still does not stay open.

**Keycloak unreachable.** If `api` cannot refresh a token, the session stays valid and the next attempt follows shortly after: an outage of Keycloak signs nobody out. New sign-ins do not work during this time.

**Alternatives to Keycloak**, evaluated and not chosen:

| Product | Assessment |
|---|---|
| Zitadel | Written in Go, easier to operate, organizations with their own IdP are a core feature. License according to current sources AGPL-3.0. Would be the choice if Keycloak had to be learned from scratch. |
| Ory Kratos and Hydra | Building blocks without a UI; organizations and SSO per tenant only with an enterprise license. |
| Self-built sign-in | One store and no additional system, but the entire responsibility for account security would rest with us. |

Arguments for Keycloak: realm as code, theme, operation in the cluster and rollouts without signing anyone out, all of which are already proven in earlier work.

### 5.4 Authorization

All permission checks run through one layer in the application: may this member perform this action on this object? The inputs are the role in the Space, the membership in the conversation and the settings of the Space. Keycloak Authorization Services are not used. The application recognizes platform admins by a realm role.

### 5.5 Tenant isolation in the database

- Every tenant-scoped table has a column `space_id` that is part of its keys. Foreign keys include `space_id`, so that a record cannot point to data of another Space.
- Every transaction sets the current Space and account at its start. Row-level security policies compare against them. If a query forgets the filter, it returns nothing instead of other tenants' data.
- This is set per transaction and therefore works with connection pooling.
- With `space_id` in all keys, the option remains open to partition large tables later or to move individual tenants to a database of their own.

### 5.6 Data model (core)

| Table | Content |
|---|---|
| `accounts` | Global identity: Keycloak ID, copy of the email address, name, avatar, language |
| `sessions` | Web sessions with an encrypted refresh token and the IdP used |
| `spaces` | Slug, name, icon, settings, plan, field for the SSO organization |
| `memberships` | Account in a Space: role, display name, status. The ID is the member ID that everything else in the Space refers to |
| `invitations` | Email or link, token hash, expiry, uses |
| `conversations` | Type (public, private, DM, group DM), name, topic, archive status, default channel yes/no, main channel yes/no |
| `conversation_members` | Member in a conversation: read state, notification level |
| `messages` | Text, author, thread root, sequence number, edit and deletion time, full-text index |
| `reactions`, `mentions` | Per message |
| `thread_subscriptions` | Who follows which thread, with read state |
| `files`, `message_attachments` | Metadata, storage location, scan status, thumbnails |
| `notification_settings`, `push_subscriptions` | Settings and Web Push endpoints |
| `audit_events` | Who changed what and when |

The tables of the job queue (5.9) come on top.

Every message gets a globally unique, time-sortable ID (UUIDv7) and a sequence number that is gapless per conversation. The sequence number defines the order and serves as the cursor when loading more and as the read state, and the client uses it to detect whether it is missing messages.

If an account is deleted, its membership remains as an anonymized entry without a reference to the account, so that messages still have an author.

### 5.7 API

- REST with JSON under `/api/v1`. Tenant-scoped paths start with `/api/v1/spaces/{spaceId}/…`; the API knows Spaces only by their ID, never by slug or hostname.
- The OpenAPI description lives in the repository and is the source: the server's Go interfaces are generated from it and, with `openapi-typescript`, the client's TypeScript types. The types of the WebSocket events are in the same file.
- Errors have a uniform format (`code`, `error`, `requestId`, `fields`); the possible codes per operation are listed as `x-error-codes` in the description.
- All writes go through REST, including sending messages and running slash commands. That way there is exactly one path for validation, permission checks, rate limits and idempotency.
- Lists are paged by cursor, not by page number.

**Rate limits** work without a separate store:

- Rare actions (invitations, new Spaces, uploads against the quota) are counted exactly by `api` in PostgreSQL, from the rows that are created anyway.
- Frequent actions (sending, commands, searching) are limited by each pod with a counter in its own memory. This is deliberately imprecise: with n pods, n times the limit is possible in the worst case. That is enough as a brake against abuse; if a pricing plan later requires exact limits, a shared counter is added.
- Unauthenticated calls (sign-in, registration) are limited by the Ingress per IP address. With an existing Keycloak or another Ingress controller than the one the chart configures, this depends on the setup (5.3, 7.6).

### 5.8 Real time

**Connection.** Every tab opens one WebSocket connection to `realtime`. It applies to all Spaces of the account; this is how the counters in the Space switcher update live. The server sends events over the connection. The client sends only ephemeral data: heartbeats, which conversation is in the foreground, typing signal, activity.

**Distribution.** `api` stores a change in PostgreSQL and then publishes an event on NATS. Every `realtime` pod subscribes to exactly the subjects for which it has connected recipients:

| Subject | Content |
|---|---|
| `evt.<space>.conv.<conversation>` | Messages, reactions, changes to the conversation |
| `evt.<space>.member.<member>` | Personal: added to a conversation, read state from another device, notification |
| `evt.<space>.space` | Space-wide: new members, new public channels, settings |
| `typ.<space>.conv.<conversation>` | Typing signals |
| `pres.<space>` | Status changes of members |
| `sess.<session>.ended` | The session has ended. Every `realtime` pod closes its connections with code 4401; the client then does not sign in again but shows the sign-out |

This is plain publish/subscribe without storage: whatever nobody has subscribed to, NATS discards immediately. Persistent data never goes through NATS but through PostgreSQL and the job queue (5.9).

When a connection is established, `realtime` loads from the database which conversations a member may read and keeps this current through the personal events. If a member is removed, the pod cancels their subscriptions immediately.

**Delivery guarantee.** Events are an acceleration, not the source of truth. If one gets lost or the client was disconnected, the client detects the gap by the sequence number or by the reconnect and reloads through REST: the conversation list with read state and the visible part of the history.

**Typing indicator.** Purely ephemeral, without a database and without a REST call:

1. While someone is typing, the client sends a typing signal with the conversation and, if applicable, the thread over the WebSocket connection at most every 3 seconds.
2. The `realtime` pod checks against the memberships it has already loaded whether the member may write there, limits the rate and publishes the signal on `typ.<space>.conv.<conversation>`.
3. Every pod subscribes to this subject only for conversations that one of its clients currently has in the foreground. If nobody is viewing the conversation, NATS discards the signal at no further cost.
4. The receiving client shows the person as typing and starts a 5-second timer for them. Every further signal resets it. When it runs out or a message from the person arrives, the indicator disappears.
5. A stop signal exists only as an acceleration, when the input field is cleared. Nobody can rely on it, hence the timer.

The state lives in the client in a small store next to the data cache, not in React Query, and does not survive a page change.

**Presence.** As long as an account has at least one connection, the `realtime` pod keeps its status fresh in a NATS key-value store. The store lives only in memory and discards entries that have not been refreshed for 60 seconds. Changes between online, away and offline are published on `pres.<space>`. Clients report which members they currently see, receive only those members' changes and query their status once per minute; if a pod fails, the status expires on its own and this shows at the next query.

**Rollouts.** A pod that is being shut down accepts no new connections and asks its clients to reconnect in staggered batches. Clients reconnect with a random delay so that they do not all hit the remaining pods at the same time.

### 5.9 Background processing

Follow-up actions of a change (computing notifications, sending email, scanning a file, generating a thumbnail) are jobs in a queue that lives in PostgreSQL (River). The job is enqueued in the same transaction as the change: either both exist or neither, without a separate outbox table and without a second system for queues. Workers process jobs at least once; every job is built so that a repetition does not trigger anything twice.

### 5.10 Files and virus scan

**Upload flow.**

1. The client announces name, size and type. `api` checks limits and quota, creates the file with the status "uploading" and replies with a signed URL that allows only the upload of exactly this object.
2. The client uploads directly to object storage and confirms. `api` checks the size and the actual file type, sets the status to "scanning" and, in the same transaction, enqueues the scan job.
3. A worker reads the object as a stream from object storage and passes it on to ClamAV (the service `clamd` in the cluster, handed over through its network protocol). The file never lands on the worker's disk.
4. Result:
   - *Clean:* status "cleared". For images, a further job generates the thumbnail; only now, because image decoders are an attack surface too.
   - *Detection:* the object is deleted, the status becomes "blocked". The uploading person gets a notice, the audit log an entry.
   - *Scan not possible* (scanner unreachable, timeout): the job retries with growing intervals. Meanwhile the file stays locked; after the last retry there is an alert.
   - *Not scannable* (encrypted archive): cleared with the visible notice "not scanned".
5. Every status change goes as an event to the clients of the conversation; the display changes without reloading.

**The lock.** Object storage is never public. Only `api` issues a download URL, and only for files with the status "cleared" and only after a permission check. An unscanned file is therefore not reachable for anyone, not even for the uploading person. The message itself can be sent immediately; the attachment appears to everyone as "scanning", for small files for one to two seconds.

**Running the scanner.**

- `clamd` runs as a separate deployment with several replicas behind a Service and scales by CPU. It loads all signatures into memory and needs 2 to 4 GB per instance.
- `freshclam` in the same pod updates the signatures several times a day; an instance with signatures older than two days no longer reports ready.
- The size limits of `clamd` are matched to the maximum file size of 100 MB.
- Only `worker` may reach `clamd` (NetworkPolicy); `clamd` itself reaches only the signature servers.

**What the scan does and does not do.** ClamAV detects known malware. That is basic hygiene toward the recipients, not protection against targeted or new attacks. The application itself is protected not by the scan but by the way files are served: files come from a different hostname, always as a download except for harmless image formats, and with a fixed content type (4.2).

**Timing.** Status, lock and job are part of the upload from the start (M4); until ClamAV is connected, the scan job clears every file. The scanner itself comes in M5, before the first paying customer. That way neither the data model nor the client changes later.

**Storage layout.** Objects are stored under a prefix per Space, each under a random name. An object is never overwritten and is permanently removed only 30 days after deletion (7.4).

### 5.11 Search

In v1, PostgreSQL full-text search with an index on the messages. The search language (stemming for German or English) is configurable per Space. OpenSearch is added only when result quality or data volume require it.

### 5.12 Web client

The complete rules are in [`apps/web/AGENTS.md`](../apps/web/AGENTS.md).

**Building blocks:**

| Building block | Use in the chat |
|---|---|
| React 19, TypeScript strict, Tailwind 4, shadcn components, lucide, sonner, motion | Standard use |
| TanStack Query | All server data; events from the WebSocket connection write into the same cache in one single place |
| `openapi-typescript`, `openapi-fetch`, `openapi-react-query` | One API client, generated types, `api:check` in CI |
| Error catalog `ERROR_POLICIES` with codes from the API description | Standard use |
| TanStack Hotkeys with a central list and customizable shortcuts | Standard use; a chat depends on keyboard shortcuts |
| zustand | Ephemeral state: typing indicator, presence, connection status, drafts |
| cmdk | Quick switcher and selection of slash commands |
| react-markdown with remark-gfm, shiki loaded on demand | Rendering of messages |
| react-resizable-panels | Sidebar and thread column |
| Biome, Playwright, unit tests with `node --test` | Standard use |
| Runtime configuration in the HTML instead of build variables; one image for every environment | `api` renders it into `index.html` |
| CSP with a nonce per document | `api` sets the nonce |
| Automatic reload on a new version, only when idle | In addition, the WebSocket connection reports the build |
| Design system based on roles and tokens with a check script | Own look |

**In addition:** TanStack Router for routes and typed search parameters; TanStack Virtual for the history, which has to hold thousands of messages.

**Vite, not Next.js.** A Next.js server would be a backend of its own: it would sign users in, hold sessions, store settings and render every page with its data. Nacho does not take this approach:

- The Go role `api` already has these tasks. A Next.js server in front of it would be a second place for sessions and another layer that has to be operated and scaled.
- A chat is a single long-lived page. The server would render it once per session; after that, everything comes over the WebSocket connection. In the chat, almost all components would be client components.
- A statically built client can later be packaged into a desktop shell. A client that needs its server cannot.

The price: the first render does not come ready-made from the server. Instead, the client loads everything the UI needs first in a single call at startup (account, Spaces with counters, conversations of the active Space).

**Dropped along with Next.js:** `proxy.ts`, `lib/server/`, own API routes, Drizzle, `server-only`, the access token in the browser. User settings still live in PostgreSQL but go through the normal API.

**Two languages.** Texts live in typed catalogs per language; numbers, dates and plurals are formatted by the browser's `Intl`, without an additional library.

**Design system.** Nacho gets its own look with semantic color tokens, fixed type roles and a spacing scale in `DESIGN.md`, and a check script in lint. No registry of its own: a registry keeps several frontends consistent; Nacho has one. The components come from shadcn and then belong to the repository. With a second frontend (admin console, desktop client), the theme and components move into a registry.

**Input field.** A text field with Markdown and pickers for `@`, `#`, `/` and emoji. A rich-text editor can later be put in the same place.

### 5.13 Preparation for subdomains and custom domains

v1 has exactly one hostname for the application and paths of the form `/s/<slug>/…`. Later, a Space should be reachable under `<slug>.nacho.example` or a custom domain such as `chat.customer.example`. So that this becomes an extension and not a rebuild, the following applies from v1 on:

1. **The slug is a DNS name** with a list of reserved names (3.2).
2. **One place determines the Space of a request.** The server and the client each have exactly one function for this. Today it reads the path, later also the hostname.
3. **Nobody assembles URLs by hand.** The server builds links for emails and notifications through a single function; the client links only through the router. If a Space changes its address, one place changes.
4. **The API knows only Space IDs** (5.7) and is not affected by the address.
5. **The session cookie applies to exactly one hostname**, never to a whole domain. A cookie for `*.nacho.example` would hand every Space the cookie of all the others.
6. **Allowed origins come from a function**, not from a constant: for the CSRF check, the WebSocket handshake and the CORS configuration of object storage. Today it returns one value.

What comes later, without v1 standing in the way:

- A table that maps hostnames to Spaces, with proof of domain ownership through a DNS record.
- Certificates: a wildcard certificate for subdomains; for custom domains, one certificate per domain through cert-manager.
- Sign-in on other hostnames: Keycloak continues to know only the main hostname. A Space under a custom domain sends the browser there to sign in and gets back a single-use, short-lived code that it exchanges for a session cookie of its own. The `sessions` table already supports this: several cookies per account are already the normal case today (several devices).
- Switching between Spaces on different hostnames is then a page change instead of a switch within the client. The counters of the other Spaces still come over the one WebSocket connection.

## 6. Technology choices

| Area | Choice | Reasoning |
|---|---|---|
| Backend | Go | See 6.1 |
| Database access | SQL with generated, typed Go code (sqlc on pgx) | Written-out queries fit row-level security; no ORM that hides filters |
| Web client | React, TypeScript, Vite, TanStack | See 5.12 |
| Database | PostgreSQL, run with CloudNativePG | Row-level security, full-text search, job queue: one system for everything persistent. The operator provides a replica, continuous backup and point-in-time restore (7.4) |
| Event distribution, presence | NATS | Built for exactly this task: subjects with wildcards fit the tenant scheme, and a cluster of three equal nodes has no primary node as a bottleneck. Presence lives in the NATS key-value store, in memory only; NATS therefore needs no volumes |
| Rate limits | PostgreSQL, pod memory, Ingress | No separate store; see 5.7 |
| Jobs | River in PostgreSQL | Job and domain change in one transaction |
| Object storage | S3 interface, RustFS in the cluster | The application uses only the S3 interface (7.4); suitability for production is checked in M5 (10) |
| Virus scan | ClamAV | Widely used free scanner with a network service |
| Identity provider | Keycloak with theme and keycloak-config-cli | Without SPI; see 5.3 |
| Routing | Ingress, Gateway API proposed; Traefik locally and in the hosted service | The chart works with any Ingress controller (7.6); Traefik handles WebSockets without special configuration |
| Packaging, delivery | Helm chart under `.infra/`, published with every release (7.6); ArgoCD for the hosted service | One chart for every installation (7.6); with ArgoCD the desired state lives in Git |
| Secrets | External Secrets with OpenBao in the hosted service | Secrets stay out of Git and the chart |
| Observability | OpenTelemetry, metrics, alert rules, dashboards | Nacho brings no stack of its own (4.4) |
| Tasks | Taskfile (`task up`, `task check`) | One entry point for local and CI tasks |

**Versions**, set with M0. The exact versions are in `apps/server/go.mod`, the `package-lock.json` files, `.infra/Chart.yaml`, `.infra/values.yaml` and `Taskfile.yml`.

| Component | Version |
|---|---|
| Go | 1.27 |
| Node, TypeScript | 22 from 22.18 on (the unit tests load TypeScript directly), 5.9 (TypeScript 7 is not yet compatible with `openapi-typescript`) |
| React, Vite, Tailwind CSS, Biome | 19, 8, 4, 2 |
| PostgreSQL, CloudNativePG | 18, 1.30 |
| NATS | 2.15 |
| Keycloak, keycloak-config-cli | 26.8, also the minimum for an existing Keycloak (5.3); 6.6 |
| Kubernetes | kind locally with 1.36; supported versions proposed in 7.6 |
| Traefik | 3.8 |
| RustFS | 1.0 |

**Added during implementation** and not yet named above:

| Task | Tool | Reasoning |
|---|---|---|
| Go interfaces from the API description | oapi-codegen | Generates the server interface and types for `net/http` from the standard library; no web framework |
| Schema migrations | goose | SQL files embedded in the program; runs as the `migrate` command before every role |
| OIDC | go-oidc with `x/oauth2` | Verifies ID tokens and keys; the flow itself remains our own code |
| WebSocket | coder/websocket | Context-based, without further dependencies |
| Server linting | golangci-lint | Bundles the usual checks for Go |
| Browser tests | Playwright | Isolated browser contexts per person |
| Local mailbox | Mailpit | Accepts every email and has an API for the tests |
| Metrics | prometheus/client_golang | The library for the format that the observability stack collects (4.4) |
| IDs | google/uuid | UUIDv7, sortable by time, for primary keys |
| Concurrency | `x/sync` | `errgroup` for the servers of a role, `singleflight` for refreshing a token |
| Reading YAML, only in tests and scripts | `go.yaml.in/yaml`, `yaml` in the web client | Checking that the code and the API description name the same error codes and open operations |
| Component classes in the web client | clsx, tailwind-merge, class-variance-authority | Come with the shadcn components: `cn` combines classes and resolves conflicts, `cva` describes the variants of a component |
| Input validation in the web client | zod | For everything that comes from outside and has no generated type: the URL's search parameters and the configuration in the HTML |

The rule "new dependencies only with a decision in the specification" refers to these two tables and, for the web client, to the table in 5.12: whatever a role or the client includes directly is listed in one of these three places. Every such library has a license compatible with the Apache License 2.0: permissive (MIT, BSD, ISC, Apache) or copyleft limited to its own files (MPL-2.0, as River); no GPL, AGPL or SSPL.

**Migrations** run in the init container of every pod under a lock in the database; whoever comes first migrates, the others wait. While a migration is running, no new pod starts, not even one of the previous release. Migrations therefore stay short: anything that can take minutes (an index on a large table, rewriting data) does not run there but as a job of `worker`.

### 6.1 Go or Rust

Decided: Go.

The load of this system consists of waiting: holding connections, passing on events, waiting for the database and NATS. In this profile, the database and the fan-out design determine throughput, not the language.

| | Go | Rust |
|---|---|---|
| Model for many connections | One goroutine per connection, simple to write and to read | async with Tokio, powerful, but with more pitfalls |
| Memory per connection | On the order of a few tens of kilobytes | Significantly less |
| Latency spikes | Short GC pauses, not critical for chat | No GC pauses |
| Build time | Seconds; important for the loop of change, build, roll out to kind | Noticeably longer |
| Ecosystem | NATS and the Kubernetes tools are written in Go; mature libraries for PostgreSQL, OIDC and jobs | Good libraries (axum, sqlx), smaller selection |
| Type system | Simple | Stronger, events can be modeled exactly as enums |
| Speed for business logic | High | Lower; and business logic is the bulk of the code |

Rust wins where the memory and latency spikes of the connection service determine the costs, that is, at hundreds of thousands to millions of concurrent connections. The decision is reversible: `realtime` has only two interfaces, the WebSocket protocol and the NATS subjects. This one role can later be rewritten in Rust without touching the rest.

## 7. Deployment

### 7.1 Components in the cluster

An installation runs in one namespace of its choosing; the hosted service uses `nacho`. Resource names derive from the Helm release name, so several installations can share a cluster (proposed, 7.6).

- Application: deployments `api`, `realtime`, `worker`. The web client is included as static files in the same image and is served by `api`.
- Autoscaling: `api` by CPU, `realtime` by connection count, `worker` by job backlog.
- PodDisruptionBudgets, NetworkPolicies and spreading across nodes for all roles.
- Data stores, in the cluster by default and each replaceable by an external service (7.6): PostgreSQL (databases `nacho` and `keycloak`), object storage for files, separate object storage for backups.
- NATS with three nodes, without volumes.
- Keycloak (or an existing one, 5.3) and ClamAV.
- Hostnames: `app.nacho.example` (application), `auth.nacho.example` (Keycloak), `files.nacho.example` (object storage for uploads and downloads). The real domain of the hosted service is open (10); every installation sets its own.

Required and not part of the chart: an Ingress controller, CloudNativePG when the chart runs PostgreSQL, an SMTP server, and the secrets the chart names (7.6). Used by the hosted service and optional for other installations: cert-manager, External Secrets with OpenBao, ArgoCD, an observability stack.

### 7.2 Locally with kind

Nothing speaks against kind. It starts quickly, runs in CI just as on the laptop and can simulate several nodes, which is useful for testing rollouts and pod failures. For Nacho, kind is a better choice than Docker Compose, because closing connections during a rollout, scaling `realtime` and NetworkPolicies are core to the product and can be checked only in a cluster.

- The same Helm chart as in production with its own values file.
- `task up` creates the cluster, installs the required components in a slim form and rolls everything out; `task web` starts the Vite server on the host with hot reload against the running cluster.
- `task deploy` builds the images, loads them into the cluster and rolls out. Every image carries a tag derived from the content of its sources; what has not changed is neither rebuilt nor restarted. Tilt, which rebuilds on every change by itself, is not set up yet (9).
- All data stores run in the cluster, as in production, only with one instance each. Backup and restore can therefore be rehearsed locally and in CI (`task test:restore`).
- Emails land in a local mailbox (Mailpit).
- Local hostnames with TLS from a local certificate authority (mkcert), so that cookies and OIDC behave as in production: `app.nacho.localhost`, `auth.nacho.localhost` and `mail.nacho.localhost`, all on port 8443. Every browser resolves names under `localhost` to the local machine without an entry in `/etc/hosts`; port 443 is often taken on development machines.
- All tasks work with a dedicated kubeconfig under `dev/.local/` and reach no other cluster: `kubectl` and `helm` get the file and the context as arguments on every call, regardless of what the shell currently points to.
- No observability stack and no ClamAV by default; both can be switched on when needed.

Known pitfall: Keycloak must be reachable under the same name for the browser and for the pods, otherwise the issuer in the token does not match. This is solved with a DNS entry in the cluster and is part of the base setup: CoreDNS answers `auth.nacho.localhost` with the address of the Ingress controller, which listens in the cluster on the same port as on the laptop, and the pods trust the local certificate authority.

### 7.3 Where local and production necessarily differ

| Topic | Local (kind) | Production (hosted service) |
|---|---|---|
| Access from outside | Port forwarding to the laptop | The provider's load balancer |
| Certificates | Local certificate authority | Let's Encrypt |
| Storage | Local volumes, ephemeral | Replicated volumes |
| Replicas | One each | At least two per role; PostgreSQL with a replica |
| Secrets | Fixed development values | OpenBao through External Secrets |
| Email | Mailpit | SMTP provider |
| Observability, virus scan | off | on |

### 7.4 Data storage in the cluster, backup and restore

This section describes the hosted service. The chart offers the same backups to every installation with the bundled data stores; whoever replaces a data store with an external service backs it up there.

**What lives where.**

| Data | System | Backup |
|---|---|---|
| Application data; logins, passwords and second factors in Keycloak | PostgreSQL with CloudNativePG: one primary, one replica, two databases | Write-ahead log continuously, full backup daily, both to the backup object storage. Restore to any point in time within the last 30 days |
| Uploaded files | Object storage | Daily sync to the backup object storage; deleted objects are kept for 30 days |
| Events, presence | NATS, in memory only | None. A restart clears it without consequences |
| Configuration and secrets | Git and OpenBao | Outside this project |

Running PostgreSQL as a plain StatefulSet with backups by dump is not enough here: a dump loses everything since the last run, and the target is at most 5 minutes. Continuous backup of the write-ahead log achieves that; a segment is closed and written out at least every 5 minutes.

**The backup object storage is a separate instance** with its own volumes on different nodes than the file object storage and the database. That way the backup survives the loss of the database volumes and the loss of the file storage.

**The limit of this setup.** Data and backup are in the same cluster. An operating error, a broken database or a lost volume are covered; the loss of the cluster or its storage system is not. Before the first paying customer, a copy outside the cluster is therefore needed. It is the same sync with a second target: any S3 endpoint, configured in the chart. Whatever leaves the cluster is encrypted beforehand. Where it goes is open (10).

**Database and files match after a restore.** An object is never overwritten and is permanently removed only 30 days after deletion. A database that is reset to a point in time within the last 30 days therefore finds every file it references.

**Restore is rehearsed.** A weekly job restores the latest backup into a throwaway database, checks it and measures the duration against the target of one hour. If it fails or a backup is missing, there is an alert.

**Switching to managed services remains possible.** The application knows only one PostgreSQL connection and one S3 endpoint and uses nothing that a managed PostgreSQL or an S3 service does not offer. In the chart, every data store can be disabled individually and replaced by an external address. A switch is then a data migration and a change of values, not a change to the code. What is fixed is the name of the application's login, `nacho_app`: the migrations grant their privileges to it, and the roles start with no other. They also do not start if `nacho_app` is a superuser, may bypass row-level security, owns tables or is a member of a role for which one of these applies, for example after `grant nacho_migrate to nacho_app`: row-level security does not apply to the owner of a table and everyone who is a member of it.

### 7.5 CI/CD

- On every pull request: `task check` (formatting, linting, types, unit tests, comparison of the generated API types), integration tests against real PostgreSQL and NATS, tenant isolation tests.
- Before every PR, the review skill `nacho-review` runs in three passes (logic, context, scope), carried out by a subagent with fresh context.
- The API description is compared against the last release; a breaking change needs a correspondingly marked commit.
- End-to-end tests in the browser against a kind cluster in CI, with two signed-in people in separate browser contexts.
- Proposed (7.6): the chart is rendered with several sets of values (everything bundled, every data store external, an existing Keycloak) and the output is validated against the Kubernetes API of the oldest and the newest supported version. One installation in CI runs with external data stores.
- Proposed (7.6): on every release tag, build the images, the chart and the theme JAR, sign them and publish them.
- The hosted service through ArgoCD; proposed: its desired state lives in a private repository of the maintainer (7.6).

### 7.6 Self-hosting, hosted service and distribution

Confirmed: one chart for every installation, every data store replaceable by an external service, an existing Keycloak instead of the bundled one (5.3), releases may be skipped with the risks described under Upgrades and without a guard, no OpenShift for now. Everything else in this section is proposed.

**One chart for every installation.** Local development, the hosted service and self-hosted installations use the same chart from `.infra/`. The hosted service is an ordinary installation of the published chart; its values, its ArgoCD application and the paths of its secrets live in a private repository of the maintainer. This repository contains no values of the hosted service.

**Published with every release:** the images `server` and `keycloak` and the chart as an OCI artifact, all under `ghcr.io/u-nik/nacho-chat/`, plus the theme as a JAR for an existing Keycloak (5.3). Images and chart are signed. Chart and application share one version number, following semantic versioning.

**Fits into existing clusters.**

- Resource names derive from the release name; the chart sets no namespace of its own.
- Every component can be switched off and replaced by an external service: PostgreSQL (CloudNativePG, or any PostgreSQL with the logins from 7.4), object storage (RustFS, or any S3 service), NATS (subchart, or an existing NATS with credentials and TLS), Keycloak (bundled, or an existing one, 5.3). SMTP is always external.
- Routing through Ingress with any controller, or through Gateway API. Rate limits at the Ingress (5.7) depend on the controller: the chart sets them for Traefik; with other controllers, whoever runs the installation configures them.
- Before installing, the chart checks that the APIs it needs exist (CloudNativePG when it runs PostgreSQL, the Prometheus operator when the PodMonitor is on) and names what is missing.
- Secrets must exist before the installation and are referenced by name. The chart generates none: ArgoCD renders the chart without access to the cluster and would generate new values on every sync.
- The settings existing clusters commonly need: node selection, tolerations, priority class, pod annotations and labels, a registry mirror for images, service accounts. A values schema checks the values before anything is installed.
- All pods meet Pod Security "restricted".

**Supported environments.** The Kubernetes minor versions maintained upstream when a release is cut; CI tests the oldest and the newest. OpenShift is not supported for now.

**Upgrades.** Releases may be skipped: the migrations bring a database from any earlier release to the current schema. Expand/contract (AGENTS.md) keeps a rolling update seamless, and every stored format readable, only between consecutive releases. Whoever skips a release accepts the risks: pods of the old release may fail against the newer schema until the rollout has finished, and what only the skipped release would have converted can be lost or unreadable, such as data copied by a job, the arguments of jobs still waiting, or sessions. The release notes name the contract steps of every release. A guard against skipping releases is deliberately not built.

**No operator.** Helm covers installation and upgrade; CloudNativePG and keycloak-config-cli cover the tasks after installation. An operator is reconsidered when the hosted service offers dedicated instances per customer.

**Documentation for self-hosting** comes with the first public release (9): prerequisites, setting up an external PostgreSQL, an existing Keycloak, sizing, backups, upgrades.

## 8. Repository layout

The root holds only these folders and the files that are started from there.

```
apps/server/     Go: roles api, realtime, worker; migrations; openapi/openapi.yaml
apps/web/        React client
apps/keycloak/   Image with theme
.infra/          Helm chart, including the Keycloak realm
dev/             local only: kind configuration, values and scripts for the local cluster
tests/           Tests against the running stack; browser tests in tests/e2e/
docs/            Specification and domain documentation
.claude/skills/  nacho-review: check before every PR, with the patterns flagged so far
.github/         CI
Taskfile.yml  README.md  LICENSE  AGENTS.md  CLAUDE.md  .dockerignore
```

## 9. Milestones

| # | Content | Result |
|---|---|---|
| M0 | Foundation: repository, kind, Taskfile, Ingress, PostgreSQL with CloudNativePG, NATS, object storage, Keycloak with realm and theme, CI | Registration and sign-in work locally end to end |
| M1 | Accounts, Google and Microsoft, choosing and integrating the captcha, Spaces, Space switcher, invitations, roles with multiple owners, tenant isolation with tests | Two people in two Spaces, cleanly separated |
| M2 | Channels with default channels, direct messages, messages in real time, read state | Usable chat |
| M3 | Threads, reactions, mentions, slash commands, presence, typing indicator | |
| M4 | Files with scan status and lock, search, notifications | Scope of v1 complete |
| M5 | Hardening: virus scan with ClamAV, backup with a copy outside the cluster and rehearsed restore, rate limits, export and deletion, alert rules and dashboards, load tests, production environment of the hosted service | Ready for the first customers |

**State of M0.** Implemented and tested: registration with a confirmed email address, sign-in, sign-out in all tabs and at Keycloak, the real-time connection with its first event, cleanup of expired sessions as the first job, CI with checks, integration tests and browser tests in the kind cluster.

Deliberately not in M0, although described elsewhere:

| Topic | Comes with |
|---|---|
| Google and Microsoft, captcha, name at the first sign-in, texts of the remaining Keycloak pages and emails, sign-out by Keycloak through the back channel, identity provider on the session (5.3) | M1 |
| Row-level security and tenant isolation tests (5.5) | M1, with the first tenant tables |
| Autoscaling (7.1); staggered disconnecting when a `realtime` pod ends (5.8): so far it asks all clients to reconnect at once, and only the clients spread out their reconnects | M2, as soon as there is load to scale by |
| Client files across a release: during a rollout, every `api` pod serves only those of its own build; a request that lands on the other one fails (4.1) | Before the second release |
| Bucket and hostname for files (5.10, 7.1) | M4; the object storage is already running |
| NetworkPolicies, Pod Security "restricted" on the namespace of the hosted service, rate limits at the Ingress, traces, backup with `task test:restore`, secrets through External Secrets (4.2, 7.1, 7.4) | M5 |
| Tilt (7.2) | Open; `task deploy` covers the need so far |
| Chart for existing clusters (7.6; details proposed): names from the release, every data store replaceable, an existing Keycloak, checks of the required APIs, values schema, cluster settings, local-only parts moved to `dev/` | Before M1 is complete |
| Settings of an installation (3.17) | M1 for registration, Google and Microsoft and creating Spaces; storage quota with M4; plan limits with billing |
| Releases (7.5, 7.6; details proposed): published images, chart and theme JAR, signing, tests with several sets of values and Kubernetes versions, documentation for self-hosting | With the first public release (10) |
| Proposed (decision 27): translating everything outside the documentation that is still German: code comments, texts of the API description, Taskfile, CI, scripts and check scripts with their messages, chart description and error messages, titles of the browser and unit tests, error texts in the web client | Before the chart for existing clusters |

## 10. Open decisions

None of these questions holds up M0 to M4. Questions 1 to 3 must be answered by M5, question 4 before the first public release.

| # | Question | Recommendation |
|---|---|---|
| 1 | Where does the copy of the backups outside the cluster go (7.4)? | An S3 service at another provider or at another location in the EU; by M5 at the latest |
| 2 | Is RustFS mature enough for object storage in production (operation across several nodes, failure of a node)? | Check in M5 with a failure test; alternatives are Garage, SeaweedFS and Ceph. For the application it is the same S3 interface |
| 3 | Under which domain does the hosted service run? | Until then, the placeholder `nacho.example` |
| 4 | When does the repository become public, and with which release? | With the first usable release, after M2. By then, the chart for existing clusters and the documentation for self-hosting are ready (9) |
