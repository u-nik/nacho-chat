---
title: Limits
description: All limits of Nacho in one place – messages, files, channels, spaces, invitations, calls and integrations.
---

These limits are the same for every space. Only the number of people in a call can be changed by an administrator of your installation.

## Messages

| What | Limit |
| --- | --- |
| Length of a message | 10,000 characters |
| People mentioned per message | 50 |
| Groups mentioned per message | 5 |
| Different emoji per message | 20 |
| [Table](../messages/write.md#tables) in a message | 20 columns and 100 rows below the header; all tables of a message together 2,020 cells |
| Length of a [formula](../messages/write.md#formulas) | 1,000 characters |
| Formulas drawn per message | 50, together 3,000 characters; further ones show their source |
| [Earlier texts](../messages/write.md#get-an-earlier-text-back) kept per edited message | 50 |
| Pinned messages per conversation | 100 |
| Take back an [acknowledgement](../messages/priority.md#acknowledge-a-message) | within 5 minutes |
| [Links](../messages/links.md) per conversation | 25, title up to 80 characters, address up to 2,000 |
| Drafts per person and space | 200 |
| Scheduled messages per person and space | 100 |
| How far ahead a message can be scheduled | 1 minute to 120 days |
| [Saved messages](../messages/saved.md) per person and space | 500 |
| How far ahead a reminder can be set | 1 minute to 120 days |
| How long a [self-deleting message](../messages/self-deleting.md) is readable once opened | 1 minute, 10 minutes, 1 hour or 1 day |
| How long a self-deleting message exists at most | 7 days |
| [Keywords](../account/notifications.md#be-notified-about-words-of-your-own) per person and space | 20 |
| Length of a keyword | 2 to 50 characters, up to 3 words |
| How far back the [activity](../messages/activity.md) goes | 30 days |
| [Period](../space/retention.md) after which messages are deleted | 1 to 3,650 days; a shorter one applies after 7 days |
| Length of a search term | 200 characters |
| Beginning of the last word of a search that finds the whole one | at least 3 characters |
| Word that is also found inside other words, with [parts of words](../messages/search.md#parts-of-words) | at least 3 characters |
| Search results sorted by relevance | 500: the latest with the whole word, then the latest with its beginning; with parts of words the best 500 of all |

## Files and pictures

| What | Limit |
| --- | --- |
| Files per message | 10 |
| Size of a file | 100 MB |
| Files per person and hour in a space | 200 |
| Length of an [audio or video clip](../messages/clips.md) recorded in Nacho | 5 minutes |
| Picture of a video clip recorded in Nacho | 720p, 30 pictures per second |
| Storage per space | 5 GB, with deleted files 10 GB |
| Emoji per space | 500 |
| Animated emoji | 256 KiB, 128 × 128 pixels, 100 frames |

## Channels and direct messages

| What | Limit |
| --- | --- |
| Channels per space | 1,000 |
| Name of a channel | 80 characters |
| Topic | 250 characters |
| Description | 1,000 characters |
| People in a direct message | 8, including you |
| Groups in your sidebar | 50 per space |
| People in a call | 50 |
| Shared screens in a call at a time | 2 |

## Spaces and people

| What | Limit |
| --- | --- |
| Spaces per account | 50 |
| How far ahead a pause of your notifications can end | 30 days |
| Text of a [status](../account/status.md) | 100 characters |
| How far ahead a status can end | 366 days |
| Title on your [profile card](../account/profile-card.md) | 100 characters |
| Phone number on your profile card | 40 characters |
| New spaces per account and day | 5 |
| Address of a space | 2 to 63 characters |
| Restore a deleted space | within 30 days |
| Invitations per space and day, by email and link, sent again included | 200 |
| Invitation by email valid for | 7 days |
| Invitation link valid for | 1 to 30 days, 1 to 1,000 people |
| Channels per invitation of a guest | 1 to 20 |
| [Import from Slack](../space/import.md) | a ZIP file of up to 1 GB, one import at a time, 10 per space and day |
| [Domains](../space/domains.md) per space | 10 |
| Days the record of a domain may be missing | 7 |
| Groups per space | 200 |
| People per group | 1,000 |
| [Roles of a space](../space/members-and-roles.md#roles-of-your-own) | 50, name up to 40 characters, description up to 250 |

## Integrations

| What | Limit |
| --- | --- |
| Bots per space | 50 |
| Tokens per bot | 10 |
| Event subscriptions per bot | 5 |
| Calls of event subscriptions per space and minute | 600 |
| Commands of a space | 100 |
| Webhooks per channel | 10 |
| Workflows per space | 50 |
| Workflows per channel | 20 |
| [Connected applications](../integrations/ai-assistants.md) per account | 50 |
| Access of a connected application | ends after 30 days without use, after 90 days at the latest |

More about workflows is in the [Workflow reference](../integrations/workflow-reference.md#limits).

## Sign-in

| What | Limit |
| --- | --- |
| Length of a password | at least 10 characters |
| Passkeys per account | 20 |
| Links in emails for registration and password | 30 minutes, once |
| Failed attempts to sign in | after 10, the account is locked for a few minutes |

## “That was too much in a short time”

Nacho also limits how fast somebody sends, searches or reacts. In daily use you do not notice. If the message appears, wait a moment and try again. Scripts get the answer `429` with the time to wait.
