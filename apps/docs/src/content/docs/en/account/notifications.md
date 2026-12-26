---
title: Notifications
description: When Nacho notifies you, how to set each conversation to all messages, mentions only or muted, how to be notified about words of your own, and how to turn on notifications in the browser, by web push and by email.
---

Two settings work together: for each conversation you choose what you are notified about, and in your profile how you are reached.

## What you are notified about

Without any change, Nacho notifies you about

- every message in a direct message,
- mentions of you, of one of your groups, `@channel` and `@here` in channels,
- replies in [threads](../messages/threads.md) you follow,
- messages with one of [your keywords](#be-notified-about-words-of-your-own),
- calls in direct messages, and
- [saved messages](../messages/saved.md) whose reminder is due.

Other messages in channels only make the channel bold in the sidebar.

## Change a conversation

Click the bell in the header of the conversation.

![The menu of the bell with all messages, mentions only and nothing](../../../../assets/screenshots/en/account/notification-level.webp)

| Level | Effect |
| --- | --- |
| **All messages** | Every new message notifies you, except replies in threads you do not follow. Replies that were also sent to the channel do. |
| **Mentions only** | Only mentions, your keywords, and replies in threads you follow. |
| **Nothing (muted)** | No notifications at all, not even for mentions and keywords. Only a reminder you have set yourself still comes. The conversation does not count as unread; mentions still show a number with an @. |

`/mute` and `/unmute` do the same from the composer. The choice applies on all your devices.

## Be notified about words of your own

Whatever a message is about, you can be notified when it contains a word that matters to you, such as the name of a customer. Everybody can do this, guests included. Only you see your keywords; not even the owners of the space do.

1. Open the menu behind the name of the space and choose **Notifications**.
2. Write one keyword per line under **Your keywords**.
3. Choose **Save**.

![The page with the field for keywords and three keywords in it](../../../../assets/screenshots/en/account/keywords.webp)

From then on you are notified about every new message with one of them, in all conversations of this space you belong to, unless you have muted them. This includes messages from bots and webhooks, and replies in threads you do not follow. The notification names the word, and Nacho highlights it in the message.

![A message in which the word “invoice” is highlighted](../../../../assets/screenshots/en/account/keyword-match.webp)

- Only whole words count, in upper or lower case: “release” does not match “released” or “releases”. Add each form you want to hear about.
- A keyword can be up to three words, such as “release notes”. They have to follow each other in the message.
- A hyphen separates words: “go-live” also matches “go live”.
- Code, the addresses of links, email addresses and mentions do not count.
- Your own messages do not notify you, and neither does a word that somebody adds by editing a message.

You can have up to 20 keywords per space, each 2 to 50 characters long.

## How you are reached

Open your profile and go to **Notifications**.

![The switches for notifications in the browser, web push, email and sound](../../../../assets/screenshots/en/account/notifications.webp)

| Way | When |
| --- | --- |
| **In the browser** | Nacho is open in a tab, but you are looking at something else. |
| **Web push** | No tab is open. Works in every browser in which you allowed notifications. |
| **Email** | Something is still unread after 15 minutes, or a reminder still due, and you are not in Nacho. The email says where something is waiting, not what was written. |
| **Play a sound** | In addition to a notification. Off at first. |

While you are looking at Nacho, no notification appears; the numbers in the sidebar are enough. Only [a reminder you have set](../messages/saved.md#be-reminded) shows at the top of the window then.

## Turn on notifications in a browser

1. Choose **Allow** in the bar at the top of the window, or **Allow notifications** in your profile under **This browser**.
2. Confirm the question of the browser.

Repeat this in every browser and on every device you use.

On an iPhone or iPad, notifications arrive only in the app on the Home Screen: [Apps for computer and phone](../start/apps.md#iphone-and-ipad). The desktop app shows them without any setup; whether it may do so is decided in the settings of your system.

## No notifications arrive

1. Is the conversation muted? A crossed-out bell in the sidebar says so.
2. Does your profile say under **This browser** that notifications are allowed? If they are blocked, allow them in the settings of the browser for the address of Nacho.
3. Does your operating system allow notifications of the browser, and is no focus or do-not-disturb mode active?
4. Is another window of Nacho in front? Then nothing is shown on purpose.
