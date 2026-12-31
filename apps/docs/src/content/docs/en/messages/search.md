---
title: Search
description: How to find messages and files, sort them by time or relevance, narrow a search by conversation, person and time, and what the search does not find.
---

Choose **Search** in the sidebar or press <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd>.

![The search with a term, the filters, the order and the highlighted results](../../../../assets/screenshots/en/messages/search.webp)

## Search

1. Enter one or more words and press <kbd>Enter</kbd>.
2. Click a result to open the message in its conversation.

You can also start from any conversation with `/search term`.

| You enter | It finds |
| --- | --- |
| `launch plan` | messages with both words, in any order and form (“plans” as well) |
| `launch pla` | messages with “launch” and a word that begins with “pla”, such as “plan” or “planning” |
| `"launch plan"` | exactly this sequence of words |
| `launch or release` | messages with at least one of the words |
| `launch -draft` | messages with “launch” but without “draft” |

## Sort the results

Choose under **Order** what comes first:

- **Newest** – the latest message. This is how every search starts.
- **Most relevant** – the message that says your words most often and closest together. The whole word comes before longer ones that only begin with it. Older messages count for less, so of two that match equally well the newer one comes first.

**Most relevant** helps when you look for an older message and many newer ones contain the same word. It sorts the latest 500 results. If there are more, a line above the results says so, and older messages with the whole word take the place of those that only have its beginning; narrow the search to reach older ones.

## Narrow the search

- **Conversation** – only one channel or one direct message.
- **Written by** – only messages of one person.
- **From** and **To** – a range of days, both included.
- **Only messages with a file** – only messages with an attachment.
- **Only messages with a link** – only messages with a link to another website. A link in a [forwarded message](./forward.md) counts too, links to messages and channels in Nacho do not.
- **Only replies in threads** – only replies, also those that were sent to the channel as well.

You can combine all of them. **Reset filters** clears them and keeps the order. The search with its filters and its order is part of the address, so you can save it as a bookmark or send it to a colleague. They see only what they may read.

## What is searched

- Messages, replies in threads and the names of files, in every conversation you belong to, archived channels included.
- Not the content of files, not deleted messages and not public channels you have not joined. Join the channel first to search it.
- Whole words and their forms. Of the last word, the beginning is enough, from three characters on: “dash” finds “dashboard”. That does not apply in quotation marks, behind a minus or to very common words such as “the” or “for”, which the search ignores.
- Not the middle or the end of a word, and no typing errors: “board” does not find “dashboard”.
- Mentions are not text. To find messages of a person, use **Written by**.

A query has at most 200 characters. The forms of words follow the search language of the space, German or English. Owners, admins and everybody whose [role](../space/members-and-roles.md#roles-of-your-own) allows **Manage the space** choose it in the [settings](../space/settings.md).

## Looking for a channel or person?

The [quick switcher](../start/interface.md#jump-anywhere-with-the-quick-switcher) (<kbd>Mod</kbd>+<kbd>K</kbd>) is faster for that.
