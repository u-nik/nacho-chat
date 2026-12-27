---
title: Import from Slack
description: How an owner brings the public channels of a Slack workspace into a space with their history, whose messages they become, and what does not come along.
---

A team that moves from Slack brings the history of its public channels along: messages and replies with their authors and times, reactions and pinned messages. From then on, the search finds them. Only owners can import, into a space that already exists.

## Get the export from Slack

Nacho reads the file that Slack itself creates. It never connects to Slack.

1. In Slack, choose “Admin” in the sidebar, then “Workspace settings”, “Security” and “Import & export data”. Only people who manage the workspace can do this.
2. On the “Export” tab, choose the date range and “Start Export”.
3. Slack sends you an email once the export is ready. Download the ZIP file through the link in it.

## Import it

![What an export holds: the channels to choose from, with their messages and new names](../../../../assets/screenshots/en/space/import.webp)

1. Open the **Settings** of the space and choose **Open import**.
2. Choose **Choose ZIP file** and pick the file as it is. You do not have to unpack it. Keep the tab open until it is uploaded; meanwhile, you can go on elsewhere in Nacho.
3. Look at what the export holds. Nothing in your space has changed yet.
4. Choose the channels, and change their names if you like. If the space already has a channel of that name, the new one gets the ending `-slack`.
5. Start the import with the button at the end of the page.

The channels appear together once all of them are finished. Until then nobody sees them. You can leave the page: an email tells you how it ended, and the page keeps the report. **Cancel import** removes everything that was already written.

Nobody is notified, and nothing counts as unread.

## What becomes of the channels

Imported channels are new and public, with you as their only member. Everybody else finds them under **Browse channels** and joins. The search covers only channels one belongs to, so whoever wants to search the history joins first. To add everybody at once, make a channel a [default channel](../channels/manage.md#default-channels-and-the-main-channel).

Everybody who joins may write there. For a channel of announcements, [let only certain people post](../channels/manage.md#let-only-certain-people-post) once it is imported.

A channel that is archived in Slack is archived here too. Nobody can join it until you restore it.

If your space deletes the messages of its channels after a [period](./retention.md), imported channels are left out of it, or most of their history would be gone within an hour. Each of them keeps its messages forever until an owner sets [a period of its own](./retention.md#a-channel-with-a-period-of-its-own) or has it follow the space. The email at the end and the [audit log](./audit-log.md) say so.

## Whose messages they are

- Whoever has the email address of an active member is that member: the messages are theirs.
- Everybody else stands next to their messages by name, marked **Imported**. They have no account and no rights, are not among the members and cannot be mentioned.
- If somebody with that address joins later and has confirmed it, the messages become theirs and the mark goes. You can therefore import first and invite people afterwards.
- Every bot and every app of the workspace appears as one such author.

Only owners see the addresses of the workspace.

## What does not come along

- Private channels and direct messages.
- Files. The message names each of them with its size.
- The workspace's own emoji: in messages they stay as `:name:`, and reactions with them are left out.
- Slack's own notices, such as who joined a channel.

A message with more than 10,000 characters becomes several in a row.

## Limits

- The ZIP file is at most 1 GB. Nacho deletes it as soon as the import has ended, after 7 days at the latest.
- One import at a time, and at most 10 a day per space.
- A space has at most 1,000 channels.
- Importing the same export again creates the channels a second time; it does not add what is new.

## The import failed

Nothing of it is left in the space, and the page names the reason. If it says that the file is not the export of a Slack workspace, choose the ZIP file exactly as Slack delivered it.
