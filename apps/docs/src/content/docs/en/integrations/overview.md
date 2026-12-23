---
title: Automate and connect
description: Which way fits what you have in mind – workflows, webhooks, commands, bots or event subscriptions – and who may set them up.
---

Nacho can do recurring work for you and exchange messages with other systems. There are five ways. Most needs are met by the first two.

## Which way fits

| You want to … | Use | Needs programming |
| --- | --- | --- |
| collect requests in a form, ask for approval, greet new people, send reminders | [Workflow](./workflows.md) | no |
| have a build server, a monitor or a script post into a channel | [Webhook](./webhooks.md) | one HTTP call |
| look something up in your own system by typing `/invoice 1042` | [Custom command](./custom-commands.md) | yes |
| have a program read, write, upload or manage channels | [Bot with a token](./bots.md) | yes |
| have your system learn about new messages and reactions by itself | [Event subscription](./event-subscriptions.md) | yes |

## Everything acts as a bot

A bot is a member of the space without an account. Whatever an integration writes appears under the name and picture of its bot, with a mark that says it is one. You can mention a bot, look at its profile and add it to channels or remove it from them.

A bot sees only the conversations it belongs to. In a channel, **Members** shows whether a bot is there and could read along.

![The page Integrations with two bots, the ID of the space and the button to create a bot](../../../../assets/screenshots/en/integrations/overview.webp)

## Who may set them up

Owners and admins. If **Members may manage bots** is switched on in the [settings of the space](../space/settings.md), members may as well. Guests never may.

For webhooks and workflows in a channel, you also have to be allowed to add people to that channel.

Using them needs no permission: everybody in a channel, except guests, can start its workflows and run the commands of the space.

## Where to find them

- Bots, commands and event subscriptions: menu of the space → **Integrations**
- Workflows: menu of the space → **Workflows**
- Webhooks: menu of the channel → **Webhooks**

## Keep addresses and secrets safe

Tokens, secrets and webhook addresses are shown exactly once. Store them where your system keeps its passwords, not in a message and not in source code. If one gets into the wrong hands, revoke or replace it. The old one stops working at once.

:::note
The operators of your installation can switch off everything that calls other systems: custom commands, event subscriptions and web requests of workflows. Your settings are kept, and the page says that nothing runs at the moment.
:::
