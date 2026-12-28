---
title: Slash commands
description: All built-in commands, from /join to /help, how to run them, and how commands of your own space fit in.
---

A command is a shortcut you type instead of clicking. It starts with a slash at the beginning of the message.

![The list of commands that opens after typing a slash](../../../../assets/screenshots/en/messages/slash-commands.webp)

## Run a command

1. Type `/` in the composer. A list with all commands opens.
2. Type on to narrow the list, pick a command with the arrow keys and press <kbd>Enter</kbd> or <kbd>Tab</kbd>.
3. Add what the command needs, such as a name, and press <kbd>Enter</kbd>. For `/pause`, a second list offers the times.

A command is never sent as a message. Mistyped commands show an error at the composer. Replies marked with **Only you can see this.** are visible only to you and are gone after reloading.

To send a text that begins with a slash, type two: `//etc/hosts` sends `/etc/hosts`.

## Built-in commands

| Command | Effect |
| --- | --- |
| `/join #channel` | Join a public channel |
| `/leave` | Leave this conversation |
| `/invite @member` | Add somebody to this conversation |
| `/remove @member` | Remove somebody from this conversation |
| `/topic text` | Set the topic of the channel; without text, clear it |
| `/rename name` | Rename the channel |
| `/archive` | Archive the channel |
| `/dm @member [text]` | Open a direct message with one or more people, and send the text right away if there is one |
| `/mute`, `/unmute` | Switch notifications of this conversation off or back to their default |
| `/away`, `/active` | Show yourself as [away or as active](../account/status.md#show-yourself-as-away) |
| `/status [emoji] [text]` | [Set a status](../account/status.md#set-a-status) without an end, such as `/status 🌴 On vacation`; `/status clear` takes it away |
| `/pause time` | [Pause your notifications](../account/notifications.md#pause-notifications) for `30m`, `1h` or `2h`, until `tomorrow` or `monday` at 9:00, or until a time such as `17:30` |
| `/resume` | End the pause; outside your working hours, notify you anyway |
| `/who` | Show who belongs to this conversation |
| `/search term` | Search for the term |
| `/me text` | Say what you are doing: “*Anna is on the way*” |
| `/shrug [text]` | Send the text with ¯\\\_(ツ)\_/¯ at the end |
| `/help` | Show all commands |

A command can do only what you may do anyway. `/archive`, for example, works only for people who may archive the channel.

## Commands of your space

Owners, admins and everybody whose [role](../space/members-and-roles.md#roles-of-your-own) allows **Manage integrations** can add commands that call another system, such as `/ticket` or `/deploy`. They appear in the same list, together with the bot that answers. How to set them up: [Custom commands](../integrations/custom-commands.md). Guests can use the built-in commands only.
