---
title: Permissions
description: The complete table of what owners, admins, members and guests may do in a space, and which rights the space can grant.
---

What the roles are for and how to change one is in [Members and roles](../space/members-and-roles.md).

“Setting” means: allowed if the [settings of the space](../space/settings.md) say so. The name of the setting is in the [last section](#rights-the-space-can-grant).

## Space and members

| Action | Owner | Admin | Member | Guest |
| --- | --- | --- | --- | --- |
| Change the settings of the space | yes | yes | no | no |
| Open the space to [connected applications](../integrations/ai-assistants.md) | yes | no | no | no |
| See, add and remove the [domains](../space/domains.md) whose addresses may join | yes | no | no | no |
| Invite members | yes | yes | setting | no |
| Invite guests | yes | yes | no | no |
| Turn a member into a guest and a guest into a member | yes | yes | no | no |
| Assign the roles admin and member | yes | yes, except to owners | no | no |
| Deactivate or remove people | yes | yes, except owners | no | no |
| Appoint and demote owners | yes | no | no | no |
| Set after how many days [messages are deleted](../space/retention.md), in the space or in one channel | yes | no | no | no |
| Read the audit log | yes | no | no | no |
| [Import a Slack workspace](../space/import.md) | yes | no | no | no |
| Export the space | yes | no | no | no |
| Delete and restore the space | yes | no | no | no |
| Set a [status](../account/status.md) of their own | yes | yes | yes | yes |
| Fill in their own [profile card](../account/profile-card.md) | yes | yes | yes | yes |
| See the email address and the phone number of others | yes | yes | yes | no |
| Leave the space | yes, except the last owner | yes | yes | yes |

## Channels

| Action | Owner | Admin | Member | Guest |
| --- | --- | --- | --- | --- |
| Browse and join public channels | yes | yes | yes | no |
| Create channels | yes | yes | setting | no |
| Change topic and description | yes | yes | in their channels | no |
| Rename | yes | yes | channels they created | no |
| Make private | in their channels | in their channels | channels they created and belong to | no |
| Let [only certain people post](../channels/manage.md#let-only-certain-people-post), and name them | in their channels | in their channels | channels they created and belong to | no |
| Add members | yes | yes | in their channels | no |
| Add guests | yes | yes | no | no |
| Remove people | yes | yes | no | no |
| Set the default channels and the main channel | yes | yes | no | no |
| Archive and delete | yes | yes | no | no |
| Share with another space | yes | yes | no | no |
| See the names of all private channels and set their [retention](../space/retention.md#a-channel-with-a-period-of-its-own) | yes | no | no | no |
| Delete private channels without an active member | yes, only through the API | no | no | no |

Owners and admins have these rights in public channels and in the private channels they belong to. Nobody can read a private channel from outside, whatever their role.

## Messages

| Action | Owner | Admin | Member | Guest |
| --- | --- | --- | --- | --- |
| Write, react, upload files, search | yes | yes | yes | in their channels |
| Edit and delete own messages | yes | yes | yes | yes |
| Edit messages of others | no | no | no | no |
| Delete messages of others, remove their files | yes | yes | no | no |
| Pin and unpin messages, those of others too | yes | yes | yes | yes |
| Forward messages they can read to where they may write | yes | yes | yes | yes |
| Add, change, move and remove links of a conversation, those of others too | yes | yes | yes | yes |
| Schedule messages | yes | yes | yes | yes |
| Save messages for later, with a reminder | yes | yes | yes | yes |
| Be notified about [keywords of your own](../account/notifications.md#be-notified-about-words-of-your-own) | yes | yes | yes | yes |
| Use `@channel` and `@here` | yes | yes | setting | setting |
| Open a direct message | with anyone | with anyone | with anyone | with people in their channels |
| Start and join calls | yes | yes | yes | yes |
| Use the built-in commands | yes | yes | yes | yes |

In a channel where [only certain people may post](../channels/manage.md#let-only-certain-people-post), members and guests need their name on its list to write, forward or schedule messages there, start a call or a workflow, pin or change links. Reading, reacting, joining a call and changing their own messages stay open to them, and replying in threads unless the channel restricts that too.

## Groups, emoji and integrations

| Action | Owner | Admin | Member | Guest |
| --- | --- | --- | --- | --- |
| See and mention groups, belong to one | yes | yes | yes | no |
| Create and change groups | yes | yes | setting, only their own | no |
| Add emoji to the space | yes | yes | setting | no |
| Remove emoji of the space | yes | yes | those they added | no |
| Manage bots, tokens, webhooks, commands, event subscriptions and workflows | yes | yes | setting | no |
| Start workflows, run commands of the space | yes | yes | yes | no |
| Connect an [application of your own](../integrations/ai-assistants.md) | setting | setting | setting | no |

## Rights the space can grant

| Setting | At first |
| --- | --- |
| **Members may invite** | off |
| **Members may create channels** | on |
| **Members may use @channel and @here** | on |
| **Members may create groups** | off |
| **Members may add emoji** | on |
| **Members may manage bots** | off |
| **Open this space to applications**, changed only by owners | off |
| **Guests may use @channel and @here**, only if members may as well | off |

What each one does is described under [Settings of the space](../space/settings.md).
