---
title: Shared channels
description: How two spaces of the same installation work together in one channel, how to share, accept and end it, and what is copied.
---

Two teams with a space each can share a channel. Everybody stays in their own space: each space has its own channel, and whatever is written in one appears in the other. This suits a long cooperation with another company or department. For single people from outside, [guests](../space/guests.md) are simpler.

Both spaces must be on the same Nacho installation. Owners, admins and everybody whose [role](../space/members-and-roles.md#roles-of-your-own) allows **Share channels with other spaces** share, accept and end; everybody in the channel can then take part.

## Share a channel

![The section of the channel settings that creates an invitation link for another space](../../../../assets/screenshots/en/channels/share.webp)

1. Open the menu of the channel, choose **Settings** and go to **Share with another space**.
2. Choose **Create invitation link** and copy the link. It is shown only once.
3. Send it to somebody in the other space who may share channels there, such as an owner.

The link works once and for 7 days. The main channel, archived channels, channels that are already shared and those where [only certain people may post](./manage.md#let-only-certain-people-post) cannot be shared.

## Accept an invitation

1. Open the link and sign in. You see which space invites you into which channel.
2. Select **Your space** and a **Name in your space**.
3. Select **Who joins besides you**. Guests and bots cannot join.
4. Choose **Accept**.

Your space gets a new private channel. It begins empty: earlier messages are not copied.

## How it works

- Copied are messages, replies, edits, deletions, files and reactions, in both directions.
- Not copied are the request to [acknowledge](../messages/priority.md) a message, pins, the [links](../messages/links.md) below the header, link previews, who follows a thread, scheduled messages, the [status](../account/status.md) and the title, phone number and local time of a person, reactions with an emoji of the space, the buttons of workflows and whether somebody has [seen a direct message](./direct-messages.md#see-who-has-seen-your-message).
- A [forwarded message](../messages/forward.md) arrives with what it forwards. Instead of the place it comes from, it says **from another space** there.
- If somebody who may do so deletes a message of the other space, it is gone only on their own side.
- Each space deletes old messages after [its own period](../space/retention.md). What one deletes that way stays in the other.
- People of the other space appear with the name of their space next to theirs. You can mention them and write to them one to one.
- `@channel` and `@here` reach the people in both spaces. Groups reach only their own space.
- Search, notifications and counters work in your own space as usual.
- Whether `$$x^2$$` shows as a formula, [each space decides](../space/settings.md#formulas) for its own people.
- An emoji of one space appears in the other as its name, such as `:nacho:`.
- [Calls](../messages/calls.md) and new [self-deleting messages](../messages/self-deleting.md) are not possible in shared channels.
- In the space that accepted, only people who may share channels add more people.
- As long as it is shared, a channel cannot be archived or become a default or main channel, and everybody in it may post.
- What you write is also stored in the other space. Bots, exports and [connected applications](../integrations/ai-assistants.md) of its members can read it there, even if your own space is closed to applications.

## See all shared channels

Whoever may share channels finds them, together with open invitations, in the menu of the space under **Shared channels**. An open invitation can be withdrawn there with **Revoke**.

## End sharing

Choose **End sharing** in the settings of the channel or under **Shared channels**. Whoever may share channels in one of the two spaces can do that. Each space keeps its channel with everything said until then; from then on nothing is copied.
