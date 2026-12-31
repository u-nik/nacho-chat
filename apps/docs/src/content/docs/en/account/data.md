---
title: Your data and deleting your account
description: How to download everything Nacho stores about you, how to delete your account and what stays in the spaces afterwards.
---

## Download your data

Open your profile, go to **Your data** and choose **Download data**. You get a JSON file with

- your profile, your picture and your settings,
- your current sessions, when you signed in with your password in a browser in the last 90 days (not which browser it was), and the browsers that receive web push,
- the names of your passkeys and the providers you linked,
- the applications you connected,
- for every space you belong to: your membership, the title and the phone number on your [profile card](./profile-card.md) and the [status](./status.md) you set there, your conversations, what you wrote, with the text of a [self-deleting message](../messages/self-deleting.md) only while it exists, what your messages [said before you edited them](../messages/write.md#get-an-earlier-text-back), which self-deleting messages you opened and when, details of your files, your reactions, [acknowledgements](../messages/priority.md) and pins, the links you added, your scheduled messages, your drafts, which messages you saved, up to where you have [seen your direct messages](./profile.md#keep-to-yourself-what-you-have-seen), and your keywords.

Not included are messages of other people, also when you [forwarded](../messages/forward.md) them, passwords and spaces you have left. The files themselves are not in it either, only their details.

## Delete your account

1. Open your profile and go to **Delete account**.
2. Choose **Delete account …**.
3. Enter your email address to confirm and choose **Delete account**.

You are signed out on all devices at once. Within a few minutes your sign-in, your profile and your memberships are gone. This cannot be undone.

If you are the only owner of a space, Nacho names it first. Make somebody else an owner there or [delete the space](../space/export-and-deletion.md#delete-a-space).

## What stays

Your messages and files stay in the spaces, so that conversations remain readable; if a space has a [period for its messages](../space/retention.md), until that is over. Instead of your name they show **Deleted user**. What a message said before you edited it is deleted with your account. If you want to remove single messages, delete them before you delete your account. A private channel in which nobody is left without you is deleted with everything in it, and so is your [chat with yourself](../channels/direct-messages.md#your-chat-with-yourself) in every space.

You can register again with the same address later, as a new account without spaces.

## What others see about you

- Members of a space see your name, your picture, your role, your email address, whether you are online and the [status](./status.md) you set, and on your [profile card](./profile-card.md) also the title and the phone number you entered and, unless you hide it, your local time. Guests see neither your email address nor your phone number.
- In a direct message, the others see [which of their messages you have seen](../channels/direct-messages.md#see-who-has-seen-your-message), but not when. You can [switch that off](./profile.md#keep-to-yourself-what-you-have-seen).
- Nobody sees which other spaces you belong to, except in [shared channels](../channels/shared-channels.md).
- Owners and admins cannot read direct messages or private channels they do not belong to. The exception is a conversation with a bot in it: whoever [manages bots](../integrations/overview.md#who-may-set-them-up) can read what the bot reads.
- An [application somebody connected](../integrations/ai-assistants.md) reads what that person can read, and its provider receives it.
