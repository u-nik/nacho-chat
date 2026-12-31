---
title: Install Nacho
description: Which way to install Nacho fits, what a server or cluster needs, and what an installation decides for its users.
---

You run Nacho on your own server or Kubernetes cluster. There are two ways to install it; both run the same application with the same functions, except where the table says otherwise.

| | [Docker Compose](./docker-compose.md) | [Kubernetes with Helm](./kubernetes.md) |
| --- | --- | --- |
| Fits | One server, a team that wants to start quickly | An existing cluster, or an installation that has to survive the loss of a server |
| You need | A Linux server with Docker | Kubernetes 1.34 or newer and Helm |
| HTTPS certificates | Included | cert-manager, or certificates of your own |
| During an update | About a minute without Nacho | No interruption with the [production profile](./production.md), otherwise now and then a few minutes |
| [Calls](./calls.md) and the check for viruses | No | Yes |
| Several servers | No | Yes |

There is no tool that moves an installation from one way to the other. If you already know that you need several servers or calls, start with Kubernetes.

## What you need

- Two host names that point to the server or the cluster, for example `chat.example.com` for Nacho and `files.chat.example.com` for uploaded files.
- Ports 80 and 443, reachable for everybody who uses Nacho. For certificates from Let's Encrypt, they have to be reachable from the internet.
- An SMTP server that sends emails. Without it, nobody can confirm an address or reset a password.
- 2 CPU cores, 4 GB of memory and 40 GB of storage for a small team. Files need the most storage: a space holds up to 5 GB, and deleted files count for another 30 days. With Docker Compose, the [backup](./backup.md#docker-compose) on the same server needs up to four times as much again.

## What an installation decides

Some things these pages describe depend on how an installation is set up. If something is missing, ask its administrator. [Settings](./settings.md) shows how to change it.

| Subject | Possible differences |
| --- | --- |
| Registration | Open to everybody, only for certain addresses, or only through the administrator |
| Creating spaces | Everybody, or only the administrators |
| Sign-in | With a password, through providers such as Google or Microsoft, or both |
| [Calls](../messages/calls.md) | On or off, and how many people take part |
| [Link previews](../messages/write.md#link-previews) | On or off |
| Outgoing calls of [integrations](../integrations/overview.md) | On or off, and which systems of the internal network can be reached |
| [Connected applications](../integrations/ai-assistants.md) | On or off, and which applications the installation names itself |
| [Check for viruses](../messages/files.md#the-check-for-viruses) | On or off |
| [Search](../messages/search.md#parts-of-words) | Whether it finds parts of words |
| Notifications | Whether web push and email are set up |

## Related pages

- [Production on Kubernetes](./production.md): several servers, sizes, data stores of your own.
- [Backup and restore](./backup.md)
- [Updates and maintenance](./maintenance.md)
