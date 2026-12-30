---
title: Export and delete a space
description: How owners download the content of a space as a file, delete the space and restore it within 30 days.
---

Both are open to owners only and are at the end of the **Settings** of the space. If the operator of the installation has [suspended the space](../reference/troubleshooting.md#my-space-is-suspended), you find both on the page that says so.

## Export a space

Choose **Export space**. You get a JSON file with

- settings, emoji, workflows and the audit log,
- all members with their email addresses, former ones included, and the titles and phone numbers of those still in the space,
- all public channels and the conversations you belong to yourself, with messages, replies, reactions, pins and links.

Not included are

- private channels and direct messages of other people,
- the content of files; they appear with name, size and a link that works as long as the space exists; the export of a suspended space has no such links,
- deleted messages and channels, scheduled messages, drafts, and what members saved or set for themselves, such as their keywords.

Every export is recorded in the [audit log](./audit-log.md).

## Delete a space

1. Go to **Danger zone** in the settings and choose **Delete space …**.
2. Enter the address of the space to confirm.
3. Choose **Delete space**.

All members lose access at once, and all owners are told by email. The address stays reserved.

:::tip
If you only want to leave the space yourself, you do not need to delete it: [Leave a space](../start/spaces.md#leave-a-space).
:::

## Restore a deleted space

For 30 days, every owner still sees the space in the space rail, marked as deleted.

1. Open the space.
2. Choose **Restore**. Everything is back as before, except connections to other spaces: [share those channels](../channels/shared-channels.md) anew. If the space has a [period for its messages](./retention.md), it goes on during these days.

Until then you can also choose **Export first**. That export contains no links to files. After 30 days the space is removed for good, with all messages and files. Once that has begun, nobody can restore or export it any more.
