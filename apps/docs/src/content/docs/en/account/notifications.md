---
title: Notifications
description: When Nacho notifies you, how to set each conversation to all messages, mentions only or muted, how to be notified about words of your own, how to turn on notifications in the browser, by web push and by email, and how to pause them or limit them to your working hours.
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

What concerned you in the last 30 days is listed in your [activity](../messages/activity.md), together with the reactions to your messages, which do not notify you. Due reminders are under [**Saved**](../messages/saved.md) instead.

## Change a conversation

Click the bell in the header of the conversation. In a channel, the same choice is above the tabs of its [settings](../channels/manage.md#change-the-settings).

![The menu of the bell with all messages, mentions only and nothing](../../../../assets/screenshots/en/account/notification-level.webp)

| Level | Effect |
| --- | --- |
| **All messages** | Every new message notifies you, except replies in threads you do not follow. Replies that were also sent to the channel, mention you or contain one of your keywords do. |
| **Mentions only** | Only mentions, your keywords, and replies in threads you follow. |
| **Nothing (muted)** | No notifications at all, not even for mentions and keywords. Only a reminder you have set yourself still comes. The conversation does not count as unread; mentions still show a number with an @. |

`/mute` and `/unmute` do the same from the composer. The choice applies on all your devices.

## Be notified about words of your own

Whatever a message is about, you can be notified when it contains a word that matters to you, such as the name of a customer. Everybody can do this, guests included. Only you see your keywords; not even the owners of the space do.

1. Open the menu behind the name of the space and choose **Notifications**.
2. Write one keyword per line under **Your keywords**.
3. Choose **Save**.

![The page with the field for keywords and three keywords in it](../../../../assets/screenshots/en/account/keywords.webp)

From then on you are notified about every new message with one of them, in all conversations of this space you belong to, unless you have muted them. This includes messages from bots and webhooks, and replies in threads you do not follow. If the word is the reason for the notification, the notification names it. Nacho also highlights it in the message.

![A message in which the word “invoice” is highlighted](../../../../assets/screenshots/en/account/keyword-match.webp)

- Only whole words count, in upper or lower case: “release” does not match “released” or “releases”. Add each form you want to hear about.
- A keyword can be up to three words, such as “release notes”. They have to follow each other in the message.
- A hyphen separates words: “go-live” also matches “go live”.
- Code, [formulas](../messages/write.md#formulas) if the space has them, the addresses of links, email addresses and mentions do not count.
- Your own messages do not notify you, and neither does a word that somebody adds by editing a message.

You can have up to 20 keywords per space, each 2 to 50 characters long. Only letters and digits are compared, so “C++” is too short: just the “C” remains of it.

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

When you [mark conversations as read](../channels/sidebar.md#mark-everything-as-read), the notifications about them close as well, in every browser that has Nacho open in a tab.

## Pause notifications

A pause silences everything at once, in all your spaces and on all your devices: no notification, no sound, no ringing call, no web push and no email.

1. Click your picture at the bottom left and choose **Pause notifications**.
2. Choose how long: 30 minutes, 1 or 2 hours, until 9:00 tomorrow or on Monday, or **Until …** for a day and a time of your own, at most 30 days ahead.

![The account menu with the choices for a pause](../../../../assets/screenshots/en/account/pause.webp)

While the pause runs, your picture carries a pause sign, and the menu says until when. **Resume** ends it early. In the composer, `/pause 1h` and `/resume` do the same.

A [status](./status.md#pause-notifications-along-with-it) can pause your notifications as well, until it ends.

- Messages keep arriving, and the numbers in the sidebar go on. Nothing gets lost.
- Nobody can break through a pause, neither with a mention nor with `@channel` nor with one of your keywords.
- Afterwards nothing is caught up: what came in meanwhile shows only in the numbers. If something is still unread then, you are not in Nacho and you receive emails, one email says where.
- [A reminder you have set](../messages/saved.md#be-reminded) is the exception: if it falls due during the pause, it comes when the pause ends, or as soon as you choose **Resume**.

## Set your working hours

With working hours, Nacho pauses your notifications by itself whenever you are not working. The same rules apply as for a pause.

1. Open your profile and go to **Working hours**.
2. Turn on **Notify me only during my working hours**.
3. Choose the days and the times under **From** and **To**. At first they are Monday to Friday, 9:00 to 17:00. An end before the beginning is on the next day, for a night shift.
4. Choose **Save**.

![The working hours in the profile, with days, times and time zone](../../../../assets/screenshots/en/account/working-hours.webp)

To be notified once although you are not working, choose **Notify me anyway** in the account menu. That holds until your next working hours begin.

**Time zone** follows your browser until you choose one yourself, which can be the same one. After that it stays, also when you travel; your profile then tells you that the browser is in another time zone and offers to use it.

## What others see

While your notifications are paused, the others in your spaces see a pause sign next to your status. They do not learn why or until when. Your status stays as it is.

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
5. Does your picture at the bottom left carry a pause sign? Then your notifications are paused, or you are outside your working hours. The account menu says until when.
