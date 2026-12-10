# Specification: Nacho

Nacho ("Not another chat, obviously") is a multi-tenant chat platform. It is open source under the Apache License 2.0 and can be self-hosted; the maintainer will also offer it as a hosted service.

Status: v0.28, agreed except for section 10 and the points marked as proposed; milestones M0 to M5 implemented, as is the chart for existing clusters; the production environment of the hosted service is waiting for its cluster (9, 10) · As of: 2026-12-09

This document describes what is built (sections 1 to 4) and how (sections 5 to 9). Section 10 collects what is still to be decided. Working rules for the implementation are in [`AGENTS.md`](../AGENTS.md) and [`apps/web/AGENTS.md`](../apps/web/AGENTS.md).

## Changes

**v0.28** (pinned messages). Proposed: decided during implementation, without checking back.

- Pinned messages (3.18): every member of a conversation pins and unpins messages and replies there, in channels and direct messages, at most 100 per conversation (`limit_reached`); not in an archived channel and not a deleted message. Deleting a message removes its pin, and pins go with their conversation. Pinning posts nothing and notifies nobody. 1.2 no longer lists pinned messages.
- Table `pinned_messages` with `space_id` in its keys (5.6; migration `00020`). `PUT` and `DELETE /api/v1/spaces/{spaceId}/conversations/{conversationId}/pins/{messageId}` pin and unpin, braked in the class `reactions`; `GET …/pins` lists the pinned messages, newest pin first (5.7). Pinning locks the conversation, under which the limit is counted, then the message.
- A message carries `pinned` (who pinned it and when, `null` if nobody), the membership in a conversation `pinCount`: only members see the number. Pinning and unpinning count a new revision of the message, and the conversation hears `message.updated`, which names the pin with who did it and how many pins the conversation has now (`pin`), also when a pinned message is deleted. That number is data in an event, next to the message and one's own read state; AGENTS.md names it (5.6, 5.8).
- The export of a Space contains the pins of the conversations it contains (3.15); the access request of an account contains the pins it set (3.1).
- Web client: "Pin" and "Unpin" in a message's menu, a mark on the pinned message naming who pinned it, and in the conversation's header a button with the number of pins that opens their list in the right-hand column, where a thread opens otherwise; each entry leads to the message's permalink. Keyboard shortcut `Mod+Shift+L` (3.16, 5.12). It uses the new routes in the release that brings them; what that means next to a pod of the previous release is a row in section 9.

**v0.27** (web client on smartphones)

- The web client works on smartphones, in the current Safari on iOS and Chrome on Android, from a width of 320 px (3.16).
- In a narrow window, the Space rail and the sidebar are one drawer from the left, and an open thread lies over the conversation, which stays in place: reading position, draft and an edit in progress survive opening the thread and crossing the breakpoint (3.16, 5.12).
- The back button and the back gesture close the topmost layer first: thread, drawer, dialog (3.16, 5.12).
- Read is only what was visible in a history that nothing covers: a thread over the conversation, a dialog or the drawer (3.13).
- On a touch screen, a message's actions open through its menu button and a long press, targets are at least 44 px, and Enter starts a new line until a hardware keyboard shows itself (3.16, 5.12).
- The composer stays above the on-screen keyboard; suggestion lists and the emoji picker open from the bottom; dialogs fill the screen below 640 px (3.16).
- Browser tests run the flows of sending, threads, reactions, editing, switching Spaces and search on a phone, with WebKit and Chromium (5.12).

**v0.26** (installable web app). Proposed: decided during implementation.

- Browsers can install the web client as an app with a window and an icon of its own: a web app manifest with name, `display: standalone`, start and scope `/`, the background color of the design tokens and icons in 192 and 512 px plus a maskable one, which a script draws from the logo. `api` serves it as `application/manifest+json` without caching, and the CSP of the document allows a manifest only from its own origin (3.16, 5.12).
- An installation names its app with `appName`; without it, the product name applies. `api` writes the name into the manifest and into the public configuration, and the window title ends with it (3.16, 7.1).
- Where the browser offers it, the account menu installs the app. On iPhone and iPad, the profile explains "Add to Home Screen", without which notifications do not arrive there (3.14, 3.16).
- The installed app shows the unread direct messages and mentions of all Spaces on its icon, counted from the list of unread notifications, which can now be asked for certain kinds only (`kind`); the service worker does the same after a push. Signing out clears it (3.16, 5.7, 5.12).

**v0.25** (the browser bounds the history it keeps)

- The browser keeps at most 20 pages of a conversation's history, 1000 messages, and as many replies of a thread. Whoever scrolls on loads a page at one end and gives up the one at the other; the reading position stays where it is. Until now, everything ever loaded stayed until the conversation was left (5.12, 9).
- A history whose newest page is gone no longer reaches the end: new messages do not join it, "New messages" loads the end afresh, and sending leads there first. With nothing unread, "Jump to latest" does the same, as in a thread, where a reply also leads to the end and the newer replies load again at the end of what is loaded (5.12).
- A history or a thread that nobody shows any more keeps one page, to which only what arrives in the meantime is added until the browser drops it (5.12).
- Proposed, decided during implementation: which page a history keeps that nobody shows, its newest 50 messages, and nothing if it no longer reached the end, because it opens at the end again; that a message for a part that was dropped marks nothing as stale, as since M2 for a message after the end of what is loaded: paging brings that part fresh from the server, and a stale mark would fetch all 20 pages again with every message; that the browser forgets the measured heights of rows it dropped; that "Jump to latest" appears in the history too; and that what arrives while a history is shown at its end is not counted against the 20 pages (9).

**v0.24** (composer and pickers)

- The pickers that ask the server (members and channels at the composer, the quick switcher, the "Written by" filter, the selection of people for a direct message and "Add" in a channel) wait until the typing has rested for 150 ms; a call still on its way for an earlier input is aborted. A burst of typing is one call (5.12).
- A slash command can carry the input twice: with identifiers (`text`) and as typed (`plainText`). The server reads the one its command needs, so that a client no longer needs the list of commands to send one. Expand/contract: the server takes the field from this release on; the web client sends it from the next one and waits for the list until then (3.10, 5.7).
- A reference to a channel the person cannot see shows as "private or deleted channel" with a lock instead of "unknown channel". All references of a message that the person's list does not know are looked up in one call (`id` on the list of channels), and the answer stays for the session (3.9).

**v0.23** (mentions when editing)

- The field for editing a message offers the composer's suggestion lists for members, channels and emoji, not for commands (5.12).
- The client keeps its place and identifier for every name in the field, in the composer as well as when editing. Two people of the same name stay two people, and a name that was altered or typed by hand mentions nobody. This replaces "under a name, whoever was chosen last applies" (5.12).
- When an edit changes a mention, the mention counter of the members concerned follows at once. Beyond 500 of them, the conversation gets one event instead (3.9, 5.8).
- An edit notifies whom it newly mentions by name, and nobody else. If it removes a name, the notification goes with it when the mention was its only reason (proposed, 3.14). The job for this is `message_notify_named` (5.9).
- Drafts keep their format: a draft stores where each name is, and an older client still reads the names (5.12).

**v0.22** (notifications: one per message across tabs, a picture, an action and a sound)

- One place decides: the page no longer shows a notification itself. It hands the service worker what it hears of (`notification.created`), and the worker decides one request after another: nothing while a window of the application is visible and focused, whatever it shows; otherwise the notification is shown once, because a second tab's request finds it among the notifications the device knows. Until now every tab without focus showed it on its own, also while the person sat in front of another window of the application (3.14, 5.12; the open point of M4 in 9 closes).
- The pace of at most one notification per one and a half seconds moves with it into the worker and applies to all tabs together; a request that shows nothing starts no interval (proposed).
- At the moment of showing, the worker fetches the account: switching notifications off in one tab takes effect in every tab with the next notification, and so does switching them on again. Only if the account cannot be fetched does what the page knows apply; without a session, nothing is shown (proposed; until now switching on took effect in another tab only when it reloaded the account) (3.14).
- A notification shows the writer's picture (`icon`) and the application's mark for the status bar of Android (`badge`, `/badge.png`). `getNotification` names the picture (`avatarUrl`), and the CSP of the service worker allows it images of its own origin (3.14, 5.7, 5.12).
- Where the browser shows actions, a notification offers "Mark as read". The worker reads the read state of the conversation, for a reply that of its thread, and sets it up to the message with the session and the CSRF header, unless the person has read further already; `getNotification` names the message's sequence number and thread for this (`seq`, `threadRootId`). Then the notification closes; a failed call leaves it and says nothing. No inline reply: only Chrome on Android would offer it (3.14, 5.7).
- "Play a sound" in the profile, off by default, stored with the account (`accounts.notify_sound`, migration `00019`, `NotificationChannels.sound`). An open page plays a short sound from the bundle when the worker shows a notification that page asked for; a page the person has never interacted with stays silent, because browsers block it. Pushes with no page open sound as the system is set (3.14, 5.6).
- The worker still accepts what a page of the previous build reports (`seen`); such a page shows notifications itself, as before. The other way round, the worker confirms each request at once; a page that hears no confirmation within three seconds takes it for a worker of the previous build, which stays with a browser whose check for a new one reached a pod of that build during a rollout. The page then reports what it heard of, as that build's pages did, and has the browser fetch the current worker. Until that one runs, what the pages hear of is not shown, the counters show it; a current worker that was merely slow to start shows it all the same, without the sound (proposed) (3.14). The worker's own texts (the general notice, the action) follow the account's language when a page hands it the notification, as the page's general notice did until now, and the browser's after a push (proposed).

**v0.21** (emoji: skin tones, and one reaction per emoji whatever its spelling)

- Two spellings of an emoji are one reaction: the server compares reactions by a key, the emoji without variation selectors, so that "❤" and "❤️" share one counter. The message carries the emoji under the spelling that arrived first; the limit of 20 different emoji counts keys (3.9).
- `reactions` gets the key as a column, by expand/contract: this release adds it without a value, fills it on every write and reads rows without one by the same rule, so that nothing shows an emoji twice from the first moment on. Whoever reacts to a message merges its older rows on the way, and the job `reaction_keys` fills in the rest and merges what two spellings kept apart. The migration builds no index for it: the job reads the table. The next release makes the column required and moves the primary key to it (5.6, 5.9, 9; migration `00018`).
- The emoji picker offers the five skin tones of Unicode: the preferred one through a control in its header, the others of a single emoji after a long press or a right click. The preference is a setting of the account, `emojiSkinTone` in the profile, and applies to the picker and to the keyword after `:` on every device (3.1, 3.9, 5.7, 5.12). An emoji in another skin tone is another reaction.
- Proposed, decided during implementation: the message keeps the spelling that arrived first as it arrived, because the server has no table of emoji from which to make it the fully qualified one (3.9, 9); the names of the tones in the API (`none`, `light`, `medium_light`, `medium`, `medium_dark`, `dark`); the raised hand as the picture of a tone; the keyboard shortcut `Alt+Enter` for the skin tones of one emoji, because the Mac has no key for what a right click does (3.16); that the queries merge two spellings when reading, the exports included, so that the job changes nothing anyone sees; and that the job is periodic like `search_sweep`, because a pod of the previous release stores reactions without a key for as long as a rollout takes.

**v0.20** (removing a single file from a sent message). Proposed: decided during implementation, without checking back.

- A sent file can be removed from its message without losing the message, its replies or reactions: `DELETE /api/v1/spaces/{spaceId}/files/{fileId}` now also applies to a file attached to a message. Whoever may delete the message may do it: its author, and owners and admins in a conversation they read; for anyone else in the conversation it is `403 forbidden`, for anyone who does not read it `404 not_found`. Not in an archived channel, not on a deleted message; a blocked file goes the same way (3.3, 3.11, 5.10).
- A message keeps text or at least one file: the last file of a message without text stays (`409 message_would_be_empty`), and the web client offers to delete the message instead (3.11, 5.7).
- In one transaction, under the lock of the conversation and then of the message: the file is deleted, the message counts a new revision, its entry in the search index loses the name of the file, and the conversation hears `message.updated`. The message is not marked as edited. The object goes 30 days later like that of every deleted file; the quota is free at once (3.11, 3.12, 5.8, 7.4).
- If somebody other than the author removes the file, the audit log records `message.file_removed` with the name of the file, without the text (3.3).
- The route is braked in the rate limit class `messages`, also when it withdraws a file before sending (5.7).
- The web client offers "Remove file" in a menu on the file card and on the thumbnail, for whoever may, with a confirmation; the editing field lists the files with the same action (3.11). It uses the route for sent files in the release that brings it; what that means next to a pod of the previous release is a row in section 9.

