---
title: Write messages
description: How to write, format, send, edit and delete messages, how to get back what one said before you edited it, where drafts are kept and how to copy a link to a message.
---

Everybody who belongs to a conversation can write there, except in archived channels and in channels where [only certain people may post](../channels/manage.md#let-only-certain-people-post).

![The composer with a message that ends with an emoji of the space, the toolbar for formatting, the paper clip, the buttons to record audio and video, the button for the priority, the emoji button and the send button](../../../../assets/screenshots/en/messages/composer.webp)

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
| [Heading](#headings) | `# text`, smaller with `##` and `###` | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>1</kbd>, <kbd>2</kbd> or <kbd>3</kbd> |
| [Table](#tables) | pipes between the cells | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>G</kbd> |
| [Formula](#formulas), if the space has them | `$$x^2$$` | <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> |

Name the language after the first three backticks, such as `js` or `python`, and the code block is shown in color. HTML, images in Markdown and horizontal lines are not supported and stay plain text.

![The field with a heading, a table of three columns with aligned prices, and a formula on its own line](../../../../assets/screenshots/en/messages/structure.webp)

### Headings

The first menu of the toolbar sets the size of the line you are in: **Text**, **Heading 1**, **Heading 2** or **Heading 3**. The next line is text again. <kbd>Mod</kbd>+<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>0</kbd> turns a heading back into text.

A `#` without a space after it is no heading: `#general` stays a channel.

### Tables

1. Choose **Table** in the toolbar. A table with three columns appears: a header and two rows below it.
2. Write into the cells. <kbd>Tab</kbd> goes to the next cell, <kbd>Shift</kbd>+<kbd>Tab</kbd> to the one before. After the last cell you go on below the table.
3. To change the table, choose the same button while you are in it. It adds and removes rows and columns, aligns a column under **Align column**, and removes the table with **Remove table**.

- A cell holds one line, and <kbd>Enter</kbd> sends the message as everywhere.
- You can also paste a table from a spreadsheet or a web page.
- A table has up to 20 columns and 100 rows. A larger one is pasted as text, and Nacho tells you so.
- To type a table, write the header with pipes, such as `| Item | Price |`, and below it a line of dashes: `| --- | --- |`. A colon at the end of the dashes, `---:`, aligns the column to the right.

A table that is wider than the message scrolls sideways within it.

### Formulas

An owner has to [switch formulas on](../space/settings.md#formulas) in the space first. Until then the toolbar has no button for them, and `$$x^2$$` stays the text you typed.

1. Choose **Formula** in the toolbar.
2. Enter the formula in LaTeX, such as `E = mc^2`. The preview shows what it looks like.
3. Choose **Within the text** or **On its own line** and then **Apply**.

![The dialog for a formula with its source, the preview and the position](../../../../assets/screenshots/en/messages/formula.webp)

To change a formula, click on it, or go to it with the arrow keys and press <kbd>Enter</kbd>.

A single dollar sign is only a dollar sign, so you can write about prices as before. If Nacho cannot read a formula, the message shows its source. To show the source on purpose, use a code block with the language `latex`.

### Write Markdown in a plain field

If you prefer to see the characters instead of the result, switch off **Formatted text** at the end of the toolbar. The choice is saved with your account. The message looks the same either way.

## Emoji

Choose **Insert emoji**, or type `:` and part of a name, such as `:party`, and pick from the list. The emoji of your space are in the tab **This space**: [Emoji of a space](../space/emoji.md). They show as pictures while you write; the plain field shows their names, such as `:party:`. A message of one to three emoji and nothing else shows them large.

You choose your skin tone for all emoji at the top of the emoji picker. Press and hold or right-click an emoji to pick another tone once.

## Edit or delete a message

![The menu of a message with its actions](../../../../assets/screenshots/en/messages/actions.webp)

Point at the message and open the menu with the three dots. On a phone, press and hold the message.

- **Edit** opens your message for changes. There is no time limit. Others see **(edited)** next to it, but not what it said before; [you can look at that](#get-an-earlier-text-back).
- **Delete …** removes the text and the files for everybody. The line **Message deleted** stays in its place, so replies keep their context.

To correct your last message without the mouse, press <kbd>↑</kbd> in the empty field at the bottom. In a thread, it opens your last reply. <kbd>Enter</kbd> saves, <kbd>Esc</kbd> cancels, and you write on in the field at the bottom. If many newer messages follow yours, the key may do nothing; use the menu then.

A space can also delete all messages after a number of days: [Retention](../space/retention.md). A message that is gone soon after somebody has read it is a [self-deleting message](./self-deleting.md).

You can edit only your own messages. In an archived channel, nothing can be changed or deleted. Owners, admins and everybody whose [role](../space/members-and-roles.md#roles-of-your-own) allows **Delete messages of others** can delete them; that is recorded in the [audit log](../space/audit-log.md), without the text.

## Get an earlier text back

Nacho keeps what your message said before you edited it. Only you can see that. For everybody else, the owners of the space included, **(edited)** is just a word: it does not say what has changed or how often.

![The edit history of a message with three texts, the newest one marked as current, the others with the button that restores them](../../../../assets/screenshots/en/messages/edit-history.webp)

1. Choose **(edited)** at the end of your message, or **Edit history** in its menu.
2. Find the text you want. The newest is at the top, marked **Current**. Each shows when the message began to say it, and the [connected application](../integrations/ai-assistants.md) if one wrote it for you.
3. Choose **Restore**.

The message then says that again for everybody, just as if you had edited it. The text it replaces goes into the history, so you can change your mind.

- Nacho keeps up to 50 earlier texts per message. The first one always stays; beyond that, the oldest of the others go.
- The history holds only texts. It does not bring back a file you removed.
- In an archived channel you can read the history, but restore nothing.
- If the message is deleted, by you, by somebody else or by [retention](../space/retention.md), its history is deleted with it.

## Refer to a message

- **Copy link** gives you an address that leads straight to the message. It works only for people who belong to the conversation.
- **Mark as unread** puts the message and everything after it back to unread.
- **Save for later** keeps the message for you alone and reminds you of it if you want: [Save messages for later](./saved.md).
- To keep a message at hand for everybody, [pin it](./pins.md).
- To show it to people in another conversation, [forward it](./forward.md).

## Link previews

For the first three links of a message, Nacho shows a card with the title, the description and a picture of the page. If you do not want one of yours, choose **Remove preview** on the card. In the [settings](../space/settings.md#messages), previews can be switched off for the whole space. Messages written through a [connected application](../integrations/ai-assistants.md) get none.

## Drafts

What you have not sent stays in the field, separately for every conversation and every thread, until you come back. Nacho saves it a moment after you stop typing, so what you begin on one device you can finish on another. Nobody but you can see a draft, not even the owners of the space.

A pencil in the sidebar marks a conversation in which a draft waits. Choose **Drafts and scheduled** in the sidebar to see all of them:

![The list of drafts with the place, the beginning of the text and the actions go on writing and delete](../../../../assets/screenshots/en/messages/drafts.webp)

- **Go on writing** takes you to the field with the text.
- **Delete** removes the draft on all your devices, together with the files you attached to it on this one and a [recording](./clips.md) that waits there.

Emptying the field deletes the draft as well, and so does sending it.

Good to know:

- If you write in the same place on two devices, the last change counts. Nacho does not replace a text while you are typing in its field.
- Attached files stay on the device you added them on. The draft on your other devices tells you that some wait there.
- A draft does not keep the [priority](./priority.md) you have chosen.
- Without a connection, a draft stays on the device and is saved once the connection is back. If you sign out before that, Nacho asks you first.
- A draft in an archived channel, or in one where [only certain people may post](../channels/manage.md#let-only-certain-people-post) and you are none of them, stays in the list, to copy or to delete. If you leave a conversation or the space, or the channel is deleted, your drafts there are deleted.
- Nacho saves up to 200 drafts per person and space. Further ones stay on the device, marked with **Only on this device**.

## Related

- [Threads](./threads.md) keep a longer discussion out of the way.
- [Mentions](./mentions.md) make sure somebody sees a message.
- [Priority and acknowledgement](./priority.md) mark a message as important or urgent and ask everybody to confirm it.
- [Send later](./schedule.md) schedules a message.
