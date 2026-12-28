---
title: Members and roles
description: What owners, admins, members and guests may do, how to make roles of your own and give them, and the difference between deactivating and removing somebody.
---

Open the menu behind the name of the space and choose **Members**.

![The list of members with name, email address, status and role](../../../../assets/screenshots/en/space/members.webp)

The list shows everybody in the space with role and status. Under **Role** you narrow it to one role, for example to the guests. The bots of the space are not in the list: whoever [may manage them](../integrations/overview.md#who-may-set-them-up) finds them under **Integrations**.

## The built-in roles

Every space has these four. They cannot be renamed or deleted.

| Role | In short |
| --- | --- |
| **Owner** | Everything, including export, audit log, appointing owners and deleting the space. |
| **Admin** | Members, invitations, channels, settings and integrations. Cannot touch owners and does not read the audit log. |
| **Member** | Takes part. You decide [what every member may](#what-members-and-guests-may). |
| **Guest** | Sees only the channels chosen for them: [Guests](./guests.md). |

The complete table is under [Permissions](../reference/permissions.md).

## Roles of your own

For everything in between, a space can have roles of its own: for somebody who removes advertising, or somebody who only looks after the invitations. Owners make them, up to 50 per space.

Open the menu behind the name of the space and choose **Roles**.

![The list of the roles with the four built-in ones, two of the space and the number of people who have each](../../../../assets/screenshots/en/space/roles.webp)

1. Choose **New role** and enter a **Name**. Everybody in the space sees it.
2. Under **Start with the permissions of**, choose a role that comes close. The new one is a copy: later changes to the other one do not reach it.
3. Switch on what the role allows. Each switch says what it opens up.
4. Choose **Create role**, and [give it](#give-a-role) in the list of members.

![The page of a role with its name, its description and the switches for its permissions](../../../../assets/screenshots/en/space/role.webp)

Everybody has exactly one role. What it does not allow, they may not do, even if all members may. A role can therefore also allow less than **Member**.

What only owners may stands below every role under **Only owners**. No role allows it.

### Change, copy or delete a role

Choose the role in the list. What you save applies at once to everybody who has it. Before somebody loses a permission, Nacho says how many people it affects.

**Duplicate** begins a new role with the same permissions. After **Delete role**, the people who had it are plain members.

### What members and guests may

Choose **Member** or **Guest** in the same list. The switches there apply to everybody with that role. Besides owners, everybody whose role allows **Manage the space** can change them, as far as their own role allows the same.

## Give a role

1. Open the menu with the three dots in the row of the person.
2. Choose the new role under **Role**. A role you may not give is locked, with the reason.

Owners can give every role. Admins can give every role except owner and those that allow more than their own, and not change owners. The same goes for everybody whose role allows **Manage members**: they give roles that allow no more than their own, and change nobody whose role allows more.

An owner or admin cannot become a guest directly: give them another role first.

- If a member becomes a guest, they leave the main channel and all groups, and keep their other channels.
- If a guest becomes a member, they join the default channels.

## Several owners

Every space should have at least two owners, in case one is ill or leaves. Owners have equal rights and can also take the role from each other. When somebody becomes an owner, loses the role or is deactivated, all owners are told by email.

The last owner can neither give up the role nor leave.

## Deactivate or remove somebody

| | Deactivate | Remove |
| --- | --- | --- |
| Access | ends at once | ends at once |
| Messages and files | stay | stay |
| Channels and groups | are kept for later | are lost |
| Coming back | **Reactivate** in the menu of the person | a new invitation, with the role it names |
| Suited for | a long absence, a guest who may return | somebody who has left the team |

You find both in the menu of the person: **Deactivate** and **Remove from space**. Before you confirm, Nacho says how many private channels would lose their last member. When a person is removed, such channels are deleted. If the person created invitations that are still open, you can revoke them in the same step.

## What members see of each other

Name, picture, role, status and email address, and on the [profile card](../account/profile-card.md) also the title, the phone number and the local time of a person. A click on a name or a picture opens it. Guests see only the people in their channels, and no email addresses or phone numbers.

## Related

- [Invite people](./invitations.md)
- [Let colleagues join through your domain](./domains.md)
- [Groups](./groups.md) address several people with one name.
