---
title: Troubleshooting
description: Quick answers for common problems – signing in, missing emails and notifications, channels you cannot find, messages and files that are not sent, and calls.
---

Every heading is a problem. The steps below it are sorted by how often they help.

## Sign-in and account

### The email with the link does not arrive

1. Look in the spam folder.
2. Check the address and choose **Send again**.
3. Wait a few minutes; only a few emails go to one address within an hour.
4. Ask whoever invited you or the administrator of your installation whether your address may register.

### The link says it is no longer valid

A link works once and for 30 minutes. Ask for a new one. If you asked several times, use the link from the latest email.

### My password is not accepted

After 10 failed attempts in a row, the account is locked for a few minutes, even for the right password. If the attempts came from somewhere else, you can still sign in with a browser in which you have used your password in the last 90 days. Otherwise wait, then try again or [set a new password](../start/account.md#forgot-your-password).

If you always signed in through a provider such as Google or Microsoft, use its button. Your account may not have a password of its own.

### I lost the device with my one-time codes or my passkey

Enter one of your recovery codes instead of the six digits. If Nacho asks for a passkey, first choose **Use a recovery code instead** or, if you use one-time codes as well, **Use a one-time code instead**: the field there also takes a recovery code. If you no longer have the codes, only the administrator of your installation can take the one-time codes and passkeys off your account.

### An invitation is no longer valid

It has expired, was revoked or is used up. Ask the person who invited you for a new one. “You need a new invitation” means that you were in the space before: an invitation from before you left does not let you back in. If the invitation was sent to another address, sign in with the account of that address.

### I do not see the space of my company

A space that is open to the addresses of your company stands under **Open invitations** in the space rail. If it does not:

1. Check that your account has the [address of your company](../account/security.md#change-your-email-address). An address under a subdomain is another one.
2. If you were in the space before, you need a new invitation.
3. Otherwise ask the owners of the space: the domain may not be [proven](../space/domains.md) or may have lapsed.

## Notifications

### I get no notifications

The steps are in [Notifications](../account/notifications.md#no-notifications-arrive). On an iPhone, notifications arrive only in the [app on the Home Screen](../start/apps.md#iphone-and-ipad).

### I get too many notifications

Set busy channels to **Mentions only** or mute them with the bell: [Change a conversation](../account/notifications.md#change-a-conversation). For quiet evenings and weekends, [set your working hours](../account/notifications.md#set-your-working-hours); for an hour without interruptions, [pause your notifications](../account/notifications.md#pause-notifications).

## Channels and people

### I cannot find a channel

- Search for it with the [quick switcher](../start/interface.md#jump-anywhere-with-the-quick-switcher) or in the list of all channels.
- If it does not appear, it is private. Somebody who belongs to it has to add you.
- Guests see only the channels they were added to.
- Are you in the right space? Channels belong to exactly one.

### There is no composer in a channel

The channel is archived, or [only certain people may post](../channels/manage.md#let-only-certain-people-post) in it. The line in its place says which, and who they are. Ask one of them, or reply in a thread if the channel allows it.

### An entry in a menu is locked

You do not have the right to do it. The reason stands next to the entry; who may do what is in [Permissions](./permissions.md).

### I cannot leave the space or give up the role of owner

You are the last owner. Make somebody else an [owner](../space/members-and-roles.md#several-owners) first.

## Messages and files

### “Not sent.” stands below my message

The connection was interrupted. Choose **Try again**, or **Discard** to delete the message. A message is never sent twice by trying again.

### “No connection. Nacho keeps trying.”

Check your internet connection. As soon as it is back, Nacho connects by itself and loads what you missed. If only Nacho cannot be reached, reload the page; if that does not help, ask your administrator.

### A file cannot be uploaded

- A file may be at most 100 MB large, and a message carries at most 10.
- “This space has run out of storage”: files or messages have to be deleted first.
- “Deleted files still fill the storage of this space”: only time helps here. [Why](../messages/files.md#limits)
- If it is there but cannot be opened, the virus check has not finished or has blocked it: [Files](../messages/files.md#the-check-for-viruses).

### I cannot record a clip

The browser, in the desktop app the system, has to allow the microphone, for a video also the camera, and nothing can be recorded during a call: [If recording does not work](../messages/clips.md#if-recording-does-not-work).

### The search does not find a message

The search covers only conversations you belong to: [What is searched](../messages/search.md#what-is-searched). It finds whole words and what begins with the last one. Only some installations find [other parts of words](../messages/search.md#parts-of-words), and there a new message takes a few seconds to be found.

### Old messages are gone

If the conversation begins with “Older messages have been deleted.”, the space deletes its messages after a number of days; the line below says after how many. Nobody can bring them back: [Retention](../space/retention.md).

### A scheduled message was not sent

It is under **Drafts and scheduled** with the reason: [If a message is not sent](../messages/schedule.md#if-a-message-is-not-sent).

## Calls

### Nobody hears me, or I hear nobody

1. Is the microphone on? The button in the call shows it.
2. Has the browser allowed the microphone for the address of Nacho, or in the desktop app the system for Nacho?
3. Is the right device selected under **Choose devices**?
4. Choose **Turn on sound** if the button is shown.

### I cannot share my screen

- Two people already share theirs: wait until one of them stops.
- On phones you can watch shared screens but not share your own. Use a browser on a computer.
- In the desktop app, the button is there [from macOS 15 on](../start/apps.md#share-your-screen-on-macos). On an older macOS, on Windows and on Linux, use a browser.
- Nothing happens after your choice: allow the browser to record the screen in the privacy settings of the system.

### There is no phone button

Your installation does not offer calls, you use the desktop app on Windows or Linux or an [old version](../start/apps.md#updates) of it on macOS, the channel is archived or shared with another space, or only certain people may start one there.

## Integrations

### A webhook, a command or a workflow does nothing

- Webhook: the answer of the call names the reason, see [Errors](../integrations/webhooks.md#errors).
- Workflow: open it and look at **Runs**; see also [When a workflow does not run](../integrations/workflow-reference.md#when-a-workflow-does-not-run).
- Command: “The system behind this command gave no usable answer” means that your own system did not answer in time or with an error.
- Event subscription: look at **Last calls**.

## Nothing here helps

Ask the owners of your space first, then the administrator of your installation. It helps them if you say what you did, what you expected, what happened instead, when it was and which browser you use.

If you think you have found a bug in Nacho, report it on [GitHub](https://github.com/u-nik/nacho-chat/issues). Do not put any confidential content there.
