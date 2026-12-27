---
title: Let colleagues join through your domain
description: How owners prove a domain, so that everybody with an email address under it can join the space without an invitation.
---

If your team has addresses under a domain of its own, such as `example.com`, you do not have to invite everybody one by one. Prove once that the domain is yours. From then on, everybody with a confirmed address under it finds the space in Nacho and joins it with one click.

Only owners see and change the domains of a space. You also need somebody who can change the DNS of the domain, usually whoever looks after your website or your email.

![The section “Domains” of the settings with a proven domain and one that is not proven yet, each with its record](../../../../assets/screenshots/en/space/domains.webp)

## Add and prove a domain

1. Open the **Settings** of the space and go to **Domains**.
2. Choose **Add domain** and enter what comes after the @ in your addresses.
3. Copy **Name** and **Value** and add them to the DNS of the domain as a record of the type TXT. Some providers add the domain to the name by themselves: then enter only `_nacho-verification`.
4. Come back and choose **Check**. If the record is not found, wait a while: it can take a few hours until a new record is visible everywhere.

Once the domain is **Proven**, everybody with an address under it is offered the space at once.

:::note
Leave the record in the DNS. Nacho looks for it every day.
:::

## What your colleagues see

Whoever has an account with an address under the domain finds the space under **Open invitations** in the space rail and on the start page, and chooses **Join**. Somebody without an account creates one first. They see only the name and the icon of the space before they join, and nobody is added without their click.

They arrive as members in the default channels, as through an invitation link.

## Who cannot join this way

- Whoever left the space or was removed. They need a [new invitation](./invitations.md#invite-somebody-back).
- Deactivated members and [guests](./guests.md). They stay what they are.
- Addresses under a subdomain: `example.com` does not cover `anna@team.example.com`. Add the subdomain as a domain of its own.
- Everybody else. They do not learn that the space exists.

:::caution
Deactivating or removing somebody ends their access, but does not keep them out for good. With a new account under the domain, for example after deleting the old one, they count as a new person and are offered the space again. So have their mailbox closed first, and remove them afterwards: then they can no longer confirm an address there. Whoever did so earlier and has not joined yet is offered the space until you remove the domain.
:::

Domains of public mail providers, such as `gmail.com`, cannot be added: anybody can get an address there.

The switch **Allow invitation links** does not matter here. If your installation restricts who may register, that still applies.

## If the record is missing

If Nacho no longer finds the record, the domain shows **Record missing** and the day on which it lapses, seven days later. Put the record back until then, and nothing else happens.

After that, the domain is **Lapsed**: it lets nobody in any more, and all owners get an email. Whoever joined stays a member. To open it again, put the record back and choose **Check**.

If the DNS does not answer, that does not count as missing. The domain still lets people in. If Nacho last found the record more than two days ago, the domain says so: ask whoever looks after the DNS.

## Remove a domain

Choose **Remove** next to the domain. Nobody can join through it any more; whoever joined stays a member. You can then take the record out of the DNS. If you add the domain again later, you get a new record.

If somebody leaves your company or gets another address, they stay in the space until you [remove them](./members-and-roles.md).

## Limits

- 10 domains per space.
- Several spaces can use the same domain, each with a record of its own.

The [audit log](./audit-log.md) shows who added, proved and removed a domain, and who joined through it.
