---
title: Administration
description: How the administrators of an installation find spaces and accounts, suspend or delete a space, and where every step is recorded.
---

In the administration, you see which spaces your installation has, and act when somebody reports abuse or needs help. It is for the administrators of the installation only.

You see numbers, never content: no messages, no files, and no names except those of a space's owners. Being an administrator does not let you into a space, and you cannot change anybody's role or act in their name.

![The administration with the search for an account and the list of spaces](../../../../assets/screenshots/en/installation/administration.webp)

## Become an administrator

1. Enter the address of your account in the [settings of the installation](./settings.md#accounts-and-spaces), as `platformAdmins` or `NACHO_PLATFORM_ADMINS`.
2. Let the change take effect as described there, and reload Nacho.
3. Choose **Administration** in the account menu at the bottom left.

Without the entry in the settings, the account loses the administration again.

## Find a space

Enter a part of the name or of the address under **Search spaces**. The list shows for every space whether it is in use, its members and guests, the storage it uses, and when it was created and the last message was written.

Open a space to see its **Owners** with their email addresses.

## Suspend a space

1. Open the space and choose **Suspend space …**.
2. Enter the **Reason**. The owners read it.
3. Choose **Suspend space**.

From then on:

- Nobody can use the space, and nothing is sent, received or announced there. Bots, webhooks and workflows stop as well.
- Members see that the space is suspended, but not why.
- Owners see the reason and can export or delete the space.
- Messages and files stay. If the space has a [period for its messages](../space/retention.md), it goes on. An [import](../space/import.md) that is under way ends and has to be started again.

Nobody gets an email about it. If you want to tell the owners, write to the addresses on the page of the space.

**Lift suspension …** opens the space again for all its members. What was due in the meantime is not made up for: scheduled messages, for example, appear to their authors as not sent.

## Delete a space

1. Open the space and choose **Delete space …**.
2. Enter the address of the space to confirm.
3. Choose **Delete space**.

This is the same as when an owner [deletes the space](../space/export-and-deletion.md#delete-a-space): all members lose access, all owners are told by email, and every owner can restore it for 30 days. If nobody is to use it again in that time, suspend it as well: then it stays closed even if an owner restores it.

## Find an account

Enter the whole email address under **Email address** and choose **Find account**. You see whether there is an account, when it last signed in and in how many spaces it is, but not in which.

Nacho keeps no list of sign-ins. If nobody has signed in to the account for a long time, it says **Not known**.

If somebody cannot sign in, the [commands for accounts](./maintenance.md#accounts) help.

## See who did what

Nacho records every space that is opened, suspended, opened again or deleted here, and every account that is looked up, together with the administrator who did it. The entries are kept for 400 days. They contain IDs, no names or addresses, and the reason of a suspension.

The log is only in the database. With Docker Compose:

```sh
docker compose exec postgres psql --username postgres nacho \
  --command "select created_at, actor_id, action, target_id, data from platform_audit_events order by created_at desc limit 50"
```

With Kubernetes, the command begins with `kubectl exec service/nacho-postgres-rw -c postgres --namespace nacho -- psql nacho`. Whose account an ID belongs to is in the table `accounts`, and which space in the table `spaces`.

The owners of a space see in its [audit log](../space/audit-log.md) that it was suspended, opened again or deleted. Instead of your name, it says “The operator of this installation”.

## Related pages

- [Settings](./settings.md)
- [Updates and maintenance](./maintenance.md)
- [Export and delete a space](../space/export-and-deletion.md)
