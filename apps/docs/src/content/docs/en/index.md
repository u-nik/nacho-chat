---
title: Nacho documentation
description: Nacho is a team chat with channels, threads, direct messages, files, search and calls. These pages explain how to use it, how to run a space and how to connect other systems.
---

![The Nacho window with the space rail, the sidebar, the history of a channel and the composer](../../../assets/screenshots/en/start/interface.webp)

## Where to start

| You want to … | Read |
| --- | --- |
| understand what Nacho is made of | [Overview](./start/overview.md) |
| sign in for the first time | [Create an account and sign in](./start/account.md) |
| find your way around the window | [The interface](./start/interface.md) |
| write, format and edit messages | [Write messages](./messages/write.md) |
| get fewer or more notifications | [Notifications](./account/notifications.md) |
| set up a space for your team | [Spaces](./start/spaces.md), then [Members and roles](./space/members-and-roles.md) |
| move to Nacho from Slack | [Import from Slack](./space/import.md) |
| automate something without code | [Workflows](./integrations/workflows.md) |
| use Nacho through your AI assistant | [Connect an AI assistant](./integrations/ai-assistants.md) |
| connect another system | [Integrations: which one fits](./integrations/overview.md) |
| know who may do what | [Permissions](./reference/permissions.md) |
| solve a problem | [Troubleshooting](./reference/troubleshooting.md) |
| run Nacho yourself | [Install Nacho](./installation/overview.md) |

## How the pages are built

Every page covers one subject and stands on its own. It says first what a feature is and who may use it, then how to use it step by step, then which limits apply.

- Text in bold is a label from the interface, spelled exactly as it appears there.
- <kbd>Mod</kbd> stands for <kbd>Ctrl</kbd> on Windows and Linux and for <kbd>⌘ Command</kbd> on the Mac.
- `https://chat.example.com` stands for the address of your Nacho installation.
- Pictures show the dark appearance on a desktop. In a narrow window the same functions sit in a different place; the text says so where it matters.

## For AI assistants and scripts

Every page is also available as plain Markdown: follow “View as Markdown” below the title, or replace the slash at the end of the address with `.md`. Only this start page is called `index.md`. Two indexes help to find the right page:

- [llms.txt](https://u-nik.github.io/nacho-chat/llms.txt) lists all pages with their descriptions.
- [en/llms-full.txt](https://u-nik.github.io/nacho-chat/en/llms-full.txt) contains the full text of all English pages in one file.

## Run Nacho yourself

Nacho is software you install on your own server or Kubernetes cluster. [Install Nacho](./installation/overview.md) shows how, with Docker Compose or Helm.
