---
title: Permissions
description: The complete table of what owners, admins, members and guests may do in a space, and which permission a role of the space needs for it.
---

What the roles are for, how to make one and how to give it is in [Members and roles](../space/members-and-roles.md).

“Setting” means: allowed if the space allows it to everybody with the role **Member**, or **Guest**. What is on at first is in the [last section](#what-members-and-guests-may-at-first).

The last column is about [roles of the space](../space/members-and-roles.md#roles-of-your-own). It names the permission a role needs. “Yes” means that everybody with such a role may, “no” that no role allows it.

## Space and members

| Action | Owner | Admin | Member | Guest | Role of the space |
| --- | --- | --- | --- | --- | --- |
| Change the settings of the space | yes | yes | no | no | **Manage the space** |
| Open the space to [connected applications](../integrations/ai-assistants.md) | yes | no | no | no | no |
| See, add and remove the [domains](../space/domains.md) whose addresses may join | yes | no | no | no | no |
| Invite members | yes | yes | setting | no | **Invite members** |
| Invite guests | yes | yes | no | no | **Manage guests** |
| Turn a member into a guest and a guest into a member | yes | yes | no | no | **Manage members** and **Manage guests** |
| Give roles other than owner | yes | yes, except to owners and none that allows more than their own | no | no | **Manage members**, up to what their own role allows |
| Create, change and delete roles of the space | yes | no | no | no | no |
| Decide what members and guests may | yes | yes | no | no | **Manage the space**, up to what their own role allows |
| Deactivate or remove people | yes | yes, except owners | no | no | **Manage members**, except owners and people whose role allows more |
| Appoint and demote owners | yes | no | no | no | no |
| Set after how many days [messages are deleted](../space/retention.md), in the space or in one channel | yes | no | no | no | no |
| Allow [self-deleting messages](../messages/self-deleting.md) | yes | no | no | no | no |
| Switch [formulas](../space/settings.md#formulas) on | yes | no | no | no | no |
| Read the audit log | yes | no | no | no | **Read the audit log** |
| [Import a Slack workspace](../space/import.md) | yes | no | no | no | no |
| Export the space | yes | no | no | no | no |
| Delete and restore the space | yes | no | no | no | no |
| Set a [status](../account/status.md) of their own | yes | yes | yes | yes | yes |
| Fill in their own [profile card](../account/profile-card.md) | yes | yes | yes | yes | yes |
| See the email address and the phone number of others | yes | yes | yes | no | yes |
| Leave the space | yes, except the last owner | yes | yes | yes | yes |

## Channels

| Action | Owner | Admin | Member | Guest | Role of the space |
| --- | --- | --- | --- | --- | --- |
| Browse and join public channels | yes | yes | yes | no | yes |
| Create channels | yes | yes | setting | no | **Create channels** |
| Change topic and description | yes | yes | in their channels | no | **Manage channels**, otherwise like members |
| Rename | yes | yes | channels they created | no | **Manage channels**, otherwise like members |
| Make private | in their channels | in their channels | channels they created and belong to | no | **Manage channels**, otherwise like members |
| Let [only certain people post](../channels/manage.md#let-only-certain-people-post), and name them | in their channels | in their channels | channels they created and belong to | no | **Manage channels**, otherwise like members |
| Add members | yes | yes | in their channels | no | **Manage channels**, otherwise like members |
| Add guests | yes | yes | no | no | **Manage guests** |
| Remove people | yes | yes | no | no | **Manage channels** |
| Set the default channels and the main channel | yes | yes | no | no | **Manage channels** |
| Archive and delete | yes | yes | no | no | **Manage channels** |
| Share with another space | yes | yes | no | no | **Share channels with other spaces** |
| See the names of all private channels and set their [retention](../space/retention.md#a-channel-with-a-period-of-its-own) | yes | no | no | no | no |
| Delete private channels without an active member | yes, only through the API | no | no | no | no |

Owners, admins and everybody with **Manage channels** have these rights in public channels and in the private channels they belong to. Nobody can read a private channel from outside, whatever their role.

## Messages

| Action | Owner | Admin | Member | Guest | Role of the space |
| --- | --- | --- | --- | --- | --- |
| Write, react, upload files, search | yes | yes | yes | in their channels | yes |
| Edit and delete own messages, see their [edit history](../messages/write.md#get-an-earlier-text-back) | yes | yes | yes | yes | yes |
| Edit messages of others, see their edit history | no | no | no | no | no |
| Delete messages of others, remove their files | yes | yes | no | no | **Delete messages of others**, in conversations they belong to |
| Mark a message as important or urgent and ask for [acknowledgement](../messages/priority.md) | yes | yes | yes | yes | yes |
| Acknowledge messages of others | yes | yes | yes | yes | yes |
| Pin and unpin messages, those of others too | yes | yes | yes | yes | yes |
| Forward messages they can read to where they may write | yes | yes | yes | yes | yes |
| Add, change, move and remove links of a conversation, those of others too | yes | yes | yes | yes | yes |
| Schedule messages | yes | yes | yes | yes | yes |
| Send [self-deleting messages](../messages/self-deleting.md), and open those of others that were sent since they belong to the conversation | if the space allows it | if the space allows it | if the space allows it | if the space allows it | if the space allows it |
| Save messages for later, with a reminder | yes | yes | yes | yes | yes |
| Be notified about [keywords of your own](../account/notifications.md#be-notified-about-words-of-your-own) | yes | yes | yes | yes | yes |
| Use `@channel` and `@here` | yes | yes | setting | setting | **Use @channel and @here** |
| Open a direct message | with anyone | with anyone | with anyone | with people in their channels | with anyone |
| Start and join calls | yes | yes | yes | yes | yes |
| Use the built-in commands | yes | yes | yes | yes | yes |

In a channel where [only certain people may post](../channels/manage.md#let-only-certain-people-post), everybody except owners, admins and people with **Manage channels** needs their name on its list to write, forward or schedule messages there, start a call or a workflow, pin or change links. Reading, reacting, acknowledging messages, joining a call and changing their own messages stay open to them, and replying in threads unless the channel restricts that too.

## Groups, emoji and integrations

| Action | Owner | Admin | Member | Guest | Role of the space |
| --- | --- | --- | --- | --- | --- |
| See and mention groups, belong to one | yes | yes | yes | no | yes |
| Create and change groups | yes | yes | setting, only their own | no | **Create groups**, only their own; **Manage groups of others**, all |
| Add emoji to the space | yes | yes | setting | no | **Add emoji** |
| Remove emoji of the space | yes | yes | those they added | no | those they added; **Remove emoji of others**, all |
| Manage bots, tokens, webhooks, commands, event subscriptions and workflows | yes | yes | setting | no | **Manage integrations** |
| Start workflows, run commands of the space | yes | yes | yes | no | yes |
| Connect an [application of your own](../integrations/ai-assistants.md) | if the space is open to them | if the space is open to them | if the space is open to them | no | if the space is open to them |

## What members and guests may at first

| Role | Permission | At first |
| --- | --- | --- |
| **Member** | **Invite members** | off |
| **Member** | **Create channels** | on |
| **Member** | **Use @channel and @here** | on |
| **Member** | **Create groups** | off |
| **Member** | **Add emoji** | on |
| **Member** | **Manage integrations** | off |
| **Guest** | **Use @channel and @here**, only if members may as well | off |

How to change it is described under [What members and guests may](../space/members-and-roles.md#what-members-and-guests-may). Whether applications may connect to the space is one of its [settings](../space/settings.md#connected-applications), which only owners change.

:::note
**Manage integrations** is a far-reaching permission: a bot can read every channel it is added to and pass on what is written there. **Manage members** is another: whoever has it can pass on every other permission of their own role.
:::
