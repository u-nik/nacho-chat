---
title: Connect an AI assistant
description: How to let Claude, ChatGPT or another application read and write in Nacho as you, what it can see, what others notice and how to end it.
---

You can connect an AI assistant you already use with Nacho. You then ask it there what you missed, have it look for a decision or sum up a thread, and, if you allow it, have it answer for you. Nacho calls this a connected application; it works with every application that supports the Model Context Protocol (MCP).

A connected application acts as you. It sees what you see and does what you may do, in the spaces you choose for it, and nothing more.

:::caution
Whoever provides the application receives everything it reads, private channels and direct messages included. That concerns what others wrote, too. Connect only applications your team may use for this.
:::

## What you need

- An owner has [opened the space to applications](#open-a-space-to-applications).
- You are a member, admin or owner there. Guests cannot connect applications.

## Connect an application

1. Open your profile and go to **Connected applications**.
2. Copy the **Address for applications** with **Copy**. It ends in `/mcp` and is the same for all your spaces.
3. Enter the address in the application: [Where the address goes](#where-the-address-goes).
4. The application opens Nacho in your browser. Sign in if you are asked to. If you have no password and signed in more than ten minutes ago, choose **Sign in** and do so once more; only then does the page show your spaces.
5. Check **The application comes from** and **Your browser goes back to**. Both have to belong to the application you started from. Its name proves nothing.
   - With a program that connects from your own computer, such as Claude Code, your browser goes back to “A program on this device”. Any program there could ask, so allow it only if you started this just now.
6. Select the **Spaces it may reach**.
7. Switch on **May also write** only if it is to write for you.
8. Choose **Allow**. If you signed in more than ten minutes ago, you enter your password first.

![The page on which Nacho asks whether an application may act as you, with the choice of spaces and the switch for writing](../../../../assets/screenshots/en/integrations/assistant-ask.webp)

:::caution
Allow an application only if you started connecting it yourself just now. If the page opens by itself, or behind a link somebody sent you, choose **Do not allow**.
:::

### Where the address goes

These are the places in December 2026; the providers change their menus.

| Application | Where to enter the address |
| --- | --- |
| Claude on the web, on the desktop and on the phone | Settings → Connectors → “Add custom connector”. In a Team or Enterprise plan, an owner of the plan adds it first, then each person connects. |
| Claude Code | `claude mcp add --transport http nacho https://chat.example.com/mcp`, then `/mcp` in Claude Code to sign in |
| ChatGPT | Plugins → “+” → “Add custom MCP server”, with OAuth and the Client ID Metadata Document (CIMD) |
| Another one | Where it takes the address of a remote MCP server |

Claude and ChatGPT call your installation from their provider's servers. That works only if the installation can be reached from the internet. Claude Code calls it from your own computer.

## What it can do

| It can always | Only with **May also write** |
| --- | --- |
| list your spaces, channels and direct messages | send messages and replies |
| show what is unread, without marking it as read | edit your messages |
| read channels, threads and direct messages | schedule messages |
| search messages | add and remove reactions |
| find members by name, without their email address | open direct messages |

It sees the name and type of a file, not its content, and of a [self-deleting message](../messages/self-deleting.md) only that there is one. It cannot delete messages, upload files, create channels, change who belongs to them, take part in calls, or change settings and your account. It never writes `@channel` or `@here`, even if you may.

What you ask is up to you, for example:

- “What did I miss in Nacho since yesterday? Mentions first.”
- “Look up in Nacho when we agreed on the date for the launch, and give me the link to the message.”
- “Answer Clara in the thread that I will look at it this afternoon.”

## What others see

A message it sends or edits for you carries “via” and the name of the application next to your name, for everybody. The mark stays when you end the connection. Reactions carry none.

![A message by Anna Berger with the mark via Assistant next to her name](../../../../assets/screenshots/en/integrations/assistant-via.webp)

Otherwise it is your message: it notifies others, and you can edit and delete it. If it edited one badly, [get the earlier text back](../messages/write.md#get-an-earlier-text-back); it cannot see that text itself. Only new links in it get no preview.

An application never makes you appear online. Nobody sees that an application reads. Who connected which one is found only by those who may read the [audit log](../space/audit-log.md).

## See and end connections

Your profile lists under **Connected applications** what each one may do, which spaces it reaches, when it was last used and when it ends.

![The connected applications in the profile, with the address to copy and one application that may read and write](../../../../assets/screenshots/en/integrations/assistant-connected.webp)

Choose **Disconnect** to end one. It gets nothing from Nacho any more from then on. What it has read stays with whoever provides it. What it has scheduled for you still goes out: look under **Drafts and scheduled** in the sidebar of each space it reached and delete what you do not want.

A connection also ends

- after 30 days without use, and after 90 days in any case,
- when you set, change or reset your password,
- when you unlink the provider you were signed in with when you allowed it,
- when the administrators of your installation end your sessions, or that provider reports that all your sign-ins have ended, not just one,
- when the application gives up its access, or Nacho suspects that somebody else has it too, and
- when you delete your account.

If you leave a space, the application no longer reaches that space. If you come back, connect it once more to allow it there. Signing out in the browser, or at the provider you sign in with, does not end a connection.

You can have up to 50 connections. Connecting the same application again, for example on a second computer, makes another one.

## Open a space to applications

Only owners can do this.

1. Open the menu behind the name of the space and choose **Settings**.
2. Go to **Connected applications** and switch on **Open this space to applications**.
3. Choose **Save**.

![The section Connected applications in the settings of a space](../../../../assets/screenshots/en/space/applications.webp)

From then on, every member can let an application of their own choice read what they can read there. Agree in your team which ones are allowed, and tell everybody, including people from other spaces in [shared channels](../channels/shared-channels.md).

If you switch it off again, no application reaches the space any more, not even one connected before. The connections stay, though: if you open the space again, they work there again. You cannot end the connection of a single member; ask them to disconnect it, or close the space. If you deactivate or remove the member, their application no longer reaches the space either. The [audit log](../space/audit-log.md) shows who connected which application and when that ended.

## Stay careful

An assistant reads what others write, and a message can contain instructions meant for it. It may then do something you did not ask for. Nacho limits what can come of it to the spaces and rights you chose, but cannot rule it out.

- Leave **May also write** off if the application only has to read.
- Have the application ask you before it sends something, if it offers that.
- Read what it wrote for you; you can edit or delete it at any time.

## If it does not work

| What you see | What helps |
| --- | --- |
| “The application could not be verified.” | Try again later. If it stays that way, ask the administrator of your installation: the application may be unknown there or its provider out of reach. |
| A space cannot be selected | It is closed to applications, or you are a guest there. The reason stands next to it. |
| The application asks to sign in again and again | Its access has ended. Connect it again. |
| The application does not reach the address | The installation may not be reachable from the internet. Ask its administrator. |
| **Connected applications** is missing in your profile | The installation has switched them off. |

## Related

- [Automate and connect](./overview.md)
- [Settings of a space](../space/settings.md#connected-applications)
- [Sign-in and security](../account/security.md)
- [Bots and the API](./bots.md), for programs that act as a bot instead of a person
