---
title: Self-hosting
description: What administrators need to run Nacho themselves, and what an installation decides for its users.
---

Nacho runs on a Kubernetes cluster and is installed with a Helm chart. This page is only a signpost: the instructions for operating it are in the repository, next to the code they describe.

## Instructions

| Subject | Where |
| --- | --- |
| Requirements, installation, upgrades | [Operations](https://github.com/u-nik/nacho-chat/blob/main/docs/operations.md) |
| All settings of the chart | [values.yaml](https://github.com/u-nik/nacho-chat/blob/main/.infra/values.yaml) |
| Sign-in and identity providers | [Operations: Sign-in](https://github.com/u-nik/nacho-chat/blob/main/docs/operations.md#sign-in) |
| Backup and restore | [Operations: Restore](https://github.com/u-nik/nacho-chat/blob/main/docs/operations.md#restore) |
| How Nacho is built and why | [Specification](https://github.com/u-nik/nacho-chat/blob/main/docs/specification.md) |
| Try it on your own computer | [README](https://github.com/u-nik/nacho-chat#readme) |

## What an installation decides

Some things these pages describe depend on how your installation is set up. If something is missing, ask its administrator.

| Subject | Possible differences |
| --- | --- |
| Registration | Open to everybody, only for certain addresses, or only through the administrator |
| Creating spaces | Everybody, or only the administrators |
| Sign-in | With a password, through providers such as Google or Microsoft, or both |
| [Calls](../messages/calls.md) | On or off, and how many people take part |
| [Link previews](../messages/write.md#link-previews) | On or off |
| Outgoing calls of [integrations](../integrations/overview.md) | On or off, and which systems of the internal network can be reached |
| [Connected applications](../integrations/ai-assistants.md) | On or off, and which applications the installation names itself |
| [Check for viruses](../messages/files.md#the-check-for-viruses) | On or off, and whether pictures that were not checked appear in the history |
| Notifications | Whether web push and email are set up |
