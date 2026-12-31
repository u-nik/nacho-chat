---
title: Direct messages
description: How to write to one person or a small group outside of channels, how to go through all your direct messages in one list, how you see that a message was seen, and who can see them.
---

A direct message is a private conversation with one to seven other people in the same space. Nobody else can see it, not even owners and admins. There are two exceptions: whoever manages the bots of the space can read what a bot in the conversation reads, and an [application](../integrations/ai-assistants.md) that one of you has connected can read along; whoever provides it then receives what it reads.

![The dialog for a new direct message with two people selected](../../../../assets/screenshots/en/channels/direct.webp)

## Start a direct message

1. Click the plus sign next to **Direct messages** in the sidebar (**New direct message**).
2. Select one or more people.
3. Choose **Open conversation**.

Faster ways: press <kbd>Mod</kbd>+<kbd>K</kbd> and type the name, or `/dm @member Hello!` from any conversation.

If the conversation exists already, it opens again: the same people always have the same direct message.

## All direct messages in one list

Choose **Direct messages** at the top of the sidebar, or press <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>D</kbd>. The list takes the place of the sidebar and shows what was said last in each conversation and when, the latest first. The conversation you select opens beside it.

![The list of all direct messages with the last message of each, next to the open conversation](../../../../assets/screenshots/en/channels/direct-list.webp)

- **Unread only** leaves the conversations with something unread. A muted one is among them only if a message mentions you.
- Type a name into the field at the top to narrow the list. Several names find a group. The text of messages is found with the [search](../messages/search.md).
- The direct messages you have put into a [group of your own](./sidebar.md#put-conversations-into-a-group) are in the list too.
- The plus sign starts a new direct message (**New direct message**).
- New messages change the list at once. While you point at it, everything stays where it is.
- With the keyboard, the arrow keys lead from the field into the list, and <kbd>Enter</kbd> opens a conversation. <kbd>Alt</kbd>+<kbd>↑</kbd> / <kbd>↓</kbd> go to the previous or next one in the list.
- The arrow at the top left leads back to the sidebar.
- On a phone the list is a page of its own. The back button leads from a conversation back to it.

A reply in a [thread](../messages/threads.md) counts as the last message only if it was also sent to the conversation. If the last message is deleted, the one before it shows.

## See who has seen your message

Your newest message in a direct message carries a small mark at its right edge:

- A check mark: the message is sent, and the others have not seen it yet.
- An eye: the others have seen it. In a group it appears once everybody has; it does not wait for people who have left the space or are deactivated.

![A direct message: an eye at the first message of one's own, which the other person has seen, and a check mark at the newest](../../../../assets/screenshots/en/channels/seen.webp)

If you write again before the others look, the eye stays at the last message they have seen, and the newest one carries the check mark. Only your own messages have a mark, and only you see it.

In a group, open the menu of one of your own messages and choose **Seen by …** to see who has seen it so far.

- A message counts as seen once the end of the conversation was in view in a window that was open and in front. That goes for everything above it too, even for what the other person has skipped. Marking a conversation as read, a notification or the [list of all direct messages](#all-direct-messages-in-one-list) does not count.
- Seen stays seen, even if the other person marks the message as unread afterwards. Nacho does not show when somebody saw it.
- A reply in a thread has a mark only if it was also sent to the conversation. Channels, your chat with yourself, a direct message with only a [bot](../integrations/overview.md) and one with somebody [from another space](./shared-channels.md) have none.
- You can [switch this off for yourself](../account/profile.md#keep-to-yourself-what-you-have-seen), and whoever manages the space can [switch it off for everybody](../space/settings.md#messages). Whoever has switched it off sees no marks. Their conversation partners keep the check mark, and the eye never comes, in a group too; there, **Seen by …** says that not everybody shows what they have seen, without a name. It leaves that out if only one other active person remains in the group, because it could only be them.

## Your chat with yourself

In every space there is a direct message that only you are in. It stands under **Direct messages**, in the group you put it into or, with a star, under **Favorites**, and always in the list of all direct messages, with your name and "(you)". Use it for notes, to-dos, links and files.

- It is there from the start, for guests too. Nobody has to open it.
- You cannot leave, archive or delete it, and nobody can be added. Single messages in it can be deleted as everywhere.
- It has no button for a call.
- If you [delete your account](../account/data.md#delete-your-account), it is deleted with everything in it.

## Good to know

- The participants never change. With one person more or less, a new conversation begins. If more people are likely to join, a private channel is the better place.
- A direct message notifies about every message by default, a channel only about mentions. The bell in the header changes that.
- Everybody in it may use `@channel` and `@here`.
- If somebody leaves the space, the conversation stays for the others.
- The ones you need most often can stand at the top of your sidebar, as [favorites](./sidebar.md#mark-favorites).
- Guests can write to the people they share a channel with.
- Two people who share several spaces have a separate direct message in each.

## Related

- [Calls](../messages/calls.md) work in direct messages as well.
- [Notifications](../account/notifications.md)
