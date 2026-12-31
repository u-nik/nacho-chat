---
title: Retention
description: How owners let a space or a channel delete its messages after a number of days, when a change applies, what is deleted and what stays in storage and backups for a while.
---

A space keeps its messages forever until an owner sets a period. From then on, Nacho deletes every message that is older, for everybody and for good. That is for companies that may not keep their chats forever.

Only owners set a period. Everybody can see which one applies.

## Set a period

![The section Retention in the settings of a space, with one period for channels and one for direct messages](../../../../assets/screenshots/en/space/retention.webp)

1. Open the **Settings** of the space and go to **Retention**.
2. Choose a period for **Messages in channels** and one for **Direct messages**: one of the suggested ones, **Another period …** with 1 to 3,650 days, or **Keep forever**.
3. Choose **Set period**.
4. If messages are to be deleted sooner than before, Nacho says how many are already older than the new period. Check the number and choose **Set period** again.

## When a change applies

| Change | Applies |
| --- | --- |
| The first period, or a shorter one | after seven days |
| A longer period, or **Keep forever** | at once |

During the seven days, the period from before stays in effect. All owners are told by email, and each of them can choose **Take back** next to the period. Setting yet another shorter period in that time starts the seven days anew.

After that, Nacho looks every hour for messages that have become too old. Nobody can bring back what it has deleted.

## What is deleted

What counts is when a message was sent, not when it was edited. That a message is pinned, saved, acknowledged or has reactions does not keep it.

- A message goes with its text, what it said [before it was edited](../messages/write.md#get-an-earlier-text-back), its files, reactions, [acknowledgements](../messages/priority.md) and link previews. It is no longer pinned, nobody has it in their saved messages, activity or search results any more, and a link to it leads nowhere.
- Replies are messages of their own and go after their own time. As long as a thread has younger replies, or somebody has scheduled one, the line **Message deleted** stays in place of its first message.
- Where somebody [forwarded](../messages/forward.md) the message, their own comment stays, and instead of the message it says **The original was deleted**.
- The entry of a [call](../messages/calls.md) goes after its time as well.
- A [scheduled message](../messages/schedule.md) counts from the moment it is sent.
- A [draft](../messages/write.md#drafts) is not a message yet and stays. Only the draft of a reply goes, together with the first message of its thread.

Channels, their members and the [audit log](./audit-log.md) stay. Archived channels are not spared: their messages go after the same time.

## A channel with a period of its own

A channel can keep its messages for a shorter or longer time than the space, or forever.

1. Open the menu of the channel, choose **Settings** and go to **Retention**.
2. Choose a period under **Messages in this channel**, or “As the space” to take back the exception.
3. Choose **Set period**. The seven days apply here as well.

Channels from an [import](./import.md) into a space that has a period keep their messages forever at first, because those are often years old. To delete them like all others, choose “As the space” in each of these channels.

Channels that you do not belong to and that are private are listed in the settings of the space, below the periods, under **Private channels you do not belong to**. You see their names and their periods there and can change them with **Change …**, but you see nothing of what is written in them.

## What everybody sees

If there is a period, the beginning of a conversation says “Messages are deleted after 90 days.”, and if another one is about to apply, also from which day on. For a channel, its settings say so too. The period for direct messages applies to your chat with yourself as well. If something has been deleted already, the conversation begins with “Older messages have been deleted.”

## What stays for a while

- Files: nobody can open them any more, but they stay in the storage of the installation for another 30 days and count as **Kept after deletion** there.
- Backups: they can hold a message for up to 85 days after it is deleted, and a file for as long after it has left the storage. Whoever runs your installation knows the exact period.

Nacho cannot delete what has left the space: emails about messages, [exports](./export-and-deletion.md#export-a-space), files somebody downloaded, and what [bots](../integrations/bots.md) or [connected applications](../integrations/ai-assistants.md) have read. In a [shared channel](../channels/shared-channels.md), each space applies its own period, and the other space keeps its copy for as long as it wants.

## Related

- [Delete a single message](../messages/write.md#edit-or-delete-a-message)
- [Settings of a space](./settings.md)
- [Manage a channel](../channels/manage.md)
