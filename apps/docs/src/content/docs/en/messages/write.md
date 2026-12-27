---
title: Write messages
description: How to write, format, send, edit and delete messages, where drafts are kept and how to copy a link to a message.
---

Everybody who belongs to a conversation can write there, except in archived channels and in channels where [only certain people may post](../channels/manage.md#let-only-certain-people-post).

![The composer with its toolbar for formatting, the paper clip, the emoji button and the send button](../../../../assets/screenshots/en/messages/composer.webp)

## Send a message

1. Click into the field at the bottom of the conversation.
2. Write your text, up to 10,000 characters.
3. Press <kbd>Enter</kbd> or choose **Send**.

The field is one line high until you click into it, and again when you leave it. Your text stays.

<kbd>Shift</kbd>+<kbd>Enter</kbd> starts a new line. On a touch screen <kbd>Enter</kbd> starts a new line and the button sends.

Without a connection the message shows **Not sent.** Choose **Try again** there once you are back online; it will not arrive twice.

## Format text

Select text and use the toolbar, a shortcut, or type the characters of Markdown yourself. Nacho turns them into formatting as you type. The toolbar shows while you write; on a phone or in a narrow window, the button **Formatting** below the field opens it.

![A message with a code block, code in a line and bold text in the history](../../../../assets/screenshots/en/messages/formatted.webp)

| Format | Typed | Shortcut |
| --- | --- | --- |
| Bold | `**text**` | <kbd>Mod</kbd>+<kbd>B</kbd> |
| Italic | `*text*` | <kbd>Mod</kbd>+<kbd>I</kbd> |
| Strikethrough | `~~text~~` | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>X</kbd> |
| Code in a line | `` `text` `` | <kbd>Mod</kbd>+<kbd>E</kbd> |
| Link | `[text](https://example.com)` | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>U</kbd> |
| Bulleted list | `- item` | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>8</kbd> |
| Numbered list | `1. item` | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>7</kbd> |
| Quote | `> text` | <kbd>Mod</kbd>+<kbd>Shift</kbd>+<kbd>9</kbd> |
| Code block | three backticks before and after | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>C</kbd> |

Name the language after the first three backticks, such as `js` or `python`, and the code block is shown in color. Headings, tables and HTML are not supported and stay plain text.

### Write Markdown in a plain field

If you prefer to see the characters instead of the result, switch off **Formatted text** at the end of the toolbar. The choice is saved with your account. The message looks the same either way.

## Emoji

Choose **Insert emoji**, or type `:` and part of a name, such as `:party`, and pick from the list. The emoji of your space are in the tab **This space**: [Emoji of a space](../space/emoji.md). A message of one to three emoji and nothing else shows them large.

You choose your skin tone for all emoji at the top of the emoji picker. Press and hold or right-click an emoji to pick another tone once.

## Edit or delete a message

![The menu of a message with its actions](../../../../assets/screenshots/en/messages/actions.webp)

Point at the message and open the menu with the three dots. On a phone, press and hold the message.

- **Edit** opens your message for changes. There is no time limit. Others see **(edited)** next to it; earlier versions are not kept.
- **Delete …** removes the text and the files for everybody. The line **Message deleted** stays in its place, so replies keep their context.

To correct your last message without the mouse, press <kbd>↑</kbd> in the empty field at the bottom. In a thread, it opens your last reply. <kbd>Enter</kbd> saves, <kbd>Esc</kbd> cancels, and you write on in the field at the bottom. If many newer messages follow yours, the key may do nothing; use the menu then.

You can edit only your own messages. In an archived channel, nothing can be changed or deleted. Owners and admins can delete messages of others; that is recorded in the [audit log](../space/audit-log.md), without the text.

## Refer to a message

- **Copy link** gives you an address that leads straight to the message. It works only for people who belong to the conversation.
- **Mark as unread** puts the message and everything after it back to unread.
- **Save for later** keeps the message for you alone and reminds you of it if you want: [Save messages for later](./saved.md).
- To keep a message at hand for everybody, [pin it](./pins.md).
- To show it to people in another conversation, [forward it](./forward.md).

## Link previews

For the first three links of a message, Nacho shows a card with the title, the description and a picture of the page. If you do not want one of yours, choose **Remove preview** on the card. Owners and admins can switch previews off for the whole space. Messages written through a [connected application](../integrations/ai-assistants.md) get none.

## Drafts

What you have not sent stays in the field, separately for every conversation, until you come back. Drafts are kept in the browser and are not visible on your other devices.

## Related

- [Threads](./threads.md) keep a longer discussion out of the way.
- [Mentions](./mentions.md) make sure somebody sees a message.
- [Send later](./schedule.md) schedules a message.
