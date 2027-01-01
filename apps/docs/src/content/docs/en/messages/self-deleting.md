---
title: Self-deleting messages
description: How to send a message that is covered until its readers open it and gone a short time later, who can read it, and what it does not protect from.
---

A door code or a temporary password should not stay in a conversation for years. A self-deleting message is covered until somebody opens it. From then on that person can read it for a short time, and then it is gone.

An owner has to [allow such messages](../space/settings.md#self-deleting-messages) in the space first.

## Send one

![The menu next to the message field with the four times a message stays readable](../../../../assets/screenshots/en/messages/self-deleting.webp)

1. Open the conversation and choose **Self-deleting message**, the timer next to the field.
2. Choose how long the message is readable once opened: **1 minute**, **10 minutes**, **1 hour** or **1 day**.
3. Write the message and send it. As long as a line above the field says that the message deletes itself, it will.

After sending, the field is back to ordinary messages. **Send as an ordinary message** in the same menu takes the choice back before that. The choice applies on the device you made it on and until you sign out: if you go on writing on another device or after signing in again, choose it once more.

It works in channels and in direct messages, but not in threads, in your chat with yourself or with bots alone, in [shared channels](../channels/shared-channels.md) and for [scheduled messages](./schedule.md). It holds text only, no files and no recordings. You can mark it as [important or urgent](./priority.md).

## Read one

![A covered message that says how long it can be read once opened, with the button to open it](../../../../assets/screenshots/en/messages/self-deleting-covered.webp)

Everybody in the conversation sees who sent the message and when, but not what it says. Before you open it, it says how long you will have. Scrolling past it does not open it.

1. Choose **Open**. Your time starts now, and the message shows how much is left.
2. When it is over, the text disappears by itself.

The time goes on if you reload the page, look at another conversation or change to another device. **Open again** shows the text for what is left of it.

You can open the message if you belonged to the conversation when it was sent, also as a guest. Whoever joins later sees that there was one and cannot open it. Bots and [connected applications](../integrations/ai-assistants.md) cannot open it either.

If you are mentioned in it, Nacho notifies you. The notification says **Self-deleting message** instead of the text.

## What you see as the author

**Show text** shows you your own message for as long as it exists. Below it you see how many of the people who can open it have done so, but not who. Nobody else sees that number.

In a direct message, the [eye](../channels/direct-messages.md#see-who-has-seen-your-message) at its edge says only that the others have seen the covered message, not that they have opened it.

## When it is gone for everybody

The message is deleted for everybody, you included,

- as soon as everybody who can open it has done so and their time is over,
- at the latest seven days after you sent it, or earlier if the space has a shorter [period for its messages](../space/retention.md).

You can delete it earlier yourself, and so can everybody who may [delete messages of others](./write.md#edit-or-delete-a-message). The line **Message deleted** stays in its place.

## What does not work with it

- You cannot edit it, reply to it, forward it, pin it or save it for later. Reactions work.
- You cannot [ask for acknowledgement](./priority.md#ask-for-acknowledgement). You see how many have opened it instead.
- Search does not find it, and links in it get no preview.
- [Keywords](../account/notifications.md#be-notified-about-words-of-your-own) do not notify anybody about it.
- [Workflows](../integrations/workflows.md) do not start on it, and the [export of the space](../space/export-and-deletion.md#export-a-space) does not contain its text.

## What it does not protect from

- Whoever reads the message can copy it, take a screenshot or a photo of the screen, or tell somebody.
- Backups of the installation can hold the text for up to 85 days after it is deleted. Whoever runs your installation knows the exact period.

It keeps a conversation tidy. It is not encryption: for something that must stay secret for good, use a password manager, and change a password you have sent this way.