**v0.19** (a picture of one's own per Space)

- A member can show a picture of their own in a Space instead of the avatar of their account: in the dialog "Your profile in this Space", next to the display name, which could already be overridden. It applies immediately and is removed only after a confirmation prompt; the member's other Spaces keep the avatar of the account (3.1).
- The picture is stored in `member_avatars`, with its identifier on the membership; `getMemberAvatar` serves it and otherwise the avatar of the account, and `avatarUrl` names whichever applies. Only the member sets and removes it (`PUT` and `DELETE …/members/{memberId}/avatar`, rate limit class `pictures`); `spaceAvatar` on the member says whether it is one of their own (proposed; 5.6, 5.7, 5.10).
- Leaving the Space or being removed from it takes the picture away, and so does deleting the account; being deactivated keeps it. A new or removed picture, and one that goes with the membership, reports `member.updated` (5.8).
- The access request names the picture with the membership, the export of a Space with each member; the export reads members 50 at a time instead of 500, because each can bring a picture (proposed; 3.1, 3.15, 5.7).
- The web client uses the new routes in the same release as the server. As long as there is no release, an old version never runs next to the new one (9).

**v0.18** (the picture of a Space for whoever is invited). Proposed: decided during implementation, without checking back.

- The preview of an invitation and the open invitations in the Space switcher show a Space's icon as a picture where it has one, not only as an emoji. `InvitedSpace` carries `iconUrl`; the picture comes from `GET /api/v1/invitations/{token}/icon` behind a link and from `GET /api/v1/account/invitations/{invitationId}/icon` for an invitation to one's own address. The first serves whoever the invitation is open to (every signed-in account for an open link, the account with the invited address for an invitation by email), the second the account the invitation is offered to; everyone else gets `404 not_found` (3.4, 5.10).
- A transaction also sees the picture of the Space behind an open invitation whose token it presents or that goes to the address of its account, read-only (5.5, 5.10; migration `00016`).
- The web client shows the picture in the release that brings the field and the routes; what that means next to a pod of the previous release is a row in section 9.

**v0.17** (threads: unread replies on the channel, the permalink of a reply, leaving a channel). Everything here is proposed: decided during implementation, without checking back.

- A followed thread with unread replies is marked on its parent message in the channel, with the number of new replies, until the thread is read. What is unread is the person's own and not part of the message: the client asks for the threads the person follows in the conversation (`listThreads` with `conversationId`), and `threads.changed` keeps them current (3.8, 5.7, 5.8, 5.12).
- The permalink of a reply opens its thread at that reply, however far back it is. The replies of a thread are read like the history, in both directions from a sequence number, with the parameters the route already had: the client computes the page around the reply from its number, as it does for a message in the history. The thread column loads older replies on request and newer ones at the end of what is loaded, and offers "Jump to latest" (3.16, 5.7, 5.12).
- Whoever leaves a channel or is removed from it loses their thread subscriptions and notifications there, in the same transaction; back in the channel they follow nothing. Previously the rows stayed, hidden, until the conversation was deleted (3.8, 3.14, 5.6). What was left behind before goes when its member comes back to the channel, and otherwise once through the job `left_channel_cleanup`; migration `00015` brings its function and enqueues it (5.9).

**v0.16** (events for names, pictures, invitations and restored Spaces)

- A new name or picture reaches open browsers: `member.updated` goes to a Space when a display name there changes, and to every Space in which the account is an active member when its name or avatar changes. The browser loads the member once and replaces name and picture wherever it shows them, without reloading a list; for a display name, `members.changed` comes along for one more release (3.1, 5.8).
- `invitations.changed` reaches whoever may see the invitations of a Space, each member on their own subject, when an invitation is created, renewed, accepted or revoked, and the account an invitation by email is addressed to, so that the Space switcher offers it at once (3.4, 5.8).
- A restored Space reappears for every active member: the job `space_restore_notify` tells their accounts with `memberships.changed`, 500 per transaction (5.8, 5.9).
- The client of this release applies the new events and still loads the lists of invitations when they open; it relies on the events from the next release on (5.8).

**v0.15** (client files across a rolling update). Everything here is proposed: decided during implementation, without checking back.

- During a rolling update, every `api` pod also answers for the files under `assets/` of the other build: before it reports ready, a pod puts the files of its build into object storage under `web/assets/`, and it answers a request for a file it lacks from there. Without object storage it becomes ready after 30 seconds anyway and answers `404` as before; `nacho_web_assets_fallback_total` counts these answers (5.12). Whoever may write to the bucket can thereby serve scripts on the application's origin (4.2). Until now, a browser that got the document from a new pod and asked an old one for its scripts saw a blank page, and a tab of the old build could no longer load a chunk from a new pod; the open point of M0 closes (9).
- The prefix `web/` in the bucket belongs to no Space and counts toward no quota. The files lie there by periods of 30 days, once in every period a pod of their build ran in; `web_assets_cleanup` removes daily the periods that ended 90 days ago, so what no build has published in the last 90 days goes (5.9, 5.12, 7.1). The backup copies it along like the files (7.4).
- `api` refuses to start with a file under `assets/` whose name does not have the form of one with the hash of its content (`<name>-<hash>.<extension>`), whose name is longer than 128 characters, that lies in a directory below or is larger than 8 MiB: pods of other builds could not serve it (5.12).
- `task test:rollout` rolls out a second build with other files in the local cluster while browsers of both builds load their files through the Ingress (5.12, 7.2).

**v0.14** (installations in CI)

- Besides the bundled installation, CI installs the chart in kind clusters of their own: with every data store outside the chart, with an existing Keycloak at the minimum and at the bundled version, and the bundled installation on the oldest supported Kubernetes as well; each with the network check and browser tests. A version tag publishes nothing unless CI passed on its commit (7.5, 7.6).
- An existing Keycloak stays in the same cluster, and its version range is tested in CI at both ends with the JARs of the release; question 7 in 10 is closed (5.3, decision 33).
- The minimum version of an existing Keycloak is stated in one place, `.infra/Chart.yaml`; `task check` compares the docs with it (5.3).
- A browser test checks that `worker` sends an owner notice only after the admin API of Keycloak has named the address (5.3).
- Fixed: `worker` refused to start when an existing Keycloak is served under a path prefix, because it took the address of the admin API as scheme and host only; it now keeps the prefix (5.3).

**v0.13** (chart for existing clusters, settings of an installation, releases)

- The chart fits into existing clusters: resource names derive from the release, Gateway API as an alternative to Ingress, a values schema, checks of the required APIs before anything is installed, node selection, tolerations, priority class, pod annotations and labels, a registry mirror and a service account of its own. Mailpit and the development secrets moved from the chart to `dev/manifests/` (7.1, 7.2, 7.6).
- The workloads carry `app.kubernetes.io/instance` in their selectors. Selectors cannot be changed on an existing Deployment or StatefulSet: an installation from before v0.13 is installed anew, locally with `task down && task up`. There is no other installation yet.
- An existing Keycloak instead of the bundled one (`keycloak.enabled=false`), in the same cluster, checked by hand in the local cluster. Whether it stays limited to the same cluster and how the supported versions are tested is open (5.3, 10).
- Settings of an installation: registration open, limited to email domains or off, and creating Spaces for everyone or for platform admins only. Without registration, Google and Microsoft only sign in to accounts that exist. Platform admins carry the realm role `platform-admin`, the only realm role that reaches a token (3.17, 5.3, 5.4; migration `00014`).
- Releases: on every version tag, CI publishes the images for amd64 and arm64, the chart as an OCI artifact and the JARs for an existing Keycloak, all signed with cosign without a key of its own, and drafts the release (7.5, 7.6).
- `task check` validates the chart with every set of values against the Kubernetes API of the oldest and the newest supported version (6, 7.5).
- The texts outside the documentation that were still German are translated (decision 30).
- The guide for self-hosting (`docs/operations.md`) covers installing from the published chart, verifying signatures, existing clusters, an external PostgreSQL and an existing Keycloak (7.6).

**v0.12** (open source and self-hosting)

- Nacho is open source under the Apache License 2.0 and can be self-hosted; in addition, the maintainer will run a hosted service. The entire source is open (1).
- Documentation is in English.
- One Helm chart for local development, the hosted service and self-hosted installations, published with every release (7.6).
- Keycloak is bundled by default; an existing Keycloak from version 26.8.2 on can be used instead, proposed up to the bundled version and in the same cluster. Other identity providers are not supported for now (5.3).
- Every data store can be replaced by an external service (7.1, 7.6). Proposed: names from the release, Gateway API besides Ingress, how releases are published (7.6).
- Upgrades may skip releases; seamless and lossless is only the step to the next release (7.6).
- No OpenShift support for now (1.2, 7.6). Proposed: no Kubernetes operator.
- Proposed: settings of an installation for registration, sign-in through Google and Microsoft, creating Spaces and plan limits (3.17).
- New open decision: when the repository becomes public (10).

**v0.11** (implementation of M5). Everything here is proposed: decided during implementation, without checking back.

- Virus scan with ClamAV: `worker` passes every file on to `clamd` as a stream, without a library. Whatever nobody can scan is cleared as "not scanned" and gets no thumbnail; without a scanner this applies to every file (3.11, 5.10).
- On a detection, the object stays in place, unreachable, until the file is deleted, and goes like any other 30 days after that; previously this said that it is deleted immediately. The blocked file therefore still counts toward the quota (3.11, 5.10).
- The uploading person learns of a detection through the event `file.blocked`; at the composer, a blocked file is no longer sent along (3.11, 5.8).
- `file_scan` runs in a queue of its own (`scans`) with ten attempts over about four hours; `nacho_file_scans_total` counts the results (5.9). If the queue gives up on a scan, `file_cleanup` enqueues it again (migration `00011`); previously the file then stayed locked forever.
- A scan applies only to the whole file, and blocked files can no longer be sent, not even from a tab that missed the event (5.10).
- `clamd` in the chart: a Deployment of its own with `freshclam` in the pod, ready only with signatures that are at most two days old; locally and in the tests only with the signature of the EICAR test file. A scanner outside the chart works as well (7.1, 7.2).
- Rate limits in detail: nine classes of frequent actions with burst and refill per account, one of them for the pages of the member list after the first, one for the exports, the response `429 rate_limited` with `Retry-After` and the metric `nacho_rate_limited_total` (5.7). Counted exactly in addition: at most 200 announced files per member and hour, beyond that `rate_limited` with the wait time (3.11), and at most 1000 channels per Space (3.5); the client names both limits. Before sign-in, Traefik throttles per IP address, except for what `api` and `worker` themselves fetch from Keycloak (5.7, 7.1). Locally, the headroom for frequent actions is twenty times as large (7.3).
- Keycloak now exposes only the application's realm to the outside; `master` and other realms only with the admin console. At the token endpoint, nobody signs in with a password anymore, not even through `admin-cli` (5.3, 7.1).
- NetworkPolicies for every component, egress restricted only for `clamd`, checked with `task test:network`; Pod Security "restricted" on the namespace, also for NATS, which additionally gets resources and spreading across the nodes (7.1).
- Backup in detail: an object storage of its own in the chart, on other nodes than the database and the files; PostgreSQL through the Barman Cloud plugin of CloudNativePG, the files daily with rclone, keeping whatever disappears for 30 days; hourly and encrypted to outside the cluster as soon as a target is configured; weekly a checked restore into a throwaway copy. `task test:restore` rehearses everything locally and in CI. For this, the cluster needs cert-manager and the plugin (6, 7.1, 7.4).
- Deleting an account in detail: the person confirms with their email address; if they are the only active owner anywhere, the dialog names these Spaces and deletion stays blocked. `api` marks the account, ends all its sessions and enqueues `account_delete`; from then on it no longer signs in and no longer counts as an owner anywhere. The job deletes the person at Keycloak, removes them from every Space and finally deletes the account's row (3.1, 5.3, 5.6, 5.9).
- Only `worker` talks to Keycloak's admin API, with a client of its own (`keycloak.adminClientId`, client credentials) that may view and manage users and nothing else, inside the cluster through Keycloak's service. Since Keycloak 26.8.2, its token needs the scope `kc-admin-api` (5.3, 7.1).
- Whoever leaves a Space or is removed from it loses their thread subscriptions and notifications there; previously they remained until the conversation was deleted (3.8, 3.14).
- Emails to accounts go to the address that Keycloak currently holds for the person, queried through the admin API; without a known, confirmed address, none goes out (5.3).
- Access requests and export: in the profile, the person downloads a JSON file with everything Nacho holds about them; owners download one in the settings with everything in the Space that they can read, also from a deleted Space as long as it can still be restored. The file arrives bit by bit, page by page in short transactions; files appear in it as references. Every export of a Space is recorded in the audit log (3.1, 3.3, 3.15, 4.3, 5.7).
- The audit log stays with the Space and goes with it; whoever needs it for longer exports the Space beforehand (5.6).
- Alerts and dashboard in the chart (`observability`, each part can be switched off individually): PodMonitor for Keycloak and PostgreSQL as well, alert rules as a PrometheusRule with cases that `promtool` runs through (`task chart:rules`, part of `task check`), a dashboard for Grafana. For this, `worker` also reports the abandoned jobs as `nacho_jobs_discarded` (4.4, 5.9).
- Keycloak no longer writes its events to the log of its pods, where failed sign-ins appeared with email and IP address; it still stores them for 30 days and counts them as a metric that names no person (4.3, 5.3).
- Secrets through External Secrets (`externalSecrets`): one ExternalSecret per secret that takes over all fields of the entry `<prefix>/<secret name>` from OpenBao, only for the secrets that the other switches need (7.1).
- The database cluster can be rebuilt from the backup, to a point in time (`postgres.recovery`); afterwards it writes to a new folder of the backup (`backup.serverName`). Rehearsed once locally as a copy (7.4).
- An operations guide (`docs/operations.md`) with the example values of a production environment (`docs/values.production.yaml`), which `task chart:check` checks as well (7.1, 8).
- Load tests with `task test:load` and a program of their own, without a new dependency; method and results in 4.1. Open points that were waiting for the load tests state what has been measured; what the tests do not measure waits for the first environment or for a need (6, 9).
- The selection of people for a direct message and "Add" in the channel search on the server and load more pages on request; the filter "Written by" gets a search field. For this, `listMembers` filters by `status` and `outside`, and the members of a channel carry their role in the Space. No part of the client reads the member list to the end anymore (3.12, 3.15, 5.7).
- The object storage for files optionally runs as a distributed setup of four to 16 pods on different nodes (`objectStore.replicas`) that survives the failure of a pod without interruption. A failure test (`task test:object-store-failover`) thereby answers question 2 in 10. Two alerts report when an object storage of the chart is missing pods (4.4, 7.1, 10).
- Deleted accounts stay deleted after the database is rebuilt: `account_delete` marks every deletion in object storage, and `account_deletions_redo` restarts those the database has forgotten. For this, `backup.retentionDays` is limited to 85 days (5.3, 5.9, 7.4).
- Long texts (over 1000 characters) are parsed by a web worker with a time limit of 50 ms; whatever takes longer is shown as plain text. For this, scripts under `assets/` get the CSP `default-src 'none'` (3.7, 5.12).
- If the row or error view that has the focus disappears (withdrawing, removing, "Try again"), the focus moves to the same place in the next row or to whatever is shown after loading, instead of to the start of the document (5.12).
- A bar above the content invites the person to allow notifications as long as the browser has not been asked and the person wants them in the profile; it can be dismissed per browser (3.14). Previously this was possible only in the profile.
- The server orders lists by name with a collation of its own from ICU (`name_order`), like the web client: umlauts with their base letter, digits as numbers. It compares email addresses case-insensitively, also outside ASCII (5.6).
- A `realtime` pod holds at most `realtime.maxConnections` connections (5000) and rejects any handshake beyond that with `503`; `nacho_realtime_refused_total`, an alert and the dashboard show it. The autoscaling target must be below that. Every role sets a memory limit for the Go runtime derived from that of its container (4.4, 5.8, 7.1).
- Traces via OTLP over HTTP (`observability.traces`): one trace per request and per job, beneath it one span per database query. A job continues the trace of the request that enqueued it; whatever the browser or the Ingress sends along does not count. Spans carry route, status, query name, job kind and `requestId`, never paths, parameters, error texts or content; logs name the `traceId` (4.3, 4.4).

**v0.10** (implementation of M4). Everything here is proposed: decided during implementation, without checking back.

- Files in detail: maximum number per message, messages without text, who owns a file before it is sent, what happens to it on deletion, which images get a thumbnail (3.11).
- Upload and download with routes, signed URLs, quota, thumbnails and cleanup. The server computes the URL signature itself, without an SDK (5.10, 6).
- `files` itself carries the link to the message; there is no table `message_attachments` (5.6).
- The state of a file goes to the conversation as `message.updated`; for this, `worker` reports through NATS (5.8, 5.9). New jobs for scanning, thumbnails and cleanup (5.9).
- Bucket, hostname `files.` and what a third-party S3 service must provide (7.1).
- Search in detail: what it finds, how a query is read, order, filters, highlighting, search language per Space and the view for it (3.12). `/search` opens it (3.10), and so does a keyboard shortcut (3.16).
- The search index is in a table of its own, `message_search`, next to the messages; `spaces` carries the search language (5.6, 5.11). Two jobs backfill it: after a change of the search language and for messages that are not yet in it (5.9).
- Notifications in detail: the level per conversation and its default, whom a message concerns, the three ways with their switches, what a notification shows and what the browser does with it (3.14). `@here` means whoever is connected (3.9); `/mute` and `/unmute` (3.10); a muted conversation does not count toward what is unread in the Space (3.13).
- Web Push carries no payload and works without a library; a browser's address belongs to its session, and the server calls only push services it knows (5.9, 6, 7.1). The web client has a service worker for this (5.12).
- Tables `notifications` and `push_subscriptions`, the level on the membership in the conversation, the switches on the account (5.6); the routes for them (5.7); the event `notification.created` (5.8); four jobs, and `worker` reads the presence (5.9).
- The application's emails have a styled version besides the plain text (5.9).
- In the chart, `worker` scales by CPU and, where the cluster offers the metric, by the job backlog; `worker` reports it as `nacho_jobs_waiting` (5.9, 7.1).
- Syncing the email address without the person's involvement comes with M5 instead of M4 (5.3).
- Avatar and Space icon as an image: square, at most 256 pixels, stored in PostgreSQL instead of object storage, converted by `api` and served from the application's hostname (3.1, 3.2, 4.2, 5.6, 5.7, 5.10). Overriding the avatar per Space comes only when needed (3.1).
- Only an image whose header bounds what decoding needs gets a thumbnail; WebP therefore only lossy and without a compressed alpha channel, no animated WebP (3.11).
- The search index jobs lock messages without their conversation, as an exception to the lock order (5.5).
- The client reloads the counters as soon as a conversation in a list is muted or unmuted, no matter which way the new state arrives (5.12).
- State of M4 with what is deliberately missing (9).

**v0.9** (implementation of M3). Everything here is proposed: decided during implementation, without checking back.

- Threads in detail: replies count in a sequence of their own per thread, who follows when, the read state per thread and the view of followed threads (3.8).
- Reactions and mentions in detail: maximum numbers, order, how identifiers are written in the text, who may use `@channel`, what counts as a mention (3.9, 3.13).
- Every message carries a version that increases with every change; the tables for threads, reactions and mentions (5.6).
- Members can be searched by part of their name (3.15).
- Slash commands in detail: route, arguments, responses in the account's language; `/mute`, `/unmute` and `/search` follow with M4 (3.10). Away set manually belongs to the membership (3.13).
- Real time: `message.updated` also for reactions and new replies, the event `threads.changed` (5.8).
- Typing indicator and presence in detail: what the client reports over the connection and how much of it, who hears which typing signal, how several pods jointly keep a member's status, what happens when a pod or NATS fails (3.13, 5.8). For this, NATS runs with JetStream, in memory only (6, 7.1).
- Web client: column widths, the thread in the URL, the default keyboard shortcuts and where custom ones are kept, the quick switcher (3.16); how names in the composer become identifiers, pickers, syntax highlighting and the emoji data as a new dependency (5.12).
- Away is set manually at the status indicator in the sidebar header, not in a menu on one's own name (3.13).
- State of M3 with what is deliberately missing (9).

**v0.8** (implementation of M2). Everything here is proposed: decided during implementation, without checking back.

- Channels in detail: names, visibility, who may do what, what archiving and deleting mean, the main channel and its name, empty private channels (3.3, 3.5).
- Direct messages have a fixed set of participants and outlast one of them leaving (3.6).
- Messages: what is stored, editing and deleting, repeated sending, pages of the history, permalink (3.7).
- Read state as a sequence number; deleted messages still count (3.13).
- Locks and a cross-Space view for conversations (5.5), tables (5.6), new error codes and the startup call (5.7), the job `conversation_purge` (5.9).
- Real time: the events of M2 and who hears them, the subject `acct.<account>`, order, loss and `resync`, clients falling behind, staggered disconnecting (5.8).
- Only someone who belongs to a channel can make it private; what follows from the fact that owners do not see private channels either is an open decision in 10 (3.3, 3.5).
- Only a channel's members learn who joins and leaves it; events that make many connections query the database at once are spread over seconds by `realtime`; the connection to NATS has timeouts and a bounded buffer (5.8).
- Autoscaling for `api` and `realtime` in the chart, can be switched off; `worker` follows with M4 (7.1).
- Web client: what is visible when a conversation is opened, when something counts as read, help when typing channel names (3.5, 3.13), startup in one call and reloading after the first event (5.12).
- State of M2 and what was postponed (9).

**v0.7** (implementation of M1). Everything here is proposed: decided during implementation, without checking back.

- Captcha: ALTCHA, self-hosted, as an extension in the Keycloak image; with checksums, verification and known weaknesses (5.3, 6).
- Google and Microsoft are prepared in the chart and switched off until credentials are configured. The path through Keycloak is tested locally with a stand-in provider, sign-in with real credentials not yet (5.3, 10).
- Keycloak reports ended sessions through the back channel to an internal port of `api`; the session remembers the identity provider from the claim `idp` (5.3).
- Row-level security is implemented; how the database knows the Space, account and invitation of a transaction is in 5.5.
- Anyone who is not a member gets the same response for everything in a Space as for a Space that does not exist (5.4).
- API rules: versions with `ETag` and `If-Match`, order of checks, limits as `x-limits` (5.7).
- Spaces, roles and invitations made more precise: limits, immutable slug, deletion grace period, behavior on deactivating, removing and returning (3.2 to 3.4).
- The application's emails are plain text in the recipient's language; Keycloak and `worker` share one SMTP configuration (5.9, 7.1).
- Texts of the Keycloak pages and emails in German and English; one template of the theme is overridden (5.3).
- What M1 contains and what deliberately comes later is in 9.
- From the review of M1: without a name in the profile, nobody creates a Space or joins one (3.1); the limit of 50 Spaces applies only to one's own creating, joining and restoring (3.2); deactivating and reactivating an owner go to all owners (3.3); old invitations are removed after 30 days (3.4); everything that changes the members, roles and invitations of a Space runs one at a time and checks permissions only after that (5.5); size of a request body limited (5.7); the building blocks of the captcha are in the repository (5.3); the list of one's own Spaces is paged by a cursor (3.2); a Space's icon is exactly one emoji, names count in characters, and a provider's name that is too long is not truncated but asked for (5.7); the stand-in provider is a browser test (5.3).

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
- Confirmed: Markdown composer, built-in slash commands, Spaces for everyone, Google and Microsoft for sign-in, what happens to messages of deleted accounts, targets.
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
| 3 | Identity provider | Keycloak with its own user store, without SPI; bundled by default, alternatively an existing Keycloak from 26.8.2 on; no other identity providers for now (5.3) | confirmed |
| 4 | Sign-in model | One realm, one account per email address, one sign-in for all Spaces; email and password, Google, Microsoft | confirmed |
| 5 | Tenant SSO | Not in v1, but prepared | confirmed |
| 6 | Scope of v1 | Core plus threads/reactions/mentions, files, search, presence/notifications, built-in slash commands | confirmed |
| 7 | Creating Spaces | Every account with a confirmed email address; an installation can restrict it to platform admins (3.17) | confirmed |
| 8 | Deleted accounts | Messages remain in the Space, the author becomes "Deleted user" | confirmed |
| 9 | Targets | As in 4.1 | confirmed |
| 10 | URL scheme | Path-based; subdomains and custom domains prepared | confirmed |
| 11 | Operations | Kubernetes, kind locally; one Helm chart for local development, the hosted service and self-hosting; data stores in the cluster by default, each replaceable by an external service (7.6) | confirmed |
| 12 | Observability | Nacho brings no stack; the hosted service uses an existing one (4.4) | confirmed |
| 13 | Design system | Own, built on roles and tokens with a check script; no registry of its own as long as there is only one frontend | confirmed |
| 14 | Composer | Markdown text field | confirmed |
| 15 | Backend language | Go (reasoning in 6.1) | confirmed |
| 16 | Web client | React 19, TypeScript, Vite, TanStack Router/Query/Virtual/Hotkeys; no Next.js (5.12) | confirmed |
| 17 | Data storage | PostgreSQL, shared schema, `space_id` plus row-level security | proposed; implemented this way in M1 (5.5) |
| 18 | Real time | WebSocket service, fan-out through NATS | confirmed |
| 19 | Web sign-in | The Go backend runs the sign-in, the browser gets only a session cookie | confirmed |
| 20 | Structure | Modular monolith with three separately scalable roles | proposed; implemented this way in M0 |
| 21 | Virus scan | ClamAV, added in M5 before the first paying customer (5.10) | confirmed |
| 22 | Captcha | Alternative from the EU as a third-party extension in the Keycloak image | confirmed |
| 23 | Captcha product | ALTCHA, self-hosted, without calls to third parties (5.3) | proposed; implemented this way in M1 |
| 24 | Email address from external providers | Google is trusted, Microsoft is not (5.3) | proposed; tested locally with a stand-in, not with real credentials (5.3, 10) |
| 25 | Limits per account and Space | 50 memberships and 5 new Spaces per day per account, 200 invitations per day per Space (3.2, 3.4) | proposed; implemented this way in M1 |
| 26 | License | Apache License 2.0; the entire source is open. Private additions of the hosted service connect through interfaces in the core, added when needed (1) | confirmed |
| 27 | Distribution | Self-hosting with the Helm chart; images and chart published to `ghcr.io` with every release, the chart as an OCI artifact, signed with cosign without a key of its own (7.6); OpenShift not supported for now | confirmed |
| 28 | Kubernetes operator | None; reconsidered when the hosted service offers dedicated instances per customer (7.6) | proposed |
| 29 | Upgrades | Releases may be skipped, with the risks in 7.6 and no guard against it; seamless and lossless only between consecutive releases | confirmed |
| 30 | Language | English for all documentation; code comments and the other texts outside the documentation as well; code, identifiers and commit types were English already | confirmed; translated in v0.13 |
| 31 | Settings of an installation | Registration, sign-in through Google and Microsoft, creating Spaces and plan limits configurable per installation (3.17). Platform admins through a realm role that only the ID token carries (5.4); the domains of registration checked by Keycloak's user profile | confirmed; plan limits proposed |
| 32 | Existing clusters | Resource names from the Helm release; Gateway API as an alternative to Ingress (7.6) | confirmed |
| 33 | Existing Keycloak | In the same cluster only; supported from the minimum version to the bundled one, tested in CI at both ends with the JARs of the release (5.3, 7.5). A Keycloak outside the cluster is a separate point | confirmed |

## 1. Goal and scope

A team chat platform modeled on Slack. Every tenant gets its own Space with its own members, channels and content. A person signs in once and uses a Space switcher to move between all Spaces in which they are a member.

**Open source and hosted service.** Nacho is open source under the Apache License 2.0. Anyone can run it in their own Kubernetes cluster with the Helm chart, which is published with every release from the first public release on (7.6, 10). In addition, the maintainer will run Nacho as a hosted service for many tenants on their own infrastructure, with the same chart and the same images. The code has no features reserved for the hosted service. Whatever the hosted service connects beyond that, billing for example, attaches through interfaces in the core; they are added when the need arises.

### 1.1 Included in v1

- Registration, sign-in, account management
- Creating Spaces, Space switcher, invitations, roles
- Public and private channels, direct messages (1:1 and groups)
- Messages in real time, editing, deleting
- Threads, reactions, mentions, pinned messages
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
- Identity providers other than Keycloak, for now (an existing Keycloak can replace the bundled one, 5.3)
- OpenShift; a Kubernetes operator (proposed) (7.6)
- Subdomain or custom domain per Space (prepared, see 5.13)
- Billing (plan field and limits per Space are prepared)
- End-to-end encryption (conflicts with server-side search and notifications)
- Guest access, link previews, custom emoji, user groups, scheduled messages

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
- Registration is protected against abuse: captcha, rate limit per IP address, protection against password guessing. With an existing Keycloak, captcha and rate limit depend on how it is set up (5.3); the rate limit also depends on the Ingress controller (7.1).
- Password reset, email address change and two-factor sign-in (TOTP, passkeys) run through Keycloak.
- One sign-in applies to all Spaces. Signing out ends the session in all Spaces and all tabs.
- The account has a global profile (name, avatar, language, and since v0.21 the preferred skin tone for emoji, 3.9). The application asks for the name at the first sign-in; if the sign-in provider supplies one, the application takes it over once, and after that it belongs to the person. Without a name, nobody creates a Space or joins one: in a Space, every person appears under their name. Display name and avatar can be overridden per Space: in "Your profile in this Space", the person gives themselves a name and a picture that apply only there (picture since v0.19). The picture belongs to the membership: leaving the Space or being removed takes it away, and so does deleting the account; being deactivated keeps it.
- The avatar is a picture or, without one, the initials of the name (proposed, M4). The browser crops the chosen picture to a centered square and scales it down; it applies immediately, without "Save", and can be removed again after a confirmation prompt; the same holds for the picture in a Space. Others see a new picture at once, like a new name: their browsers replace it wherever they show the person (`member.updated`, 5.8). The language is set to "automatic" until the person picks one: then the browser's language applies, otherwise English.
- Members of a Space do not see in which other Spaces a person is a member.
- Access request: in the profile, the person downloads a JSON file with everything Nacho stores about them: profile and picture, the sessions that are still valid, and the browsers with Web Push, without tokens and without the address at the push service, and, per Space in which they are an active member, the membership with the picture of their own there, the conversations they belong to, what they wrote, including in conversations they have left, with the reactions on it and the details of the files, and their own reactions and pins (since v0.15). What others wrote is not in it, nor are Spaces they have left or in which they are deactivated: what is there belongs to the Space and comes only through its export (3.15). A deleted Space is listed with the time of its deletion until it is permanently removed: Nacho keeps what they wrote there for that long. For this and nothing else, a member without the role Owner can still get into it, read-only (proposed, M5). Keycloak shows password, second factors and sign-ins through Google or Microsoft on its account page (proposed, M5).
- Deleting an account: removes all memberships, the profile and the login. Messages remain in the Space; the author shows as "Deleted user". If the person is the last owner of a Space, they must first appoint another owner or delete the Space.
- Deletion happens in the profile, after entering one's own email address (case does not matter). If the person is the only active owner in a Space, the dialog names these Spaces with a link to their members instead of asking for the address; a deactivated owner does not count here. With the deletion, the person is signed out on all devices, and a page says what still happens. A job takes care of the rest within minutes (5.3). It cannot be undone; afterwards the person can register again with the same address, as a new account without Spaces (proposed, M5).
- A deleted person leaves every Space as if they left on their own: they leave all channels, the remaining owners hear about it as when an owner leaves, and the audit log records it with the reason. What they wrote and uploaded remains; invitations they sent no longer name them. Avatar, the pictures in the Spaces and settings go with the account (proposed, M5).

### 3.2 Spaces and Space switcher

- Every account with a confirmed email address can create Spaces and becomes their first owner, unless the installation restricts this (3.17, proposed). An account creates at most 5 Spaces a day (counted over the last 24 hours) and is a member of at most 50 Spaces at the same time (proposed). Both limits apply to what an account does itself: creating, joining and restoring a deleted Space. Deleted Spaces do not count toward the 50; whoever brings one back therefore needs a free slot, as when creating one. Someone reactivated by an owner or admin comes back even beyond the limit: a refusal would reveal to the Space how many others the person is in. The limit is thus one against abuse, not a firm promise. The list of one's own Spaces therefore does not depend on it: like every other list, it pages through a cursor (first the live Spaces, then the deleted ones, each by name), and the web client fetches all pages because the Space rail and the navigation need the whole list.
- A Space has a name, an icon and a unique slug for the URL. The icon is an emoji or a picture, and the picture takes precedence; without either, the initials of the name are shown (proposed, M4). All members see a picture as icon immediately; it is removed only after a confirmation prompt. The slug is a valid DNS name (lowercase letters, digits, hyphen, at most 63 characters) and none of the reserved names (`app`, `auth`, `api`, `www`, `admin`, `files`, `mail`, `status` and similar), so that it can later serve as a subdomain. It is chosen at creation and stays unchanged afterwards (proposed): links stay valid, and nobody takes over the address of a renamed Space. Renaming with a redirect comes when someone needs it.
- The Space switcher shows all Spaces of the account with their icon and a counter for unread messages and mentions. The counters update live, including for Spaces that are not currently open.
- Switching happens without signing in again and without reloading the page. The last opened Space and the last opened conversation per Space are remembered.
- From the switcher: create a new Space, accept open invitations.
- Deleting a Space: owners only, with confirmation by entering the slug. For everyone else the Space is gone immediately, and open invitations are no longer valid; only the access request for one's own account still names it (3.1). Owners still see it as deleted and can restore it for 30 days; after that, a job removes it permanently, including files. Until then the slug stays taken.

### 3.3 Roles and permissions

| Action | Owner | Admin | Member |
|---|---|---|---|
| Delete the Space | yes | no | no |
| Export the Space | yes | no | no |
| Appoint and demote owners | yes | no | no |
| Change Space settings | yes | yes | no |
| Assign the roles Admin and Member, deactivate or remove members | yes | yes, except for owners | no |
| Invite members | yes | yes | configurable per Space |
| Create channels | yes | yes | configurable per Space |
| Set default channels | yes | yes | no |
| Join public channels, write messages | yes | yes | yes |
| Archive or delete channels | yes | yes | no |
| Rename a channel | yes | yes | whoever created it |
| Make a channel private | as a member of the channel | as a member of the channel | whoever created it and belongs to it |
| Set a channel's topic and description | yes | yes | as a member of the channel |
| Add others to a channel | as a member; to public channels always | like owners | as a member of the channel |
| Remove others from a channel | yes | yes | no |
| Edit and delete own messages | yes | yes | yes |
| Delete other people's messages | yes | yes | no |
| Remove a file from other people's messages (proposed, v0.20) | yes | yes | no |
| Pin and unpin messages in a conversation one belongs to, also other people's pins (proposed, v0.15) | yes | yes | yes |
| Use `@channel` and `@here` | yes | yes | configurable per Space |

Permissions on channels and messages apply in the conversations someone sees (proposed): a private channel and a direct message do not exist even for owners and admins as long as they do not belong to it, and only someone who can read the conversation deletes other people's messages or removes their files. Nobody edits other people's messages. Removing a file from a sent message follows deleting the message: every member removes files from their own messages, owners and admins also from those of others, and that goes into the audit log with the name of the file, without the text (proposed, v0.20).

**Multiple owners.** A Space has one or more owners with equal rights, so that someone can still act in case of illness or absence.

- Every owner can appoint further owners and demote owners, including others.
- A Space always has at least one owner: the last one can neither be demoted nor removed and cannot leave the Space.
- Protection against abuse among owners with equal rights: appointment, demotion, deactivation and reactivation of an owner as well as deletion and restoration of the Space go out as an email to all active owners and into the audit log, and also to the person affected; any owner can undo the deletion for 30 days. What triggers the email depends on the role, not on whether it currently applies: whoever takes the role from a deactivated owner or removes them triggers it as well. Who receives it depends on access: as long as a deactivated owner is locked out, they learn only what concerns them (proposed).

**Deactivate, remove, leave** (proposed, implemented this way in M1).

- Deactivating locks someone out without ending the membership: the Space is gone for the person, they stay in the member list with their role and can be reactivated. An invitation does not bring them back. Nobody deactivates themselves. A deactivated owner keeps the role but does not count as an owner: the last active owner cannot be deactivated.
- Removing and leaving end the membership. The entry stays so that what was written keeps its author; the role lapses. Whoever comes back through a new invitation is the same member again, with the role Member.
- Every member can leave the Space and change their display name and their picture in the Space; nobody changes them for others.
- Only owners and admins see the members' email addresses; every member sees their own.

The role "Guest" (access only to explicitly granted channels) is provided for in the data model but is not part of v1.

### 3.4 Invitations

- Invitation by email: single-use link, valid for 7 days, bound to the invited address. It can be accepted only by the account with exactly this confirmed address.
- Invitation link: reusable, with an expiry date and an optional limit, revocable at any time. Can be disabled per Space.
- Anyone who does not have an account yet is sent to registration at Keycloak (email address prefilled) and then returns to the invitation.
- Admins see open invitations and can withdraw or resend them.

In detail (proposed, implemented this way in M1):

- There is at most one open invitation per address and Space. Inviting the same address again or resending the invitation renews it: new link, new deadline, the old link is no longer valid.
- An invitation link is valid for 7 days unless something else is chosen, at most 30; the limit is between 1 and 1000 uses. The application shows the link's address exactly once, at creation; only a hash is stored.
- Whoever is signed in is offered open invitations to their own address in the Space switcher, without needing the link from the email. An invitation appears there as soon as it is sent, and whoever sees the invitations of a Space sees new, renewed, accepted and revoked ones without reloading (5.8).
- Whoever follows a link and is already a member lands in the Space; the invitation is not used up.
- An invitation to the address of a member goes out like any other. That way nobody learns through inviting whose address is already a member.
- A Space sends at most 200 invitations a day (counted over the last 24 hours), emails and links together. This limits how many unrelated addresses can be written to through Nacho.
- Whoever may invite also sees the open invitations and can withdraw them. If members may invite, this applies to them as well.
- Before acceptance, the link shows only the name and icon of the Space, and only to signed-in people. An email invitation shows even that only to the account with the invited address. The icon looks as it does everywhere else: the picture if the Space has one, otherwise the emoji or the initials; the same goes for the open invitations in the Space switcher (proposed, v0.18). The picture goes to exactly those who see the name next to it (5.10).
- If a Space disables invitation links, its links are no longer valid but stay in the list and can be withdrawn. If it enables them again, they are valid again unless they have expired.
- If the mail server reports that the invited address does not exist, the email is not retried (5.9). The invitation stays in the list and can be resent or withdrawn.
- An invitation that has expired or been withdrawn is deleted 30 days later, and with it the invited address.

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

In detail (proposed, implemented this way in M2):

- A name has 1 to 80 characters: lowercase letters and digits of any script, caseless characters and the hyphen, with at least one character that is not a hyphen. The server rewrites nothing: it rejects a name with uppercase letters instead of converting it, so that what is stored is what was sent; converting while typing is the client's job. The name is unique among all channels of the Space, including private and archived ones. So even someone who does not see the private channel of that name learns that the name is taken; that is the price of unique names.
- The topic is one line of at most 250 characters, the description a text of at most 1000 characters.
- The main channel is called `allgemein` if the Space is created in German, otherwise `general`. It can be renamed like any other.
- Every member of the Space sees a public channel with its name, topic, description and members. Only those who have joined read the history and have a read state; joining is one click. For everyone else, a private channel does not exist: the API responds as for a channel that does not exist.
- Whoever joins a channel or is added to it starts with nothing unread. The person can read what was written before; it just does not count as new.
- Only someone who is active in the Space can be added. Whoever leaves the Space or is removed leaves all channels; whoever comes back joins the default channels anew. Deactivating changes nothing about the channels.
- An archived channel is frozen: no new messages, no editing or deleting of messages, no joining, no change to name, topic or type. It can be read, left, deleted and unarchived; unarchiving can bring further changes in the same request.
- Deleting is final and has no grace period: the channel is gone for everyone immediately and its name is free; a job removes it with everything written in it (5.9). The client asks for confirmation first.
- If the last member leaves a private channel, it is deleted: nobody could ever enter it again. A public channel without members remains and can be entered again.
- Only someone who belongs to a channel makes it private, even as owner or admin. Someone who does not belong to it would lose sight of it through the change itself, and nobody would see a channel without members afterwards. A private channel thus always has at least one member. Whoever wants to make it private joins first.
- Because owners and admins, too, do not see a private channel they do not belong to, nobody can manage it in two cases. If its only member is deactivated, it remains and its name stays taken until the person is active again or leaves the Space. And whoever removes the last member of a private channel from the Space thereby deletes the channel and everything in it without knowing about it; the audit log records the deletion. Whether owners should be able to manage private channels without reading them is open (10).
- If another default channel becomes the main channel, all members of the Space belong to it from then on; the previous one remains a default channel. A private or archived channel becomes neither a default channel nor the main channel.
- A Space has at most 1000 channels, archived ones included, deleted ones not (proposed, M5). Beyond that, the server rejects creation with `limit_reached`.
- In the web client, the name field helps while typing: it lowercases and turns whitespace into a hyphen. It changes nothing else; a character that is not allowed stays and is shown as an error. What someone may not do on a channel cannot be operated there and says why (permission, not a member, archived, private, default or main channel). Before "Make private", "Main channel", leaving, removing and deleting, the web client asks for confirmation; archiving can be undone and does not ask.

### 3.6 Direct messages

- 1:1 and groups of up to 8 people, always within one Space. The same two people have two separate conversations in two Spaces.
- Between the same participants there is exactly one conversation per Space.

In detail (proposed, implemented this way in M2):

- The set of participants is fixed: nobody joins, nobody leaves. With one person more or less, it is a different conversation. A direct message has neither a name nor a topic and cannot be archived or deleted.
- It can be opened only with active members of the Space, and not with oneself alone. Whoever opens it a second time gets the existing one, even if someone in it has been deactivated in the meantime.
- If someone leaves the Space or is removed, the conversation stays as it is for the others; the person remains in it as a participant, marked as removed. If they come back, they have the conversation again.

### 3.7 Messages

- Send, edit own messages (with an "edited" marker) and delete them.
- Input as Markdown in a text field. Allowed subset: bold, italic, strikethrough, inline code, code block with syntax highlighting, quote, lists, links. No HTML.
- What cannot be rendered is shown as text (proposed): if the tree the parser reads from a message reaches deeper than 100 levels (nested quotes, lists, emphasis; a list inside a list counts as four), or if the parser fails on it, the client shows the message as it was typed: with its lines and mentions, without formatting. For this, the client parses every message itself before rendering it. Reason: a message made of thousands of list markers in one line or thousands of asterisks around a word pushed rendering to the limit of its call stack and took the history away from everyone who opened the conversation. The server stores even such a text as it is. For a long text, a time limit applies as well (proposed, M5): up to 1000 characters, the page parses it itself right away, which costs only milliseconds even for one crafted on purpose. A longer one is parsed by a worker, and if that takes more than 50 ms, the text is shown as text. An ordinary text of the maximum allowed length needs a good quarter of that; one made of thousands of asterisks and underscores, measured locally, just under half a second, which it would otherwise cost every time the conversation is opened. Until the worker responds, the text is shown as text.
- Unicode emoji with a picker dialog.
- Maximum length 10,000 characters.
- History is loaded backwards on demand; every message has a permalink.
- One draft per conversation is kept in the browser.
- Duplicate sending on network errors is prevented by an ID assigned by the client.

In detail (proposed, implemented this way in M2):

- The server stores the text as it is and does not interpret it: the client renders Markdown, HTML in it stays text. Only line endings are normalized; trailing whitespace and leading blank lines are dropped, the indentation of the first line stays because Markdown reads it. The length counts in characters (code points), after this step.
- The server rejects control characters other than line break and tab. Unlike in names, invisible characters remain allowed: right-to-left scripts and emoji need them, and a message stands in a block of its own, beyond which they have no effect.
- Only whoever wrote the message can edit it, without a time limit. Earlier versions are not kept. A message saved unchanged is not edited.
- A deleted message loses its text immediately, in the database as well. Its place in the history remains as "Message deleted" so that the order gets no gap. If someone deletes another person's message, this goes into the audit log, without the text.
- The client's ID applies per author and conversation. Sending the same message a second time returns the stored one, whatever has happened to it in the meantime.
- The history is read in pages by sequence number, backwards from a message or forwards; deleted messages appear in it as placeholders.
- The permalink is `/s/<slug>/c/<conversation>/m/<message>` and opens the conversation at that point. Whoever may not read it sees the same as for an address that does not exist.
- Whoever sends something has read the conversation up to that point.
- Whoever sends, edits or deletes too often in a short time is throttled (5.7, M5).

### 3.8 Threads

- Replies to a message form a thread, one level deep. The thread opens in a side panel.
- The parent message shows the number of replies, the time of the last reply and the participants.
- Anyone who writes in a thread or is mentioned in it follows it automatically and is notified about new replies. Following can be switched off and on per thread.
- Replies in threads do not count toward the channel's unread counter.

In detail (proposed, implemented this way in M3):

- A reply is a message of the same conversation that points to its parent message. It appears in the thread's history, not in the conversation's, and counts in its own gapless sequence per thread, starting at 1. The conversation's sequence does not know replies: its unread counter remains the difference of two numbers (3.13).
- Replies go to a message of the history, not to a reply. A deleted message does not start a thread; if it already has replies, the thread stays open. Deleted replies remain as placeholders and still count. Nobody replies in an archived channel.
- The parent message keeps the number of replies, the time and sequence number of the last one and up to five members who replied most recently. The client shows them as circles with initials; their names are in the tooltip and, for screen readers, next to them.
- Followers are: whoever replies; whoever a reply mentions by name, provided they belong to the conversation (`@channel` and `@here` make nobody follow); and, with the first reply, whoever wrote the parent message. Whoever switches following off follows again only when they reply themselves, are mentioned again or switch it back on. Anyone who belongs to the conversation can follow, even without writing.
- Whoever leaves a channel or is removed from it no longer follows any thread there: the subscriptions go in the same transaction as the membership, with their read states. Whoever comes back follows nothing in the channel until they reply, are mentioned or follow again, or until a message of theirs gets its first reply, as for every parent message (proposed, v0.17); coming back, by joining, being added or when the channel takes in everyone, removes what a member still had there from before leaving did. Whoever leaves the Space loses their subscriptions in all its conversations (since M5).
- The read state per thread is the sequence number of the last reply read. Whoever replies has read up to that point; whoever follows through a mention starts before that reply. As in the conversation, the read state can be set back.
- The "Threads" view of a Space shows which threads someone follows, the one with the most recent reply first. A thread is unread if there is something in it after one's own read state; the sidebar and the Space switcher count unread threads, not replies. A Space's counter in the Space switcher is the sum of unread messages and unread threads. A thread counts only as long as one belongs to its conversation and has not muted it (since M4, 3.14).
- On the channel itself, a reply counts nothing: the channel's counter does not know it. The parent message of a thread someone follows carries a mark next to its number of replies as long as there are replies after that person's read state, with their number ("2 new"); it goes when the thread is read (proposed, v0.17). The mark is the person's own: the message is the same for everyone (5.8), so the client reads what is unread from the threads the person follows in the conversation. Whoever does not follow a thread sees new replies by the number under the parent message.
- Notifications about new replies come with M4 (3.14).

### 3.9 Reactions and mentions

- Reactions: Unicode emoji, once per member and emoji per message, with a counter and a list of who reacted.
- Mentions: `@member`, `@channel` (all members of the conversation), `@here` (everyone who is currently online). Autocomplete in the composer.
- References to channels with `#channel`.
- Mentions and channel references are stored as IDs so that renames do not break old messages.

In detail (proposed, implemented this way in M3):

- A reaction is exactly one emoji; the server checks its structure as for the icon of a Space (5.7). Whoever can read the conversation and belongs to it can react, to messages and to replies; not to deleted messages and not in an archived channel. Adding the same reaction a second time or removing one that does not exist is not an error.
- Two spellings of an emoji are one reaction (v0.21). Many emoji exist with and without the variation selector U+FE0F, which asks for the picture: "❤" and "❤️", a keycap, a flag joined from several parts. The server compares reactions by a key, the emoji without variation selectors (U+FE0F and U+FE0E, the one for the plain form, which the check of a reaction does not let through anyway, 5.7). The message carries the emoji under the spelling that arrived first for its key, and everyone who reacts with the other one joins it; when the last reaction with a key is gone, the next one sets the spelling anew. Adding the other spelling of a reaction one already gave is not an error and changes nothing, and taking a reaction back works under either. The server has no table of emoji and therefore cannot turn a spelling into the fully qualified one itself (5.7): it keeps what arrived (proposed, v0.21). The picker of the web client offers only fully qualified emoji; where a message already carries an emoji, the client names it as the message spells it (5.12).
- An emoji in another skin tone is another reaction, as on comparable platforms: the skin tone is part of the key.
- A message carries at most 20 different emoji, counted by their key; the next one is `429 limit_reached`. A skin tone counts as an emoji of its own. How many members add the same emoji is not limited.
- Per emoji, the message shows the count and whether one has reacted that way oneself, in the order of the oldest reaction that still exists per emoji. Who reacted comes from a separate list that pages.
- Skin tones (v0.21). The emoji picker offers the five skin tones of Unicode for every emoji that has them. The preferred tone is a setting of the account, none or one of the five, stored with the profile like the language and saved through the profile's route with its version (5.7). The person chooses it through a control in the picker's header; it applies to the picker, in the composer and on a message, and to the keyword after `:`, on every device. A long press or a right click on a single emoji offers that emoji in each of its tones, whatever the preference, and so does a keyboard shortcut for the emoji that has focus (3.16); for an emoji with two people these include the mixed ones, of which the preference only ever picks the one where both share the tone.
- In the text, a mention is a token: `<@member-id>`, `<@channel>`, `<@here>`, a reference to a channel is `<#conversation-id>`. The client shows names instead and converts while writing; nobody sees a token in the composer. In code (code block and inline code, as the rendering shows them) it does not convert: there, what was typed is what goes out and what is shown.
- The server does not interpret Markdown (3.7) and therefore reads tokens anywhere in the text, including in a code block. The message names whom it mentions, with their current name; a token with no member of the Space behind it stays text. A reference to a channel is text to the server: the client fetches the name, and whoever may not see the channel sees none. The client asks for all references of a message that its list of conversations does not know in one call, the list of channels narrowed to their identifiers (proposed, v0.24); whatever the answer leaves out appears as "private or deleted channel" with a lock. The server answers for a private channel as for one that does not exist (3.5), so the client cannot tell the two apart, and says so. A reference that only character references spell (`&lt;#…&gt;`), which no client writes, gets no call of its own: it shows the name from the person's list or from the message's lookup, or stays "unknown channel". The client remembers the answer for the session; only an event about one of the channels it asked for, or an interrupted connection, reloads it.
- A message mentions at most 50 members by name.
- In a channel, `@channel` and `@here` may be used by owners and admins or by whoever the Space setting allows (3.15); otherwise the server rejects the message with `403` instead of silently ignoring the token. This also applies to replies, although there both reach only those who follow the thread (3.14). In direct messages, everyone may use them.
- An unread message of the history counts as a mention if it mentions the member by name or addresses everyone; own messages do not count, nor do replies in threads (they make the member follow the thread instead, 3.8). Whoever is mentioned by name without belonging to the conversation learns nothing of it. For the counter, `@here` counts like `@channel`; the difference shows in notifications: `@here` notifies only whoever is connected at that moment (3.14).
- When a message is edited, the mentions of the new text apply, with the same rules as when sending: at most 50 members by name, and `@channel` and `@here` only for whoever may use them. A deleted message loses its mentions and reactions.
- The mention counter follows an edit at once (proposed, v0.23). Every member for whom the edit changes whether the unread message mentions them hears `conversations.changed` on their own subject (5.8). This happens when the edit adds or removes their name, `@channel` or `@here`. Beyond 500 such members, the conversation's members get one event instead of one each; otherwise removing `@channel` in a channel of 10,000 would be 10,000 events.

### 3.10 Slash commands

- If the input starts with `/`, the composer shows the available commands with their description and expected arguments. Selection with the arrow keys and Enter.
- A command is never sent as a message. An unknown command reports an error at the composer instead of ending up as text in the channel. Text that is meant to start with `/` is prefixed with `//`.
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

In detail (proposed, implemented this way in M3):

- A command runs through a route of its own on the conversation in whose composer it was typed, and there calls the same domain logic as the route that does the same thing: with its permissions and its errors. The server answers a command that does not exist with `unknown_command`; missing or wrong arguments are `invalid_request` on the text of the input.
- The name is case-insensitive and ends at the first whitespace.
- Members and channels appear in the arguments as tokens, as in a message (3.9); the composer inserts them from its autocomplete. This applies to commands whose arguments name members or channels (`mentions`); for every other command, the client sends the text as it is in the field, so that a name from the suggestion list stays a name in the topic. Since v0.24 (proposed) a command can carry both: `text` with tokens and `plainText` with the field's text as typed. The server picks by the command it finds: a command with `mentions` reads `text`, every other one `plainText`. Where it is read, the limits of `text` apply to `plainText`, which must name the same command; a command with `mentions` leaves it aside, since a name can be longer than the token in its place. A request with only `text` behaves as before. This makes the list unnecessary for sending. The web client sends both fields from the release after v0.24 on (expand/contract, 5.7) and then no longer waits; until then it behaves as follows. If a command is submitted before the list of commands has loaded, it waits for the list and counts as in flight until then: before that, it is not settled which of the two applies. If the first fetch of the list fails, the command goes out with tokens, and the server decides; if the browser reports that there is no network, the fetch pauses and the command keeps waiting. Whoever leaves the conversation before that finds the command again as a draft. `/join` also takes a channel by its name, which is unique in the Space. A member cannot be given by name: names are not unique.
- `/invite` and `/remove` take exactly one member, like the routes that do the same thing: several at once would leave open what applies if it fails for one. `/dm` takes as many as a direct message holds, with or without commas in between. `/topic` without text clears the topic.
- A command that takes no arguments (`/leave`, `/archive`, `/who`, `/away`, `/active`, `/help`) rejects text after it as `invalid_request` instead of ignoring it: `/archive later` archives nothing.
- `/me` sends a message of the kind "action", which the client shows in one line with the name; `/shrug` appends ¯\\\_(ツ)\_/¯. In the composer of a thread, both are a reply there.
- The server writes the replies of `/who` and `/help`, in the language of the account: a Space's custom commands will later reply from outside the client in the same way. Nobody stores them. `/who` names the first 50 members as mentions and says how many more there are.
- The list of commands belongs to the Space and comes with usage and description in the language of the account. For each command, it says whether its arguments name members and channels (`mentions`): the text of `/topic` and `/rename` is no place for them. It does not page; it is short.
- `/search` checks the term like the search itself (3.12) and returns it; the client opens the "Search" view with it. Nothing appears in the conversation, and the search runs only there (proposed, M4). Without a term, the command is `invalid_request`.
- `/mute` mutes the conversation, `/unmute` gives it back the level its type has by default (3.14): nobody remembers what was chosen before muting, and a command says what should apply (proposed, M4). Neither takes arguments, and neither replies; the bell in the header shows the new level.

Extension point, not v1: tenants define their own commands that call an external URL. That needs outgoing calls with a signature, protection against calls into the internal network and an identity for replies, that is, the foundation of an integration platform. The command list therefore already comes from the server in v1, so that custom commands can later appear without a change to the client.

### 3.11 Files

- One or more files per message, by picker, drag and drop or pasting from the clipboard.
- At most 100 MB per file; storage quota per Space (later depending on the plan).
- Images are shown inline with a thumbnail, other files as a card with name, type and size.
- Only those who may read the conversation in which a file was shared have access to it.
- A file can be retrieved only once it is cleared. Until then the message shows "scanning"; a blocked file shows "blocked" and cannot be retrieved by anyone. Process in 5.10.

In detail (proposed, M4):

- At most 10 files per message, each at most 100 MiB and not empty; the file name has at most 255 characters. A member announces at most 200 files per hour in a Space, withdrawn ones included (proposed, M5). Beyond that, the server rejects with `rate_limited` and gives in `Retry-After` the time until the oldest of the 200 is one hour old: unlike with a full quota, waiting helps. A message with a file may be without text, also after editing.
- The file name comes from the person's disk and is therefore not rejected: what may not appear in a displayed name (5.7: control characters, invisible characters, marks that reverse the writing direction), the server leaves out at announcement, as well as slashes. That way `Rechnung‮fdp.exe` becomes `Rechnungfdp.exe` instead of an apparent `Rechnungexe.pdf`. If nothing visible remains, the name is missing (proposed, M4).
- A Space's quota is 5 GiB as long as there are no plans. Every file that is not deleted counts, including a blocked one (proposed, M5); an announced one whose content is still pending counts for one hour. After that, the announcement has expired and can no longer be confirmed, otherwise a file confirmed late would bypass the quota (proposed, M4). When the quota is exhausted, the server rejects the announcement with `limit_reached`.
- A file is uploaded for one conversation. It can be attached only there, only by the person who uploaded it, and to exactly one message. Until then nobody else sees it. The uploading person can withdraw it before sending; whatever is not sent after 24 hours, the server withdraws.
- Nothing can be uploaded in an archived channel.
- A message's files go with it: whoever deletes the message deletes them along with it; the same applies to deleting the channel and the Space. A deleted file is immediately no longer retrievable; its object is removed 30 days later (7.4).
- A single file can be removed from a sent message; the message keeps its text, its other files, its replies and reactions (proposed, v0.20). Whoever may delete the message may do it (3.3), not in an archived channel and not on a deleted message; a blocked file is removed the same way, which is how its entry goes. A message keeps text or at least one file: the last file of a message without text stays (`message_would_be_empty`), and the client offers to delete the message instead. The message counts a new revision and is not marked as edited; the others see the file disappear without reloading, and the search no longer finds the message by its name. The file no longer counts toward the quota, and its object goes 30 days later like any other. In the client, "Remove file" is in a menu on the file card and on the thumbnail, for whoever may, with a confirmation; the editing field of a message lists its files with the same action.
- The server determines what a file is from its content, not from its name and not from what the browser states. PNG, JPEG, GIF and WebP up to 25 MB get a thumbnail if their decoded image needs at most 100 MB of memory; the server computes this from the image header, from pixels and color depth, before decoding it (proposed, M4). That is 25 megapixels at 8 bits per channel with an alpha channel, half as many at 16 bits per channel; a JPEG in several passes (progressive) additionally holds its coefficients and may therefore have only about a fifth as many pixels as an ordinary one. The server reads whether it is one at the same place as the decoder. For WebP, the file itself counts toward the 100 MB because the decoder holds a copy of the compressed data next to the pixels, and what counts is how the image is stored, not what its header states: it gets a thumbnail only if stored lossy and, if it has an alpha channel, with an uncompressed one. The decoder for lossless images, which also decodes a compressed alpha channel, holds tables whose number no header reveals, up to around 140 MB at any image size (proposed, M4). An animated WebP gets none either, because the decoder reads only single frames. A WebP without a thumbnail remains a file to download that, like any image, can be opened in a new tab. The thumbnail fits into 720 × 540 pixels, follows the orientation a camera recorded, and shows the first frame of an animated GIF. A click on it opens the original in a new tab. Object storage serves everything else, including SVG, HTML and PDF, only as a download (4.2).
- The client uploads several files in parallel and shows the progress per file. Sending waits until all are uploaded; a failed upload can be retried or removed. What is attached in the composer survives switching conversations, but not reloading the page.

The virus scan in detail (proposed, M5):

- The person who uploaded the file learns of a detection on all devices: a notice with the name of the file and the reason. Everyone else sees only "blocked" on the message. If the file is still attached in the composer, it is shown there as blocked and holds up sending until the person removes it; that way nobody else gets to see it. Whoever sends faster than the scan sends it along, and the message then shows it as blocked.
- A file the scanner cannot look into (an encrypted archive, one that contains more when unpacked than it checks) is cleared with the notice "not scanned" and gets no thumbnail: an image decoder would read what nobody has checked. The same applies to every file in an environment without a scanner.

### 3.12 Search

- Full-text search across the messages and file names of a Space.
- Results only from conversations the searching member may read.
- Filters: conversation, author, time range, "has file".
- Quick switcher (Cmd/Ctrl+K) for channels, people and Spaces.

In detail (proposed, M4):

- Search finds messages that are not deleted, by the words of their text and the names of their files: in the history and in threads, in channels (including archived ones) and direct messages. Search does not look into the content of files.
- A member may read what is in conversations they belong to; search looks only there. A public channel the member has not joined is not included: whoever wants to search there joins. If someone leaves a conversation, they no longer find its messages.
- A query has at most 200 characters. All its words must occur, in any order and in any form of their word stem: "board" also finds "boards". A text in quotation marks stands as a phrase, `or` between two words makes either one enough, a minus before a word excludes it. Case does not matter. Stop words of the search language ("the", "and") do not count; a query made only of them finds nothing.
- Search finds whole words. It does not find parts of words, typos or the parts of a compound word: "board" does not find "dashboard". The name of a file counts as a whole and in the parts between its separators: `Dashboard_2026-Q3.final.pdf` is found under "Dashboard", "2026", "Q3", "final" and "pdf".
- A mention is a token in the text (3.9); therefore one cannot search for the name of a mentioned member or channel. The "author" filter narrows down who wrote. It offers the first 20 members by name, including deactivated ones; a search field above them narrows them down on the server (proposed, M5).
- Results are ordered by time, the most recent first, not by a measure of relevance: in a chat, what was said last usually matters most, and the order stays stable while paging. The list pages like any other (5.7).
- Filters: a conversation one belongs to (a public channel one does not belong to is `forbidden`, everything else `not_found`, as when reading); a member as author; a time range; only messages with a file. For the time range, the API takes two points in time, "from" inclusive and "until" exclusive. The UI asks for two days in the person's calendar, both inclusive.
- A result is the message as the history shows it, with its files; in addition, the server names the words of its text that matched the query, at most 20. The UI highlights them, not in code and not in mentions, and leads from the result to the message's permalink; a reply opens its thread (3.16).
- The search language of a Space is German or English. A new Space searches in the language of the person who creates it; whoever may change the Space settings (3.3) switches it. After that, a job rewrites the Space's index (5.9). Until it is done, some older messages cannot yet be found under the word forms of the new language; new and edited messages, and those that lost a file, are in it correctly right away.
- The "Search" view is in the sidebar of the Space. The search runs on submit; a filter takes effect immediately. Every submit searches anew, even for the same query; a date field takes a day only once it is complete. In an open search, the keyboard shortcut leads into the search field; query and filters stay. Query and filters are in the URL (`q`, `in`, `by`, `since`, `until`, `files`): a search survives reloading, can be shared as a link, and "back" leads to the previous one. The results stay as they were at the time of the search; new messages appear only with the next search.
- Whoever searches too often in a short time is throttled (5.7, M5).

### 3.13 Presence, typing indicator, read state

- Status per member: online, away (after 10 minutes without activity or set manually), offline.
- Typing indicator per conversation and thread: "Anna is typing …", with more than three people "Several people are typing …". Technical details in 5.8.
- Read state per member and conversation, in sync across all devices and tabs. It yields the unread marker, the mention counter and the "New" divider in the history.
- Mark a conversation as unread.

Status in detail (proposed, implemented this way in M3): online is whoever is connected with at least one tab and has done something there in the last ten minutes (mouse, keyboard, touch, with the window visible). Away is whoever is connected but has done nothing for that long or has set themselves away manually. Offline is whoever is not connected; this shows a few seconds after the last tab is closed, so that reloading the page does not make anyone disappear briefly. The status applies per Space and is visible to all members of the Space, to nobody else. It is not stored anywhere, so there is no "last seen".

Manually away (proposed, implemented this way in M3): the setting belongs to the membership, so it applies per Space, and stays until the member takes it back, even across a sign-out. It turns "online" into "away"; whoever is not connected is offline. Only the member can set it, through the status indicator at the top of the sidebar or with `/away` and `/active`.

In detail (proposed, implemented this way in M2): the read state is the sequence number of the last message read; whatever comes after it is unread. Marking as unread means setting it back. A deleted message still counts: what was counted as new does not disappear from the counter afterwards. The counter in the Space switcher is the sum over the conversations of the Space someone belongs to; since M4 without those the member has muted (3.14). Since M3 it also states in how many unread messages the member is mentioned (3.9) and how many followed threads have something unread (3.8); each conversation and the "Threads" view, respectively, also supply these themselves.

In the web client (proposed, implemented this way in M2):

- A conversation opens at the first unread message, at the linked message when opened through a permalink, otherwise at the end. The "New" divider stands where the read state was at opening and does not move along while reading.
- Read is what was visible at the bottom end while the window is visible and in the foreground. A tab in the background reads nothing, and neither does a history that something covers: a thread lying over the conversation in a narrow window, a dialog, a sheet or the navigation drawer (since v0.27). The client reports the read state with a short delay and never backwards.
- "Mark as unread" sets the read state before the chosen message. It stays there until the person scrolls on in the conversation, sends, or opens it again.
- Consecutive messages of the same person within five minutes appear as a group under one name.

### 3.14 Notifications

- Default triggers: direct messages, mentions, replies in threads one follows. Other channel messages only produce the unread marker.
- Configurable per conversation: everything, mentions only, muted.
- Delivery channels: browser notification when the tab is open but not focused; Web Push when the tab is closed; email when something is still unread after 15 minutes and no client was active (batched, not one email per message).
- Each delivery channel can be switched off per account.

In detail (proposed, implemented this way in M4):

- The level belongs to the membership in the conversation and applies on all devices. By default, a direct message notifies about everything and a channel only about mentions. Only a choice that differs from this is stored: whoever has chosen nothing follows the default, even if it changes at some point. The level can be chosen at the bell in the conversation header and with `/mute` and `/unmute` (3.10).
- A job after sending determines whom a new message concerns (5.9). The first reason that applies counts: the message mentions the member by name; it is a reply in a thread the member follows; it addresses everyone with `@channel` or, with `@here`, everyone who is connected at that moment (online or away); the member wants to hear everything in the conversation. Its own message does not concern its author.
- A reply in a thread concerns only those who follow the thread; whoever it mentions by name already follows it through that (3.8). In a reply, `@channel` and `@here` do not extend this to the channel, and the level "everything" does not apply to replies (proposed, M4): replies do not count on the channel (3.8), and only those who follow a thread have a read state in it. Still, only whoever may use `@channel` and `@here` in the channel may use them in a reply (3.9). If a message is deleted, its notifications disappear.
- An edit notifies the members it newly mentions by name, if the message is still unread for them, and nobody else (proposed, v0.23). `@channel` and `@here` added by an edit notify no one: otherwise an edit would be a way to ring everyone twice. Otherwise the same rules apply as for a new message: muted is muted, a reply reaches only those who follow its thread, and there is at most one notification per member and message. If an edit removes a name, the member loses the notification when the mention was its only reason. If another reason remains, the notification stays with that reason: a followed thread, `@channel` or `@here` still in the text, or the level "everything". The same applies when an edit removes `@channel` or `@here`.
- Muted means: no notification through any delivery channel, not even when the message mentions the member or is in a thread the member follows. This also applies retroactively: whoever mutes a conversation gets neither a push nor an email about what they were already notified of there. The conversation shows no unread counter in the sidebar and does not count toward the Space's unread items, not even through the threads the member follows there: they are missing from the Space's number of unread threads, on the Space rail as well as on the "Threads" entry of the sidebar (proposed, M4). Mentions still count (3.9), and whoever opens the conversation finds the "New" divider where they left off. The quick switcher and the shortcut to the next unread conversation follow this as well: a muted conversation counts there only with a mention.
- There is at most one notification per member and message. It applies as long as the message is unread and is removed after 30 days. Only active members who belong to the conversation are notified; whoever is mentioned by name without belonging to it learns nothing (3.9). Whoever leaves a channel or is removed from it loses their notifications from it in the same transaction (proposed, v0.17), as whoever leaves the Space loses all of theirs there; whoever comes back to the channel starts without any from before.
- The three delivery channels, all switched on for a new account:
  - **In the browser:** every open page of the member hears of the notification (5.8) and hands it to the service worker, which shows it once if the browser allows it, the switch is on and no window of the application has focus.
  - **Web Push:** if the member is not connected and one of their browsers has subscribed to it, the server wakes these browsers. A push carries no payload: it only wakes the client's service worker, which asks the API with the browser's session what is new. That way nothing from a message passes through a push service, and the server holds no keys of browsers.
  - **Email:** if the member is not online (away or not connected), the job marks the notification for an email. 15 minutes later, one email per member and Space summarizes what of it is still unread: per conversation, how many mentions, replies or messages are waiting, at most 20 lines, with a link into the Space. What was written is not in it; it stays behind the sign-in. If the member is online at that moment, the email is skipped: they see the counters. "No client was active" is thus an approximation from two moments, that of the message and that of the email; nobody checks what happened in between.
- The server writes what a notification shows, in the language of the account, or else of the browser: as title, who wrote where ("Anna in #general (Space)", for a reply "in a thread in", for a direct message without a place), as text the beginning of the message on one line, at most 200 characters, with names instead of tokens and as it was typed. A message without text names its files. The API gives this only to the member who was notified, and only as long as the message exists and the member belongs to the conversation.
- If the presence store does not respond, a member counts as not connected: `@here` then does not reach them, but push and email do. Better that someone learns of a message twice than not at all.
- Limits: a message notifies everyone it mentions by name and, of the rest, at most 10,000 members, the first by their ID; for Web Push, the server remembers the 20 most recently subscribed browsers per account.

In the web client (proposed, implemented this way in M4):

- The client shows notifications only through its service worker (5.12): without it, a phone shows none, and only the service worker opens the application on a click. A browser without a service worker (private window, policy) gets none; everything else works. The profile then calls it a browser that cannot show any, whatever the person has allowed it. If it was only a loading problem, the page tries again after a minute.
- The browser asks for permission only on a click, never on its own: in the profile under "This browser" or in the bar above the content. The profile also says whether the browser has denied it and whether Web Push is set up for it.
- The bar invites the person to allow notifications (proposed, M5). It is shown as long as this browser has not been asked yet and the person wants notifications in the browser or by Web Push in the profile, with "Allow" and "Hide". Once hidden, it stays away in this browser until the person signs out; allowing remains possible in the profile. It disappears with the browser's answer; if the person has denied, a notice says where to change it. If the bar had focus, focus moves to the next operable element, as with Tab.
- The three switches are in the profile and are saved with it, together with a fourth, "Play a sound", which is off for a new account. They apply to the account; the permission and the Web Push subscription apply to the browser.
- One place decides (since v0.22): the page shows no notification itself. Every open page hands the service worker what it has heard of, with what it knows of the switches, and the worker decides one request after another. If any window of the application is visible and focused, nothing is shown: the person is looking at Nacho and sees the counters, even if that window shows another conversation. Otherwise the notification is shown once: the first request about it makes it known to the device, and a second tab's request for the same one does nothing. Where the browser shows no notifications, the page only reports what it heard of. The worker confirms each request at once and answers later whether it showed something; a page without the confirmation after three seconds has met a worker of the previous build (5.12): it reports what it heard of as that build's pages did and has the browser fetch the current worker.
- The worker shows at most one notification per one and a half seconds for the pages, the newest; the counters show what came in between. Of what arrives during the interval, only the newest waits for its end; the others count as known and do not come back with a push. A request that shows nothing starts no interval. The worker checks whether the person wants one at the moment it shows it, not on arrival: whoever is looking by now or has flipped the switch gets none anymore. For this, it fetches the account first, then the text, and looks at the windows again before it shows: another tab may have flipped the switch, and the page that asked hears nothing of it. Switching off and on thus takes effect with the next notification in every tab; only if the account cannot be fetched does what the page knows apply, and without a session (401) nothing is shown. The level of the conversation applies as before: the server notifies only whom the level lets through (above). The worker fetches each with a single attempt and a timeout of five seconds. If the text cannot be fetched, the notification only says that there is something new.
- A notification shows the picture of whoever wrote (`icon`, the address the API gives, of the application's own origin) and, on Android, the application's monochrome mark in the status bar (`badge`). Where the browser shows actions (`Notification.maxActions`), it offers "Mark as read": the worker reads the read state of the conversation, for a reply that of its thread, and sets it up to the message with the session and the CSRF header, like the page; whoever has read further already keeps that. The route sets what it is given: a read on another device between the two calls can still be lost; the window is one round trip. Then the notification closes; a failed call leaves it and says nothing. There is no reply from the notification: only Chrome on Android would offer it. The worker's own texts (the general notice, the action) follow the account's language where the worker has just fetched the account, that is, for what a page hands it; after a push, the browser's.
- With "Play a sound" on, an open page plays a short sound from the bundle when the worker shows a notification that page asked for, once per notification: the page whose request the worker took first. A page the person has never interacted with stays silent, because browsers block it, even if another tab could have played it. A push with no page open sounds as the person has set it in the system.
- The service worker remembers in the browser's storage which notifications the device knows (the last 100, only IDs and points in time) and a time limit before which everything counts as old. A single position ("up to this message") would not suffice: notifications do not arise in the order of their messages, because the job for an older message can come up later, and the notification for it would never be shown. Every open page also tells it who is signed in.
- A push reads the 20 newest unread notifications of the account and shows what the device does not know of them: at most five, the newest, in the order they arose. The first push on a device shows only the newest, not everything that has accumulated; whatever else it found counts as known, and whatever is unread beyond that as old. If a push finds nothing new because it follows one that has already shown it (5.9), it puts the newest notification up once more, in its old place and without a new signal: browsers require one for every push. If everything has been read in the meantime, it shows nothing (9). If the worker cannot learn what is new (no network, session expired), it only says that there is something new; if only the text of a message is missing, it says so for that message, so that the click finds it, and it counts as shown. Every fetch by the worker has a timeout of five seconds. What the worker does, it does one after the other: two pushes in quick succession show nothing twice, and a sign-out does not overtake a push that is still showing.
- A click on a notification asks all open windows of the application at once whether they can open the message. Every page answers immediately with yes or no; a window that does not answer within half a second (not signed in, still loading) counts as no. The worker asks the first one that can, the focused window first, and brings it to the front; if none can, it opens a new one at the message's permalink. The timeout stays below the second that browsers give the worker for this after a click.
- With the sign-out, the browser forgets what it knew about the account: the worker deletes what it has remembered and closes what it is still showing, and the browser unsubscribes from its push service. If someone else signs in on the browser without the previous account having signed out (its session expired), the worker does the same as soon as the page tells it the new account.
- With permission and switch, the browser subscribes with its push service and gives the server the address; if either goes away, it unsubscribes. The address belongs to the session: it ends with the sign-out, and after every sign-in the browser gives it anew. If the server's key changes, the browser subscribes anew at the next opening. If the subscription fails, the profile says why: the browser's push service, which refuses or does not answer within 15 seconds, or the server, then with the reference of its response. The person can try again there; if the server just does not answer at the moment, the browser tries twice on its own. The browser is unsubscribed as soon as its push service knows: if the server learns nothing of it, it forgets the address with the next push.
- A muted conversation carries a mark in the sidebar and never stands out as unread; its name stays as legible as any other. In the quick switcher, its number carries the mention mark: mentions are all it reports.
- On iPhone and iPad (from iOS and iPadOS 16.4), only the app on the Home Screen gets notifications and Web Push; Safari's tab knows neither (proposed, v0.26). No page can put the app there, only the share menu ("Add to Home Screen"): as long as the page runs in a tab there, the profile says so next to the notifications of this browser. The app on the Home Screen then asks for permission like any other browser (3.16).

### 3.15 Space administration

- Member list with role and status; change roles, deactivate, remove. The list shows active and deactivated members; removed ones remain retrievable individually because what was written refers to them. It can be searched by part of the name, case-insensitively (proposed, M3): selection lists and the autocomplete for mentions thus ask the server instead of loading the whole list. Since M5 (proposed), it can also be filtered by status (`status`) and to those who do not belong to a conversation (`outside`, only for a conversation one may see): that way the picker for a direct message and "Add" in the channel offer exactly those who can be chosen, page by page. The members of a channel carry their role in the Space so that their list does not need the Space's list.
- Settings: name, icon (emoji and picture), default channels, who may invite, who may create channels, who may use `@channel`.
- Audit events (role changes, invitations, deletions, settings changes, blocked files, exports) are recorded from v1 on. A UI for them comes later.
- Export (proposed, M5): in the settings, owners download a JSON file with settings and icon, all members including their email address and the picture of their own in the Space, also the deactivated and former ones, the public channels and the conversations the owners belong to, each with members, pins (since v0.15, 3.18), messages, replies, reactions and the details of the files, plus the audit log. Other people's private channels and direct messages are missing, because they do not exist for owners either (3.3). Deleted messages and channels are missing as well. The files themselves are included as a reference to the API: whoever can read the conversation can retrieve them, as long as the Space is not deleted. A deleted Space can be exported until it is permanently removed, its files then without a reference; the same applies in the access request (3.1). Every export goes into the audit log, and whoever loses the role Owner during the export gets no further page.

### 3.16 User interface

- Layout: Space rail on the far left, next to it the sidebar with channels and direct messages, in the middle the history with the composer, on the right a thread, the pinned messages (3.18) or details when needed. The column widths are adjustable.
- German and English from the start, texts kept in separate catalogs.
- Light and dark color scheme.
- Fully operable by keyboard, keyboard shortcuts can be viewed and customized; target WCAG 2.1 AA.
- Supported are the current versions of Chrome, Firefox, Safari and Edge; on smartphones Safari on iOS and Chrome on Android (since v0.27). From a width of 320 px, nothing scrolls sideways.

In the web client (proposed, implemented this way in M3):

- The sidebar is 256 px wide and can be dragged between 208 and 416 px. The thread column, and in its place the column with the pinned messages (since v0.15), starts at 400 px and ranges from 320 px to 60% of the area next to the sidebar; each remembers its own width. The browser remembers the widths per account, as a share of the area: in a window of a different width, the columns keep the same proportion, within their limits.
- The open thread is in the URL (`?thread=<message>`): it survives reloading and can be shared as a link. The permalink of a reply leads into its thread and highlights the reply there. If a thread opens or closes on the permalink of a message, the message stays in the URL, and the history stays where it was. The column with the pinned messages is in the URL the same way (`?pins=true`, since v0.15); a thread takes its place.
- A thread opens at the linked reply, however far back it is: the column loads the page of replies around it, not the end of the thread (proposed, v0.17). Without a link it loads the newest page and opens at the "New" divider if that page holds the first unread reply, otherwise at its end (9). From where it opened, the column loads in both directions on demand: older replies through "Load older replies", newer ones when the end of what is loaded comes into view; they are added below, and the reading position stays. "Jump to latest" leads to the end of the thread whenever that is not in view, and whoever sends a reply reads on there. Only at the end of the thread does the view follow new replies, and only there does the thread count as read.
- Default keyboard shortcuts: quick switcher `Mod+K`; previous and next conversation in the sidebar `Alt+↑` and `Alt+↓`, with Shift only to those with something unread; "Threads" view `Mod+Shift+Y`; "Search" view `Mod+Shift+F` (since M4); the pinned messages of the open conversation `Mod+Shift+L`, opening and closing (since v0.15; `Mod+Shift+P` is Firefox's for a private window); keyboard shortcuts dialog `Mod+/`; in the emoji picker, the skin tones of the emoji that has focus `Alt+Enter` (proposed, v0.21). `Mod` is Ctrl, on the Mac the Command key. Those of the page also work from within the composer. In the keyboard shortcuts dialog, each one can be reassigned or removed; the dialog does not accept a combination that is already taken, nor a key without Ctrl or Command (function keys excepted): it would trigger while writing. Alt is enough only with a key that writes nothing (arrows, Enter, Tab): with a letter, Alt on the Mac writes a character or starts an accent, and so does AltGr on Windows. Even the default comes back on reset only as long as no other shortcut takes it. A custom binding is a single combination, not a sequence, and is kept in the browser per account instead of in the database: it depends on the device's keyboard.
- The quick switcher shows one's own conversations in the Space and, for a query, also members (the direct message with them opens or is created), public channels one does not belong to, and the other Spaces. While the search on the server is running, it says so instead of reporting "no results"; if the search fails, the error appears above what the switcher shows without it. Whoever switches to a conversation by keyboard keeps writing there: its composer has focus afterwards.
- The status indicator at the top of the sidebar shows one's own setting (active or away), not the status the server makes of it after ten minutes without activity.

The installable app (proposed, v0.26):

- Browsers install the client as an app, with a window of its own without the browser's controls (`standalone`) and its own icon, from the browser or onto the home screen. A web app manifest describes it: it starts at `/`, everything under `/` belongs to it, its splash screen has the background color of the light scheme, and its icons are drawn from the logo (5.12). The browser's frame takes the background color of the scheme in use (`theme-color` per `prefers-color-scheme`).
- The app's name is the product name; an installation sets its own (`appName`, 7.1). It stands in the manifest, under the icon and at the end of the window title.
- Where the browser offers installation (`beforeinstallprompt`, the browsers based on Chromium), the account menu has "Install app"; the browser shows its own dialog, and an offer holds once. Safari on iPhone and iPad installs only from its share menu, which the profile explains (3.14). Other browsers install through their own menus, if at all.
- The installed app shows on its icon how many direct messages and mentions are unread across all Spaces: the unread notifications of the kinds `direct` and `mention`, which the list gives on request (`kind`), at most 100; each message counts once, so a direct message that mentions the person counts once. What would not notify does not count either: a direct message whose conversation notifies only about mentions, anything in a muted conversation (3.14). The counters of the Space rail know nothing of direct messages in other Spaces; the list of notifications does. The app asks for the list after its counters change or a notification arrives, at most once every two seconds, because the list shares its rate limit with the texts of notifications (5.7). The service worker counts after every push, with a request of its own once it has shown everything: the list the push read is seconds old by then. A tab in the browser asks for nothing: it only clears the icon, which the service worker may have set, once its counters show nothing unread in any Space, not even a channel message or a reply. As long as anything else is unread, the icon keeps the worker's number until the app opens or the next push arrives. While the app is closed, the number changes only with a push: what is read on another device keeps counting until the app opens or the next push arrives. Signing out clears it, and so does another account at the device.
- A click on a notification opens the message in an open window of the app (3.14). A link into the application's origin opens in the installed app wherever the browser hands such links to it (Android; Chrome on the desktop once the person allows it). Offline use is not part of this: the service worker stays what it is (5.12).

Narrow windows and touch screens (since v0.27):

- Below a window width of 768 px, the Space rail and the sidebar are one drawer from the left. A button at the start of every view's header opens it; while something unread waits in one of the Spaces, a dot on it says so, and its label names what. The drawer closes on choosing a conversation or a view, on Escape and on the back gesture. The columns cannot be dragged.
- An open thread, and in its place the column with the pinned messages (since v0.28), lies over the conversation across the full width; the conversation stays in place beneath it. Its reading position, its draft and an edit in progress survive, and so does whatever crossing 768 px changes: only the arrangement changes. The same applies to the details of a channel, which are a dialog.
- The browser's back button and the back gesture close the topmost layer first (thread or pinned messages, drawer, dialog, sheet), and only then leave the view. The thread and the pinned messages do this through their search parameter (`?thread=`, `?pins=`); the other layers through an entry of their own in the history with the same address. Unsaved input on a page is not discarded without asking by leaving it, but closing a layer above it is not leaving.
- Below 640 px, a dialog fills the screen. A confirmation prompt stays a small card.
- A message's actions (react, reply, edit, more) open through its menu button and through a long press on the message; on a touch screen the menu button is always visible, and in a narrow window react and reply are in the menu. On a touch screen, the menu can also copy the text, since the long press takes the place of selecting it. Nothing depends on hover.
- On a touch screen, whatever can be tapped is at least 44 × 44 px.
- On a touch screen, Enter starts a new line, and the button sends; the same applies when editing a message. Once a key press with a modifier key (Shift, Ctrl, Alt, Command) shows a hardware keyboard, Enter sends as usual. The width of the window does not decide this.
- The layout follows the part of the window that is visible: the composer stays above the on-screen keyboard, and a history or thread that was at its end stays there when the keyboard opens. The safe areas of the device stay free. Zoom stays allowed.
- In a narrow window, suggestion lists at the composer lie above it across its full width, and the emoji picker opens from the bottom.
- Not included: offline use, swipe gestures, native apps (1.2).

### 3.17 Settings of an installation

Confirmed; plan limits proposed. The hosted service and a self-hosted installation differ mainly in who may register and who may create Spaces. Both are settings of the installation in the chart values; the code has no separate paths for the hosted service.

| Setting | Options | Default |
|---|---|---|
| Registration (`registration.mode`) | `open`; `domains`: only addresses under the domains in `registration.domains`; `off`: accounts are created in Keycloak by whoever runs the installation | Open |
| Sign-in through Google and Microsoft | On where the installation provides client credentials for them (`keycloak.identityProviders`, 5.3) | Off |
| Creating Spaces (`spaces.creation`) | `everyone`: every account with a confirmed email address; `platform-admins`: platform admins only (5.4) | Every account |
| Plan limits per Space (plan field, 1.2) | Only where configured | None |
| Name of the app (`appName`, proposed, v0.26) | The name under which browsers install the app and that ends the window title (3.16, 7.1) | The product name |

How registration and creating Spaces take effect (since v0.13):

- Keycloak enforces registration. With `domains`, the realm's user profile accepts an address only under one of the domains, without regard to case: at registration, at the first sign-in through Google or Microsoft, where Keycloak then asks for another address, and whenever the address changes, also through the admin console. Accounts that already exist keep signing in with other addresses; Keycloak refuses to save their profile, also in the admin console and even when nothing changes, until the address is under one of the domains; resetting the password still works (checked with Keycloak 26.8.2). With `off`, the sign-in page offers no registration, and Google and Microsoft only sign in to accounts that exist (5.3); an unknown address gets an error page from Keycloak.
- `api` and `worker` know the setting as well (`NACHO_REGISTRATION`, `NACHO_REGISTRATION_DOMAINS`). With `off`, `/auth/register` leads to the sign-in, and the web client leaves out "Create an account" on the error page of the sign-in. An invitation link opens the registration only for an address that may register, and the invitation email mentions creating an account only then; joining a Space through an invitation stays open to every account.
- With `platform-admins`, `api` refuses to create a Space with `403 forbidden` for everyone else, after checking the fields. The account carries `canCreateSpaces`; the web client then leaves out creating in the Space rail and on the start page, whose text points to invitations instead.

The storage quota per Space (3.11) and the rate limits of the application (5.7) apply in every installation. Captcha and the limit per IP address before sign-in depend on the setup (5.3, 7.1). Platform admins are assigned through the realm role in Keycloak (5.4), with an existing Keycloak as well.

Plan limits come with billing (9).

### 3.18 Pinned messages

A conversation keeps its important messages one click away (proposed, v0.15).

- Every member of a conversation pins and unpins a message or a reply there, in channels and direct messages, whoever wrote it and whoever pinned it. Not in an archived channel (`conversation_archived`: like reactions, pins stay as they are there), and not a deleted message (`not_found`). Whoever has not joined a public channel neither pins there nor sees its pins (`403`), as with its messages; a private channel or a direct message they do not belong to does not exist for them (`404`).
- A conversation has at most 100 pins; the next one is `429 limit_reached` until one is unpinned. Pinning a pinned message again changes nothing: the answer is the same, with who pinned it first. Unpinning a message that is not pinned is no error.
- Deleting a message removes its pin. Pins go with their conversation and their Space.
- Pinning is not a message: nothing is posted in the conversation, nobody is notified, and nobody's read state moves. The conversation hears that the message changed (`message.updated`), as for a reaction (5.8).
- A message carries `pinned`: who pinned it and when, `null` if nobody. For its members, a conversation carries how many pins it has (`membership.pinCount`). `GET …/conversations/{conversationId}/pins` lists the pinned messages and replies, newest pin first and page by page, each as the history shows it.
- Pinning locks the conversation, under which the limit is counted, as sending counts the sequence number: of two who pin the hundredth at once, one gets it, the other hears of the limit. Then it locks the message, as editing and deleting do. Pins are braked with reactions (5.7).
- The export of a Space contains the pins of the conversations it contains (3.15); the access request of an account contains the pins it set, like its reactions (3.1).
- In the web client, "Pin" and "Unpin" are in a message's menu, for messages of the history and replies in a thread; a pinned message shows who pinned it. Members find a button with the number of pins in the conversation's header. It opens the list in the right-hand column, where a thread opens otherwise; each entry leads to the message's permalink, a reply's into its thread. In a wide window the column stays open next to the history. The keyboard shortcut `Mod+Shift+L` opens and closes it (3.16); opened this way, the column takes focus. Whoever closes it from inside continues at the button in the header.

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

**Load tests** (proposed, M5). `task test:load` measures against the local cluster, with a program of its own (`apps/server/cmd/nacho-load`, `apps/server/internal/loadtest`):

- A new Space whose members are all in the default channel, each with an open connection through the Ingress as a browser holds it: cookie and Origin, then `activity` and `focus` on the channel (5.8). The members are signed in without Keycloak: the program writes accounts and sessions into the database, with the queries `api` uses after a sign-in. The accounts stay for the next run; the sessions end, the Space is deleted.
- Some members write in the channel, others read: the history, the list of conversations, a page of members, a search. On request, the owner writes to `@channel` in between (`-mention-every`).
- Measured are: the time from sending until the message is on every connection, the duration of every read call and, for `@channel`, the time from sending until every other member hears of the notification. Passed means: every connection open and none lost, everything delivered, no error; with `-strict`, also the targets of the table.
- The program runs in a container in kind's Docker network and addresses the node directly: Docker Desktop forwards only about 1000 connections to the laptop (`VpnKitMaxConnections`). It reaches the database through a port forward.

Measured on December 6, 2026, locally: one kind node under Docker Desktop, load and cluster on the same laptop, one minute each. The values show the order of magnitude, not what a production environment achieves.

| Connections | `realtime` pods | Load per second | Delivery p95 | Read p95 | Result |
|---|---|---|---|---|---|
| 2000 | 1 | 10 messages, 40 read calls | 24 ms | at most 6 ms | passed |
| 10,000 | 1, no limit | 5 messages, 20 read calls | 418 ms | at most 64 ms | The pod hit its limit of 1 GiB and was terminated, all connections dropped: the reason for the limit per pod (5.8) |
| 6000 | 1, limit 5000 | 5 messages, 10 read calls | 62 ms | at most 32 ms | 5000 open, 1000 rejected with `503`, as intended |
| 10,000 | 5 | 5 messages, 20 read calls | 124 ms | at most 101 ms | passed |
| 10,000 | 5 | plus `@channel` every ten seconds | 170 ms | at most 143 ms | passed; each of the six messages notified 9999 members, p50 0.9 s, p95 2.0 s until the last one |

- A connection costs `realtime` around 120 KB of memory (485 MB in use at 4000 connections, a good 8000 goroutines). Of this, only about 30 KB and two stacks are live, as a heap profile in the test shows; the largest item is the buffer for 256 pending events. The garbage collector keeps the rest as headroom as long as no limit pushes it. Hence the limit of 5000 per pod, with room for bursts, and the autoscaling target of 2000 in the production example (5.8, 7.1).
- `message_notify` takes 32 ms on average for an ordinary message; for `@channel` to 10,000 members, 1.2 to 2.2 s, in 20 transactions of 500 (5.9). The presence store never failed at 10,000 connections, and no browser was disconnected as too slow.
- Not measured: large data volumes (the search ran over a few hundred messages), threads with many followers, joins and leaves under load, files, multiple nodes and real networks. The targets of the table count as proven only once a production environment shows them (9).

### 4.2 Security and tenant isolation

- No call may return data of a Space in which the caller is not a member. This is enforced twice: in the application and by row-level security in the database.
- For every endpoint there are automated tests that attempt access across tenant boundaries.
- No tokens in the browser; session cookie with `HttpOnly`, `Secure`, `SameSite`, bound to exactly one hostname.
- Markdown is rendered without HTML; strict Content Security Policy with a nonce per document.
- Object storage is never public; access only through short-lived signed URLs after a permission check. Uploaded files are served from a different hostname than the application and, except for harmless image formats, always as a download, so that an uploaded HTML or SVG file never runs in the context of the application. Exceptions are the avatar and the icon of a Space: they are not in object storage but are images the server has rewritten itself, and they come only as PNG or JPEG from the application (5.10). The prefix `web/` holds no uploads: `api` answers from there for files of the client under `assets/` of another build, during a rolling update and for tabs not reloaded since, as scripts of the application's own origin (5.12). Whoever may write to the bucket, or to the copy of the files in the backup that a restore brings back (7.4), can thereby place a script that runs in the context of the application for a request that reaches this answer. Their credentials (`api`, `worker`, the backup jobs and PostgreSQL's backup plugin) therefore count as much as access to the container images. The same goes for the way between `api` and the bucket: whoever can change an answer there can place such a script too, so an object storage outside the cluster is reached over `https` (7.1).
- Rate limits per account and member for sending, inviting, searching, commands, uploads and creating Spaces, before sign-in per IP address (5.7).
- TLS for every connection from outside; in the cluster, NetworkPolicies and the Pod Security Standard "restricted".
- The application's database user may not bypass row-level security. Migrations run under a separate user, Keycloak has its own database.

### 4.3 Data protection

- The hosted service runs in the EU. A self-hosted installation runs wherever its owner chooses.
- Access requests and export per account and per Space (3.1, 3.15); deletion of account and Space with grace periods (see 3.1, 3.2).
- Logs and traces contain no message content, credentials or personal data.
- Encryption of data at rest at the level of database volumes and object storage; backups are encrypted.
- Required for selling the hosted service, but outside this document: data processing agreement, list of subprocessors, technical and organizational measures.

### 4.4 Operations

- Nacho brings no observability stack. The hosted service uses an existing one (Prometheus, Grafana, Loki, Tempo); a self-hosted installation uses its own or none. Nacho supplies only what such a stack collects: metrics under `/metrics` with a PodMonitor, alert rules and dashboards in the chart, traces via OpenTelemetry, logs on stdout.
- Health and readiness endpoints; graceful shutdown of all roles.
- If NATS fails, sending and reading remain possible; live delivery pauses, and clients catch up as soon as they are connected again.
- Backup and rehearsed restore of all persistent data (7.4).
- Schema and format changes follow expand/contract, so that old and new pods run side by side during a rollout.

**Alerts and dashboard** (proposed, M5; `observability` in `.infra/values.yaml`, rules in `.infra/files/prometheus-rules.yaml`). The chart brings PodMonitors for the three roles, Keycloak and PostgreSQL, the alert rules as a PrometheusRule and a dashboard as a ConfigMap for Grafana's sidecar. Each part has its own switch; locally all are off, because no observability stack runs there. The rules also need kube-state-metrics, compute per namespace and set only `severity`: `critical` wakes someone up, `warning` belongs to the next working day, `info` only goes on the dashboard. Operations decides in Alertmanager where an alert goes.

| Alert | When | Severity |
|---|---|---|
| Deployment without a ready pod | `api`, `realtime`, `worker`, Keycloak or `clamd`, for five minutes | critical |
| Object storage down | at most half of the pods of the storage for files or for backups are ready for five minutes; a distributed setup then accepts nothing more | critical |
| Object storage degraded | a distributed setup is missing a pod for a quarter of an hour; it keeps working but does not survive another failure | warning |
| Metrics missing | Prometheus cannot reach a pod for ten minutes | warning |
| Server errors | more than 5% of requests to `api` end with 5xx for ten minutes; only at one request every ten seconds or more | critical |
| Slow API | p95 above one second for a quarter of an hour; exports do not count, they take as long as they are large | warning |
| Throttled actions | more than one per second in a class, for a quarter of an hour (5.7) | info |
| Without NATS | a pod is without a connection for five minutes | warning |
| Events lost | for ten minutes, events do not reach NATS (5.8) | warning |
| Slow browsers, presence | more than 50 disconnected connections in a quarter of an hour; the presence store fails for a quarter of an hour (5.8) | info |
| `realtime` full | for ten minutes, pods reject connections because they hold `realtime.maxConnections` (5.8) | warning |
| Backlog | a queue is not empty at any evaluation for half an hour (5.9) | warning |
| Backlog uncounted | `worker` is running, `nacho_jobs_waiting` is missing for ten minutes; without the number, `worker` does not scale (7.1) | warning |
| Abandoned jobs | in the last 24 hours, the queue has given up a job after its last attempt (5.9) | warning |
| Virus scan | for a quarter of an hour, every scan ends without a result (5.10) | warning |
| Backup failed | the last run of the file sync, the copy outside the cluster or the rehearsal has failed, until the next successful one; a full backup of the database has failed after the last successful one (7.4) | warning |
| Backup overdue | the database not backed up for more than 26 hours; the files or the copy outside the cluster not for longer than their schedule plus two hours allows, with the defaults of 26 and three hours (7.4) | critical |
| Rehearsal overdue | no successful restore rehearsal for as long as its schedule plus one day allows, with the default of eight days (7.4) | warning |
| WAL | a PostgreSQL instance fails to archive for a quarter of an hour (7.4) | critical |
| Sign-ins | more than 30 failed per minute, for a quarter of an hour (5.3) | warning |

- Every rule has cases in `.infra/files/prometheus-rules.test.yaml`, including those in which it must stay silent. `task chart:rules` checks the rules with `promtool`, runs through the cases and checks the dashboard's expressions; it is part of `task check` and needs Docker.
- The deadlines of the CronJobs follow their schedule: kube-state-metrics states the last and the next scheduled run, and the gap between them is the interval (proposed, M5). If it states none, because the CronJob is suspended or has never run on schedule, 26 hours apply, and eight days for the rehearsal: a forgotten suspension does not go silent. A ScheduledBackup does not state its schedule; the chart therefore accepts only schedules that run at least daily for the full backup of the database. The dashboard colors the age of the backups by the default deadlines.
- Keycloak counts events as `keycloak_user_events_total` per realm, type and error, without the person; the sign-in alert depends on it (5.3).
- Per namespace, the dashboard shows pods, the API's requests, errors and duration, `realtime`'s connections and disruptions including rejected connections, backlog, abandoned jobs and virus scan, sign-ins and throttled actions, and the age of the backups.

**Traces** (proposed, M5; `observability.traces`, `apps/server/internal/tracing`). The three roles send their spans via OTLP over HTTP to a receiver of the stack, for example Tempo or an OpenTelemetry Collector. Without a receiver they record nothing; locally, none is configured.

- A trace begins with a request to `api` or `realtime` (for a WebSocket connection it ends with the upgrade) or with a job. What a browser or the Ingress sends along as `traceparent` does not count: otherwise every client would decide what is recorded.
- Below it, every database query gets a span, named after the query as sqlc names it. Queries outside a trace, for example those of the queue, get none.
- A job continues the trace of the request that enqueued it: the job's metadata carry its `traceparent`. Every attempt is a span of its own; a periodic job starts a trace of its own.
- Spans carry method and route, status, `requestId`, query name and SQLSTATE, and a job's kind, queue and attempt. Path, query string, SQL with parameters and error texts stay out: they can contain IDs, one-time codes and the values of a row (4.3).
- A share of the traces is recorded (`sampleRatio`, default 10%); a job follows the decision of its request. Every log line within a recorded trace states its `traceId`.
- Events over NATS, messages over the WebSocket connection and outbound calls (Keycloak, object storage, push services, SMTP) get no span.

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
| `api` | REST API, sign-in flow, permission checks, all writes, avatars and Space icons as images, serving the web client | CPU, requests per second |
| `realtime` | Holds WebSocket connections, distributes events to clients, manages presence and the typing indicator | Number of open connections |
| `worker` | Notifications, emails, thumbnails, file scanning, sign-out at Keycloak, cleanup | Backlog of the job queue |

No role holds state that has to survive a pod restart. Microservices with their own databases are deliberately not planned: they would make tenant isolation, transactions and local development harder, without solving a team or load problem at this size.

### 5.3 Identity and sign-in

**One realm for all.** One Keycloak realm serves all accounts. Keycloak answers only the question of who someone is. Spaces, memberships and roles are not in the token, so that invitations, role changes and removals take effect immediately. The one exception is the realm role `platform-admin`, which concerns the installation and not a Space (5.4).

**Who holds what.** Every attribute has exactly one owner:

| System | Holds |
|---|---|
| Keycloak | Email address, password, second factors, links to Google and Microsoft, sessions |
| Application | Everything else: name, avatar, language, settings, memberships. Per account, the Keycloak ID and a copy of the email address |

- At registration, Keycloak asks only for the email address. The person sets the password after confirming the address through the link in the email. Keycloak behaves this way from 26.8 on, as soon as confirmation is required: nobody can set a password for someone else's address. The application asks for the name at the first sign-in; with Google and Microsoft it is prefilled.
- The account in the application is created at the first sign-in from the claims of the ID token.
- `api` syncs the copy of the email address on every token refresh: a few minutes after a change while the person is using the application, otherwise with their next request. It is needed for invitations and notifications; whoever changes their address at Keycloak and does not open Nacho afterwards receives both at the old address until then. Syncing without any action by the person comes with export and deletion (M5): it needs Keycloak's admin API, which deleting an account also needs. Until then, the email about unread messages (3.14) also goes to the address the application saw last (proposed, M4).
- Since M5, before every email to an account (notice to owners, email about unread messages), `worker` asks through the admin API which address Keycloak holds for the person, and writes to that one; if it differs from the copy, the copy follows. If Keycloak no longer knows the person or knows their address only as unconfirmed, no email goes out, not even to the old address; an account that is being deleted gets none either. If Keycloak does not answer, the job fails and tries again later, as with a mail server that does not answer. Invitations go to the typed-in address and do not ask Keycloak (proposed, M5).
- The person changes their email address, password and second factors on Keycloak's pages, linked from the settings.
- Deleting an account is a retryable job: first remove the user in Keycloak through its admin API, then anonymize the account in the application. If the job aborts, it runs again.
- In detail (proposed, M5): `api` locks the account, checks the address and then, under the lock of each Space in which the person is an owner (in the order of their IDs), that another active owner remains there. Two owners who delete their accounts at the same time thus cannot both leave. In the same transaction the account gets `deleted_at`, its sessions end (with the event to their tabs, 5.8), and `account_delete` is in the queue. A marked account can no longer sign in (`/login-failed?reason=deleted`), no longer counts when determining the last owner and gets no notices to owners.
- `account_delete` first deletes the user at Keycloak, with password, second factors and sessions; until then the person could still sign in there, though not in Nacho. Then the job removes the memberships one by one, per Space in a short transaction under the lock of the Space, and finally deletes the account's row. Deleting the row is done by a function that runs with the privileges of its owner and deletes only a marked account without memberships. If Keycloak already no longer knows the person, that is not an error; if there is a membership again in the meantime, the job runs once more.
- Only `worker` reaches the admin API, inside the cluster through Keycloak's Service (`http://<prefix>-keycloak:8080`, 7.1; with an existing Keycloak the address in `keycloak.external.adminUrl`): the Ingress does not lead to it. For this, the realm has a separate confidential client (`nacho-worker`) with client credentials only. Its service account has the roles `view-users` and `manage-users` from `realm-management`, the same as scope on the client, and nothing else; Keycloak has no narrower role. Since Keycloak 26.8.2 the admin API accepts only tokens that carry the scope `kc-admin-api` and with it the API's address as audience; it is a default scope of the client. `worker` keeps the token until shortly before it expires and fetches a new one once after a `401`. The client's secret is in the app Secret and reaches only `worker` and keycloak-config-cli.
- What remains of the person afterwards: the events in Keycloak (who signed in when) and the backups, both for 30 days (7.4), and for 90 days the account's ID as a deletion marker in the object storage, without name or address (7.4). Messages, files and the audit log stay with the Space, without a reference to the person.

A user storage SPI on the application database is rejected: without an existing user base it would only add security-critical Java code for registration and password changes, and Keycloak would still need its own database for second factors and sessions.

**Google and Microsoft.** Both are described as identity providers in the realm and disabled until a client ID and secret are entered in the chart (`keycloak.identityProviders`, 7.1). If someone signs in through one of them and an account with the same email address already exists, Keycloak links the two only after the person has opened a link sent to that address or has signed in with their existing login. Keycloak does not store the providers' tokens and takes over name and address only at the first sign-in.

With registration off (3.17), they create no accounts. Instead of Keycloak's flow "first broker login", the realm then uses its own copy without the step that creates the account (`nacho link existing account`): an address without an account gets an error page, an existing account is linked after the same confirmation as above, by the link to its address or by signing in with its password and, if set up, its one-time code. The realm always contains the flow, so that the browser test checks it in the local cluster, whose registration is open.

The email claim of an external provider is not trusted unchecked (proposed):

| Provider | Address counts as confirmed | Reason |
|---|---|---|
| Google | yes | Google reports an address as confirmed only once it has checked the address itself |
| Microsoft | no; Keycloak sends the confirmation link at the first sign-in | Keycloak takes the account's `mail` field, or failing that its sign-in name. Both are entered by the administrator of a tenant in Entra ID, including other people's addresses, and nobody checks them. Trusting the claim lets that administrator take over other people's accounts |

Without credentials at both providers, sign-in through Google and Microsoft itself cannot be tested. What can be done locally is tested:

- With placeholders: the realm can be applied with both providers, the sign-in page offers them and redirects to them with client ID, tenant and redirect URI, and a disabled provider disappears again.
- With a stand-in: a second realm of the same Keycloak sits as an OpenID Connect provider in front of Nacho's realm, once with trust in the address (like Google) and once without (like Microsoft). This tests the path through Keycloak and the application, not the peculiarities of the two providers. A third alias of the stand-in uses the flow for registration off. A browser test (`tests/e2e/broker.spec.ts`) sets up the stand-in itself through Keycloak's admin API, repeats the cases below on every run (the fourth with both levels) and removes it again; whatever an aborted run leaves behind is removed by a later run before it starts, once it is older than one hour. `task test:e2e` passes the access to the admin API through from the cluster and aborts if it is missing.

| Case | Result with the stand-in |
|---|---|
| New address, provider trusted | The person lands in the application without any further step. The name from the provider is prefilled; that the session carries the provider was checked by hand, not in the browser test |
| New address, provider not trusted | Keycloak sends the confirmation link; only after that does the person get into the application |
| Provider trusted, but reports the address as unconfirmed | Keycloak still has the address confirmed |
| An account already exists for the address (both levels) | Keycloak asks and links only after the person has opened the link sent to that address. The name of the existing account stays |
| Registration off, new address | Keycloak shows an error page and creates no account |
| Registration off, an account exists for the address | As in the case before: linked only after the link sent to that address |

What can only be clarified with real credentials is in 10.

**Captcha.** Keycloak ships only Google's reCAPTCHA. Nacho instead uses an alternative that is operated in the EU or self-hosted, included as a third-party extension in the Keycloak image: pinned to a version and reviewed before it is adopted. The ban on custom extensions applies only to the user storage SPI.

ALTCHA is chosen (proposed, implemented this way in M1). The browser solves a computational challenge that Keycloak itself issues and itself verifies: no call to a third party, no cookie, no account with a vendor and no service that can fail. The challenge costs a browser about half a second and runs while the person fills in the form. Considered and not chosen: Friendly Captcha (from Germany, but a service of the vendor that every registration calls, and paid), hCaptcha and Cloudflare Turnstile (not vendors from the EU).

| Component | Version, license | Source | SHA-256 |
|---|---|---|---|
| Extension `keycloak-altcha` | 2.0.0, MIT | Release JAR from `git.lacontrevoie.fr/lacontrevoie/keycloak-altcha` | `78ccf6b9927b8100c5dcd1f1defd35eb86adf59a518652db5e11ca30fc70d559` |
| Widget `altcha` | 3.0.11, MIT | npm, `dist/main/altcha.min.js` | `8c9f48071aed102577302e6c079bbdd59567a03175603e877ff5a53091b0c761` |

Both files are in the repository with their licenses (`apps/keycloak/vendor/`): the image build depends on no third-party server, and the review shows what goes into the image. Version and checksum are in the Dockerfile; the build checks them and aborts if a file is not the published one.

Reviewed before adoption: the extension consists of a single class of its own, a step in the registration flow. Its source code has been read (commit `5735b02`), and its bytecode in the JAR contains no access to network, files, processes or reflection. The rest of the JAR is the libraries `org.altcha:altcha` 2.0.1 and `org.json:json`, identical class by class to the versions on Maven Central. It is built against Keycloak 26.6; under 26.8 it starts, and registration passes in the browser test. This review is repeated with every update of Keycloak or the extension.

Known weaknesses, accepted:

- A computational challenge slows scripts down; it does not stop anyone who pays for compute time. Together with the confirmation of the address and the rate limit per IP address (5.7), that is enough against mass registration.
- Each Keycloak pod remembers on its own, in memory, which solutions have already been submitted. A solution can therefore be submitted once per pod, and again after that pod restarts, until it expires. That is why challenges are valid for only 15 minutes.
- This list is emptied only when the pod restarts. It grows by a few hundred bytes per registration; at the expected volume and with a restart on every release, that is not critical. Should it turn out otherwise, that is a bug report to the extension, not custom Java code.
- The extension reads its settings without validation; if one is missing, every registration fails. The chart therefore sets all of them, and the browser test of registration runs in CI.
- The extension is maintained by a small project, and it accesses internal classes of Keycloak. A Keycloak update can break it before a matching version exists. The way out is ready: `keycloak.captcha.enabled=false` takes the step out of the flow, and registration continues without a captcha, protected by the confirmation of the address and the rate limit.
- Widget and extension must match each other: the format of challenge and solution is the same on both sides. Both versions are therefore raised together.
- The realm's registration flow is a copy of the built-in one with an additional step. If Keycloak changes its built-in flow, the copy does not follow on its own; it is compared on every update, like the template `register.ftl`.

The step sits in a separate registration flow of the realm and can be disabled in the chart (`keycloak.captcha.enabled`). The key with which Keycloak signs the challenges comes from a Secret (7.1). The captcha guards only registration with an email address: sign-in is protected by the lockout after failed attempts, and whoever comes through Google or Microsoft has been checked there.

**Sign-in on the web.** The role `api` is registered with Keycloak as a confidential client and runs the OIDC flow (authorization code with PKCE) itself. The browser receives only a session cookie. The benefits:

- Tokens cannot be reached by scripts in the browser.
- The WebSocket connection authenticates with the same cookie.
- Images and files can be embedded through normal URLs; `<img>` cannot send an Authorization header.

Consequences: write calls need CSRF protection (origin check and a mandatory header), and the WebSocket handshake checks the origin. The session is stored server-side in PostgreSQL. If Keycloak reports a sign-out or the token refresh fails, the session ends and the WebSocket connection is closed.

Later native clients sign in as public OIDC clients and send bearer tokens; the API then accepts both ways.

**Preparation for tenant SSO.** Later, a Space with SSO gets a Keycloak organization with an email domain and its own identity provider. So that this works without restructuring, the following applies from v1 on:

- The session records through which identity provider the sign-in ran. Keycloak writes it into the ID token as the claim `idp`; with email and password it stays empty.
- Access to a Space goes through a central check function. The rule "this Space requires sign-in through its IdP" can be added there later, including signing in again when switching into such a Space.
- The Space has an empty field for the associated organization.

**Configuration as code.** Realm, clients, identity providers and flows live in the repository and are applied with keycloak-config-cli; the sign-in pages get their own theme.

The theme sets colors, font and texts and otherwise leaves Keycloak's templates untouched, so that updates bring them along. One template is copied: `register.ftl`, because the captcha needs a place in the form. It is compared with the original on every Keycloak update. This cannot be forgotten: the image build checks the checksum of the JAR the template comes from and aborts with a new Keycloak version until someone has compared and updated the checksum (`apps/keycloak/vendor/README.md`). The texts of the pages and of the emails Keycloak sends exist in German and English; the German uses the informal "du", like the application.

**Bundled or existing Keycloak.** The chart brings its own Keycloak by default. Instead, an installation can use a Keycloak that already exists, from version 26.8.2 on: registration relies on the behavior of 26.8 described above, and `worker` on the scope that the admin API requires since 26.8.2. The minimum version rises only in a release whose release notes say so; it is stated in one place, the annotation `keycloakMinimumVersion` in `.infra/Chart.yaml`, and `task check` fails if the docs or the values name another. Identity providers other than Keycloak are not supported for now; registration, deleting accounts and the email address through the admin API, the theme and the later tenant SSO through organizations depend on Keycloak. Browsers and pods must reach an existing Keycloak under the same name, as the bundled one (7.2). With `keycloak.enabled=false`, the chart uses the Keycloak at `keycloak.external.url` (since v0.13). Tested in CI at both ends of the range (since v0.14, `task test:install:keycloak`, 7.5): a Keycloak from the official image with the JARs of the release, in a namespace of its own and under a path prefix, with the realm through keycloak-config-cli, registration with captcha, sign-in, sign-out at Keycloak through the back channel, the admin API for `worker` (deleting an account, the email address) and the NetworkPolicies with `keycloak.external.namespaceSelector`. The restore rehearsal without a realm was checked by hand with 26.8.2.

How it works with an existing Keycloak (built this way; confirmed in v0.14: the same cluster and the range tested in CI, decision 33):

- Supported are the versions from the minimum to the bundled one. CI tests both ends with the JARs of the release (7.5); while both are the same version, as now with 26.8.2, it runs once. Newer patch versions of the bundled minor version, currently 26.8, should work but are not tested: the copied template and the captcha extension can break with any newer Keycloak (above). The minimum rises at most to the version the previous release bundled, so that consecutive releases always share a supported Keycloak version; where needed, Keycloak moves to it before Nacho is upgraded.
- It runs in the same cluster. Keycloak reports ended sessions to the internal port of `api`, which only the cluster reaches (see Sign-out by Keycloak below); the realm then names `api` by its full name with the namespace, the NetworkPolicies (7.1) let that Keycloak in from the namespace and pods that `keycloak.external.namespaceSelector` and `podSelector` name, and its own must let it out to that port. Without this report, a session that only holds its WebSocket connection open would outlast a sign-out at Keycloak. A Keycloak outside the cluster needs a public route for the report and is decided when someone needs it.
- Nacho gets a realm of its own there. keycloak-config-cli applies it as with the bundled Keycloak, using an admin account of that Keycloak, and `worker` reaches the admin API at an address set in the chart (`keycloak.external.adminUrl`, with Keycloak's path prefix if it has one; since v0.14 `worker` accepts one) instead of the Service of the bundled Keycloak. Its admin API must therefore be reachable for both, including through its own NetworkPolicies or proxy.
- The theme and the captcha extension are published with every release as JARs for Keycloak's `providers` folder. Without the theme (`keycloak.theme: ""`), the sign-in pages and emails use Keycloak's default themes. The captcha needs both, because only the theme's registration form has a place for it; if one is missing, `keycloak.captcha.enabled=false` takes the captcha out of the flow, otherwise every registration fails.
- Registration and sign-in do not pass Nacho's Ingress, so the limit per IP address (5.7) and which realms are reachable from outside (7.1) are up to whoever runs that Keycloak. Brute-force protection is part of the realm and stays.
- Its data is not in the chart's PostgreSQL: there is no database `keycloak`, and the backup (7.4) and its rehearsal leave it out. The backup of that Keycloak is up to whoever runs it. Restoring it on its own brings back the accounts deleted since its backup, which `account_deletions_redo` (7.4) does not remove there because Nacho no longer knows them, and removes those created since, whose people then get a second, empty account in Nacho when they register again, because Nacho knows accounts by their Keycloak ID. Whoever restores that Keycloak therefore also restores Nacho's database to the same point in time or an earlier one within its restore window (7.4); `account_deletions_redo` then repeats the deletions since. Nacho's database alone can be restored without Keycloak.
- The alert on failed sign-ins (4.4) needs the event metrics that the bundled image switches on, and the PodMonitor reaches only the chart's own Keycloak; with an existing one, both are up to whoever runs it.

**Realm settings** (proposed, implemented this way in M0; all are in `.infra/templates/keycloak-realm.yaml`):

| Setting | Value |
|---|---|
| Password | At least 10 characters, not the email address |
| Failed attempts | After 10 in a row, a one-minute lockout, then increasing up to at most 15 minutes |
| Links in emails (confirm address, reset password) | Valid for 30 minutes. A sign-in that has been started stays open in `api` for one hour, so that a registration including email and password fits into it |
| Events | Keycloak records for 30 days who signed in when and from which IP address, and what was changed through the admin console. Both fall under access requests and deletion (4.3). They do not go into the pods' logs (proposed, M5): the realm has no listener. They are counted as a metric per realm, type and error, not per person (4.4) |
| Tokens | Contain only who someone is. Of the realm roles, only `platform-admin`, and only in the ID token (5.4) |
| Session | Ends after 30 days without activity, at the latest after 90 days. The session in Nacho is valid for as long |
| Access token | 5 minutes; on refresh, `api` syncs the email address |
| Refresh token | Reusable: several `api` pods refresh the same session |
| Signing in with a password at the token endpoint | No client of the realm may do this, not even `admin-cli`, which Keycloak creates in every realm. Passwords go only through the sign-in page, behind the captcha and the limit per IP address (proposed, M5) |

**Session in the application.** The cookie carries a random token; PostgreSQL stores only its hash, with the encrypted refresh token next to it. The keys for this can be rotated while the system is running, over three releases, because pods of two releases run side by side during a rollout: the new key is first added at the end of the list so that every pod can read it, then moves to the front and encrypts, and finally the old one is removed. The last step waits as long as a session lives without activity (30 days): a refresh token is re-encrypted only at its next refresh. Removing the old key earlier signs out everyone whose token is still encrypted with it, and their session at Keycloak only expires there later.

**Signing out.** `api` deletes the session and, in the same transaction, enqueues a job that ends the session at Keycloak through the back channel. `worker` runs it immediately and retries until Keycloak has answered. In Nacho the person is thus signed out immediately, even if Keycloak is not answering at that moment, and the session there still does not stay open.

**Sign-out by Keycloak.** If Keycloak ends a session on its own, because an admin signs someone out or the person does so in Keycloak's account management, it calls `api` through the back channel (OpenID Connect Back-Channel Logout). `api` checks the token's signature, issuer, audience, expiry and type and ends the sessions that belong to this session at Keycloak; if the token names no session, all sessions of the account. The open WebSocket connections close as with a sign-out in Nacho. The route is on the internal port of `api`, which only the cluster reaches, not on the public one; it is protected by the token's signature. If the call does not arrive, the session still ends: with the next token refresh, that is, after at most five minutes of use.

**Keycloak unreachable.** If `api` cannot refresh a token, the session stays valid and the next attempt follows shortly after: an outage of Keycloak signs nobody out. New sign-ins do not work during this time.

**Alternatives to Keycloak**, evaluated and not chosen:

| Product | Assessment |
|---|---|
| Zitadel | Written in Go, easier to operate, organizations with their own IdP are a core feature. License according to current sources AGPL-3.0. Would be the choice if Keycloak had to be learned from scratch. |
| Ory Kratos and Hydra | Building blocks without a UI; organizations and SSO per tenant only with an enterprise license. |
| Self-built sign-in | One store and no additional system, but the entire responsibility for account security would rest with us. |

Arguments for Keycloak: realm as code, theme, operation in the cluster and rollouts without signing anyone out.

### 5.4 Authorization

All permission checks run through one layer in the application: may this member perform this action on this object? The inputs are the role in the Space, the membership in the conversation and the settings of the Space. Keycloak Authorization Services are not used.

The application recognizes platform admins by the realm role `platform-admin` (since v0.13). The client's scope contains only this role, and a mapper writes it into the ID token as the claim `nacho_roles`, not into the access token or the user info; the client leaves out Keycloak's scope `roles`, which would put the realm roles into the access token, and has no optional scopes, which the browser could add to the sign-in (`offline_access`, `microprofile-jwt`). `api` stores it with the session at sign-in and takes it over again with every token refresh: a role granted or taken away in Keycloak takes effect after at most five minutes of use, or at the next sign-in. So far, it decides only who may create Spaces where the installation restricts that (3.17).

Whoever is not an active member of a Space gets `404 not_found` for everything in it: the same response as for a Space that does not exist. This applies to everyone who was never a member, has been removed or deactivated, or only has an invitation; this way the API does not reveal which Spaces exist. If a member lacks the permission, the response is `403 forbidden`. To verify this, a test goes through all operations of the API description whose path names a Space and compares response and database; a new route is thus covered as soon as it is described.

### 5.5 Tenant isolation in the database

- Every tenant-scoped table has a column `space_id` that is part of its keys. Foreign keys include `space_id`, so that a record cannot point to data of another Space.
- Every transaction sets the current Space and account at its start. Row-level security policies compare against them. If a query forgets the filter, it returns nothing instead of other tenants' data.
- This is set per transaction and therefore works with connection pooling.
- With `space_id` in all keys, the option remains open to partition large tables later or to move individual tenants to a database of their own.

This is how it is implemented (M1):

- Exactly one package in the server opens transactions on tenant data. It checks the membership, sets `nacho.space_id` and `nacho.account_id` for the duration of the transaction and passes the member's role on to the permission check. The policies read the values through the functions `nacho_space()` and `nacho_account()`; without a value, a table shows nothing.
- Beyond the Space of the transaction, an account sees only its own data: its memberships and their Spaces for the Space switcher, invitations to its address, and the invitation whose token it presents, with that invitation's Space, while the invitation is open. The same invitations show the picture of that Space (`space_icons`), read-only and under the same condition as the Space itself (proposed, v0.18). A membership shows no picture outside the Space.
- Three tasks span all Spaces and are functions that run with the privileges of their owner: how many Spaces the account of the transaction has created per day (including deleted ones and ones it has left), which deleted Spaces are due, and the removal of old invitations. They return only numbers and IDs, and they cannot be used to ask about another account. How many Spaces an account is a member of is counted from the rows it sees anyway.
- Jobs act without a member, but never without a Space: they bind their transaction to the Space they were enqueued for.
- The paths to tenant data without a membership check (joining through an invitation, jobs, the queries across all Spaces) are functions of the same package. A test pins the list of their callers; a new caller thus stands out in review.
- Everything that changes the members, roles and invitations of a Space or deletes the Space first locks the Space's row and thus runs one after another. Only once it holds the lock does the transaction re-read the Space and the acting person's role and then check the permission: whoever lost their role or membership while waiting acts with what is left. The order of locks is the same everywhere, account, then Space, then member or invitation, so that two changes never wait for each other. The lock does not hold up anyone who only creates something in the Space (messages, later). The only exception is the job that removes old invitations: it runs across all Spaces, locks none and instead skips every invitation that someone is currently changing, for example because the same address is being invited again.
- The database policies are the second line, not the business logic: whether an invitation is still valid is decided by the application, and the policy for it is deliberately coarser. The database lets a Space be deleted permanently only once its grace period has expired.
- The application's login owns no table and cannot bypass the policies; otherwise no role starts (7.4).

Added with M2:

- The database policies show conversations, their members and messages only in the Space of the transaction. Whether a member may read a conversation is checked by the application: that depends on the type of the conversation and on membership in it, and would be expensive as a policy in every query.
- Across Spaces, a view shows the account of the transaction which conversations it belongs to and how much is unread there, as IDs and numbers. The counters in the Space switcher and the list of what a real-time connection listens to (5.8) are built from it. It does not show deleted Spaces or ended or deactivated memberships.
- Whatever changes who belongs to a conversation or what kind of channel it is first locks the Space, like every change to members. Sending, editing and deleting a message lock only the conversation: the sequence number is assigned under this lock, and a busy channel does not hold up the rest of the Space. The order is account, Space, conversation, then member, invitation or message.
- The order also applies where a member enters or leaves several channels at once: whoever joins the Space locks the default channels before the invitation and the member are locked; whoever leaves it or is removed first locks all of their channels, in a fixed order. The lock on a member still allows rows that refer to it. A message that is being written holds its channel and waits for no one; without that, sending and removing would wait for each other until the database aborts one of the two. Exception (M4): the search index jobs (5.9) lock the messages they write without their conversation, several at once in the order of their IDs; since v0.21 the job `reaction_keys` does the same for the messages whose reactions it rewrites. Editing, deleting and reacting each lock only one message, so that neither side waits for the other in a cycle.
- Members and messages of a conversation refer directly to the Space as well as to the conversation. When a Space is removed permanently, the database thus deletes them in one step, instead of failing on the references to the Space's members, which disappear in the same pass.

### 5.6 Data model (core)

| Table | Content |
|---|---|
| `accounts` | Global identity: Keycloak ID, copy of the email address, name, the avatar's identifier, language, the preferred skin tone for emoji (v0.21), one switch per notification delivery channel (M4) and whether an open page plays a sound for a notification (v0.22), version |
| `account_avatars` | At most one image per account: identifier, type and the bytes. The identifier is also stored on the account and changes with every new image (proposed, M4) |
| `sessions` | Web sessions with an encrypted refresh token, the IdP used and the associated session at Keycloak |
| `spaces` | Slug, name, icon as an emoji and the image's identifier, settings, search language, plan, file quota, field for the SSO organization, version, time and grace period of a deletion |
| `space_icons` | At most one image per Space as its icon, like `account_avatars` (proposed, M4) |
| `memberships` | Account in a Space: role, display name, the identifier of the picture of its own, status. The ID is the member ID that everything else in the Space refers to |
| `member_avatars` | At most one image per member as their picture in the Space, like `account_avatars`; it goes with the membership (v0.19) |
| `invitations` | Email or link, token hash, expiry, uses, revocation |
| `conversations` | Type (public, private, DM, group DM), name, topic, description, archive status, default channel yes/no, main channel yes/no, who created it, number of members, last sequence number, for direct messages a key made from the participants, version, deletion time |
| `conversation_members` | Member in a conversation: read state; the notification level if it differs from the default (3.14) |
| `messages` | Text, author, client ID, sequence number, edit and deletion time, kind (text or an action like `/me`), revision; for a reply, the parent message; on the parent message, the number, last sequence number, time and latest authors of the replies; whether it is in the search index |
| `message_search` | The search index: for each message that is not deleted, the word stems of its text and of the names of its files in the search language of the Space (5.11). It is stored next to the messages instead of in their row and can be rewritten from them at any time (proposed, M4) |
| `reactions` | One row per message, emoji and member: the emoji as the message carries it and its key, the emoji without variation selectors (3.9; the key since v0.21) |
| `pinned_messages` | One row per pinned message or reply: its conversation, who pinned it and when; at most 100 per conversation (3.18; proposed, v0.15). Deleting the message deletes the row; one that a pod of the previous release leaves behind on a deleted message counts nowhere and goes with its conversation |
| `mentions` | Derived from the text: one row per mentioned member, one without a member for `@channel` and `@here`; used for counting |
| `thread_subscriptions` | Who follows which thread, with read state. A row lasts as long as the member belongs to the thread's conversation: leaving a channel deletes the member's rows there, leaving the Space all of them (3.8) |
| `files` | Per file: conversation, uploading member, name, size, detected type, key in the object storage, scan status, for images dimensions and thumbnail, the message it is attached to with its position, deletion time. There is no separate table `message_attachments`: a file is attached to at most one message (proposed, M4) |
| `notifications` | One row per member and message that concerns them: conversation, reason, for a reply the thread, the sequence number, whether an email is pending for it and which job has claimed it for that since when. Derived like `mentions`; the read state tells whether it still applies. Removed after 30 days (proposed, M4) |
| `push_subscriptions` | Per session, the address at which the push service wakes its browser. It belongs to the account, not to a Space, and ends with the session. There is no table `notification_settings`: the level is stored on the membership in the conversation, the switches on the account (proposed, M4) |
| `audit_events` | Who changed what and when |

The tables of the job queue (5.9) come on top.

**Collations** (proposed, M5). The database keeps the collation it was created with ("C" with CloudNativePG). Whatever orders by name (members, Spaces, channels, including when paging) names the collation `name_order`: ICU with the rules for all languages and digits as numbers, the way the web client sorts. An umlaut sorts with its base letter, "channel-2" before "channel-10". No index depends on it: a new version of ICU in the image at most shifts the order, and PostgreSQL warns until the operating team records the new version (`docs/operations.md`). Email addresses use `pg_c_utf8`: with it, `lower()` folds every letter, not just ASCII, and the indexes on them depend on no library; the member search folds the same way. The managed services offer both as well, `pg_c_utf8` from PostgreSQL 17 on.

**The key of a reaction** (v0.21) arrives by expand/contract (5.1). Migration `00018` adds `reactions.emoji_key` without a value: a rewrite of the table would hold up every pod for as long as it takes. From this release on, `api` writes the key with every reaction and gives the row the spelling the message already carries for it. Rows without a key remain from before and from pods of the previous release during a rollout; every query that shows, counts or exports reactions reads their key from the emoji by the same rule (`nacho_emoji_key` in the schema, `validate.EmojiKey` in the server), so two spellings are one entry and a member who gave both counts once, before any row is rewritten. Merging makes the rows say what is shown: every row of a key takes the spelling that arrived first, and of the rows a member has under both, the earlier stays. The job `reaction_keys` does that for everything (5.9), and whoever adds or takes back a reaction does it for that message first, under its lock: what a reaction leaves behind is therefore the same before the job as after it, and the spelling that arrived first stays when the reaction that brought it goes.

The migration commits statement by statement (`NO TRANSACTION`): it changes `reactions` and then `accounts`, and a request of the previous release can hold `accounts` while it waits for `reactions`, as a page of the history does. In one transaction the migration would hold what that request waits for, and PostgreSQL would abort one of the two. Every statement can therefore run again: a pod that dies halfway leaves no version behind, and the next one starts from the top. What must not be seen half done (the function that reads across all Spaces and the revoke that closes it; the update policy and its grant) runs as one block, which PostgreSQL treats as one transaction.

No index marks the rows without a key. When the column arrives that is every row, and building it is exactly what a migration must not do (6). Measured locally, in a throwaway PostgreSQL on a laptop with 10 million reactions, which shows the order of magnitude and not what an installation achieves: the build took 5 seconds, during which no reaction is stored and no pod starts. The job reads the table instead, which took 1.2 seconds on the same table while every row lacked its key and 0.3 seconds once none did. The primary key stays `(space_id, message_id, emoji, member_id)` for this release: the reaction of a member is unique per key because the message is locked while one is added, and all rows of a key carry one spelling.

What follows takes two releases, because pods of this release keep running next to the next one during its rollout and still call what this release added:

- *The next release* makes `reactions.emoji_key` required and moves the primary key to `(space_id, message_id, emoji_key, member_id)`, in a migration that fails if a row is still without a key or a member still has two rows of one key, which means the job has not finished (7.6). Pods of this release live with that: they write the key with every reaction. Its own queries read the key from the column alone, and it takes the job out of the periodic ones. It keeps the worker of the job and everything pods of this release use: the functions `nacho_emoji_key` and `nacho_spaces_with_unkeyed_reactions`, the policy `reactions_update` and the right of the application to change `emoji` and `emoji_key`. A `worker` of this release still enqueues the job during that rollout, and a job nobody knows fails until the queue gives it up.
- *The release after it* drops these: the worker, both functions, the policy and the right. It removes the job from AGENTS.md and from 5.5. The web client can then stop allowing for two entries of one emoji and for a server that tells spellings apart (5.12): `reactionWith` names the spelling a message shows, and the helpers next to it look for the exact spelling first.

The audit log belongs to the Space and is deleted permanently with it. It does not outlive the Space: whoever needs it exports the Space before it is removed permanently and then has all of it (3.15). A log without a Space would have no one who may read it (proposed, M5).

Every message gets a globally unique, time-sortable ID (UUIDv7) and a sequence number that is gapless per conversation. The sequence number defines the order and serves as the cursor when loading more and as the read state, and the client uses it to detect whether it is missing messages. Replies are numbered per thread in a sequence of their own (3.8); the number is therefore unique per conversation among the messages of the history and per thread among its replies.

Every message also carries a revision (`revision`) that increases with every change to it: edit, deletion, reaction, new reply (proposed, M3), pin (since v0.15). The response and the event of the same change reach the client in any order; of two revisions it keeps the higher one.

If an account is deleted, its membership remains as an anonymized entry without a reference to the account, so that messages still have an author. In detail (proposed, M5): `memberships.account_id` is empty, the role is `member`, the status `removed`, without display name or away status; the API returns the name of such a member as empty, and the client shows "Deleted user". Invitations forget the name under which the person invited others. Until the job is done, the account carries `deleted_at`.

### 5.7 API

- REST with JSON under `/api/v1`. Tenant-scoped paths start with `/api/v1/spaces/{spaceId}/…`; the API knows Spaces only by their ID, never by slug or hostname.
- The OpenAPI description lives in the repository and is the source: the server's Go interfaces are generated from it and, with `openapi-typescript`, the client's TypeScript types. The types of the WebSocket events are in the same file.
- Errors have a uniform format (`code`, `error`, `requestId`, `fields`); the possible codes per operation are listed as `x-error-codes` in the description.
- All writes go through REST, including sending messages and running slash commands. That way there is exactly one path for validation, permission checks, rate limits and idempotency.
- Lists are paged by cursor, not by page number. A page has 50 entries, on request up to 100. To the client, a cursor is an opaque string of at most 1000 characters; the server rejects a longer one, or one that no list has issued, as an invalid request.
- The history of a conversation and the replies of a thread are paged by sequence number instead (5.6): `before` and `after` return the page before or after one, neither the newest page. The sequences have no gaps, so the client knows from the numbers whether there is more, and computes the page that holds a linked message or reply in its middle (`before` half a page behind it) without a parameter of its own (3.16).
- `listThreads` takes `conversationId` (proposed, v0.17) and then lists only the threads the member follows in that conversation; for a conversation the member may not read, it answers as reading it would (`404`, for a public channel `403`).
- Whatever several people can edit at the same time (profile, Space) carries a version: as `ETag` in the header and as a field in the body. A change names the version it is based on with `If-Match`. If that is missing, the API answers with `428`; if it is outdated, with `412`, and the client shows the new state instead of overwriting it. A change that changes nothing does not increase the version and leaves no entry in the audit log.
- The checks run in a fixed order, so that a response reveals nothing the caller may not know: format of the request (`400`, `428`), membership (`404`), permission (`403`), finally the version comparison (`412`).
- Limits the client must know (maximum counts, time limits, page sizes) are listed as `x-limits` in the description. A test keeps them in sync with the code, like the error codes.
- Exports (`getAccountExport`, `getSpaceExport`) respond with a JSON file as an attachment that arrives bit by bit (proposed, M5). `api` reads the permissions and the head of the file before the first byte, so that a rejection remains an ordinary error; it reads the rest page by page, 500 rows at a time and the members of a Space 50 at a time, because each can bring a picture of their own, each page in a short transaction, so that none stays open while the download lasts. Whatever changes in the meantime is either already in it or not yet. Each page of a Space export checks again whether the owner is still an owner. Instead of one minute for the whole response, each chunk has one minute to go out. If something aborts after the status has gone out, `api` aborts the connection, and the client does not have a complete file. The web client keeps the file in memory until it hands it to the browser to save; the timeout of these calls applies up to the headers, not to the body; for all other calls it includes the body.
- A request body is at most 64 KiB. The limit applies before the session check, so that unauthenticated callers cannot make the server read arbitrary amounts either; anything above it is `400 invalid_request`. Files do not go through the API but directly to the object storage (5.10). The only exception is the images for avatar, picture in a Space and Space icon, at most 512 KiB (5.10).
- Text that is displayed (names) contains no control characters and none of the common invisible characters such as the zero-width space, Unicode's line and paragraph separators or the marks that reverse the writing direction: a name should neither break nor reverse the text around it, and it shows something. Joiners and variation selectors remain allowed because emoji and several scripts need them, the invisible tag characters only where they spell out the region of a flag. This does not make names unique; they are for display, not a key. Whatever Unicode tells renderers to omit (`Default_Ignorable_Code_Point`, for example the Hangul fillers) also counts as invisible. The same check applies to the name that Google or Microsoft bring along at the first sign-in: if it fails the check or is longer than allowed, the application asks for the name itself. It is not truncated, because a cut can fall in the middle of a character made of several parts. In email addresses, joiners and variation selectors are not allowed either.
- Name lengths are counted in characters (code points), in the server as in the client; the length of an email address is counted in bytes.
- The icon of a Space is exactly one emoji: a flag, a keycap or pictographs that the joiner combines into one image, each with at most one skin tone and one variation selector. Without a table of all emoji, the server checks the structure, not whether a font draws the sequence as one image; the UI therefore gives the icon the space of one character and clips whatever goes beyond it.
- Checks in the client mirror those of the server and are never stricter. The client lets through characters the browser does not know yet; the server decides.
- Whatever violates a precondition in one's own profile is `409` with its own code: `name_required` if the account does not have a name yet.
- The profile carries the preferred skin tone for emoji as `emojiSkinTone` (v0.21): `none` or one of `light`, `medium_light`, `medium`, `medium_dark`, `dark`, the five tones of Unicode from the lightest to the darkest. It is changed like the name and the language, with the profile's version; the server knows no other value. Where an answer does not name it, the client takes `none`.
- Multi-line text (message, channel description) is validated and stored as described in 3.7.
- A slash command that does not exist is `400 unknown_command` (3.10). `CommandRun` carries the input with identifiers (`text`) and, optionally, as typed (`plainText`); the server reads the one its command needs (3.10).
- Whatever fails because of the state of a conversation is also `409` with its own code: `channel_name_taken`, `default_channel` (a default channel is not archived, deleted or made private), `main_channel` (nobody leaves the main channel, and it remains a default channel), `conversation_archived`, `message_would_be_empty` (the last file of a message without text stays on it, v0.20).
- A call that creates something that may already exist answers with `201` the first time and afterwards with `200` and the existing item: opening a direct message, joining a channel, sending a message with the same client ID. This way each of these calls can be repeated safely. A `PUT` that establishes a state (following a thread, reacting with an emoji, pinning a message) creates nothing with its own address and always answers with `200` and the resulting state.
- Notifications (proposed, M4): `GET /api/v1/notifications` lists, across all Spaces of the account, what the account was notified about and which of it has not been read, newest notification first and with identifiers only. It is ordered by the moment the notification was created, not by the message: for an older message it can be created later than for a newer one. Since v0.26 (proposed) it can be limited to certain kinds (`kind=direct&kind=mention`, what the app's icon counts, 3.16); a server of the previous release ignores the parameter, which is why the client counts only these kinds in any case. What a notification shows is delivered by `GET /api/v1/spaces/{spaceId}/notifications/{messageId}`, in the message's Space and with that Space's permission check. The level of a conversation is a separate subresource (`PUT …/conversations/{conversationId}/notification-level`), the Web Push address a subresource of the session (`PUT` and `DELETE /api/v1/session/push-subscription`). `GET /api/v1/push-configuration` names the server's public key, or none where the environment offers no Web Push. The switches for the three delivery channels and the one for the sound belong to the profile and are changed with it; an older pod's answer names no sound, and the client takes it as off. With `mutedCount`, the counter of a Space states how many conversations the member has muted there (5.12).
- At startup, the client loads the account, Spaces, counters and, for the open Space, the first page of conversations in one call with `GET /api/v1/bootstrap` (5.12). Each part is the response of the route that also delivers it on its own.

**Rate limits** work without a separate store:

- Rare actions (invitations, new Spaces, uploads against the quota) are counted exactly by `api` in PostgreSQL, from the rows that are created anyway. Invitations are counted in the audit log, because a renewed invitation is not a new row. Whoever reaches the limit gets `429 limit_reached`.
- Frequent actions (sending, commands, searching) are limited by each pod with a counter in its own memory. This is deliberately imprecise: with n pods, n times the limit is possible in the worst case. That is enough as a brake against abuse; if a pricing plan later requires exact limits, a shared counter is added.
- Unauthenticated calls (sign-in, registration) are limited by the Ingress per IP address. With an existing Keycloak or another Ingress controller than Traefik, this depends on the setup (5.3, 7.1).

In detail (proposed, M5):

- *Frequent actions.* Each class is a bucket per account: a burst goes through at once, after that one action is added per interval until the bucket is full again. A rejected action costs nothing. The values are generous for a person and tight for a script:

  | Class | Routes | Burst | then one per |
  |---|---|---|---|
  | `messages` | Send, edit and delete messages and replies, remove a file from a message or the composer (v0.20) | 30 | second |
  | `commands` | Run a slash command | 10 | 3 seconds |
  | `search` | Search across messages | 20 | 3 seconds |
  | `reactions` | Add and remove reactions, pin and unpin messages (v0.15) | 30 | half second |
  | `members` | Member list (its first page) and the search in it | 60 | half second |
  | `member_pages` | the further pages of the member list, with `cursor` | 300 | tenth of a second |
  | `pictures` | Set and remove avatar, picture in a Space and icon | 10 | 30 seconds |
  | `notifications` | Level, push subscription, list and text of notifications | 60 | half second |
  | `exports` | Access request for the account and export of a Space (proposed, M5) | 5 | 5 minutes |

- *The whole member list.* Since M5 the client never reads the list to the end anymore: pickers and the "Written by" filter search on the server (3.15), the "Members" view pages on request. Since v0.24 they ask only once the typing has rested for 150 ms (5.12): a name typed in one go is one action, not one per letter. Whoever pages through it still reads one list, not a hundred actions: the pages after the first therefore count in a separate, larger bucket. Whatever reads from the start, with an empty cursor or with a search, still counts in `members`. A script that builds cursors itself instead of taking them from the response is limited only by `member_pages`, ten pages per second; it gets to see nothing but the list it may read anyway.
- *Response.* Whoever is throttled gets `429 rate_limited` with `Retry-After` in seconds; the check runs after the session check, counting per account. Unlike with `limit_reached`, waiting helps: the client treats the code like any error after which a new attempt helps. It repeats fetches after its usual pause, and what it otherwise retries on its own (read state, Web Push subscription) it retries here too; an action of the person is repeated only by the person.
- *Memory.* A pod forgets an account as soon as its bucket is full again; what it holds follows the accounts that are currently acting. It counts what it rejects as `nacho_rate_limited_total` per class.
- *Rare actions*, exact in PostgreSQL: at most 5 new Spaces per account and day, 200 invitations per Space and day (both since M1), 200 announced files per member, Space and hour, including withdrawn ones (3.11), and 1000 channels per Space (3.5). The announced files are counted by an index over Space, person and time (migration `00010`): if the 200th-newest announcement lies within the last hour, the limit is reached until it is one hour old. This limit therefore answers with `rate_limited` and `Retry-After`, the others with `limit_reached`.
- *Before sign-in*, Traefik throttles, per IP address, everything that is reachable without a session: Keycloak and the application's `/auth/`, on average 20 requests per second with a burst of 100 (`signInRateLimit`). A Keycloak page loads a good dozen files, and many people can be behind one address. Against password guessing, Keycloak's per-account protection (5.3) helps in addition.
- *Exempt* is what `api` and `worker` themselves fetch from Keycloak: the token endpoint, keys, the realm description and the sign-out with which `worker` also ends there a session that was ended here. All pods come from a few addresses, and every session refreshes its token every five minutes; with the limit, at a few thousand sessions everyone's sign-ins would be throttled. Nothing can be guessed there: code and refresh token are valid only with the client's secret, and nobody can sign in with a password at the token endpoint (5.3).
- *Locally*, the allowance for frequent actions is twenty times as large (`api.rateLimitFactor`): the browser tests fill long histories in seconds. The integration tests check the throttle with their own small values; the production values exist only here and in `ratelimit.Defaults`.

### 5.8 Real time

**Connection.** Every tab opens one WebSocket connection to `realtime`. It applies to all Spaces of the account; this is how the counters in the Space switcher update live. The server sends events over the connection. The client sends only ephemeral data: which conversation is in the foreground, typing signal, activity and whose status it is currently showing.

What the client sends (proposed, implemented this way in M3) is in the API description with the suffix `Signal`:

| Signal | Meaning |
|---|---|
| `activity` | Someone is at this tab. The client sends it after connecting if something was done there in the last ten minutes (loading the page in a visible window counts), and after that at most once per minute while something is being done. The report after connecting states how long ago that was (`idleSeconds`); in every later one the value does not count. If it stated an age, the client reports the next action immediately instead of only after a minute: until then the server counts from the old point in time |
| `focus` | Which conversation the tab has in the foreground, or none. Only for that one does the connection listen to typing signals |
| `typing` | Someone is typing in a conversation, if applicable in a thread; with `stopped` when the composer was cleared |
| `presence.watch` | The members of a Space whose status the tab is currently showing (at most 200). Replaces the previous report and is answered with the status of those the pod knows something about |

None of this changes anything in the database, and nothing is answered with an error: whatever the pod does not understand or does not allow, it skips, so that an older pod survives a newer client. A report is at most 16 KiB. A connection may send 30 reports at once and 10 per second sustained; whoever sends more is not a client of ours and is disconnected with code 1008. The client does not send heartbeats: the server checks the connection with pings.

**Distribution.** `api` stores a change in PostgreSQL and then publishes an event on NATS. Every `realtime` pod subscribes to exactly the subjects for which it has connected recipients:

| Subject | Content |
|---|---|
| `evt.<space>.conv.<conversation>` | Messages, reactions, changes to the conversation |
| `evt.<space>.member.<member>` | Personal: added to a conversation, read state from another device, notification, the invitations of the Space for whoever may see them |
| `evt.<space>.space` | Space-wide: new members, new public channels, settings |
| `acct.<account>` | What concerns the account across all Spaces: it newly belongs to a Space or no longer does (proposed, M2), an invitation to its address has changed (proposed, v0.16) |
| `typ.<space>.conv.<conversation>` | Typing signals |
| `pres.<space>` | Status changes of members |
| `sess.<session>.ended` | The session has ended. Every `realtime` pod closes its connections with code 4401; the client then does not sign in again but shows the sign-out |

This is plain publish/subscribe without storage: whatever nobody has subscribed to, NATS discards immediately. Persistent data never goes through NATS but through PostgreSQL and the job queue (5.9). `realtime` itself writes to the last two subjects before `sess.`; all others are written by `api` after a change is committed and, since M4, also by `worker` when a job changes what clients see (5.9).

When a connection is established, `realtime` loads from the database which conversations a member may read and keeps this current through the personal events. If a member is removed, the pod cancels their subscriptions immediately.

**Events in M2** (proposed). Apart from a message and one's own read state, no event carries data: it says what has changed, and the client reloads it through REST, with the permission check of those routes. That way an event cannot show anybody anything they may not see, and there is exactly one source for every view. A message comes in full because it is frequent and goes only to those who may read the conversation; the read state comes in full because it goes only to the devices of the member it belongs to. With a pin, the message event also names how many pins the conversation has now (since v0.15): only its members hear it, and otherwise every browser in the conversation would reload the conversation for one number at the same moment. Since M3 there is also the ephemeral data, for which there is nothing to load because it is stored nowhere: `typing` names the member and their name, `presence` the status. Both originate in `realtime`, not in `api`, and go only to connections that asked for them and may see them.

| Event | Who hears it | What the client does |
|---|---|---|
| `hello` | the connection, first of all | The connection is up. After an interruption, the client reloads what it shows |
| `resync` | all connections of a pod, or a single one that only belatedly starts listening to something new | Events may have been lost: reload as after an interruption |
| `message.created`, `message.updated` | members of the conversation | Put the message into the history; edited and deleted ones replace the previous version. Since M3: a reply belongs in its thread; `message.updated` also comes when someone reacts or replies, and for a reaction it names who added or removed which emoji. Since M4: the message carries its files, and `message.updated` also comes when one of them is cleared or blocked or gets its thumbnail; since v0.20 also when one is removed from it. Since v0.15: `message.updated` also comes when someone pins or unpins the message or deletes it while it is pinned; it then names who did it, which way and how many pins the conversation has now (`pin`). Set the number in the conversation's header and reload its list of pins |
| `threads.changed` (M3) | one member on all devices: for a new reply, everyone who follows the thread; whoever follows, unfollows or reads there, only themselves | Reload the "Threads" view, its counter, the thread and, since v0.17, the followed threads of its conversation, from which the history marks unread replies (3.8) |
| `conversation.changed` | If the channel itself changes (new, name, topic, kind, archived, deleted): for a public channel everyone in the Space, otherwise the members. If someone joins or leaves: only the members of the conversation. If someone changes their notification level (M4): only that member, on all devices | Reload the conversation and its members. If it no longer exists for them, it disappears |
| `notification.created` (M4) | one member on all devices when a message concerns them (3.14) | Hand it to the service worker, which knows about it from then on and shows a notification once for all tabs if the person wants that and is not looking at the application. The event names the Space, conversation, message and reason, nothing from the message: the worker fetches the text through the API |
| `file.blocked` (M5) | the person who uploaded a file, on all devices, when the virus scan finds something in it (3.11) | Show a notice with the name of the file and mark it as blocked at the composer if it is attached there. The event names the Space, conversation and file and, like every event, not its content: the client loads the name with the file (`GET …/files/{fileId}`), which the person may read even before sending; nobody gets the signature. If it is attached to a message, the message's new state comes as `message.updated` |
| `conversations.changed` | one member on all devices; the whole Space when everyone joins a channel; since v0.23 each member whose mention counter an edit changes, or the members of the conversation when there are more than 500 of them (3.9) | Reload the list of one's own conversations, plus the history the client shows in this Space |
| `read.updated` | one member on all devices | Apply the read state of the conversation |
| `space.changed`, `members.changed` | everyone in the Space | Reload the settings or the members respectively; for `members.changed` also the list of one's own conversations, spread over one second |
| `member.updated` (v0.16) | everyone in the Space: when a member's display name or picture there changes, including when a picture of their own goes with leaving or being removed (v0.19), and once per Space in which the account is an active member when its name or avatar changes | If the cache holds the member anywhere: load it once (`getMember`), spread over one second, and replace name and picture wherever the cache has them (histories, thread summaries, who reacted, lists of members and of direct messages). No list reloads |
| `invitations.changed` (v0.16) | with the Space: each member who may see its invitations (owners, admins, and members where the Space lets them invite), on their own subject, when an invitation is created, renewed, accepted or revoked; without: the account whose address an invitation by email names, if one exists | Reload the invitations of the Space or, without a Space, the invitations to one's own address that the Space switcher offers |
| `memberships.changed` | the account, in all tabs: when it newly belongs or no longer belongs to a Space, has a different role there or sets itself away (M3), or a Space it is an active member of is restored (v0.16) | Reload the list of one's own Spaces |
| `typing` (M3) | connections of members of the conversation that have reported it as in the foreground, including those of the typing person | Show the person as typing for five seconds, never oneself |
| `presence` (M3) | connections of members of the Space that have reported the member as shown | Apply the status of the named members |

A message in an event shows the counters per emoji, but not whether the recipient has reacted themselves: the event goes to everyone alike. The client keeps what it knows about that and reads it from the named reaction when another of the person's own devices added it. For a new reply, three events come in this order: the reply (`message.created`), the parent message with one more reply (`message.updated`) and `threads.changed` to everyone who follows. The last one is one event per follower; whether that holds up for threads with very many followers is not yet measured by the load tests (4.1).

If a public channel becomes private, `conversation.changed` goes to the whole Space once more: whoever does not belong to it learns this way that the channel no longer exists for them.

Only its members learn who joins and leaves a channel, even if it is public: otherwise every browser of the Space would reload the channel on every join. The member count of a public channel someone does not belong to is therefore correct only at the next load. If someone joins the Space, leaves it or is removed, there is no event per channel: the Space hears `members.changed`, and a channel everyone is in would tell it the same thing again. The client then reloads the list of its conversations once, because with the members the member counts of the channels and the names and status in direct messages change. Because all browsers of the Space hear the event at the same moment, each one first waits a random delay of up to one second. Whether that is enough for large Spaces has not been measured: the load tests (4.1) connect only once everyone has joined.

**Names, pictures, invitations, restored Spaces** (proposed, v0.16).

- A new name or picture does not change any list: `member.updated` names only the Space and the member, and the browser loads that one member, as late as the spread allows and only if it shows the member somewhere. One function in the client replaces name and picture in everything the cache holds of the Space; a fetch that is in flight at that moment may bring the old ones and then counts as stale. The account's name and avatar go out once per Space in which it is an active member, as many events as it has Spaces, which the limit keeps at about 50 (3.2); they are collected in the transaction and published after the commit. A Space in which the account is deactivated hears nothing: its browsers show the member as before until they load. For a display name, `members.changed` still goes out for one release, because a tab of the previous release knows no other event for it; after that it comes only for joining, leaving, role and status.
- `invitations.changed` does not go to the whole Space: an ordinary member who may not invite would learn that someone is being invited. It goes to each member who may see the invitations, on their own subject, up to 10,000 of them (4.1). The account an invitation by email is addressed to is found through the copy of the address (5.3), which Keycloak verified before the account first signed in; the inviter learns nothing of whether there is one. An invitation that runs out changes nothing in the database and is no event: the lists show until when each one is valid, and `invitation_cleanup` removes it only 30 days later (3.4).
- A restored Space tells every active member's account with `memberships.changed`, as deleting tells everyone in the Space with `space.changed`: their connections reconcile and listen to the Space again, and the browser reloads its Spaces. Whoever restores it hears this in the same transaction, everyone else through the job `space_restore_notify` (5.9), so that the restore does not grow with the Space. Without the job, the reconciliation every five minutes would also find the Space, with `resync`.
- Clients of the previous release skip the new event types. The client of this release applies them and still loads the lists of invitations when they open; it relies on the events one release later.

**What a connection listens to.** `realtime` asks the database which Spaces and conversations the account belongs to (5.5) and listens to exactly these subjects for the connection. The reconciliation runs when the connection is established, on every `conversations.changed` and `memberships.changed` for this account, on `resync` and, as a safeguard, about every five minutes together with the session check. A pod holds one subscription per subject for all its connections.

- Whatever is committed between the database's answer and the moment NATS knows the new subjects has published its event before the connection could hear it. If an answer names a new subject on which such an event arrives (account, Space, member), `realtime` therefore asks again immediately, until an answer names none any more, with at most three queries per reconciliation: this last answer came when the connection was already listening to everything it names, and every later change reaches it as an event. If, after an event, only a later query finds something new, that item's own event may have been lost: the connection then gets `resync`. If the third answer still names something new, the connection asks again soon, as after a database that did not answer. A new conversation alone does not cause another query: no such event arrives there, and the browser loads what was said there after the event that reports the conversation to it. When the connection is established, this means two queries instead of one; if only the second fails, the connection keeps what the first one returned and asks again as in the reconciliation.
- If the database does not answer during the reconciliation, the connection keeps what it has and asks again after two seconds, then at growing intervals of up to one minute. An event that causes a query in the meantime anyway neither shifts nor lengthens these intervals.
- If, after a reconciliation, a connection listens to something new for which no event came, the browser has not reloaded since. This one connection then gets `resync`, as soon as it listens to everything it should: if the reconciliation succeeds only in part, the `resync` remains owed until the rest follows or falls away. The same applies when the database did not answer on an event: the browser loaded before the connection could follow the event, and gets `resync` as soon as the connection can.
- Known gap: if the event for a join is lost and another event of the same account catches up on the reconciliation before the periodic check does, the connection listens to the conversation without the browser ever getting `resync`; the server does not know whether the event has already reported the join. The conversation then appears with its next message or at the next load.
- If, after a reconciliation, a connection only listens to less than before, the browser gets nothing. Usually the channel or the Space no longer exists, and the browser has heard about that; otherwise a `resync` would make everyone involved reload everything minutes after every deletion. If instead the event about one's own departure was lost, the browser shows the conversation until it next loads; the server rejects everything there, and whoever opens it learns that it no longer exists for them.
- `resync` also checks the session for every connection: the event that ends a session may have been lost in the same gap. If the database does not answer then, or already when the connection is established, the connection asks again at the same intervals as in the reconciliation and additionally with every event that makes it query the database anyway.
- Whatever would make many connections query the database at the same moment, the pod passes on spread out: a `conversations.changed` to a whole Space over about two seconds, `resync` to everyone over about ten.

- If someone joins, the event that attaches their connection to new subjects is the last one of their change, and `realtime` passes it on to the browser only once the connection listens to the new subjects and NATS has confirmed this. What the browser loads in response is therefore never older than what it hears from then on.
- If someone leaves (left the Space, removed, deactivated, left a channel), this event is the first one of their change, and `realtime` discards for the connection whatever arrived afterwards on a subject it no longer follows. So whoever leaves hears that they left, and nothing of what their departure triggers there. Otherwise their browser would have to load what no longer exists for them.
- All events of a pod go through one queue and arrive in the order in which `api` published them, across subjects as well.
- If a member is removed or leaves a channel, their connection hears nothing more from it after the next reconciliation. Until then, for milliseconds, it can still receive a message that is written at that moment. This is accepted: up to that moment the person was allowed to read everything there.

**Delivery guarantee.** Events are an acceleration, not the source of truth. If one gets lost or the client was disconnected, the client detects the gap by the sequence number or by the reconnect and reloads through REST: the conversation list with read state and the visible part of the history.

What can go wrong here, and what happens then (proposed, M2):

- `api` cannot reach NATS: the change is stored. The pod holds back the events of the first moments (up to 1 MiB) and sends them as soon as NATS is back; a short outage thus costs only time. Whatever goes beyond that is dropped and counted (`nacho_events_failed_total`). Nobody repeats it, and a long outage does not end with a flood of old events.
- Every role notices a connection to NATS that breaks off without a goodbye after about half a minute (ping every 10 seconds, two without an answer). If a pod cannot write to NATS, this holds up a request for at most 2 seconds.
- A `realtime` pod loses its connection to NATS, starts before NATS is reachable or gets more than it can process: it does not know what is missing and therefore sends `resync` to all its clients. They reload as after an interruption of their own.
- A browser takes events more slowly than they come: the pod never waits for it. Once 256 events have piled up for a connection, it closes the connection with code 1013 ("try again later"); the client reconnects and reloads.
- The client skips unknown event types so that a newer server does not disturb it (4.4).

**Typing indicator.** Purely ephemeral, without a database and without a REST call:

1. While someone is typing, the client sends a typing signal with the conversation and, if applicable, the thread over the WebSocket connection at most every 3 seconds.
2. The `realtime` pod checks whether the connection listens to the conversation (it knows this from the reconciliation with the database, see "What a connection listens to"), limits the rate and publishes the signal on `typ.<space>.conv.<conversation>`.
3. Every pod subscribes to this subject only for conversations that one of its clients currently has in the foreground. If nobody is viewing the conversation, NATS discards the signal at no further cost.
4. The receiving client shows the person as typing and starts a 5-second timer for them. Every further signal resets it. When it runs out or a message from the person arrives, the indicator disappears.
5. A stop signal exists only as an acceleration, when the composer is cleared. Nobody can rely on it, hence the timer.

The state lives in the client in a small store next to the data cache, not in React Query, and does not survive a page change.

In detail (proposed, implemented this way in M3):

- The signal on NATS is already the event for the browsers: the pod of the typing person fills in the member and the name, and the receiving pods pass it on unread. The name is the one the connection read at the last reconciliation; after a rename it can be up to five minutes old.
- Whoever listens to the conversation, that is, belongs to it, may type. The pod does not check whether someone may write there (archived channel): the composer does not exist there, and a signal without a message does no harm.
- A connection has at most one conversation in the foreground and listens to typing signals only from one it also listens to otherwise. If the member leaves the conversation or is removed, this ends with the next reconciliation.
- Of a connection's typing signals, the pod passes on five at once and one per second sustained; the rest is dropped.
- The typing person also gets their own signal if they have the conversation in the foreground; the client does not show itself. A second device of the same person does not show them either.

**Presence.** As long as an account has at least one connection, the `realtime` pod keeps its status fresh in a NATS key-value store. The store lives only in memory and discards entries that have not been refreshed for 60 seconds. Changes between online, away and offline are published on `pres.<space>`. Clients report which members they currently see, receive only those members' changes and query their status once per minute; if a pod fails, the status expires on its own and this shows at the next query.

In detail (proposed, implemented this way in M3):

- A member can be connected to several pods through several tabs. Their entry in the store (key `<space>.<member>`) therefore holds one part per pod: that pod's view (online or away) and when it last wrote it. Every pod changes only its own part, and only if the entry is unchanged since it was read; otherwise it reads again and retries. The member's status is what the parts say together: online if one pod says so, otherwise away if there is a part, otherwise offline. Parts older than one minute do not count; whoever writes next takes them out. Every pod measures the age by its own clock: if the clocks of two pods differ by more than about 40 seconds, the part of one does not count for the other.
- A pod says "online" for a member if the member has not set themselves away by hand and something was done at one of their connections in the last ten minutes. `activity` says this; with `idleSeconds` the first report of a connection states how long ago that was, so that a new connection does not count the ten minutes from the start. In every later report the value does not count, and more than ten minutes count as ten: a connection that said "a while ago" every time would switch its member between online and away with every report, each time a write and a word to everyone watching the member. The pod writes its part once on every change and otherwise again every 20 seconds.
- Two delays keep the display calm: after a member's last connection ends, the pod waits five seconds before it takes out its part, and for a new connection it writes only after one second, in which the connection's browser says whether someone is there. Whoever reloads the page or changes pods during a rollout is neither offline nor away in between. For the same reason, a pod that shuts down takes nothing out; its parts expire.
- When a pod changes its part, it publishes the member's new status with the revision of the entry on `pres.<space>`. A pod listens to this subject as long as one of its connections watches members of the Space, keeps per member the word with the highest revision and passes a change on to the connections that watch the member.
- A connection watches at most 200 members of a Space its account belongs to. Of its lists, the pod accepts five at once and one per second sustained; the rest is dropped, because every list can trigger 200 queries in the store. The pod does not query again what it has read or heard in the last 30 seconds. The answer names the status of those it knows something about; about whoever it leaves out it says nothing, not even that they are offline. The client keeps what it last heard for at most two and a half minutes (two missed answers and some slack) and after that shows no status instead of passing off an old one as current. If the pod reads a different status for a connection than it knew, the others watching the member learn of it too. The query runs alongside the connection, which meanwhile keeps delivering events.
- If a pod fails, nobody says that its members are offline: their parts expire after one minute, and the clients notice with their next query. This is why the client repeats `presence.watch` once per minute.
- If the store does not answer, everything else keeps running. The pod leaves it alone for five seconds and during that time says nothing about members it does not know. `nacho_presence_store_failures_total` counts every such pause, and each appears once in the log. What is not the store's fault causes no pause: if a connection ends while a query is running for it, nothing further happens; if the pod repeatedly loses against others when writing, it retries for this member after one second. If NATS loses the store entirely (restart of all nodes), the next access creates it anew, and within half a minute the pods have filled it again; for up to one minute a change can get lost because the revisions count from the start.
- Load: one write per connected member and Space every 20 seconds, one read per watched member and pod at most every 30 seconds. With 10,000 connections, no write and no read failed locally (4.1); 100,000 have not been measured. An entry takes up about 200 bytes.
- Since M4, `worker` also reads the store before it schedules a push or an email (3.14, 5.9). Like a pod, it reads what the parts say together, and it never writes: only `realtime` knows who is connected.
- Tested with three nodes without volumes (NATS 2.15.3 in containers): restarting one node, including the one the pod is connected to, does not interrupt the store; after a restart of all three it was usable again after about five seconds. The local cluster runs only one node.

**Rollouts.** A pod that is being shut down accepts no new connections and asks its clients to reconnect in staggered batches. Clients reconnect with a random delay so that they do not all hit the remaining pods at the same time. The pod spreads the requests evenly over 60% of the time it has left (proposed, M2); the rest is for tearing down the connections.

**Limit per pod** (proposed, M5). A connection costs a `realtime` pod about 120 KB of memory, measured with the load test (4.1). A pod therefore accepts at most `realtime.maxConnections` connections, 5000 in the chart with a limit of 1 GiB. It answers a handshake beyond that with `503` and `Retry-After` and counts it in `nacho_realtime_refused_total`; the client tries again after its jittered wait, usually at a different pod. Without the limit, Kubernetes would terminate a full pod for lack of memory, and all its connections would be re-established at once; this happened in the load test with 10,000 connections on one pod. Autoscaling by connections must target below the limit, otherwise the chart refuses (7.1). In addition, every role gives the Go runtime 90% of its container's memory limit as a soft limit (`GOMEMLIMIT`), so that garbage collection cleans up before the container hits its limit; a `GOMEMLIMIT` that is already set takes precedence.

### 5.9 Background processing

Follow-up actions of a change (computing notifications, sending email, scanning a file, generating a thumbnail) are jobs in a queue that lives in PostgreSQL (River). The job is enqueued in the same transaction as the change: either both exist or neither, without a separate outbox table and without a second system for queues. Workers process jobs at least once; every job is built so that a repetition does not trigger anything twice.

Jobs up to M2:

| Job | When | Task |
|---|---|---|
| `session_cleanup` | hourly | Remove expired sessions |
| `identity_provider_logout` | on every sign-out | End the session at Keycloak (5.3) |
| `invitation_email` | invitation by email, including a renewed one | Send the email with the link. The link is stored encrypted in the job; the invitation itself knows only its hash. If the invitation has meanwhile been accepted, revoked or renewed, the job sends nothing |
| `owner_notice` | owner appointed, demoted, deactivated or reactivated, Space deleted or restored | One email per owner (3.3); also to the person who was just demoted or deactivated. If the Space is restored before the notice of the deletion went out, that notice is dropped |
| `space_purge` | hourly | Permanently remove deleted Spaces after the grace period has expired. If one fails, the others are still processed, and the job reports the error |
| `invitation_cleanup` | daily | Delete invitations that have been expired or revoked for 30 days (3.4) |
| `conversation_purge` | a channel is deleted | Remove the channel with its memberships and messages (3.5). It has not been visible since the deletion; the job only cleans up so that removing many messages does not hold up a request. If the Space has meanwhile been permanently removed, there is nothing left to do. If the queue gives up the job after all attempts, the channel stays invisible but stored until someone restarts the job; there is an alert for this (4.4) |

Jobs since M4 (proposed):

| Job | When | Task |
|---|---|---|
| `file_scan` | an upload is confirmed | Scan the file and clear or block it (5.10). Since M5 with ClamAV; without a scanner the job clears every file as "not scanned". For a scanned image it enqueues `file_thumbnail` in the same transaction. Own queue (`scans`, four jobs per pod, proposed M5): a scanner that does not answer holds up no other jobs. Ten attempts at growing intervals, about four hours in total; the file stays locked that long, after that the queue gives up the job, and `file_cleanup` enqueues it again. There is at most one unfinished job per file (proposed, M5). If a run finds the file already has a verdict, it reports its state to the conversation once more: the run before may have failed after its transaction |
| `file_thumbnail` | an image is cleared | Read the image, store its dimensions and the thumbnail. The job runs in its own queue (`images`) with two jobs per pod, because each holds an entire image in memory. An image that cannot be read or exceeds the limits (3.11) stays without a thumbnail; that is not an error and is not retried |
| `file_cleanup` | hourly | Withdraw files that have been uploaded for 24 hours and not sent; for files that have been waiting for their scan for over an hour, enqueue `file_scan` where the queue has given it up (proposed, M5); remove the objects and rows of files that have been deleted for 30 days, first the object, then the row. For an image without a recorded thumbnail, the job also deletes both possible thumbnails: a run of `file_thumbnail` that failed after storing did not record it, and the next one no longer finds the deleted file |
| `account_delete` | an account is deleted (proposed, M5) | Mark the deletion in object storage (7.4), delete the person at Keycloak, take them out of every Space and delete the account's row (5.3). Every step can be repeated; a run takes at most five minutes |
| `account_deletions_redo` | every 15 minutes and when `worker` starts (proposed, M5) | Restart every deletion that object storage knows and the database, after a rebuild, no longer knows; remove markers after 90 days (7.4) |
| `space_files_purge` | 30 days after a Space was permanently removed | Remove everything under the Space's prefix in object storage. The rows of the files are already gone with the Space; their objects stay for 30 days like all deleted ones (7.4) |
| `search_index` | the search language of a Space changes | Rewrite the Space's search index (5.11): in the order of the messages, 500 per transaction, each with the language the Space has at that time. A run writes at most 50,000 messages and enqueues a job for the rest that continues there; that way no run holds a slot in the queue for minutes |
| `search_sweep` | every 15 minutes and at startup | Write into the search index what is not yet in it: the messages from the time before search existed and what a pod of the previous release stores during a rollout. The migration that creates the index therefore does not fill it itself (migrations stay short). The job asks across all Spaces where something is pending, at most 100 per run, and then writes per Space; if one fails, the others are still processed |
| `space_restore_notify` | a deleted Space is restored (proposed, v0.16) | Tell every active member's account except the one that restored it that the Space is there again (`memberships.changed`, 5.8), 500 members per transaction, each page published after its commit. If the Space has been deleted again or removed in the meantime, nobody is told. At most four attempts: if they fail fast, they end after about 100 seconds, well within the five minutes after which every connection has found the Space on its own. That also applies if a worker of the previous release takes the job during an update and fails it as unknown. A repetition tells some members twice, which costs their browsers one more load of their Spaces |
| `message_notify` | a message has been sent | Determine whom it concerns (3.14), store the notification per member, report `notification.created` and, in the same transaction, schedule what follows through other channels: `push_wake` for whoever is not connected, `notification_digest` for whoever is not online. `api` enqueues the job with the message so that sending in a large channel does not pay for its notifications. The job first takes whoever the message names by name and then goes through the remaining members in pages of 500, at most 20 pages; a repetition notifies nobody twice. Every page is a short transaction: it locks the conversation and the message in the order in which every transaction locks them, checks again whether the message still exists and who still belongs to the conversation and has not muted it (if the message has been edited since the page was read, it reads the page anew: since v0.23 an edit takes away a mention notification, and one stored after it would bring it back), and enqueues all follow-up jobs of the page with at most three statements in a fixed order. Two runs of this job and whoever sends in the conversation thus wait at most one for the other, never for each other, and only as long as one page takes |
| `message_notify_named` | an edit newly mentions members by name (since v0.23) | Like `message_notify`, but only for these members, and only where the message is still unread for them (3.14). A kind of its own rather than an argument to `message_notify`: given an argument it does not know, a `worker` of the previous release would notify everyone, including whoever an added `@channel` reaches. The kind it does not know: it logs the job as unhandled and counts a failed attempt, and the job comes again after the usual pause until a new `worker` takes it. During a rollout the notification comes a few minutes late. It is lost only if old pods take all eight attempts, which spread over about 78 minutes |
| `push_wake` | a member who is not connected is notified | Wake the subscribed browsers of the account (below), all in parallel. If a job for the account is already waiting, no second one is added within five seconds: a push only says that there is something new. If the job is already running, it may have woken the browsers before they could read the new item; then a further job follows, five seconds later at the earliest and, given the queue's cycle, after up to ten. Such a straggler usually wakes browsers that have already shown everything; the service worker then puts up the newest notification once more (3.14). A job that never ends because its pod died thus holds up the pushes of its account for at most this time. At most three attempts, and a retry happens only if no browser was reached; a push that would arrive hours later is worth little, and the email follows anyway. Own queue (`push`, ten jobs per pod): a push service that does not answer holds up no other jobs |
| `notification_digest` | 15 minutes after a notification to a member who was not online | Send the email about unread items (3.14) and record what it covers. Within the period there is one job per member and Space for all notifications; if at run time the oldest one is younger than 15 minutes because the earlier ones have been read, the job waits out the rest. The job first claims what it looks at, and only that counts as told after the email: whatever another transaction stores while the email goes out waits for the next one. The claim belongs to the job: a second job of the same member, the one for the next quarter hour, finds nothing of its own next to it and writes no second email about the same thing. Whatever a job has claimed and not touched for ten minutes because it gave up is taken over by the next one. The email goes out before it is recorded: an abort in between would rather send it twice than never. Own queue (`digests`, four jobs per pod): a mail server that does not answer holds up no other jobs |
| `notification_cleanup` | daily | Remove notifications older than 30 days: by then they have been read or will not be any more. In batches across all Spaces, without locking a Space. If something is still left after one million rows, the job continues one minute later and says so in the log |
| `web_assets_cleanup` | daily and when `worker` starts (proposed, v0.15) | Remove the files of the web client in object storage from the periods that ended 90 days ago or longer: what no build has published in the last 90 days (5.12). A run that ends early leaves the rest to the next one |
| `left_channel_cleanup` | once, an hour after migration `00015` (proposed, v0.17) | Remove the thread subscriptions and notifications of members who left a channel before leaving it removed them (3.8, 3.14): rows whose member no longer belongs to the conversation. The migration enqueues the job in its own transaction, so that it exists exactly if the migration ran, and does not do the work itself (migrations stay short). It starts an hour later. That is a margin for the rollout, not a guarantee: a pod of the previous release that still runs then can take a member out of a channel without removing the rows, after the job is through, and a worker of the previous release does not know the job. Whatever the job does not reach stays hidden as before and goes when its member comes back to the channel (3.8). A database that is being set up has no job queue yet when the migration runs, and nothing to remove: no job is enqueued. In batches of 5000 per table across all Spaces through a function of the schema, without locking a Space; a row someone holds at that moment is skipped, and a notification among them goes after 30 days like every other. The function holds its rows first and deletes them in a second statement that looks again, so that whoever came back to the channel in between and follows a thread again keeps the row |

Jobs since v0.21:

| Job | When | Task |
|---|---|---|
| `reaction_keys` | every 15 minutes and at startup (proposed, v0.21) | Give a key to the reactions that carry none, and merge what two spellings of an emoji kept apart on a message (3.9, 5.6): every reaction takes the spelling that arrived first for its key, and of the reactions a member gave under both, the earlier stays. These are the rows from before migration `00018` and what a pod of the previous release stores during a rollout, which is why the job repeats instead of running once. Like `search_sweep`, it asks across all Spaces where something is pending, at most 100 per run, and then writes per Space, 500 messages per transaction and at most 50,000 per Space and run; if one fails, the others are still processed. A batch locks its messages in the order of their ID, without their conversations, so that it and whoever reacts wait for each other in turn. Nobody sees a difference, because the queries read rows without a key the same way: the job changes no revision and sends no event. No index tells it where something is pending (5.6): asking where reads `reactions` once per run, and within a Space the job walks the reactions in the order of their messages. Once nothing is pending, a run is that one read, 0.3 seconds per 10 million reactions as measured locally. The release that makes the key required stops enqueueing the job; its worker and what it calls in the schema go one release later (5.6) |

**Backlog** (proposed, M4). Every `worker` pod reports as `nacho_jobs_waiting` how many jobs are ready and waiting for a worker, per queue (`default`, `images`, `digests`, `push`, since M5 `scans`). What is running and what is waiting for its scheduled time or its next attempt does not count. The role scales by this (7.1).

- The pod counts when its metrics are scraped, with a timeout of two seconds and up to at most 10,000 per queue: from there on the number means "at least", and counting stays cheap no matter how far behind a queue is.
- Every pod counts the whole queue, so all of them report the same. Whoever reads the metric takes the highest value of the pods per queue, never their sum.
- If the database does not answer, the metric is missing instead of stating a number that is not right; the pod's other metrics keep coming.
- An alert reports a queue that does not become empty for half an hour, and a `worker` that is missing the metric (4.4).

**Discarded jobs** (proposed, M5). `nacho_jobs_discarded` states per kind how many jobs the queue has given up after the last attempt in the last 24 hours. Counting works as for the backlog: on scrape, the whole queue, and not at all without an answer from the database. Such a job does nothing more on its own; the alert on it (4.4) ends one day after the last discarded job or as soon as someone restarts it.

If a job changes what clients see (the state of a file, a new notification), `worker` reports this through NATS after the commit, like `api`. Since M4, `worker` has a connection to NATS for this and access to object storage. The job first changes the file and then, in a separate transaction, increments the version of the message: locking both rows at once would cross the order in which deleting a message takes them.

**Web Push** (proposed, M4). `worker` wakes browsers according to RFC 8030 with an empty request to the address the browser received from its push service. Who is sending is stated by a VAPID token (RFC 8292), signed with the environment's private key (P-256); the browser gets the public key before it subscribes. Because no push carries a payload, its encryption is not needed, and with it the only place that would need a library (6). In detail:

- The address comes from the browser, that is, from outside. The server accepts it and calls it only if it belongs to a push service it knows: `fcm.googleapis.com` (Chrome, Edge and relatives), `push.services.mozilla.com` (Firefox), `push.apple.com` (Safari), `notify.windows.com` (Edge on Windows), in each case the name itself or one below it, only over HTTPS on port 443, without user info and at most 1000 characters long. The operating team allows further services (7.1). The server does not follow redirects. That way nobody can make `worker` call a host or port in the cluster.
- The address is a secret of the browser: it appears neither in the log nor in an error message of the queue; only the status of the response does.
- If the push service answers with `404` or `410`, the browser has withdrawn the address; the server forgets it. A push stays with the push service for at most 24 hours and replaces an earlier one still waiting there: a device that was off for a day is woken once.
- Without a key (`push.enabled=false`), the environment does not offer Web Push: the API names no public key, no browser subscribes, and nothing is sent. Everything else runs.
- If the presence store does not answer a job, `nacho_presence_read_failures_total` counts every query, and it appears in the log at most once per minute, pod and kind of job.

**Application emails** (proposed). `worker` sends invitations and notices to owners over SMTP, with Go's standard library. Since M4, each has two versions of the same letter, plain text and a designed one in HTML with the client's colors; neither says more than the other. Nothing is loaded remotely: no images, no fonts, no tracking pixel, and the link is written out in full in both. The language is the recipient's if their account has chosen one; otherwise that of the person who triggered the email (their chosen language, or failing that their browser's); otherwise English. If the mail server reports that the address is the problem (enhanced status code for an unknown, closed or moved mailbox or a domain without mailboxes), the job gives up instead of retrying for days. Everything else is retried, including an unreachable server and every rejection without this reason: mail servers also reject the recipient permanently when they mean the sender, relay or quota, and such an error in one's own setup must not cost the emails of that period. What the mail server answers appears neither in the log nor in the queue, only the reply code and status code: the reply often names the address. Since M4, the email about unread items has been added (3.14); its language is the recipient's, otherwise English. Keycloak still sends the emails about registration, password and address.

### 5.10 Files and virus scan

**Upload flow.**

1. The client announces name and size. `api` checks limits and quota, creates the file with the status "uploading" and replies with a signed URL that allows only the upload of exactly this object.
2. The client uploads directly to object storage and confirms. `api` checks that the object is there and as large as announced, reads the actual file type from its beginning, sets the status to "scanning" and, in the same transaction, enqueues the scan job.
3. A worker reads the object as a stream from object storage and passes it on to ClamAV (the service `clamd` in the cluster, handed over through its network protocol). The file never lands on the worker's disk.
4. Result:
   - *Clean:* status "cleared". For images, a further job generates the thumbnail; only now, because image decoders are an attack surface too. Avatars and Space icons do not take this path; `api` reads them itself, with tighter limits (below).
   - *Detection:* the status becomes "blocked". The uploading person gets a notice, the audit log an entry. The object stays, reachable by nobody, until the file is deleted (proposed, M5; below).
   - *Scan not possible* (scanner unreachable, timeout): the job retries with growing intervals. Meanwhile the file stays locked; after the last retry there is an alert.
   - *Not scannable* (encrypted archive): cleared with the visible notice "not scanned" and without a thumbnail.
5. Every status change goes as an event to the clients of the conversation; the display changes without reloading.

**The lock.** Object storage is never public. Only `api` issues a download URL, and only for files with the status "cleared" and only after a permission check. An unscanned file is therefore not reachable for anyone, not even for the uploading person. The message itself can be sent immediately; the attachment appears to everyone as "scanning", for small files for one to two seconds.

**Running the scanner.**

- `clamd` runs as a separate deployment with several replicas behind a Service and scales by CPU. It loads all signatures into memory and needs 2 to 4 GB per instance.
- `freshclam` in the same pod updates the signatures several times a day; an instance with signatures older than two days no longer reports ready.
- The size limits of `clamd` are matched to the maximum file size of 100 MB.
- Only `worker` may reach `clamd` (NetworkPolicy); `clamd` itself reaches only the signature servers.

In detail (proposed, M5):

- *Availability.* The pods are spread across the nodes, and with more than one pod a PodDisruptionBudget lets only one go at a time: every new one first loads signatures.
- *Concurrency.* An instance scans four files at once (`MaxThreads`), as many as one `worker` pod hands over. `clamd` accepts further streams and puts them in an ephemeral directory until a thread is free; every thread also unpacks archives there. Because the Service can send any scan to any instance, the directory holds the streams of all scans of the highest number of `worker` pods (6 × 4 × 101 MiB) plus what four threads unpack (4 × 400 MiB): 5 GiB (`clamav.tmpSize`). If it overflows, Kubernetes terminates the pod, and `worker` retries its scans.

- *Image.* The official ClamAV image on Debian (`clamav/clamav-debian`, 1.5) for `clamd` and `freshclam`, without a build of our own; the Alpine one exists only for amd64. It ships signatures from the day it was built; an init container puts them into the shared directory as a starting point, `freshclam` then fetches new ones every two hours (`Checks 12`), and `clamd` loads them without making requests wait (`ConcurrentDatabaseReload`). The signatures live in an ephemeral directory of the pod: a new pod starts with those of the image and is ready as soon as they are younger than two days.
- *Ready.* `clamd` counts as ready when it answers `PING` and the daily signature file (`daily.cvd` or `daily.cld`) is at most two days old. Loading all signatures takes half a minute and takes up about 1 GB; while new ones are loaded, `clamd` briefly holds both sets. The pod has up to five minutes to start.
- *Limits.* `clamd` accepts up to 101 MiB per stream (`StreamMaxLength`; a file has at most 100 MiB) and scans up to 400 MiB from an archive (`MaxScanSize`). Whatever goes beyond that or is encrypted, it reports (`AlertExceedsMax`, `AlertEncrypted`) instead of calling it clean.
- *Test signatures.* Locally and in the tests, `clamd` knows only the signature of the EICAR test file (`clamav.signatures=test`): it then needs a few dozen megabytes instead of several gigabytes and is ready in seconds. The ClamAV signatures (`official`) are the default.
- *Outside the chart.* With `clamav.enabled=false`, `clamav.external.address` names a `clamd` that the operating team provides itself; if that is empty too, `worker` runs without a scanner (above).

**What the scan does and does not do.** ClamAV detects known malware. That is basic hygiene toward the recipients, not protection against targeted or new attacks. The application itself is protected not by the scan but by the way files are served: files come from a different hostname, always as a download except for harmless image formats, and with a fixed content type (4.2).

**Timing.** Status, lock and job are part of the upload from the start (M4); until ClamAV was connected, the scan job cleared every file. The scanner came with M5, before the first paying customer, without changing the data model.

**The scan in detail** (proposed, M5).

- *Protocol.* `worker` talks to `clamd` over TCP (`zINSTREAM`): the file goes in chunks of 64 KiB from object storage through the pod to `clamd`, without a disk and without ever being entirely in memory. The protocol is a handful of lines with the standard library; there is no library for it (6). `NACHO_CLAMD_ADDRESS` names the address.
- *Verdict.* `clamd` answers with "OK" or the name of what it found. Two kinds of names are not malware but say that `clamd` could not look inside: `Heuristics.Encrypted.*` (an encrypted archive) and `Heuristics.Limits.Exceeded.*` (an archive that, unpacked, contains more than `clamd` scans). It reports both only because it is configured to; otherwise it would call such files clean. They count as not scannable, everything else as a detection. `clamd` does not check links in emails and HTML whose text names a different target than the link (`PhishingScanURLs no`): that hits harmless newsletters, and phishing is not malicious code in the file; the phishing signatures remain. Whatever is none of these, an error message or an aborted stream, is not a verdict: the job tries again. The stream also counts as aborted if `clamd` received fewer bytes than the file had at confirmation, without object storage reporting an error. If `clamd` has already found something in an aborted stream, the detection stands.
- *Detection.* In one transaction: the status, the audit log entry (`file.blocked`, with the name of the signature, without an acting person) and the event to the uploading person (5.8). The object stays as it is: download addresses exist only for cleared files, so never again for this one. Like every other object, it goes 30 days after the file is deleted: with its message, its channel or its Space, when it is removed from its message (since v0.20), or because the person removes it from the composer or the server withdraws it after one day (3.11). So here too an object never disappears permanently right away: a restored database finds it (7.4), and the operating team can correct a false positive. Until then the file counts toward the quota. It can no longer be attached to a message, not even from a tab that missed the event (`invalid_request` on `attachments`).
- *Without a scanner.* If no address is configured, `worker` clears every file as "not scanned" and says so in the log at startup. This is meant for environments without ClamAV; the chart includes it by default (7.1).
- *Metric.* `nacho_file_scans_total` counts the answers of `clamd` per pod by result: `clean`, `infected`, `unscannable` and `error` if there was no verdict.

**Storage layout.** Objects are stored under a prefix per Space, each under a random name. An object is never overwritten and is permanently removed only 30 days after deletion (7.4). Outside the prefixes of the Spaces lie only the marks of deleted accounts and, since v0.15, the files of the web client, each with rules of its own (7.1, 5.12).

**In detail** (proposed, M4).

| Step | Route |
|---|---|
| Announce | `POST /api/v1/spaces/{spaceId}/conversations/{conversationId}/files` with name and size; `201` with the file and the upload target (address, headers, expiry) |
| Upload | `PUT` to the signed address in object storage, with exactly the headers given |
| Confirm | `PUT /api/v1/spaces/{spaceId}/files/{fileId}/completion`; `409 upload_incomplete` if the object is missing or has a different size, or if the announcement is older than one hour and has therefore expired. Repeating it changes nothing |
| Send | `attachments` (list of file IDs) on the message or reply |
| Withdraw or remove | `DELETE /api/v1/spaces/{spaceId}/files/{fileId}`: before sending only by the uploading person; once sent, by whoever may delete the message, which keeps everything else (3.11; proposed, v0.20). `409 message_would_be_empty` for the last file of a message without text, `409 conversation_archived` in an archived channel |
| State | `GET /api/v1/spaces/{spaceId}/files/{fileId}`; for a sent file it is also in the message |
| Retrieve | `GET /api/v1/spaces/{spaceId}/files/{fileId}/content`, with `variant=thumbnail` the thumbnail; `303` to a signed address in object storage, `409 file_not_released` before clearance |

- *Signed addresses.* The server computes the S3 signature (version 4, in the query string of the address) itself: a good hundred lines with the standard library, tested against the example from the S3 documentation and against RustFS. An SDK would bring dozens of packages for this one computation and a handful of calls (read, write, delete, list objects). The own calls of `api` and `worker` also go through signed addresses. The server addresses the bucket by path (`https://host/bucket/object`).
- *Upload.* The address is valid for 15 minutes and for exactly one `PUT`. The announced size and a fixed content type (`application/octet-stream`) are part of the signature: object storage rejects a body of a different size, and nobody uploads anything under this address that a browser would read as a page. What the browser knows about the file's type, the server does not learn and does not need. Also part of the signature is the condition `If-None-Match: *` (proposed, M4): object storage accepts the `PUT` only as long as nothing is stored under the key, and otherwise answers with `412`; without the header the signature does not match. That way nobody overwrites a confirmed and cleared file with different bytes of the same size, not even with the same address within its 15 minutes. The client sends the header because it is among the headers given.
- *Download.* The route checks the session, membership, readability of the conversation and the status, and only then answers with the redirect. That way the address of a file in messages stays stable, `<img>` needs no script of its own, and a signed address never appears in a stored message. The signature rounds its start to quarter hours and is valid for 30 minutes: whoever needs the same file again shortly afterwards gets the same address, and the browser takes it from its cache. The browser may keep the redirect itself for five minutes. So whoever is removed from a conversation can still reach a file whose address they already have for at most half an hour.
- *Serving.* The signature determines how object storage answers: PNG, JPEG, GIF and WebP with their type and for display, everything else as `application/octet-stream` with `Content-Disposition: attachment` and the name of the file. The server generated the thumbnails itself; they are JPEG or, with transparent areas, PNG.
- *Quota.* Announcements in a Space run one after the other (one transaction lock per Space), so that two at the same time do not each see room left.
- *CORS.* The browser uploads from the application's origin to object storage. For the chart's storage, `api` registers the allowed origins on the bucket at startup (`PUT`, headers `content-type` and `if-none-match`), from the same function as for CSRF and WebSocket (5.13), and creates the bucket if it is missing. `api` starts and serves even without object storage; until the setup has succeeded once, only uploads fail, and a new pod reports ready 30 seconds later (5.12). With a third-party S3 service, the operating team sets up both (7.1). Locally, a second origin is registered on the bucket (`objectStore.extraUploadOrigins`): that of the Vite server from `task web`, which serves the client on a port of its own. It changes nothing about the CSRF check.
- *Content Security Policy.* The origin of object storage is in `img-src` and `connect-src` of the document, nowhere else.
- *Limits of the current state.* A multipart upload is not planned: 100 MiB go in one `PUT`.

**Images of accounts and Spaces** (proposed, M4). Avatars and Space icons are not files in the sense of this section: they belong to no message, do not count toward the quota and are not stored in object storage.

| Step | Route |
|---|---|
| Set | `PUT /api/v1/account/avatar`, `PUT /api/v1/spaces/{spaceId}/members/{memberId}/avatar` (only the member themselves, v0.19) or `PUT /api/v1/spaces/{spaceId}/icon` respectively, with the bytes of the image (`application/octet-stream`); `200` with the profile, the member or the Space respectively |
| Remove | `DELETE` to the same address; `200` with the profile, the member or the Space respectively. Without an image it changes nothing |
| Retrieve | `GET` to the same address; what members show, `GET /api/v1/spaces/{spaceId}/members/{memberId}/avatar`: the member's picture in the Space, otherwise the avatar of their account. The addresses the client retrieves them from are given as `avatarUrl` and `iconUrl` on the profile, member and Space. Whoever is invited retrieves the icon with `GET /api/v1/invitations/{token}/icon` or, for an invitation to their own address, `GET /api/v1/account/invitations/{invitationId}/icon`; the address is given as `iconUrl` on the Space of the preview and of each offered invitation (proposed, v0.18) |

- *In the browser.* The client crops the chosen image to a centered square, scales it down to at most 256 pixels and sends it as JPEG or, with transparent areas, as PNG. Whatever the browser can read as an image thus becomes one the server accepts; there is no cropping tool.
- *On the server.* `api` accepts at most 512 KiB, only PNG and JPEG (detected by content) and at most 1024 pixels per side, and rewrites the image: centered square, at most 256 pixels, in the orientation a camera recorded, as JPEG or PNG. Only the result is stored, never the bytes sent. This happens in the request instead of in a job: at this size it takes milliseconds, and the image is settled immediately. The server checks the limit of 1024 pixels on the image header before decoding it; an image thus holds at most around 20 megabytes in memory (at 16 bits per channel or as a progressive JPEG, less otherwise).
- *In the database.* After conversion, an image has a few to a few dozen kilobytes. It is stored in PostgreSQL (`account_avatars`, `member_avatars`, `space_icons`): it changes in the same transaction as the profile, membership or Space, is in every backup of the database and needs neither retention nor cleanup in object storage. A new image replaces the old one, which afterwards exists only in the database backup (7.4). A Space's icon and the pictures of its members are protected by row-level security like everything in the Space; the icon is written only in the Space, and readable there and through an open invitation that the transaction sees (5.5).
- *Serving.* `api` serves the image itself after the permission check: one's own avatar to every signed-in account, a member's avatar and the icon only to members of the Space, and the icon of a deleted Space also to its owners. Whoever is invited is not a member and gets the icon under addresses of the invitation, not of the Space (proposed, v0.18): behind a link, whoever the invitation is open to (3.4): every signed-in account while a link is open and, for an invitation by email, the account with the invited address; for an invitation to one's own address, the account the Space switcher offers it to. A member whom a link still leads into the Space is given the Space's own address by the preview. Both answer like the members' address, and with `404 not_found` for everyone else, also where the preview says `invitation_gone` or `invitation_not_for_you`: a picture explains nothing, so its refusal reveals no more than an unknown token does. The address behind a link contains the token, like the page that shows it; the server logs the route, never the path. Every API response carries `X-Content-Type-Options: nosniff` and a Content Security Policy of its own (`default-src 'none'`, `sandbox`); the image has its fixed type. The address names the image's identifier with `v`: if it matches, the browser may keep the image for a year (`private, immutable`); otherwise it asks every time. A new image gets a new identifier and thus a new address.
- *Version and events.* A new image does not change the version of the profile or Space: an open form therefore does not run into a conflict. A new icon reports `space.changed` and appears in the audit log as a change to the Space; a new avatar or picture in a Space, like a new name, reports `member.updated` (5.8) and is not in the audit log.

### 5.11 Search

In v1, PostgreSQL full-text search with an index on the messages. The search language (stemming for German or English) is configurable per Space. OpenSearch is added only when result quality or data volume require it.

In detail (proposed, M4):

- **Index.** `message_search` holds one `tsvector` per message with a GIN index over it. It is in a separate table, not a column in `messages`: the history reads the message rows in full, and the vector would come along with every read. The table is also the seam for later: what fills it and what queries it are two queries that a different search service can replace.
- **Writing.** `api` writes the entry in the transaction that stores a message or changes its text, and removes it when the message is deleted. A message is thus searchable as soon as it is sent, without a job in between. What is indexed is the text without the identifiers of mentions (they would be words of digits and letters that nobody searches for), plus the names of the files, as a whole and split at their separators.
- **Language.** A schema function (`nacho_search_config`) translates the search language into the PostgreSQL configuration (`german`, `english`); the index and the request both use it. PostgreSQL ships both configurations; no extension is needed. The German stemmer treats umlauts like their base vowels and ß like ss: "Bücher" is found under "Buch", and "Maße" and "Masse" are the same word to it.
- **Request.** `websearch_to_tsquery` reads the text of the request: the function accepts any input and never reports a syntax error. The text is always a parameter of the query (4.2).
- **Permissions.** The query joins the index with the conversations of the searching member; row-level security additionally restricts it to the Space (5.5). A filter on a conversation first checks what reading checks as well.
- **Order.** Results are sorted by message ID in descending order; it is sortable by time (5.6) and at the same time the cursor. There is no ranking by relevance (3.12).
- **Highlighting.** `ts_headline` over the whole text says which words matched; the server passes on only these words, not the marked-up text: the client renders the message as in the history and highlights the words in its rendering. This is computed only for the results of one page.
- **Existing data and rollout.** `messages.search_indexed` says whether a message is in the index; a partial index holds what is pending and is empty afterwards. `search_sweep` adds what is missing (5.9).
- **Limits, deliberately.** The GIN index spans all Spaces; the query narrows to the Space only afterwards. A word that is frequent in very many Spaces therefore costs more than necessary. Including the Space in the index would require the `btree_gin` extension; whether that, partitioning by Space or OpenSearch becomes necessary will only be shown by a data volume that the load tests (4.1) do not have. PostgreSQL full-text search does not readily provide prefix search, typo tolerance and splitting compound words; they are reasons for the later switch, not for v1.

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
| zustand | Ephemeral state: typing indicator, presence, connection status, messages on their way to the server. Drafts are kept in the browser's storage, not here |
| cmdk | Quick switcher and selection of slash commands |
| react-markdown with remark-gfm, shiki loaded on demand | Rendering of messages. `unified` and `remark-parse`, the parser underneath, have also been included directly since M3 (proposed), in the version react-markdown brings along: where there is code in a text, the client asks the same parser (composer, below). Nothing is added to the bundle as a result |
| react-resizable-panels | Sidebar and thread column |
| Biome, Playwright, unit tests with `node --test` | Standard use |
| Runtime configuration in the HTML instead of build variables; one image for every environment | `api` renders it into `index.html`, the name of the app also into the manifest |
| CSP with a nonce per document | `api` sets the nonce. Two libraries insert `<style>` without a nonce on their own, which the CSP rejects: for `sonner`, a build step removes the call, and the CSS comes as a file; the components of `radix-ui` get the document's nonce through `__webpack_nonce__`, which they provide for this. A browser test fails on every CSP violation |
| Automatic reload on a new version, only when idle | In addition, the WebSocket connection reports the build. Files at the composer hold the reload up only as long as the composer still exists: if the conversation is archived or deleted or the person no longer belongs to it, the client discards them (proposed, M4) |
| Design system based on roles and tokens with a check script | Own look |

**In addition:** TanStack Router for routes and typed search parameters; TanStack Virtual for the history, of which up to a thousand messages are loaded at a time (below); `emojibase-data` (proposed, M3) for the emoji picker and the keyword after `:`. It provides names and search terms per language as pure data, without a UI of its own and without images; the picker itself is built from the existing components. A ready-made emoji picker would bring its own styling past the CSP and the design system.

**Vite, not Next.js.** A Next.js server would be a backend of its own: it would sign users in, hold sessions, store settings and render every page with its data. Nacho does not take this approach:

- The Go role `api` already has these tasks. A Next.js server in front of it would be a second place for sessions and another layer that has to be operated and scaled.
- A chat is a single long-lived page. The server would render it once per session; after that, everything comes over the WebSocket connection. In the chat, almost all components would be client components.
- A statically built client can later be packaged into a desktop shell. A client that needs its server cannot.

The price: the first render does not come ready-made from the server. Instead, the client loads everything the UI needs first in a single call at startup (account, Spaces with counters, conversations of the active Space).

**Dropped along with Next.js:** `proxy.ts`, `lib/server/`, own API routes, Drizzle, `server-only`, the access token in the browser. User settings still live in PostgreSQL but go through the normal API.

**Two languages.** Texts live in typed catalogs per language; numbers, dates and plurals are formatted by the browser's `Intl`, without an additional library.

**Design system.** Nacho gets its own look with semantic color tokens, fixed type roles and a spacing scale in `DESIGN.md`, and a check script in lint. No registry of its own: a registry keeps several frontends consistent; Nacho has one. The components come from shadcn and then belong to the repository. With a second frontend (admin console, desktop client), the theme and components move into a registry.

**Composer.** A text field with Markdown and pickers for `@`, `#`, `/` and emoji. A rich-text editor can later be put in the same place. Since v0.23, the field for editing a message has the same pickers, except `/`: an edit is never a command. Escape there first closes an open list, then the edit.

**Interaction** (proposed, M3).

- The composer contains names, the stored text contains identifiers (3.9). The client keeps the place and identifier of every name someone inserts from a picker (since v0.23). It moves the place along with what is typed before it. When sending, every name that is still intact at its place gets its own identifier back: two people of the same name stay two people. A name whose text is altered loses its identifier, and a name that was only typed mentions nobody. A name that comes back in one piece is mentioned again: pasted after cutting or copying, dropped or restored with undo. It then gets the identifier the field last had for that name. The field forgets these identifiers only when it is empty. When editing, the field takes the places from the stored text and keeps them the same way. A draft stores the places as well. A draft without them, from the previous version, gives every occurrence of a remembered name its identifier, as before. The client does not convert inside code (3.9). What is code is decided by the same parser that renders the message, with the same syntax: code blocks between fences, inline code between backticks and what only its indentation makes code, each as it applies in quotes and list items. The client has no interpretation of fences and backticks of its own; the first version had one and judged list items differently from the rendering. In a text that cannot be rendered (3.7) or is more than twice as long as a message may be, nothing is code. A text is parsed only once it contains something that would become an identifier: the field asks on every keystroke. `@channel` and `@here` become identifiers if the person may use them here, and otherwise stay text, instead of letting the server reject the message. When editing, the field shows the names again, each with its own identifier.
- The pickers for members and for further channels ask the server once the input has rested for 150 ms (3.15; since v0.24, proposed); the server delivers commands once per Space, and emoji come from the language data. The same applies to the quick switcher, the "Written by" filter, the selection of people for a direct message and "Add" in a channel, all through one hook: a burst of typing is one call, and a call still on its way for an earlier input is aborted. At the composer, the list and its text wait together, so that `@` followed by a name is one call. While the input rests or the answer to it is pending, the list shows of the previous results only what still matches: otherwise Enter would insert a name that has nothing to do with what was typed. Enter and Tab insert the selected entry; a command that is already complete runs with Enter. A name already chosen opens no list while the caret is in it or right behind it, nor do `@channel` and `@here` written out (since v0.23). Otherwise Enter would choose anew instead of sending or saving, for example at the end of a message opened for editing. While an input method (IME) is composing a character, all keys belong to it: the field does not send, and the list does not select. If a picker's query fails, it shows what it has and reports nothing: it is an aid when writing, and the text goes out without it as well.
- A text that starts with `/` goes to the server as a command, one with `//` as a message with a `/` at the start (3.10). If the server rejects a command, the text stays in the field; if it then goes out again unchanged, it carries the same ID, so that a message that had arrived after all is not created twice. Whoever changes the text in between means a new command, even if it ends up reading the same again: otherwise the server would swallow a later command as a repetition of the old one. To a command that knows no mentions, the client sends the field's text unchanged (3.10). Replies that only the person themselves sees (`/help`, `/who`) appear above the field and nowhere else.
- Typing indicator and presence are ephemeral and are not kept with the server data. Over the connection, the client reports which conversation it shows, that someone is typing (every three seconds, and immediately when the field becomes empty) and which members are currently visible; only for them does it get the status. In doing so it stays far below the connection's limit (5.8): it reports the shown conversation batched, at most four times per second and only if the server knows a different state (whoever moves through the sidebar while holding a shortcut reports the conversation they arrive at); the list of shown members goes out at most once per second. After connecting, it sends activity, conversation and list immediately. After `conversations.changed`, `memberships.changed` and `resync` it reports the shown conversation again: before the join, the server could not accept it.
- Syntax highlighting: `shiki` with its JavaScript regex engine, because WebAssembly would need an exception in the CSP, and with a theme of CSS variables, so that the colors follow the light and the dark scheme. It is loaded with the first visible code block that names a language; each of the 40 supported languages is a separate file. The client sets the colors as style on the element through the CSSOM, which the CSP allows without `unsafe-inline`. The highlighting does not apply bold or italic.
- The emoji data of a language (around 800 kB) is loaded only by whoever opens the picker or types a keyword. It carries the skin tones of every emoji that has them (v0.21, 3.9). The picker shows each emoji in the tone the account prefers, read from the profile, and inserts it that way; so does the list after `:`, which keeps naming the emoji without its tone. The control for the preference sits next to the picker's search and saves at once, against the version of the profile in the cache. A read of the profile that was under way when the choice went out would put the older state back when it lands: the profile then reloads after it, and so it does if the cache has learned something else in the meantime (`adoptResponse`). After an error the profile reloads, so that a choice whose response got lost shows as saved; if the profile was saved elsewhere in the meantime, the choice fails with a notice and stays locked until the newer state has arrived. A long press with a finger or a pen, a right click and the keyboard shortcut (3.16) open the tones of one emoji next to it, as a layer of its own: Escape or the shortcut once more closes it without closing the picker and returns focus to the emoji, a click elsewhere in the picker closes it and leaves focus there, and the click that follows a long press picks nothing. A shortcut that is held down opens the layer once and picks nothing in it. In the search field the shortcut does nothing; Enter picks the first match there only without Alt, Ctrl or the Command key, and the arrow keys move into and through the grid only without them, so that a custom binding with an arrow reaches the shortcut. An emoji that has skin tones says so to assistive technology, with the shortcut in words.
- The client compares the emoji of reactions by the same key as the server (3.9) where the person picks one: when they pick an emoji a message already carries, the client names the spelling the message shows, which a pod of the previous release still tells apart from the other. What comes back names that spelling too: an event and the take-back of one's own reaction change only the entry with exactly that spelling, because next to such a pod the message can list the other one separately, and a change to one says nothing about the other. An event leaves open whether the person reacted themselves; the entry of an emoji then keeps what the message said before under any of its spellings.
- If the element with focus disappears, focus does not fall to the start of the document (proposed, M5). In the lists of members, invitations and threads and in the search result list, it goes to the same button of the row that is now there, and after the last row to the list itself. If an error view gives way to the loading indicator on a new attempt, the area holds focus and returns it to "Try again" or to the first operable element of what has loaded. Whoever has moved focus elsewhere in the meantime keeps it there. If the button that opened a dialog has disappeared by the time it closes, because the right to create Spaces or channels was taken away (since v0.13), focus goes to the first usable element of the Space rail, of the channels in the sidebar or of the invitations on the start page, and without an invitation to that section itself.
- A dialog, a menu (account, own status, actions of a message) and a popover that takes focus (emoji picker) each open a separate scope for keyboard shortcuts: while they are open, those of the page are inactive. The picker at the composer only runs alongside and holds nothing up. The shortcut that opened a dialog closes it. The lists of `cmdk` listen only to arrow keys and Enter: its second binding (Ctrl with J, K, N, P) is switched off because it would intercept the application's shortcuts.

**Files across a release** (proposed, v0.15). `api` serves the client from its image: the document, rendered per request (`index.html` always comes from the pod's own build), and the files under `assets/`, whose names carry a hash of their content and which are therefore answered as `immutable`. While pods of two builds run side by side, a browser asks either of them for files of the other: it gets the document from a new pod and asks an old one for the scripts it names, or a tab of the old build loads a chunk later on (a language of `shiki`, the emoji data, the worker for long texts) from a new pod, also after the rollout, as long as it is not reloaded; the client reloads only when idle (above). Both need a place that pods of both builds read: the object storage that `api` already uses (`apps/server/internal/web`).

- *Publishing.* Before a pod reports ready, it makes sure every file of its build under `assets/` lies in the bucket under `web/assets/<period>/<name>`. A period lasts 30 days and is named by the day it began (`2026-12-01`); a pod writes only into the current one. First a list of that period, one request per thousand keys, so that a normal start costs nothing more; then one conditional `PUT` per file missing from it (`If-None-Match: *`): the hash in the name makes the content unique, and whatever another pod put there first is the same file. A file that lies only in an earlier period counts as missing, so a file lies once in every period a pod of its build ran in, a few megabytes per build and period. The pod repeats this every hour while it runs, and so reaches the next period; after a failure after one second, and twice as long each time up to 15 seconds: on a new installation, the bucket appears a moment after the pod starts.
- *Answering for another build.* A request for `assets/<name>` that the pod does not have itself is answered from the bucket, through `api`, with the headers of a file of its own: `immutable`, `nosniff`, the type as for a file of its own (by the extension, and for one nobody knows by the content), for scripts the CSP `default-src 'none'` and for every other file `default-src 'none'; sandbox`, which a stylesheet or font ignores and under which a file opened as a page runs nothing. Only a name of the form the build writes goes there, `<name>-<hash>.<extension>` with the eight characters of base64url that Vite writes as the hash, at most 128 characters long; everything else stays `404` without a request to the bucket. Every `404` for a file carries `Cache-Control: no-store`: during a rollout the file may be there a moment later, or on the pods of the other build, and no cache on the way may keep the answer. A pod reads only a file that its last list of `web/assets/` names, and of its copies the one in the newest period, which stays longest. For any other name it lists again and waits for a list begun after the request came, so that a file a pod of another build published a moment ago is found; it lists at most once a second, however many names come, one list serves them all, and a list is one request per thousand keys under `web/assets/`. If the copy the list named is gone, because the list is old and the cleanup has removed that period since, the pod lists once more and reads the copy a newer period has. The route needs no session, and the bucket also holds the files of the Spaces: made-up names cost no read of their own, only that list, and none if the browser has already left; of the files the bucket has, a pod reads at most 8 at a time, and the others wait their turn within the 10 seconds a read may take. Every pod keeps the files the bucket answered with in memory, up to 32 MiB, least recently used first out. That the bucket lacks a name, it does not keep: the next list says so again, and a file published in the meantime is found at once. Kept for a while, such an answer would hide a file that arrived a moment later, and anybody could plant it before a rollout by asking for the names of the new build. Many requests for the same file at once make one request to the bucket, at most 10 seconds long. A file counts against the 32 MiB with the memory it holds. What lies in the bucket under `web/assets/` runs as a script of the application (4.2).
- *Without object storage.* `api` still starts and serves (5.10): a pod reports ready after 30 seconds without its files having been published, whatever held them up (the chart gives it a minute before it restarts it), publishing keeps trying in the background, and a file of another build is `404` as before. `nacho_web_assets_fallback_total{result}` counts the answers for files of another build: `served`, `missing` (no list of the bucket names it), `error` (the bucket could not be listed or read, or is not there).
- *What a build may contain.* Every file under `assets/` carries the hash of its content in a name of at most 128 characters, lies directly there and has at most 8 MiB, what a pod reads of another build's file into memory; the build's largest has 0.8 MB. `api` checks the form of the name, the place and the size when it starts and refuses a build that breaks them; that the hash in a name is that of the content, it takes from the build (Vite). A file under a fixed name would be a different one in the bucket with every build, and objects there are never overwritten (5.10).
- *Cleanup.* `web_assets_cleanup` (5.9) removes daily every period that began more than 90 days before the current one, with all its files: such a period ended 90 days ago or longer, so whatever a pod last published into it is at least that old. The files of a build therefore stay for at least 90 and at most about 120 days after a pod of it last published them, which a running pod does every hour; a tab that has not been reloaded for longer no longer finds the chunks of its build. The job asks nobody whether a build still needs a file, and needs not: a pod writes only into the current period, the job removes only periods long over, and the two never meet at a key. A build that has a file of an old period again has put its own copy into the current one before it reported ready; a pod whose list still names the old copy finds the new one (above). Every directory under `web/assets/` that is named by a day counts as a period, for reading and for removal; keys in no such directory, which no pod put there, the job leaves alone. Finding a file published a moment ago relies on a list showing every write that came before it, as AWS S3 guarantees; with an object storage outside the chart whose lists lag behind, such a file is `404` until they show it (7.1). Considered and dropped: one copy per file under `web/assets/<name>` and, per build and day, a mark that lists its files, with a job that removes what no mark of the last 90 days lists. A new build that has a file again which only expired marks name finds it there while the job removes it; closing that gap takes a lock between pods and job that the object storage does not offer, or putting the file back after the removal, which leaves a moment without it.
- *Rules that follow.* The prefix `web/` holds no data of a Space: no prefix of a Space, outside every quota (3.11), and the backup copies it like the files (7.4).
- *Why so.* Baking the previous release's `assets/` into the image would only help the tab of the old build: the document of a new build names files that old pods could not know when they were built. The answer for another build helps only if the pods of the previous release already have it; that is why it came before the first release.
- *Test.* `task test:rollout` (`dev/scripts/rollout.sh`) rolls out, in the local cluster, a build B whose entry module has one line more, and with it about half of the files under new names, over the running build A, with two pods of `api`. Meanwhile a script asks the Ingress, round after round, for the document and every file of A and, once a document of B has come, of B; afterwards, with only pods of B left, every file of A once more, as a tab of A that is still open. A single answer other than the file, byte for byte, fails the test, and so do a script or stylesheet under a type with which a browser would refuse it and a document that is of neither build. Afterwards A runs again, also when the test fails. CI does not run it yet.

**Narrow windows and touch** (since v0.27).

- The layout depends on the width (`md`, 768 px) only for the arrangement: the route tree is the same at every width, the conversation stays mounted under a thread, which is a panel of the same group laid over it. Whether a device is touched is `pointer: coarse`, not the width.
- Modal layers (dialog, confirmation prompt, sheet, drawer) are on one stack. While one is open, the client keeps an entry of its own in the browser's history, with the same address and a mark in its state; going back over it closes the topmost layer, and a layer closed otherwise takes its entry away again. A layer leaves the stack only once it has closed: a dialog that asks first and stays open gets a new entry. A blocker for unsaved input does not ask about a step within the same address. Opening a thread from the conversation adds an entry; closing it goes back to the conversation's entry if the thread was opened there, otherwise it replaces the address. A phone that opens Nacho from a notification has a single entry; a blocker could not keep the back gesture there, an entry of its own can: it closes a dialog or the drawer instead of leaving the app.
- Read state follows one rule in one place (`useHistoryVisible`): the window is visible and in the foreground, no layer is open, and no thread covers the history.
- The layout fills the visual viewport: `100dvh`, and where the on-screen keyboard covers the window without making it smaller (Safari on iOS), the height of the visual viewport (`visualViewport`). Chrome on Android makes the window smaller itself (`interactive-widget=resizes-content`). While the person zooms, the layout stays as it is.
- A long press on a message opens its menu after 500 ms, as long as the finger moves less than 10 px; on links and controls, the device keeps its own menu.
- Browser tests run `tests/e2e/phone.spec.ts` in projects of their own: a Pixel with Chromium and an iPhone with WebKit, both in portrait.

**Startup and real time** (proposed, M2).

- The client loads account, Spaces, counters and the conversations of the shown Space with one call (`GET /api/v1/bootstrap`) and puts them into the cache under the keys from which the views read them.
- The real-time connection is up only after that. The client would have missed whatever happened between the response and the first `hello` event; therefore, after the first `hello`, it repeats the same call once in the background. That costs a second call per page start and does not delay the first render. Establishing the connection first and then loading would be one call fewer but would make the UI wait for the connection to be established.
- A single place writes events into the cache; the responses to the client's own calls go through the same code, because response and event arrive in any order. A message goes into the history only if it connects to what is loaded without a gap; otherwise the history reloads, unless what is loaded already ended before the end of the conversation: then paging brings the message.
- The browser keeps a bounded part of a history (v0.25): at most 20 pages of 50 messages per conversation, and as many replies per thread. A page loaded at one end drops the one at the other, and both directions continue from what is still loaded. The reading position stays put: the history holds on to the message at the top of the view and corrects its position by the heights it knew before the change, and it forgets the heights of what it dropped; a thread holds on to the reply at the top of the view. An edit or a reaction to a message that is no longer loaded changes nothing: the page comes from the server again when someone scrolls there.
- If the newest page is gone, the history no longer reaches the end. A new message does not connect to it and stays out; "New messages" appears and loads the end afresh instead of scrolling there, and whoever sends is taken there first. Without anything unread, "Jump to latest" appears in its place and does the same: scrolling there would load page by page. Either hands focus to the history when it goes, and what is loading at the bottom shows above it. At the bottom of what is loaded, the next page comes below what the person reads; the view follows only the end of the conversation, also when the jump took it there and what arrived is a message short. A thread behaves as it does when it opened at a linked reply (below).
- A history or a thread that nobody shows any more keeps one page, its newest 50 messages (proposed): there it opens again. What arrives for it afterwards is still added to it, as before, until the browser drops it five minutes after its view went. If it no longer reached the end, it keeps nothing and loads fresh. After an interruption it is dropped like everything nobody shows (next point).
- After every interruption of the connection and on `resync`, the client discards whatever nobody is currently showing and reloads everything visible. Excepted is what the browser computes itself or loads from the build (syntax highlighting, emoji data).
- The state of a thread (read state, whether one follows it) that nobody is currently showing is dropped on `threads.changed` instead of briefly counting as current the next time it is opened: from it the "New" divider would appear in the wrong place or not at all (proposed, M3).
- The history marks unread replies from the threads the person follows in the conversation (3.8, proposed v0.17): one list per conversation, loaded with all its pages when the history appears, because a thread with something unread can be on any of them. It reloads on `threads.changed` for one of the conversation's threads and after the person's own following, unfollowing and reading. If nobody is showing it, it is dropped instead, like the state of a thread, and likewise after an interruption, after the first `hello` and, for the conversations of a Space, on `conversations.changed`: whoever left a conversation follows nothing there any more. A list in view reloads at these moments too; on `conversations.changed` it counts as stale and reloads only after the Space's list, if that still contains its conversation, like the history: the person may have left and come back on another device. If the list is being fetched when it should reload, also for the first time, it loads again after that fetch: its answer may be from before; only after an interruption is a fetch in flight given up for a new one if the list already holds something, because it may hang with the old connection, while a first fetch cannot be replaced. If the history closes before such a fetch or reload is answered, the list is dropped as well: the request ends with the history, and what would stay is from before the change (limits: section 9). If loading the list fails, the history says so below itself and offers "Try again"; it does not pass the failure off as "nothing new". An answer that the person no longer belongs to the conversation (`forbidden`, `not_found`), which comes when the list reloads after an interruption or after its delay before the page has learned that they left on another device, is no such failure: they follow nothing there, nothing is marked, and the history goes once `conversations.changed` and the Space's list tell the page.
- The replies of a thread are a slice that grows in both directions, like the history (proposed, v0.17). The column appears only once the slice contains the spot where it opens: for a linked reply the client reads its sequence number from the message and fetches the page around it, as for a message in the history; near the end of the thread that is its newest page, and if the thread has grown so far before the answer that this page no longer holds the reply, the client asks once more, by the bound half a page behind the reply; a slice still in the cache that does not reach the end is replaced by the newest page when the thread opens without a link. A reply that arrives through an event while the slice ends before the end of the thread does not reload the slice: paging loads the rest. If the slice from the end that "Jump to latest" fetched is already a reply short when it arrives, the view goes to its end anyway and follows what paging adds. What a page of replies contains no longer waits in the thread's outbox, as in the history. A reply that waits to be sent or has failed shows at the end of what is loaded, also in a slice that stops before the end of the thread: the view goes to the end after sending, and if that fails too, the reply stays in reach with "Try again".
- On `conversations.changed`, the Space's list reloads, and after it every shown history of a conversation the list contains: the history may have loaded before the connection followed the conversation. If nobody is currently showing the list, it is dropped and loads fresh when the Space appears again; the Space's histories count as stale and load the next time they are shown. This also applies to a fetch still in flight at that moment: after it, the query counts as stale.
- A response that is older than what the cache has learned since it was fetched does not overwrite it: the client remembers the state before the fetch, and whatever arrives during a fetch makes the query count as stale afterwards. If something arrives that cannot be written where it belongs, because nothing is stored yet (an edit to a history that is loading for the first time) or what is stored does not show it (a new name of a member whom a page being fetched shows for the first time), the cache notes this next to the query; this is the only place where the client keeps track of something besides the server data (proposed). The client does not update the list of a Space that nobody is currently showing but discards it; that Space's counter counts new messages itself and is fetched again when something happens there that cannot be recomputed (one's own reply from another device, a changed or deleted channel). Since M4 this also applies to every message in a Space in which the member has muted conversations (`mutedCount`, 5.7): without the list, the browser does not know whether the message counts and therefore asks, batched and at most once per second.
- If a conversation in a Space's list becomes muted or unmuted, the counters reload, whether one's own choice, an event or a fetch of the list brings the new state, and in any order: followed threads of a muted conversation do not count on the Space, and only the server computes that. For this, the client remembers per list which conversations it last showed as muted; that is the previous state, not a counter (proposed, M4).
- Sending is optimistic: the message appears in the history immediately with the client's ID, messages of a conversation go out one after the other, and a failure stays in place with "Try again". The retry carries the same ID, so that no second message is created if the first one arrived after all.
- Drafts and the last opened conversation per Space are kept in the browser, per account, and are deleted on sign-out.
- The number of pins in a conversation's header comes with the person's membership in the conversation (`membership.pinCount`). A pin event names the new number, and the client sets it in the list of the person's conversations instead of reloading the conversation; a list that nobody shows is dropped as for a new message. The list of pins reloads on such an event and after the person's own pinning; a listed message that is edited, reacted to, deleted or unpinned changes there as in the history. If pinning fails, the message, the list and the conversation reload. Unpinning has no answer: the client takes the pin off the message only if nothing newer about it has arrived meanwhile, because anybody may pin it again. An answer or event of a pod of the previous release names no pin and no number: the message counts as not pinned, and the button shows no number (proposed, v0.15).

### 5.13 Preparation for subdomains and custom domains

v1 has exactly one hostname for the application and paths of the form `/s/<slug>/…`. Later, a Space should be reachable under `<slug>.nacho.example` or a custom domain such as `chat.customer.example`. So that this becomes an extension and not a rebuild, the following applies from v1 on:

1. **The slug is a DNS name** with a list of reserved names (3.2).
2. **One place determines the Space of a request.** The server and the client each have exactly one function for this. Today it reads the path, later also the hostname.
3. **Nobody assembles URLs by hand.** The server builds links for emails and notifications through a single function; the client links only through the router. If a Space changes its address, one place changes.
4. **The API knows only Space IDs** (5.7) and is not affected by the address.
5. **The session cookie applies to exactly one hostname**, never to a whole domain. A cookie for `*.nacho.example` would hand every Space the cookie of all the others.
6. **Allowed origins come from a function**, not from a constant: for the CSRF check, the WebSocket handshake and the CORS configuration of object storage (since M4 `api` registers them on the bucket, 5.10). Today it returns one value.

What comes later, without v1 standing in the way:

- A table that maps hostnames to Spaces, with proof of domain ownership through a DNS record.
- Certificates: a wildcard certificate for subdomains; for custom domains, one certificate per domain through cert-manager.
- Sign-in on other hostnames: Keycloak continues to know only the main hostname. A Space under a custom domain sends the browser there to sign in and gets back a single-use, short-lived code that it exchanges for a session cookie of its own. The `sessions` table already supports this: several cookies per account are already the normal case today (several devices).
- Switching between Spaces on different hostnames is then a page change instead of a switch within the client. The counters of the other Spaces still come over the one WebSocket connection.

**Worker for long texts** (proposed, M5). How long the parser takes for a text cannot be limited on the page: it runs until it is done. Texts over 1000 characters are therefore parsed by a web worker (`src/lib/markdown-worker.ts`), one after the other; it measures the time and reports it with the result, and `src/lib/markdown-reader.ts` accepts only what was parsed within 50 ms (3.7). If the worker does not answer after 250 ms, the page terminates it, the text is shown as plain text, and a new worker parses the rest. If none can be started, all long texts are shown as plain text. The worker is part of the bundle and, like every script under `assets/`, gets the CSP `default-src 'none'`: what it parses can load nothing and call nothing. Otherwise micromark resolves named character references (`&amp;`) in the browser through `document`, which does not exist in the worker; the build therefore uses the version of `decode-named-character-reference` with its own table everywhere (`vite.config.ts`), a good 10 KB more after compression. Summaries of other people's texts (list of threads) do not parse a long text themselves and take what the worker already knows.

**Service worker** (proposed, M4). The client has a service worker (`public/sw.js`), solely for notifications (3.14): it shows them after a push and for what open pages hand it, marks one as read on its action, and opens the application on click. It is the only place that shows a notification, so that several tabs show one (since v0.22). Since v0.26 it also sets the number on the app's icon after a push (3.16). It caches nothing, answers no fetch of the page and holds no application data; its only state is which notifications this device knows and which account they belong to: identifiers and timestamps, nothing from a message (3.14). Since v0.26 it also remembers whether it has put a number on the app's icon: sign-out and another account take away only that number. The page clears the icon in both cases anyway: on sign-out, and when it starts for another account than the one before at the device. It is plain JavaScript without a build step and without a library, so that it changes independently of the bundle and a new version replaces the old one immediately; the page and the worker change together, and each still understands the other of the previous build: the worker accepts what such a page reports, and a page whose request the worker does not confirm at once has the browser fetch the current worker (3.14). `api` serves it without caching and with a CSP of its own that allows it only calls to its own origin and images from there (the writer's picture and the badge of a notification). The page talks to it and to the browser's notifications in one place (`src/lib/browser-notifications.ts`).

**Manifest and icons** (proposed, v0.26). `public/manifest.webmanifest`, the icons next to it and the values of `theme-color` in `index.html` come from `scripts/app-manifest.mjs`. It draws the logo (`public/favicon.svg`) without a library and reads exactly the part of SVG the logo uses: straight paths with round joins and circles; anything else stops it. The colors are the token `--background`, converted from OKLCH. `npm run lint` fails if a file no longer matches what the script writes; for the icons the pixels count, not the bytes of the compression. A maskable icon keeps the logo within the circle that every mask leaves, the icon for iOS (`apple-touch-icon.png`) has an opaque background, because iOS fills transparency with black. `api` reads the manifest at start, puts `appName` (7.1) in place of name and short name if the installation sets one, and serves it as `application/manifest+json` with `no-cache` and an entity tag; without a manifest that names the app it does not start. The document's CSP names `manifest-src 'self'`. The offer to install and the display mode are read only in `src/lib/browser-install.ts`; which way applies (`installWay`) is a rule without the browser in `src/lib/install.ts`.

## 6. Technology choices

| Area | Choice | Reasoning |
|---|---|---|
| Backend | Go | See 6.1 |
| Database access | SQL with generated, typed Go code (sqlc on pgx) | Written-out queries fit row-level security; no ORM that hides filters |
| Web client | React, TypeScript, Vite, TanStack | See 5.12 |
| Database | PostgreSQL, run with CloudNativePG | Row-level security, full-text search, job queue: one system for everything persistent. The operator provides a replica, continuous backup and point-in-time restore (7.4) |
| Event distribution, presence | NATS | Built for exactly this task: subjects with wildcards fit the tenant scheme, and a cluster of three equal nodes has no primary node as a bottleneck. Presence lives in the NATS key-value store (JetStream), in memory only and on all nodes; NATS therefore needs no volumes. JetStream serves this purpose alone: events remain plain publish/subscribe |
| Rate limits | PostgreSQL, pod memory, Traefik middleware at the Ingress | No separate store; see 5.7 |
| Jobs | River in PostgreSQL | Job and domain change in one transaction |
| Object storage | S3 interface, RustFS in the cluster | The application uses only the S3 interface (7.4); checked for production in M5 with a failure test, as a distributed setup of four pods (10, question 2). The application talks to it without an SDK (5.10) |
| Virus scan | ClamAV | Widely used free scanner with a network service |
| Identity provider | Keycloak with theme and keycloak-config-cli | Without SPI; see 5.3 |
| Routing | Ingress or Gateway API (`HTTPRoute`); Traefik locally and in the hosted service (7.1, 7.6) | Any Ingress controller or Gateway API implementation works; the chart sets up the limit before sign-in only for Traefik (7.1). Traefik handles WebSockets without special configuration |
| Packaging, delivery | Helm chart under `.infra/`, published with every release (7.6); ArgoCD for the hosted service | One chart for every installation (7.6); with ArgoCD the desired state lives in Git |
| Secrets | External Secrets with OpenBao in the hosted service, optional for other installations | Secrets stay out of Git and the chart |
| Observability | OpenTelemetry, metrics, alert rules, dashboards | Nacho brings no stack of its own (4.4) |
| Tasks | Taskfile (`task up`, `task check`) | One entry point for local and CI tasks |

**Versions**, set with M0. The exact versions are in `apps/server/go.mod`, the `package-lock.json` files, `.infra/Chart.yaml`, `.infra/values.yaml` and `Taskfile.yml`.

| Component | Version |
|---|---|
| Go | 1.27 |
| Node, TypeScript | 22 from 22.18 on (the unit tests load TypeScript directly), 5.9 (TypeScript 7 is not yet compatible with `openapi-typescript`) |
| React, Vite, Tailwind CSS, Biome | 19, 8, 4, 2 |
| PostgreSQL, CloudNativePG | 18, 1.30; an external PostgreSQL needs at least 17, UTF-8 and ICU, tested is 18 (7.6) |
| NATS | 2.15 |
| Keycloak, keycloak-config-cli | 26.8, 6.6; an existing Keycloak from 26.8.2 on (5.3) |
| Kubernetes | kind locally with 1.36; the chart is validated against 1.34 and 1.36 (7.6) |
| Traefik | 3.8 |
| RustFS | 1.0 |
| ClamAV | 1.5 (since M5) |
| Barman Cloud plugin, cert-manager, rclone | 0.16, 1.21, 1.71 (since M5) |
| Prometheus, only `promtool` | 3.16 (since M5) |

**Added during implementation** and not yet named above:

| Task | Tool | Reasoning |
|---|---|---|
| Go interfaces from the API description | oapi-codegen | Generates the server interface and types for `net/http` from the standard library; no web framework |
| Schema migrations | goose | SQL files embedded in the program; runs as the `migrate` command before every role |
| OIDC | go-oidc with `x/oauth2` | Verifies ID tokens and keys; the flow itself remains our own code |
| WebSocket | coder/websocket | Context-based, without further dependencies |
| Server linting | golangci-lint | Bundles the usual checks for Go |
| Traces | OpenTelemetry for Go: `otel`, `otel/sdk` and the exporter for OTLP over HTTP | The standard that Tempo and every collector accept. The spans for requests, queries and jobs are our own code instead of the instrumentations from `contrib`, which would record path, query and SQL; gRPC and protobuf still come with the exporter as indirect dependencies (4.4, M5) |
| Load tests | A dedicated program `nacho-load` in Go, built from the server's building blocks (`coder/websocket`, `pgx`, the generated API types) | Measures exactly what 4.1 requires: delivery down to every connection and the notifications; tools like k6 measure responses, not when an event has reached all recipients. No new dependency (4.1, M5) |
| Checking alert rules | promtool from the Prometheus image, only in `task check` and CI | Checks rules and plays through cases the way Prometheus evaluates them; it gets the dashboard's expressions as rules (4.4, M5) |
| Validating the rendered chart | kubeconform 0.8 from its image (Apache-2.0), only in `task check` and CI, with the schemas of Kubernetes and, for the custom resources, those of the CRDs catalog by Datree, both from a fixed commit | Checks every manifest of every set of values against the API of a Kubernetes version without a cluster (7.5) |
| Signing releases | cosign (Sigstore, Apache-2.0), only in the release workflow | Signs images, chart and JARs with the identity of the workflow at GitHub, without a key that would need keeping (7.6) |
| Images for amd64 and arm64 | Docker Buildx with QEMU, only in the release workflow | The Go server and the web client are built on the runner's platform and only the result per platform; QEMU runs only the steps of the image that need the target platform (7.6) |
| Browser tests | Playwright | Isolated browser contexts per person |
| Local mailbox | Mailpit | Accepts every email and has an API for the tests; part of `dev/manifests/`, not of the chart (7.2) |
| Metrics | prometheus/client_golang | The library for the format that the observability stack collects (4.4) |
| IDs | google/uuid | UUIDv7, sortable by time, for primary keys |
| Concurrency | `x/sync` | `errgroup` for the servers of a role, `singleflight` for refreshing a token |
| Reading YAML, only in tests and scripts | `go.yaml.in/yaml`, `yaml` in the web client | Checking that the code and the API description name the same error codes and open operations |
| Component classes in the web client | clsx, tailwind-merge, class-variance-authority | Come with the shadcn components: `cn` combines classes and resolves conflicts, `cva` describes the variants of a component |
| Input validation in the web client | zod | For everything that comes from outside and has no generated type: the URL's search parameters and the configuration in the HTML |
| Component behavior in the web client | radix-ui | Comes with the shadcn components: dialog, menu and switch with keyboard operation and ARIA |
| Captcha | ALTCHA: extension `keycloak-altcha` and widget `altcha` in the Keycloak image | Self-hosted, without calls to third parties; choice, versions and review in 5.3 |
| Web Push | Standard library (`crypto/ecdsa`, `net/http`) | A push without payload needs only a signed token; nothing is encrypted, and encryption alone would be the reason for a library (5.9, M4). No new dependency |
| Database backup | Barman Cloud plugin of CloudNativePG, with cert-manager for it | The way CloudNativePG intends for backups to S3; the built-in Barman integration is deprecated there. cert-manager issues the certificates between operator and plugin. Both belong to the cluster, not to the chart (7.1, 7.4, M5) |
| File backup, copy to outside the cluster | rclone, as an image | Syncs S3 storage, checks afterwards and encrypts the target outside the cluster (`crypt`); no code of our own (7.4, M5) |
| `kubectl` for the restore rehearsal | Image `alpine/kubectl`, only the binary from it | The rehearsal runs in the PostgreSQL image for `psql`; `kubectl` is missing there (7.4, M5) |
| Virus scan | Standard library (`net`) | The `clamd` protocol is a command and chunks prefixed with their length; that needs no library (5.10, M5) |
| Thumbnails | `x/image` | High-quality scaling (`draw`) and reading WebP; the standard library lacks both. It reads and writes PNG, JPEG and GIF itself. No cgo, no C library in the image (M4). The server also uses it to convert avatars and Space icons |

The rule "new dependencies only with a decision in the specification" refers to these two tables and, for the web client, to the table in 5.12: whatever a role or the client includes directly is listed in one of these three places. Every such library has a license compatible with the Apache License 2.0: permissive (MIT, BSD, ISC, Apache) or copyleft limited to its own files (MPL-2.0, as River); no GPL, AGPL or SSPL.

**Migrations** run in the init container of every pod under a lock in the database; whoever comes first migrates, the others wait. While a migration is running, no new pod starts, not even one of the previous release. Migrations therefore stay short: anything that can take minutes (an index on a large table, rewriting data) does not run there but as a job of `worker`.

### 6.1 Go or Rust

Decided: Go.

The load of this system consists of waiting: holding connections, passing on events, waiting for the database and NATS. In this profile, the database and the fan-out design determine throughput, not the language.

| | Go | Rust |
|---|---|---|
| Model for many connections | One goroutine per connection, simple to write and to read | async with Tokio, powerful, but with more pitfalls |
| Memory per connection | On the order of a few tens of kilobytes; measured in the pod at about 120 KB including the garbage collector's headroom (4.1) | Significantly less |
| Latency spikes | Short GC pauses, not critical for chat | No GC pauses |
| Build time | Seconds; important for the loop of change, build, roll out to kind | Noticeably longer |
| Ecosystem | NATS and the Kubernetes tools are written in Go; mature libraries for PostgreSQL, OIDC and jobs | Good libraries (axum, sqlx), smaller selection |
| Type system | Simple | Stronger, events can be modeled exactly as enums |
| Speed for business logic | High | Lower; and business logic is the bulk of the code |

Rust wins where the memory and latency spikes of the connection service determine the costs, that is, at hundreds of thousands to millions of concurrent connections. The decision is reversible: `realtime` has only two interfaces, the WebSocket protocol and the NATS subjects. This one role can later be rewritten in Rust without touching the rest.

## 7. Deployment

### 7.1 Components in the cluster

An installation runs in a namespace of its own, whose name it chooses; the hosted service uses `nacho`. With the NetworkPolicies on (below), their default rule closes every pod in it, not only those of Nacho. The chart derives the names of its resources from the Helm release (since v0.13): `<prefix>-…`, where the prefix is the release name if it contains `nacho`, otherwise `<release>-nacho`, or `fullnameOverride`; at most 30 characters, so that the names derived from it stay within the limits of Kubernetes. This document names them as for the release `nacho`, which the local cluster and the hosted service use: `nacho-api` and so on. The selectors of all workloads carry the release as `app.kubernetes.io/instance`.

- Application: deployments `api`, `realtime`, `worker`. The web client is included as static files in the same image and is served by `api`.
- Autoscaling: `api` by CPU, `realtime` by connection count, `worker` by job backlog. In the chart since M2 for `api` and `realtime`, since M4 for `worker`, to be switched on per role (`autoscaling`) and off locally (proposed):
  - `api` scales by the utilization of the requested CPU.
  - `realtime` scales by CPU and, if the cluster offers the metric `nacho_realtime_connections` per pod, by the number of open connections per pod. This needs an adapter for custom metrics (such as prometheus-adapter); it belongs to the cluster's observability stack, not to the chart. Without it, scaling stays with CPU, and the minimum number of pods must suffice for all connections with `realtime.maxConnections` per pod (5.8). The target per pod is below this limit; in the production example 2000 at 5000 (proposed, M5).
  - `realtime` scales down slowly: after ten quiet minutes at the earliest and one pod every two minutes, because every pod that goes away makes its clients move (5.8).
  - With autoscaling, the deployment no longer contains a number of pods, so that a rollout does not reset it.
  - `worker` scales by CPU and, if the cluster offers `nacho_jobs_waiting` (5.9) as an external metric, by the backlog: the number of waiting jobs divided by the number of pods (`autoscaling.worker.targetWaitingJobs`; 0 leaves out the metric). CPU shows the jobs that compute (thumbnails, search index); jobs that wait for a push service or the mail server show up only in the backlog.
  - The backlog applies to the whole queue, not to one pod; that is why it is an external metric (`external.metrics.k8s.io`) for the autoscaler and not a per-pod one. The adapter for it (such as prometheus-adapter) belongs, like the one for `realtime`, to the observability stack. Its rule returns one number for the namespace: per queue the highest value among the pods, summed over the queues, for example `sum(max by (queue) (nacho_jobs_waiting))`. If it summed the pods, the value would grow with every new pod, and the role would scale up to its maximum.
  - If the metric is missing, because the adapter is missing or the database does not respond, the autoscaler removes no pods and otherwise scales by CPU.
- PodDisruptionBudgets, NetworkPolicies and spreading across nodes for all roles.
- NetworkPolicies in detail (proposed, M5; `networkPolicies`):
  - Only what a rule allows gets into the namespace. `api` and `realtime` accept HTTP only from the Ingress controller; the internal port of `api` is reached by Keycloak (back channel, 5.3; an existing one from the namespace and pods in `keycloak.external.namespaceSelector` and `podSelector`) and Prometheus, that of the other roles only by Prometheus. The solver that cert-manager creates in the namespace for HTTP-01 is reached by the Ingress controller.
  - PostgreSQL is reached by the three roles, whose migrations run in the same pod, and by the bundled Keycloak; the instances reach each other for replication, the operator reaches each instance for its status. NATS is reached by the three roles, the nodes reach each other. The object storage is reached by `api`, `worker` and, through the Ingress, the browsers; `clamd` only by `worker`; Keycloak by the Ingress controller, keycloak-config-cli and `worker` for the Admin API (5.3).
  - The backup storage is reached only by the PostgreSQL instances, those of the copy from the rehearsal, the job that creates the buckets and the two syncs; not by the application. In addition, the file sync reads the file object storage, and the rehearsal reaches PostgreSQL for its mark; its copy is reached only by the rehearsal and the operator (7.4).
  - Outgoing traffic is restricted only for `clamd`: to DNS and HTTPS to the internet for the signatures, never into private networks; with the test signature, to nothing. The roles and Keycloak talk to services whose addresses change and which a NetworkPolicy knows only as an address range: push services, mail servers, Google and Microsoft, Keycloak via its public name. A limit by name needs a network plugin that supports it; that is not standard.
  - Where the Ingress controller, Prometheus and the CloudNativePG operator run is set by one selector each for their namespace; the defaults are `traefik`, `monitoring` and `cnpg-system`. The kubelet's probes bypass the rules.
  - This is checked in the local cluster, whose network plugin enforces NetworkPolicies: `task test:network` starts short-lived pods with the labels of one role each and expects open or closed for every component; CI runs it after `task up`.
- Pod Security "restricted" (proposed, M5): the namespace carries `pod-security.kubernetes.io/enforce=restricted`. The label is set by whoever creates the namespace, locally `task up`; the chart does not create its namespace. All pods of the chart meet it, including NATS: without root, without privileges, with a read-only file system and a small ephemeral `/tmp` that JetStream requires even though it stores nothing in it.
- Data stores, in the cluster by default and each replaceable by an external service (`postgres.enabled`, `objectStore.enabled`, `backup.store.enabled`): PostgreSQL (databases `nacho` and, with the bundled Keycloak, `keycloak`), object storage for files, separate object storage for backups.
- Object storage for files (proposed, M4): one bucket (`objectStore.bucket`, default `nacho`) that `api` creates and sets up for uploads from the browser (5.10). Besides the files of the Spaces (`spaces/<Space>/…`), it holds the marks of deleted accounts (`deleted-accounts/`, 7.4) and, since v0.15, the files of the web client of every build of the last 90 days, by periods of 30 days (`web/assets/<period>/`, 5.12); neither belongs to a Space or counts toward a quota. `api` and `worker` reach it in the cluster, browsers under `files.nacho.example`; the Ingress there forwards only the bucket's path, everything else on the storage stays in the cluster. The Ingress controller must let requests of up to 100 MiB through and give them time: by default, Traefik aborts reading a request after 60 seconds (`readTimeout` of the entrypoint), so locally the limit is set to 15 minutes, as long as an upload URL is valid. With `objectStore.enabled=false`, the application uses an S3 service outside the chart (`objectStore.external`): it must address buckets by path and support conditional writes (it rejects `PUT` with `If-None-Match: *` with `412` if the object already exists; AWS S3, Cloudflare R2, MinIO, Ceph and RustFS offer this) and, since v0.15, show every write in the next list, as AWS S3 guarantees (5.12). Its endpoint (`objectStore.external.endpoint`) is `https` unless the service runs in the same cluster: what `api` reads from it for another build runs as a script (4.2). The chart accepts `http` for the case in the cluster and cannot tell the two apart (proposed, v0.15); the operating team creates the bucket there and allows the application's origin `PUT` with the headers `content-type` and `if-none-match` in its CORS rules.
- Distributed setup (proposed, M5): by default, the storage is one pod with one volume. With `objectStore.replicas` from 4 to 16, RustFS spreads every object across all pods with erasure coding. If one fails, the distributed setup keeps reading and writing; if two of four are missing, it only reads (10, question 2). The pods run on different nodes (`objectStore.separateNodes`, only attempted locally) and find each other through a headless service. A PodDisruptionBudget lets only one go at a time. The number applies from the first installation: one pod does not become a distributed setup, nor a distributed setup a larger one, without moving the files. In a distributed setup, RustFS itself provides the redundancy; the cluster does not need to replicate its volumes again.
- NATS with three nodes, without volumes. Since M3 with JetStream, in memory only (at most 256 MiB per node) and only for presence (5.8); `realtime` learns the number of nodes (`NACHO_NATS_REPLICAS`) and spreads the storage across all of them. A NATS outside the chart needs the same. Per node, 384 MiB requested and 768 MiB as the limit, with `GOMEMLIMIT` below it, spread across the cluster's nodes (proposed, M5).
- Web Push (proposed, M4): with `push.enabled` (default: on), `api` and `worker` get the private key from a dedicated secret; `api` gives browsers the public key derived from it, `worker` signs with it (5.9). The key stays for as long as the environment exists: with a new one, all browsers must subscribe again, which they do the next time the application is opened. `worker` calls the browsers' push services on the internet over HTTPS; `push.extraHosts` allows further ones, locally a name for the browser tests under which nobody answers. Without `push.enabled`, there is no Web Push and no secret for it.
- Keycloak, bundled by default (`keycloak.enabled`); an existing one instead (`keycloak.external`, 5.3).
- ClamAV (since M5, proposed): `clamd` with `freshclam` in the same pod as a separate deployment behind the service `nacho-clamd` (port 3310), by default with two replicas, 2 GiB requested and 4 GiB as the limit. Autoscaling by CPU is prepared (`autoscaling.clamd`) and off: every new pod first spends a minute loading signatures. `worker` gets the address as `NACHO_CLAMD_ADDRESS` (5.10).
- Email: Keycloak and `worker` send through the same SMTP server. It is configured once in the chart (`smtp`), with sender, type of encryption and a secret for authentication.
- The internal port of `api` (9090) is reachable in the cluster as the second port of the service, so that Keycloak can report ended sessions (5.3). The Ingress forwards only the public port.
- Hostnames: `app.nacho.example` (application), `auth.nacho.example` (Keycloak), `files.nacho.example` (object storage for uploads and downloads). Every installation sets its own; the domain of the hosted service is open (10).
- The app's name (`appName`, proposed, v0.26): empty by default, and then the product name applies. `api` gets it as `NACHO_APP_NAME` and writes it into the manifest and into the public configuration (3.16, 5.12); one line of at most 40 characters without spaces at either end, checked by the values schema and at the start of `api`.
- Keycloak exposes only the application's realm and the files of its pages. The admin console and the other realms, `master` and whatever an admin creates, are forwarded by the Ingress only with `keycloak.exposeAdmin`, which is set locally (proposed, M5). The browser tests create a realm there as a stand-in for Google and Microsoft.
- Routing (since v0.13): with `ingress.enabled` (default), Ingresses of the class `ingress.className`, with TLS from `ingress.tlsSecrets`; with `gateway.enabled` instead, HTTPRoutes attached to the Gateways in `gateway.parentRefs`, which belong to the cluster and terminate TLS at their listeners. Both at once the chart refuses. The routes are the same either way: the application with `/ws` to `realtime`, Keycloak's realm and the files of its pages, the bucket's path on the object storage.
- Limit per IP address before sign-in (since M5, proposed): with `signInRateLimit.enabled` (default: on), the chart creates a Traefik middleware and attaches it to the routes of Keycloak and of the application's `/auth/` (5.7): as an annotation of the Ingress or as a filter (`ExtensionRef`) of the HTTPRoute. It requires Traefik; with another controller it is switched off and set up there. If a proxy in front of Traefik passes the address only in `X-Forwarded-For`, `ipDepth` says how many there are; otherwise all requests count for the proxy's address. A layer 4 load balancer writes no header: through it, Traefik sees the sender's address only with `externalTrafficPolicy: Local` on its service or with the PROXY protocol, otherwise that of a node, and everyone shares a few limits. If `ingress.annotations` already names middlewares, the chart appends the limit after them. `api.rateLimitFactor` multiplies the limits of the frequent actions; in production it stays 1.

Required and not part of the chart: an Ingress controller or a Gateway API implementation with a Gateway, an SMTP server and the secrets the chart names (below); with the bundled PostgreSQL the CloudNativePG operator, for its backup also the Barman Cloud plugin, which needs cert-manager (since M5); for autoscaling the metrics-server. The hosted service also uses External Secrets with OpenBao, ArgoCD and an observability stack; for other installations they are optional (7.6). Before anything is installed, the chart checks that the cluster offers the APIs of what the values switch on (`checkAPIs`, 7.6), and a values schema (`.infra/values.schema.json`) rejects unknown keys and contradicting settings.

Secrets that the chart expects and does not create itself; locally, `dev/manifests/secrets.yaml` creates them with fixed development values (7.2): the credentials for PostgreSQL, the Keycloak client and admin, the keys for sessions, the credentials for the SMTP server, the credentials for the object storage, since M1 the captcha key, since M4 the key for Web Push (if switched on), since M5 the credentials for the backup storage and, if switched on, credentials and keys for the copy outside the cluster, and, if switched on, the client secrets of Google and Microsoft. The names are under `secrets` in `.infra/values.yaml`; empty, they are `<prefix>-<name>`, for example `nacho-app`.

With `externalSecrets.enabled`, the chart creates them through External Secrets (proposed, M5): per secret one ExternalSecret that takes over all fields of the entry `<prefix>/<secret name>` from the store `externalSecrets.storeRef`, by default `nacho/nacho-app` and so on from the ClusterSecretStore `openbao`. Only the secrets that the other switches need are created, for example the one for SMTP only with `smtp.auth`. The store that talks to OpenBao belongs to the cluster. A new value in OpenBao reaches the secret after `refreshInterval` (one hour) and the pods only at their next start. Which entries with which fields, how they are created and what to watch for when rotating a key is in `docs/operations.md`; also there, an example of the values of a production environment (`docs/values.production.yaml`), which `task chart:check` checks as well.

### 7.2 Locally with kind

Nothing speaks against kind. It starts quickly, runs in CI just as on the laptop and can simulate several nodes, which is useful for testing rollouts and pod failures. For Nacho, kind is a better choice than Docker Compose, because closing connections during a rollout, scaling `realtime` and NetworkPolicies are core to the product and can be checked only in a cluster.

- The same Helm chart as in production with its own values file.
- `task up` creates the cluster, installs the required components in a slim form and rolls everything out; `task web` starts the Vite server on the host with hot reload against the running cluster.
- `task deploy` builds the images, loads them into the cluster and rolls out. Every image carries a tag derived from the content of its sources; what has not changed is neither rebuilt nor restarted. Tilt, which rebuilds on every change by itself, is not set up yet (9).
- All data stores run in the cluster, as in production, only with one instance each. Backup and restore can therefore be rehearsed locally and in CI (`task test:restore`). `task test:rollout` checks that browsers of two builds load their files through a rollout (5.12). The distributed setup of the object storage is checked by `task test:object-store-failover` without a cluster, with four containers in Docker (10, question 2).
- Emails land in a local mailbox (Mailpit). It and the Secrets with fixed development values are not part of the chart: `task deploy` applies them from `dev/manifests/` before the chart.
- Local hostnames with TLS from a local certificate authority (mkcert), so that cookies and OIDC behave as in production: `app.nacho.localhost`, `auth.nacho.localhost`, `files.nacho.localhost` and `mail.nacho.localhost`, all on port 8443. Every browser resolves names under `localhost` to the local machine without an entry in `/etc/hosts`; port 443 is often taken on development machines.
- All tasks work with a dedicated kubeconfig under `dev/.local/` and reach no other cluster: `kubectl` and `helm` get the file and the context as arguments on every call, regardless of what the shell currently points to.
- No observability stack by default; it can be switched on when needed. ClamAV has been running along since M5, but only with the signature of the EICAR test file (5.10): the real signatures would need several gigabytes and a minute on every start (proposed).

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
| Observability | off | on |
| Virus scan | only the signature of the EICAR test file | ClamAV signatures, updated every two hours |
| Rate limits | frequent actions with twentyfold headroom, per IP address 100 requests per second with a burst of 400: the browser tests all come from one address | as in 5.7 |

### 7.4 Data storage in the cluster, backup and restore

This applies to every installation that runs the data stores of the chart, the hosted service among them. Whoever replaces a data store with an external service backs it up there.

**What lives where.**

| Data | System | Backup |
|---|---|---|
| Application data; logins, passwords and second factors in Keycloak | PostgreSQL with CloudNativePG: one primary, one replica, two databases | Write-ahead log continuously, full backup daily, both to the backup object storage. Restore to any point in time within the last 30 days |
| Uploaded files | Object storage | Daily sync to the backup object storage; deleted objects are kept for 30 days |
| Events, presence | NATS, in memory only | None. A restart clears it without consequences |
| Configuration and secrets | Git and OpenBao | Outside this project |

Running PostgreSQL as a plain StatefulSet with backups by dump is not enough here: a dump loses everything since the last run, and the target is at most 5 minutes. Continuous backup of the write-ahead log achieves that; a segment is closed and written out at least every 5 minutes.

**The backup object storage is a separate instance** with its own volumes on different nodes than the file object storage and the database. That way the backup survives the loss of the database volumes and the loss of the file storage. A distributed setup for the files survives the loss of a node on its own; the backup may run next to one of its pods, otherwise the cluster would need a fifth node (proposed, M5).

**The limit of this setup.** Data and backup are in the same cluster. An operating error, a broken database or a lost volume are covered; the loss of the cluster or its storage system is not. Before the first paying customer, a copy outside the cluster is therefore needed. It is the same sync with a second target: any S3 endpoint, configured in the chart. Whatever leaves the cluster is encrypted beforehand. The path there has been in the chart since M5; where it goes is open (10).

**Database and files match after a restore.** An object is never overwritten and is permanently removed only 30 days after deletion. A database that is reset to a point in time within the last 30 days therefore finds every file it references. If the backup is kept longer (`backup.retentionDays` above 30), the objects that the file storage has already removed since that point in time are in the backup among the vanished ones; the operations guide brings them back (proposed, M5).

**Restore is rehearsed.** A weekly job restores the latest backup into a throwaway database, checks it and measures the duration against the target of one hour. If it fails or a backup is missing, there is an alert (4.4).

**In detail** (proposed, M5; `backup` in `.infra/values.yaml`, `templates/backup.yaml`):

- *Storage.* The chart brings its own RustFS (`nacho-backup-store`), with its own volume and its own credentials. It does not run on the node of the database or of the file storage: in production the chart requires this (`backup.store.separateNodes: required`), locally with one node it only tries. In the cluster, the backup lives on volumes like the data itself and is encrypted the same way (4.3). The buckets `nacho-db` and `nacho-files` are created by a job after every installation and every upgrade: neither PostgreSQL nor rclone writes into one that is missing. With `backup.store.enabled=false`, the backup goes to an S3 service outside the chart; the operating team creates the buckets there.
- *Database.* CloudNativePG backs up to `nacho-db` through the Barman Cloud plugin: the WAL continuously, a segment at least every five minutes (`archive_timeout`), a full backup every night at 2 a.m., both compressed. Whatever can no longer restore a point in time within the last 30 days is deleted by the plugin. The first full backup is made in the first night and not already at creation, because on a fresh installation the bucket might not exist yet at that point. Until then, the WAL alone is not a backup.
- *Files.* Every night at 2:30 a.m., rclone syncs the files bucket to `nacho-files/current` and then checks whether everything has arrived. That includes the files of the web client under `web/` (5.12), which belong to no Space: a few megabytes per build and period of 30 days, and after a restore of the file storage, tabs of older builds find their files again; without them, every running pod would put back those of its own build within the hour (proposed, v0.15). Whatever is no longer in the original is moved by the sync to `deleted/<day>`, and it stays there for 30 days. Because objects are never overwritten (5.10), comparing by size is enough.
- *Outside the cluster.* With `backup.offsite.enabled`, a job mirrors both buckets hourly to an S3 target outside the cluster, encrypted with rclone `crypt`: contents and names cannot be read there without the two keys from the secret `backupOffsite`, and the keys therefore also belong in a place outside the cluster. If the cluster is lost, at most the last hour is missing there. The target is a mirror: whatever goes away in the backup also goes away there. Protection against deletion at the target, such as an object lock, is set up there by the operating team. Locally, the target is a third bucket in the same storage, only to rehearse the path.
- *Rehearsal.* On Sundays at 4 a.m., a job sets a mark in the database, in a dedicated schema `nacho_restore_check` that the application does not know. It waits until the WAL with the mark is archived and creates a copy with one instance from the backup (`nacho-restore-copy`). The copy must carry the mark, have the schema at the same version as the original and, with the bundled Keycloak, contain its realm, all within one hour (`backup.restoreCheck.maxSeconds`). Afterwards the copy is removed, even if something fails; if it is left behind, the job fails as well. The alert is attached to the failed job. The rehearsal gets into the databases over the network with the logins of the migrations and of Keycloak. In the cluster, it may only read, change and delete its copy. It may create any cluster in the namespace, because RBAC checks no name on creation. The copy has a different name than the rehearsal: CloudNativePG creates a ServiceAccount, Role and RoleBinding under the name of each cluster and would otherwise overwrite those of the rehearsal.
- *Rebuild.* If the database is lost or wrong, the cluster `nacho-postgres` is created with `postgres.recovery` from the backup instead of empty, to a point in time (`targetTime`) or up to the end of the WAL. Databases, roles and Keycloak come along; CloudNativePG sets the passwords from the secrets. Afterwards it writes into a new folder of the bucket (`backup.serverName`, for example `nacho-postgres-2`), because only one cluster writes into a folder; the chart refuses the same name. The steps, also for the loss of the files or of the whole cluster, are in `docs/operations.md`. The rebuild has been rehearsed once locally as a copy next to the running cluster: state up to the point in time and not after, sign-in with all three logins, WAL and full backup in the new folder.
- *Deletions outlast the rebuild* (proposed, M5). Set to a point in time, the database has forgotten every account deletion after it, and the person would be back with everything, including at Keycloak. `account_delete` therefore first places an empty marker `deleted-accounts/<day of deletion>/<account ID>` in the file storage, which the rebuild does not reset. `account_deletions_redo` reads the markers when `worker` starts and every 15 minutes. It restarts every deletion whose account is back, without checking the address or the last owner again: the person asked for it. If, in the rebuilt state, the account is the last active owner of a Space, the Space remains without an owner, and the `worker` log names it. A marker goes after 90 days; that is why the chart allows at most 85 days for `backup.retentionDays`. If the file storage is also brought back from the backup, the markers since the last sync are missing.
- *Rehearsals locally and in CI.* `task test:restore` makes a full backup and starts one job each from the CronJobs for the files, for the copy outside the cluster and for the rehearsal. It fails if one of them fails or the copy is left behind. Most of the time, the rehearsal waits for PostgreSQL to hand over the segment with the mark, up to five minutes; the restore itself takes about one minute locally.

**Switching to managed services remains possible.** The application knows only one PostgreSQL connection and one S3 endpoint and uses nothing that a managed PostgreSQL or an S3 service does not offer. In the chart, every data store can be disabled individually and replaced by an external address. A switch is then a data migration and a change of values, not a change to the code. What is fixed is the name of the application's login, `nacho_app`: the migrations grant their privileges to it, and the roles start with no other. They also do not start if `nacho_app` is a superuser, may bypass row-level security, owns tables or is a member of a role for which one of these applies, for example after `grant nacho_migrate to nacho_app`: row-level security does not apply to the owner of a table and everyone who is a member of it.

### 7.5 CI/CD

- On every pull request: `task check` (formatting, linting, types, unit tests, comparison of the generated API types), integration tests against real PostgreSQL and NATS, tenant isolation tests.
- Before every PR, the review skill `nacho-review` runs in three passes (logic, context, scope), carried out by a subagent with fresh context.
- The API description is compared against the last release; a breaking change needs a correspondingly marked commit.
- End-to-end tests in the browser against a kind cluster in CI, with two signed-in people in separate browser contexts: on every build of `main` and manually for any branch, not on every pull request. One run occupies the self-hosted runner for about half an hour.
- Since v0.13, `task check` renders the chart with five sets of values (everything bundled, the local cluster, the example of a production environment, every data store external, an existing Keycloak with Gateway API and the cluster settings; the last two in `tests/chart/`) and validates every manifest with kubeconform against the Kubernetes API of the oldest and the newest supported version (`task chart:validate`); it also checks that `api`, `worker` and the realm receive `registration.domains` in lower case and without duplicates.
- Since v0.14, CI also installs the chart in kind clusters of their own, with the triggers of the browser tests: with every data store outside the chart (`task test:install:external`: PostgreSQL 17 with TLS and the logins of 7.4, NATS with JetStream on three nodes, an S3 service for files with the bucket and CORS rule of 7.1 and one for the backups, `clamd` with the test signature, in a namespace of their own; values `tests/chart/external.yaml`), with an existing Keycloak at the minimum and at the bundled version (`task test:install:keycloak`; values `tests/chart/existing-keycloak.yaml`, 5.3), and the bundled installation on the oldest supported Kubernetes (`task test:install:oldest`, 7.6). What a kind cluster cannot provide (Gateway API, a registry mirror, node pools and a priority class, External Secrets, the Prometheus operator), a file of the same name under `tests/chart/install/` switches back; that part stays checked by rendering only. A run fails if a pod does not become ready, if `task test:network` finds a path open that should be closed, or if a browser test fails: on the oldest Kubernetes all of them, otherwise a subset tagged in the tests (`@stores`: sign-in, a message between two people, upload with scan and thumbnail, search, export; `@keycloak`: registration with captcha, sign-out through the back channel, deleting an account and an email that needs the address from the admin API). All runs together occupy the self-hosted runner for about two and a half hours; a new build of `main` waits for the running one instead of cancelling it, and of the builds waiting only the newest runs. A commit to be tagged whose build was skipped that way gets a run of its own manually, on the tag.
- On every version tag `v<major>.<minor>.<patch>` (since v0.13, `.github/workflows/release.yml`): build the images for amd64 and arm64, the chart and the JARs for an existing Keycloak, sign them with cosign, publish them under `ghcr.io/u-nik/nacho-chat/` and attach the chart, the JARs, their signatures and checksums to a draft release. Before anything is built, the workflow checks that CI succeeded on the tagged commit with the browser tests and the installations above (since v0.14). The workflow uses its actions pinned to commits. Its notes are completed by hand before it is published: contract steps, the jobs they rely on and the supported Keycloak versions (7.6).
- The hosted service through ArgoCD: its desired state is in the repository of its environment (`docs/operations.md`); proposed: a private repository of the maintainer (7.6).

### 7.6 Self-hosting, hosted service and distribution

Confirmed: one chart for every installation, every data store replaceable by an external service, an existing Keycloak instead of the bundled one, in the same cluster and from the minimum version to the bundled one (5.3), names from the release, Gateway API besides Ingress, publishing to `ghcr.io` signed with cosign, releases may be skipped with the risks described under Upgrades and without a guard, no OpenShift for now. Everything else in this section is proposed.

**One chart for every installation.** Local development, the hosted service and self-hosted installations use the same chart from `.infra/`. The hosted service is an ordinary installation of the published chart; its values, its ArgoCD application and the paths of its secrets live in a private repository of the maintainer. This repository holds only the example of the values (`docs/values.production.yaml`).

**Published with every release:** the images `server` and `keycloak` and the chart as an OCI artifact, all under `ghcr.io/u-nik/nacho-chat/`, plus the theme and the captcha extension as JARs for an existing Keycloak (5.3). Images, chart and JARs are signed with cosign without a key of their own: the signature names the release workflow of this repository as its identity and is recorded in Sigstore's public transparency log; `docs/operations.md` shows how to verify it. Chart and application share one version number, following semantic versioning.

**Fits into existing clusters.**

- Resource names derive from the release name (since v0.13, 7.1). The chart creates no namespace.
- Every component can be switched off and replaced by an external service. Possible today: PostgreSQL (at least version 17 with UTF-8 encoding and ICU, because the migrations need `pg_c_utf8` and ICU collations; tested in CI with 17 and bundled with 18; with the logins from 7.4), object storage for files and for backups (any S3 service with the features in 7.1), NATS (with JetStream as in 7.1) and ClamAV. Keycloak as well, by an existing one (since v0.13, 5.3). SMTP is always external.
- Routing through Ingress with any controller, or through Gateway API (since v0.13, 7.1). The chart sets up the limit per IP address before sign-in (7.1) for Traefik; with other controllers, whoever runs the installation configures it there.
- Before installing, the chart checks that the APIs it needs exist (CloudNativePG and the Barman Cloud plugin when it runs PostgreSQL with backup, Traefik's middleware when it sets up the limit before sign-in, the Prometheus operator for PodMonitors and alert rules, External Secrets when it creates the secrets through it, the metrics-server for autoscaling) and names what is missing (since v0.13, `checkAPIs`). ArgoCD passes the APIs of the target cluster to Helm; whoever renders the chart without a cluster passes them with `--api-versions` or switches the check off.
- Secrets exist before the installation and are referenced by name (7.1). The chart generates none: ArgoCD renders the chart without access to the cluster and would generate new values on every sync.
- The settings existing clusters commonly need: node selection, tolerations, priority class, pod annotations and labels, a registry mirror for images (`imageRegistry`), a service account (since v0.13). A values schema checks the values before anything is installed.
- Whatever only the local cluster needs (Mailpit, the development secrets) is in `dev/manifests/`, not in the chart (since v0.13).

**Supported environments.** The Kubernetes minor versions maintained upstream when a release is cut; CI tests the oldest and the newest. `task check` validates the rendered chart against both (currently 1.34 and 1.36, `KUBERNETES_VERSIONS` in `Taskfile.yml`), and CI installs it on both with every browser test (since v0.14, 7.5); the node images of kind for them are in `Taskfile.yml` and `dev/kind-config.yaml`, and `task check` compares them with the versions. OpenShift is not supported for now.

**Upgrades.** Releases may be skipped: the migrations run every step since the installed release, in order. Expand/contract (AGENTS.md) keeps a rolling update seamless, and every stored format readable, only between consecutive releases. Whoever skips a release accepts the risks: pods of the old release may fail against the newer schema during the rollout; what only the skipped release would have converted can be lost or unreadable, such as data copied or filled in by a job, the arguments of jobs still waiting, or sessions; and a contract step that relies on such a job can fail, which stops the rollout in the init container until the data has been completed by hand. With an existing Keycloak and its version range (5.3), there may be no order in which both fit: the target release may require a Keycloak newer than the installed release supports. The release notes name the contract steps of every release and the jobs they rely on. A guard against skipping releases is deliberately not built.

**No operator.** Helm covers installation and upgrade; CloudNativePG and keycloak-config-cli cover the tasks after installation. An operator is reconsidered when the hosted service offers dedicated instances per customer.

**Guide for self-hosting.** The operations guide (`docs/operations.md`) is one for every installation (since v0.13): installing from the published chart, verifying signatures, prerequisites, existing clusters, an external PostgreSQL, an existing Keycloak, sizing and upgrades. The hosted service is one installation among them.

## 8. Repository layout

The root holds only these folders and the files that are started from there.

```
apps/server/     Go: roles api, realtime, worker; migrations; openapi/openapi.yaml
apps/web/        React client
apps/keycloak/   Image with theme (login pages, emails) and the captcha extension; both as JARs for an existing Keycloak
.infra/          Helm chart, including the Keycloak realm
dev/             local only: kind configuration, values, manifests and scripts for the local cluster and the test installations
tests/           Tests against the running stack; browser tests in tests/e2e/, sets of values in tests/chart/
docs/            Specification, domain documentation and operations guide with an example of the values
.claude/skills/  nacho-review: check before every PR, with the patterns flagged so far
.github/         CI and the release workflow
Taskfile.yml  README.md  LICENSE  AGENTS.md  CLAUDE.md  .dockerignore
```

## 9. Milestones

| # | Content | Result |
|---|---|---|
| M0 | Foundation: repository, kind, Taskfile, Ingress, PostgreSQL with CloudNativePG, NATS, object storage, Keycloak with realm and theme, CI | Registration and sign-in work locally end to end |
| M1 | Accounts, Google and Microsoft, choosing and integrating the captcha, Spaces, Space switcher, invitations, roles with multiple owners, tenant isolation with tests | Two people in two Spaces, cleanly separated |
| M2 | Channels with default channels, direct messages, messages in real time, read state | Usable chat |
| M3 | Threads, reactions, mentions, slash commands, presence, typing indicator | Chat that supports everyday collaboration |
| M4 | Files with scan status and lock, search, notifications | Scope of v1 complete |
| M5 | Hardening: virus scan with ClamAV, backup with a copy outside the cluster and rehearsed restore, rate limits, export and deletion, alert rules and dashboards, load tests, production environment of the hosted service | Ready for the first customers |

**State of M5.** Implemented and tested: the virus scan with ClamAV, the rate limits per account, member, Space and IP address, NetworkPolicies and Pod Security "restricted", the backup with a copy outside the cluster and rehearsed restore, deleting an account, emails to the address that Keycloak currently holds, access requests for the account and export of a Space, alert rules, dashboard and traces for the observability stack, secrets through External Secrets, rebuilding the database from the backup, an operations guide with the example of the values of a production environment, load tests up to 10,000 connections, the connection limit per `realtime` pod, server-side search in the member selection and in the "Written by" filter, collations from ICU, the bar for notifications, focus after its row disappears, a worker with a time limit for long texts, the object storage as a distributed setup with a failure test and account deletions that outlast a rebuild of the database.

Open or deliberately not in M5:

| Topic | Comes with |
|---|---|
| `clamd` with the ClamAV signatures (`clamav.signatures=official`) has not run in any cluster: locally, in CI and in the integration tests it knows only the EICAR test file. The image has been checked in a container as in the pod, under uid 1000 and with a read-only file system: the init container places the signatures, `freshclam` fetches newer ones, and the readiness check passes. `clamd` with all signatures has been started only outside the chart | First environment |
| An export that contains the files themselves, and one as a job that places a file in object storage and notifies by email: the web client holds the export in memory until it is saved, which reaches its limits for very large Spaces (3.15, 5.7) | When a customer needs it |
| Alert rules and dashboard have not run in any Prometheus or any Grafana, because there is no observability stack locally. Checked are the rules with `promtool` including cases, the dashboard's expressions for their form, the names and labels of the metrics in the local cluster and the templates with `helm lint`. Only operation will show whether the thresholds fit (4.4) | First environment with an observability stack; the thresholds in operation, because the load tests ran without Prometheus (4.1) |
| Traces have not gone to any Tempo: checked is that the spans arrive at a receiver in the test under `/v1/traces` and what they carry. Events through NATS, WebSocket messages and outgoing calls have no spans (4.4) | First environment with an observability stack; more spans when needed |
| There is no production environment: domain, cluster, OpenBao and the target of the copy outside the cluster are open (10). The ExternalSecrets are checked only against the External Secrets schema, not against OpenBao; the rules for prometheus-adapter in `docs/operations.md` are unchecked | First environment |
| After a rebuild of the database to a point in time, the deletions after it are undone as well, and nothing outside the database records which accounts they were (7.4) | Before the first customer, that is M5; done: a marker in object storage records every deletion, and `account_deletions_redo` restarts it after a rebuild (7.4) |
| Chart for existing clusters (7.6): an existing Keycloak, names from the release, Gateway API, checks of the required APIs, values schema, cluster settings, local-only parts moved to `dev/` | Before the first public release (10); done in v0.13. Since v0.14, CI installs the chart with external data stores and with an existing Keycloak at both ends of its versions (7.5) |
| Settings of an installation (3.17): registration and creating Spaces; Google and Microsoft are settings already | With the chart for existing clusters; done in v0.13, with the realm role `platform-admin` in the ID token (5.4). Plan limits with billing |
| Releases (7.5, 7.6): published images, chart and JARs, signing, tests with several sets of values and Kubernetes versions, the guide for self-hosting | With the first public release (10). Built in v0.13; since v0.14 a tag publishes only from a commit on which CI passed. No release has been cut yet, so publishing and signing have not run |
| The web client sets and removes the picture in a Space through routes that the server gets in the same release (v0.19, 3.1). During a rollout, a tab could reach a pod of the previous release, which does not know them yet. As long as there is no release, an old version never runs next to the new one | Before the first release; from then on the rule applies to every change |
| Translating everything outside the documentation that is still German (decision 30): code comments, texts of the API description, Taskfile, CI, scripts and check scripts with their messages, chart description, comments in the values and error messages, alert texts and the dashboard, titles of the browser and unit tests, error texts in the web client | Before the chart for existing clusters; done in v0.13 |
| The web client pins and lists pins with the routes of v0.15 in the release that brings them (AGENTS.md: only in the next release). A pod of the previous release answers them with `404 not_found`: the client reports that the message was not pinned or unpinned, and the list of pins shows the error with "Try again". Its answers and events name no `pinned` and no `pinCount`; the client takes the message as not pinned, also one in the list of pins, and shows the button without a number. A pinned message that such a pod deletes keeps its row in `pinned_messages`: it no longer counts anywhere and goes with its conversation, but nobody hears that the conversation has one pin less until it reloads (3.18, 5.6). As long as there is no release, an old version never runs next to the new one | Before the first release; from then on the rule applies to every change |
| The access request of an account does not list the threads it follows, with their read state (3.1) | When needed |
| The number of pins comes with each pin event as it stood after that change. Two pins in one conversation are put in a row by its lock, but `api` pods publish their events independently: if a later one overtakes an earlier one, the header shows the older number until the next pin or until the client reloads (5.8, 5.12) | Observe; a number per conversation that only grows would settle it |

**State of M4.** Implemented and tested: files on messages with upload directly to object storage, scan status and lock, thumbnails, quota and cleanup; search across messages and file names of a Space with filters, highlighting, search language per Space and its own view; notifications with the level per conversation, `/mute` and `/unmute`, in the browser, through Web Push and by email, with the switches in the profile; the application's emails in text and HTML; autoscaling of `worker` in the chart with the metric for the job backlog; account avatar and Space icon as images.

Deliberately not in M4, although described elsewhere:

| Topic | Comes with |
|---|---|
| The virus scan: the scan job clears every file, and on a finding the uploading person learns nothing (5.10) | M5, with ClamAV; done |
| Uploads, search, avatar and icon as images and the routes for level, push subscription and notifications have no brake yet (3.12, 5.7, 5.10) | M5, with the rate limits; done |
| Overriding display name and avatar per Space (3.1): so far the profile's name and picture apply in all Spaces | When needed; the display name could be overridden already, the picture is done in v0.19 |
| The search's "Author" filter loads the Space's whole member list, like the member selection for channels and direct messages (3.12) | M5, with the load tests; done: both search on the server |
| The preview of an invitation shows a Space's icon only as an emoji, not as an image: whoever is not yet a member does not get the image (3.4) | When needed; done in v0.18: the preview and the open invitations in the Space switcher show the picture (3.4, 5.10) |
| The web client reads `iconUrl` of an invited Space and asks `getInvitationIcon` and `getAccountInvitationIcon` in the release in which the server gets the field and the routes (AGENTS.md: only in the next release). A pod of the previous release answers the preview without `iconUrl` or the picture with `404`; the browser then shows the emoji or the initials, as before. As long as there is no release, an old version never runs next to the new one | Before the first release; from then on the rule applies to every change |
| The web client removes a file from a sent message with `deleteFile` in the release in which the server first allows it (AGENTS.md: only in the next release). A pod of the previous release answers it with `404 not_found`; the client then reports that the file was not removed, reloads the message and shows it unchanged. As long as there is no release, an old version never runs next to the new one | Before the first release; from then on the rule applies to every change |
| A new avatar reaches others only the next time they load; messages already shown in the browser show the old picture until then (3.1) | When needed; done in v0.16 (`member.updated`, 5.8) |
| A thumbnail for WebP stored losslessly or with a compressed alpha channel: what its decoder needs cannot be limited in advance (3.11). For that, a separate process with a fixed memory limit would have to decode. That does not help for an animated WebP: it needs a different decoder, because the current one does not read animation | When needed (proposed, M5): it is already safe, because the server does not decode such images; they appear as a file without a thumbnail. A separate process pays off only when many such images are shared |
| After a confirmed revocation of an invitation or removal of a member, focus is at the start of the document: the row from which the confirmation prompt started is gone. Likewise after "Try again" in an error view that gives way to the loading indicator during the new attempt (search results, members, threads, invitations). This has existed since M1; in M4, the image field, the search filters and the channel members move it to an element that stays | M5, with the hardening; done (5.12) |
| A notice in the application asking to switch on notifications: whoever wants them allows them in the profile (3.14) | M5, with the hardening; done: a bar above the content |
| Syncing the email address without any action by the person: the email about unread items goes to the address the application last saw (5.3) | M5, with export and deletion; done |
| Web Push has not been checked against any real push service. The server tests call a stand-in; the browser of the tests shows no notifications and knows no push service, so the tests simulate permission, focus and subscription and wake the service worker by hand (3.14, 5.9) | First environment with a public address; M5 has none (state of M5) |
| Installing has been checked only in the Chromium of the browser tests, which reports nothing missing; whether the app installs on iOS, Android and a desktop Chrome and whether an iPhone with the app on its Home Screen receives a push is to be checked by hand on devices. The badge has been checked with a stand-in for the installed window; whether a desktop Chrome puts a badge set from a tab on the installed app's icon, as the clearing from a tab assumes, has not (3.14, 3.16) | v0.26, by hand before the first release with it; Web Push on iOS with the first environment with a public address |
| A push that finds nothing new, because everything has been read in the meantime, shows nothing. Browsers tolerate this only to a limited extent: Chrome then shows a notice itself, Safari may revoke the subscription; the browser subscribes again the next time the application is opened (3.14) | Observe with the first environment |
| A message notifies at most 10,000 members besides those it names. `message_notify` runs in the general queue, one job per message. Measured locally: `@channel` to 10,000 members takes a little over 2 s, an ordinary message about 30 ms (3.14, 4.1, 5.9) | M5, with the load tests; measured. Observe with the first environment |
| For a Space other than the one shown, the client knows only the number of muted conversations, not which ones. When a message arrives there, it therefore fetches the counters again instead of updating them, at most once per second (5.7, 5.12). The load tests (4.1) know only one Space and do not measure this | Observe with the first environment: IDs instead of the number if it proves to be too much |
| A `push_wake` that is still running is followed by a second push that usually finds nothing new; the service worker then puts up the newest notification again. Whether every browser does this silently (same `tag`, no new signal) has not been checked on any real device (3.14, 5.9) | Observe with the first environment |
| The list of push services names the hosts under which browsers assign addresses today. If one assigns addresses under a further name, that browser's subscription fails visibly in the profile until the operating team allows the name (5.9, 7.1) | Observe with the first environment |
| `worker` reaches the push services only if the cluster allows outgoing connections; the NetworkPolicies for this are missing like all the others (7.1) | M5; done: for outgoing traffic, the NetworkPolicies restrict only `clamd` |
| Autoscaling has not run in any cluster: locally there is neither metrics-server nor an adapter for custom metrics. Checked is that the chart renders the autoscalers and a cluster accepts them, and for `worker` the metric itself. For `realtime`, the target follows from the measured memory per connection (4.1, 5.8); which backlog per pod is right for `worker` has not been measured (7.1) | First environment with an observability stack |
| An alert when the job backlog does not decrease or `nacho_jobs_waiting` is missing (5.9) | M5, with the alert rules; done (4.4) |
| "No client active" is an approximation from two moments for the email (3.14) | When needed |
| An edited message notifies nobody again, even if it now mentions someone (3.14) | When needed; done in v0.23: an edit notifies whom it newly names, and removing a name removes a notification that had no other reason |
| An edit made while the job for the message is still waiting or going through a large channel counts for the pages it reads after the edit: `@channel` or `@here` added then reaches their members, although an edit otherwise notifies only whom it names anew (3.14, 5.9). The job does not know what the message addressed when it was sent | When needed |
| Several tabs do not coordinate: each one without focus fetches the text and shows the notification, and the browser keeps one (3.14) | When needed; done in v0.22: the service worker decides for every tab, once per message and never while a window of the application has focus |
| Notifications without their own image and without actions (reply, mark as read); a sound | After v1; done in v0.22 except the reply, which only Chrome on Android would offer: the writer's picture, the badge, "Mark as read" and a sound (3.14) |
| The web client calls the M4 routes in the same release in which the server gets them, and the migrations change the view of one's own conversations in one step (5.1). As long as there is no release, an old version never runs next to the new one | Before the first release; from then on the rule applies to every change |

**State of M3.** Implemented and tested: threads with their own column, a summary on the parent message, following, read state and the "Threads" view; reactions with an emoji picker and the list of who reacted; mentions and references to channels with selection lists, highlighting and a separate counter on channel and Space; `@channel` and `@here` with the switch in the settings; slash commands (`/me`, `/shrug`, `/dm`, `/join`, `/leave`, `/invite`, `/remove`, `/topic`, `/rename`, `/archive`, `/who`, `/away`, `/active`, `/help`); typing indicator; presence with manual "away"; server-side member search; keyboard shortcuts with custom bindings, shortcuts dialog and quick switcher; adjustable columns; syntax highlighting in code blocks.

Deliberately not in M3, although described elsewhere:

| Topic | Comes with |
|---|---|
| `/mute`, `/unmute` and `/search` (3.10) | M4, with notifications and search; done |
| Notifications about mentions and new replies in followed threads; until then `@here` does not differ from `@channel` (3.9, 3.14) | M4; done |
| The mention counter follows a message edited afterwards only at the next load (3.9) | When needed; done in v0.23: it follows at once |
| An ID that someone writes into a code block by hand counts as a mention, because the server does not interpret Markdown. The client inserts none in code; it reads what is code with the rendering parser (5.12). What it reads is the text of the composer, with names instead of IDs: if a name itself contains a backtick, the stored text can split up differently (3.9) | When needed |
| If a message names two people with the same name, both appear under the same name in the field when editing, and the first one is stored for both places (5.12) | When needed; done in v0.23: every place keeps its own identifier |
| Unread replies are not marked on the channel: whoever does not follow a thread sees them only from the number under the parent message (3.8) | When needed; done in v0.17 for whoever follows the thread: its parent message carries a mark with the number of new replies. Whoever does not follow sees the number of replies, as intended |
| The permalink of a reply highlights it only if it is among the most recently loaded replies of the thread; in very long threads, it opens the thread at its end | When needed; done in v0.17: the thread opens at the page around the reply (3.16, 5.7) |
| A thread with more unread replies than one page holds opens at its end, not at the first unread reply: the "New" divider is on a page that is not loaded, and reaching the end marks everything as read (3.16). The history opens around the first unread message; the thread could do the same since its replies load in both directions (v0.17) | When needed |
| The marks for unread replies load all threads the person follows in the conversation, page by page, when its history appears and on every `threads.changed` for one of them, although only those with something unread count (5.12). Not measured with many followed threads in one channel; a filter on the server would shrink it | When needed |
| A list of followed threads that is known to be out of date stays in the cache in five cases, and when its history appears again, it marks from memory until the list has loaded anew: its reload failed while the history was open (the history says so, next to the old marks; an answer that the person no longer belongs to the conversation shows neither); the reload waits for the network because the browser is offline (the interruption that follows asks again); the person left the conversation while its history was in view, where the list counts as stale and is not asked for, and opens the conversation again before `conversations.changed` reports that they are back; the history that showed the list when `threads.changed` arrived closes and opens again before the page has asked, which it does after its delay of up to a second; the Space's list cannot be loaded after `conversations.changed`, which a list in view waits for like the history next to it: both stay as they were until the next change, an interruption or until the history appears again, as the history already did before v0.17 (5.12) | When needed |
| If two links into the same thread are followed in quick succession, the page of the first can arrive last and replace the slice of the second: the linked reply is then not in view until the thread opens again. The history has had the same since M2 for two links into one conversation (5.12) | When needed |
| After "Try again" in the view that a thread or a history shows when it could not be opened or loaded further, focus is at the start of the document: the button goes, and these views are not inside a focus keeper as the lists of 5.12 are. Around a whole column a keeper would move focus into a row and scroll there, for example after "Load older replies". "Jump to latest" and "Try again" for the marks hand focus to their list (v0.17), and since v0.25 so do "New messages" and "Jump to latest" in the history | When needed |
| A message sent from a history that is open before its end shows neither as waiting nor as failed if the jump to the end fails too: the history shows what is unsent only at its end (since M2). Since v0.25 a history is open before its end also after scrolling back more than 20 pages. The thread shows it at the end of what is loaded (v0.17) | When needed |
| The web client asks `listThreads` with `conversationId` in the release in which the server gets the parameter (AGENTS.md: only in the next release). A pod of the previous release ignores it and returns the followed threads of the whole Space, of which the client keeps those of the conversation. As long as there is no release, an old version never runs next to the new one | Before the first release; from then on the rule applies to every change |
| The field for editing a message has no selection lists: new mentions are created only in the composer (5.12) | When needed; done in v0.23 |
| Whoever selects members for a channel or a direct message still loads the Space's list; the composer and the quick switcher use the server-side search, and they query on every keystroke | M5, with the load tests; done: the selection also searches on the server. Since v0.24 every search waits 150 ms after the last keystroke and aborts the call still on its way (5.12) |
| Custom keyboard shortcuts as a sequence of several keys; custom shortcuts across devices (3.16) | When needed |
| Below 768 px, the thread replaces the conversation: whoever opens it loses the reading position there and an edit in progress, and crossing 768 px rebuilds the view. Merely hiding the conversation would report unseen content as read (3.16) | v0.27; done: the thread lies over the conversation, which stays in place and reads nothing while covered (3.13, 3.16) |
| Remembered column widths apply as a share of the area, not in pixels: in a much wider window, the sidebar is wider than set (3.16) | When needed |
| If fetching the list of commands fails, a command carries IDs instead of names, even if it knows none (`/topic`, 3.10); while the list is loading, it waits for it | v0.24 teaches the server `plainText` next to `text`; the web client sends both, and stops waiting for the list, one release later (expand/contract, 3.10) |
| The rendering parser has no time limit: for individual, deliberately crafted texts (thousands of list markers, asterisks or brackets in one line), it needs 0.3 to 1 second per device at 10,000 characters before the message appears, rendered or as text (3.7). Only whether it can be rendered is remembered. A time limit needs the parser in a worker | M5, with the hardening; done: a worker with a time limit (3.7, 5.12) |
| The chart's database runs with the C collation (the CloudNativePG default; the chart sets no other). The server therefore orders lists by name (members, Spaces, channels) by code point: names that start with an umlaut come after z. `lower()` folds only ASCII there: the member search therefore specifies the collation explicitly (`pg_c_utf8`), the comparison of email addresses does not, so two addresses can differ only in an uppercase letter outside ASCII. Since M3, the integration tests run with the same collation as the chart | M5, with an ICU collation for names; done (5.6) |
| Setting oneself away manually takes the Space's lock and makes all tabs of the account reload Spaces and counters, like a change of membership (3.13). The load tests (4.1) do not measure this | When needed |
| Emoji in skin tones; custom emoji of a Space (1.2) | After v1; skin tones done in v0.21 (3.9, 5.12). Custom emoji stay after v1 |
| A reference to a private channel that one does not belong to appears as "unknown channel"; for it, the client asks the server once in vain | Done in v0.24: "private or deleted channel" with a lock, one call per message for all of its unknown references, remembered for the session (3.9). The web client asks with `id` in the release that brings it; a pod of a release without `id` would ignore it and list the Space's first channels; the client recognizes that and shows "unknown channel", for a public channel too, until the reference is shown again. No release exists yet |
| The name in the typing signal can be up to five minutes old; `threads.changed` goes to every member who follows the thread, individually (5.8). The load tests (4.1) measure neither | When needed |
| NATS limits the presence storage to 256 MiB per node, but its containers in the chart have neither a request nor a limit for memory and CPU (7.1) | M5, with the hardening; done |
| Reactions, slash commands and the member search, like sending, have no brake yet (5.7) | M5, with the rate limits; done |
| Whoever leaves a conversation keeps their rows in `thread_subscriptions`: they do not count or notify, but are deleted only with the conversation (3.8) | M5, with export and deletion; done for whoever leaves the Space. Done in v0.17 for whoever leaves only a channel, together with their notifications from it; `left_channel_cleanup` removes what was left behind before (5.9) |
| JetStream with three nodes has been checked only in containers, not rolled out anywhere; at 10,000 connections, locally with one node, no write and no read of presence failed (4.1, 5.8) | First environment |
| The same reaction with and without a variation selector (❤ and ❤️) counts as two: the server compares the character sequence as it arrives (3.9) | When needed; done in v0.21 with the key of an emoji (3.9, 5.6). Open are the contract steps of the next two releases, listed in 5.6 |
| The message keeps the spelling of an emoji that arrived first, even if it is not the fully qualified one: the server has no table of emoji to correct it (3.9, 5.7). The picker of the web client offers only fully qualified emoji; another client that reacts with the bare form first sets it for the message until the last reaction with it is gone, the web client then names it that way too (5.12), and fonts may draw it as text | When needed |
| Next to a pod of the previous release, which compares reactions by their spelling, four things can go wrong for the length of a rollout, on messages that carry an emoji under two spellings. A reaction taken back through such a pod under a spelling that has just been merged away stays, although the tab shows it as gone: the next click there adds nothing, and only the one after it removes the reaction. If such a pod removes the reaction that set the spelling before anything has merged the message, the spelling passes on to whoever is left. The list of who reacted, and an export in progress, can repeat or skip one entry when one page comes from each release: both keep their place by the spelling there and by the key here. And such a pod still stores and lists the two spellings side by side until the next merge, so that a tab which hears two of the person's own changes to both spellings in the wrong order, from two such pods, can show the mark of one wrongly until the next load (3.9, 5.6, 5.12) | Before the first release this cannot happen; afterwards once, in the rollout of the release that brings the key |
| The web client reads and writes `emojiSkinTone` and binds the shortcut for the skin tones in the release that brings them (5.7). Next to a pod of the previous release it would show the neutral tone and not keep a chosen one. As long as there is no release, an old version never runs next to the new one | Before the first release; from then on the rule applies to every change |
| A long press on an emoji has been checked only with pointer events a test sends, not on a touch screen, where browsers differ in whether they report it as a context menu and which mouse events follow the lifted finger. The context-menu key of Windows and Linux has not been checked: it arrives as the event a right click sends, and the browser of the tests has no such key on macOS (5.12) | When needed; v1 is not optimized for smartphones |
| The migration for M3 changes `messages` in one step instead of by expand/contract (5.1): a pod with the M2 version would show replies in the conversation's history next to it. As long as there is no release, an old version never runs next to the new one | Before the first release; from then on the rule applies to every migration |

**State of M2.** Implemented and tested: channels (public, private, default and main channel; create, browse, join, rename, topic and description, archive, delete, add and remove members, leave); direct messages with up to eight people; messages with Markdown, editing, deleting, permalink, draft and sending without duplicates; history with loading more in both directions; read state across devices, "New" divider, mark as unread, counters in the sidebar and Space switcher; events for messages, conversations, read state, members, settings and memberships; the startup call; the last opened conversation per Space; autoscaling for `api` and `realtime` in the chart; staggered disconnecting when a `realtime` pod ends.

Deliberately not in M2, although described elsewhere:

| Topic | Comes with |
|---|---|
| Emoji picker and syntax highlighting in code blocks (3.7) | M3; done |
| Keyboard shortcuts, shortcuts dialog and quick switcher; adjustable column widths (3.16) | M3; done |
| Mention counters in the Space switcher; the switch "who may use `@channel`" (3.2, 3.15) | M3; done |
| Server-side member search: whoever selects members (channel, direct message) loads the Space's whole list so far | M3 for the composer and quick switcher, M5 for the member selection; done |
| A member's name on already loaded messages follows a rename only at the next load; there are no events for invitations, their lists load on opening (5.8) | When needed; done in v0.16 (`member.updated`, `invitations.changed`), except for an invitation that runs out: it stays in the lists until they load again (5.8) |
| If a deleted Space is restored, only the tabs of the person who restores it learn about it; everyone else at the next load (5.8) | When needed; done in v0.16 (`space_restore_notify`, 5.9) |
| Brake against sending too often; upper limit for channels per Space (3.5, 3.7, 5.7) | M5, with the rate limits; done |
| A conversation's history stays in the browser as far as it was loaded; with very long scrolling back, memory grows. The load tests (4.1) measure the server, not the browser | When needed; done in v0.25 for scrolling: at most 20 pages per history and per thread (5.12). What arrives while a history is shown at its end still joins its newest page and does not count against the 20: a tab that follows a busy conversation for days keeps those messages until the person opens another view. The same applies to what arrives for a history nobody shows, for the five minutes until the browser drops it. Dropping at the far end would there take away what someone is reading further up |
| `worker` does not scale by itself (7.1) | M4, with the jobs that create load; done |
| Alert when the queue gives up on a job, such as `conversation_purge` (5.9) | M5, with the alert rules; done (4.4) |
| Whether owners can manage private channels without reading them (3.5, 10) | Open decision |
| Replies in threads and the unread counter: so far, whatever comes after the read state in the conversation is unread (3.13) | M3; done: replies do not count on the channel, followed threads count separately (3.8) |

**State of M1.** Implemented and tested: profile with name and language, the name at the first sign-in; creating, changing, deleting and restoring Spaces; Space switcher; members with roles, multiple owners, deactivating, removing, leaving; invitations by email and by link; notices to owners; row-level security with tests that check every operation on a Space from an outsider's point of view; captcha before registration; sign-out by Keycloak through the back channel; texts of the Keycloak pages and emails in both languages.

Deliberately not in M1, although described elsewhere:

| Topic | Comes with |
|---|---|
| Google and Microsoft with real credentials: prepared in the chart and switched off; only the path through Keycloak with a stand-in has been checked (5.3, 10) | First environment with a public address; M5 has none (state of M5) |
| Account avatar and Space icon as images; until then initials and an emoji or abbreviation (3.1, 3.2) | M4, with the files; done, the per-Space picture in v0.19 (state of M4) |
| Counters for unread messages and mentions in the Space switcher (3.2) | M2 and M3; done |
| Last opened conversation per Space (3.2) | M2; done |
| Default channels and their settings; the API already knows the switches "who may create channels" and "who may use `@channel`", the UI shows them only once they have an effect (3.3, 3.15) | M2 and M3; done |
| The single call with which the client loads everything it needs at startup (5.12): so far these are account and Spaces in two calls | M2; done |
| Keeping the audit log beyond the final deletion of a Space (5.6) | M5, with export and deletion; decided: it goes with the Space, the export takes it along |
| Events to connected clients when members, roles or settings change (5.8): until then, a second tab sees the change at the next load | M2; done |
| Deleting an account (3.1, 5.3) | M5, with export and deletion; done |
| Rate limit per IP address before sign-in and registration (5.7) | M5; done |
| UI for the audit log (3.15) | After v1 |

**State of M0.** Implemented and tested: registration with a confirmed email address, sign-in, sign-out in all tabs and at Keycloak, the real-time connection with its first event, cleanup of expired sessions as the first job, CI with checks, integration tests and browser tests in the kind cluster.

Deliberately not in M0, although described elsewhere:

| Topic | Comes with |
|---|---|
| Google and Microsoft, captcha, name at the first sign-in, texts of the remaining Keycloak pages and emails, sign-out by Keycloak through the back channel, identity provider on the session (5.3) | M1; done except for checking Google and Microsoft with real credentials |
| Row-level security and tenant isolation tests (5.5) | M1; done |
| Autoscaling (7.1); staggered disconnecting when a `realtime` pod ends (5.8): so far it asks all clients to reconnect at once, and only the clients spread out their reconnects | M2 and M4; done |
| Client files across a release: during a rollout, every `api` pod serves only those of its own build; a request that lands on the other one fails (4.1) | Before the first release, because answering for another build helps only if the pods of the previous release already can; done in v0.15 (5.12) |
| Bucket and hostname for files (5.10, 7.1) | M4; done |
| NetworkPolicies, Pod Security "restricted" on the namespace, rate limits at the Ingress, traces, backup with `task test:restore`, secrets through External Secrets (4.2, 7.1, 7.4) | M5; done |
| Keycloak writes failed sign-ins and registrations with email and IP address to the log of its pods. They do not belong there; they are in its database for 30 days anyway (5.3) | M5, with the alert rules, which then need these events as numbers; done |
| Tilt (7.2) | Open; `task deploy` covers the need so far |

## 10. Open decisions

None of these questions holds up M0 to M4. Questions 1 to 5 must be answered by M5, question 6 before the first public release.

| # | Question | Recommendation |
|---|---|---|
| 1 | Where does the copy of the backups outside the cluster go (7.4)? | An S3 service at another provider or at another location in the EU, with object lock; by M5 at the latest. The path there is in the chart (`backup.offsite`) and has been rehearsed locally; only the target is missing |
| 2 | Is RustFS mature enough for object storage in production (operation across several nodes, failure of a node)? | Yes, as a distributed setup of at least four pods (proposed, M5; `objectStore.replicas: 4`, 7.1). Checked with RustFS 1.0.7 and four nodes with one drive each (`task test:object-store-failover`): if a node is killed or frozen, reading, writing with `If-None-Match`, listing and deleting continue without delay. Whatever it missed, including a deletion, it catches up on by itself within seconds after its return; a node with an empty drive was complete again after 5 seconds. If two of four are missing, the distributed setup keeps reading and rejects writes with `503`, without leftovers. The same in the local cluster: the file tests run with three of four pods, and the fourth catches up within 10 seconds after its return. A single pod, by contrast, does not survive the failure of its node: Kubernetes replaces the pod of a StatefulSet on a failed node only when someone marks the node as out of service or removes it; until then, the storage is missing. Not checked are large amounts of data when catching up, a real broken disk and an upgrade of RustFS in the running distributed setup. Alternatives remain Garage, SeaweedFS and Ceph or an S3 service outside the chart |
| 3 | Under which domain does the hosted service run? | Until then, the placeholder `nacho.example` |
| 4 | Sign-in with Google and Microsoft: who creates the applications at both providers, and under which account? | As soon as there is an environment with a public address. The path through Keycloak has been checked locally with a stand-in (5.3). What remains to be checked there is what depends on the providers themselves: whether Google and Microsoft deliver the name and the address the way Keycloak expects them, whether Google ever reports an address as unverified, which accounts are allowed at Microsoft (only organizations or also personal ones) and whether both accept the redirect URIs |
| 5 | Should owners be able to manage private channels they do not belong to? So far, a private channel does not exist for them (3.3). The consequences are in 3.5: a private channel whose only member is deactivated remains, including its name; whoever removes the last member from the Space deletes the channel without knowing about it | Stay with the invisibility: it is the promise of a private channel. For administration, a list for owners with name and member count, without content, from which an orphaned channel can be deleted, is enough; as part of Space administration after v1 |
| 6 | When does the repository become public, and with which release? | With the first release, now that the chart for existing clusters and the guide for self-hosting exist (9). The Git history still holds older texts; whether it is published as is or starts afresh is decided then |
