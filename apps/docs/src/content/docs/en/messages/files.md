---
title: Files
description: How to send files and pictures, find all files of a conversation, what the check for viruses means, who can open a file and how to remove one.
---

![The composer with two attached files, each with its name and size](../../../../assets/screenshots/en/messages/files.webp)

## Send files

1. Choose **Attach files** (the paper clip), drag files into the conversation, or paste them from the clipboard.
2. Wait until they are uploaded. Add a text if you like.
3. Send the message.

A message can consist of files alone. PNG, JPEG, GIF and WebP pictures are shown in the history, and recordings as MP4, M4A or WebM [play there](./clips.md#play-a-clip). Other files appear as a card with name, type and size. Click a picture to open it in a new tab; the download button of a card saves the file.

## Find all files of a conversation

Click **Files** in the header of the conversation, next to the pin, or press <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>E</kbd>. In a narrow window, **Files** is in the menu with the three dots.

![The column with all files of a channel next to the conversation](../../../../assets/screenshots/en/messages/all-files.webp)

The list shows what was sent in messages and in threads, the newest first. Narrow it to **Images** or **Other files**, or enter a part of the name.

A click opens or downloads the file. The speech bubble next to it leads to the message it was sent with.

Files that are still being checked, are blocked or were deleted are not in the list.

## The check for viruses

If your installation has a virus scanner, every file is checked before anybody can open it. Without one, every file shows **Not checked**.

| Shown on the file | Meaning |
| --- | --- |
| **Being checked …** | The check is running, usually for a few seconds. The file cannot be opened yet. |
| **Blocked** | The check found something. Nobody can open the file, and the sender is told the reason. |
| **Not checked** | There is no scanner, or it cannot look inside, for example because an archive is encrypted. The file can be opened; do that only if you trust the sender. |

A picture that was not checked appears as a card to download, not as a picture in the history. Your installation can decide to show such pictures all the same; they then stand in a frame that says **Not checked**. A picture sent before it decided so stays a card: send it again, unless it is too large to be shown at all ([Limits](../reference/limits.md#files-and-pictures)).

## Who can open a file

Exactly the people who can read the conversation it was sent in. A copied address does not work for anybody else. If somebody [forwards](./forward.md) the message, a copy of the file goes along, for the people who can read it there.

## Remove a file

Open the menu with the three dots on the file and choose **Remove file**. The text and the other files stay. The person who sent it can do this, and so can everybody who may [delete messages of others](../reference/permissions.md#messages). If the message has neither text nor another file, delete the message instead. A single file of a [forwarded message](./forward.md) cannot be removed.

Deleting a message deletes its files too.

## Limits

| Limit | Value |
| --- | --- |
| Files per message | 10 |
| Size of a file | 100 MB |
| Files per person and hour in a space | 200 |
| Storage of a space | 5 GB |
| Storage of a space, deleted files included | 10 GB |

When the 5 GB are full, nobody can upload until files or messages are deleted. A deleted file makes room there at once, but Nacho keeps it for another 30 days. If all files together, those included, reach the 10 GB, uploads work again only as old files are removed for good. Owners, admins and everybody whose [role](../space/members-and-roles.md#roles-of-your-own) allows **Manage the space** see both under **Storage** in the [settings](../space/settings.md#storage).

## Related

- [Audio and video clips](./clips.md) are recorded in the composer.
- [Search](./search.md) finds files by their name in all your conversations, not by their content.
- [Links in a conversation](./links.md) keep pages within reach.
