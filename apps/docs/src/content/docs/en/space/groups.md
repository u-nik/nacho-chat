---
title: Groups
description: How to address several people with one name such as @design-team, create and change a group and add a whole group to a channel.
---

A group mentions everybody who belongs to it with one name, for example `@design-team` or `@on-call`. It has no channel of its own.

![The page with the groups of the space, their members and the button to create one](../../../../assets/screenshots/en/space/groups.webp)

Every member finds the groups in the menu behind the name of the space under **Groups**. Owners and admins create and change them. Whoever's [role](./members-and-roles.md#roles-of-your-own) allows **Create groups** can create groups as well and manage their own, and with **Manage groups of others** all of them.

## Create a group

1. Choose **Create group**.
2. Enter a **Handle**: what comes after the @, in lower-case letters, digits and hyphens.
3. Add a **Name** and, if you like, a **Description**.
4. Choose **Create group**.
5. Choose **Members** and then **Add**, and select the people.

## Mention a group

Type `@` and the beginning of the handle. Everybody in the group who belongs to the conversation is notified. People who are not in the channel hear nothing.

If a group has more than 50 people, mentioning it in a channel needs the same right as `@channel`: [Mentions](../messages/mentions.md#who-may-use-channel-and-here).

## Add a group to a channel

When you add people to a channel, you can pick a group. Its members join once. If the group changes later, the channel stays as it is.

## Change or delete a group

Open the menu with the three dots. **Edit** changes handle, name and description; **Delete** removes the group. Old messages then show the handle as plain text.

## Limits

- 200 groups per space, 1,000 people per group.
- A message mentions at most 5 groups.
- Guests cannot belong to a group and do not see any.
- `channel` and `here` cannot be used as a handle.
