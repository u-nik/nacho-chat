---
title: Manage a channel
description: How to rename a channel, add and remove people, make it private, a default or the main channel, archive it and delete it.
---

Everything about a channel is behind the three dots in its header.

![The menu of a channel with settings, members, add link, webhooks, workflows, move to group, leave and delete](../../../../assets/screenshots/en/channels/menu.webp)

What you may not change is shown as locked, with the reason next to it.

## Who may do what

| Action | Owners and admins | Members |
| --- | --- | --- |
| Change topic and description | yes | in channels they belong to |
| Rename | yes | the person who created it |
| Make private | in channels they belong to | the person who created it |
| Add people | yes | in channels they belong to, except guests |
| Remove people | yes | no |
| Set default and main channel | yes | no |
| Archive, restore, delete | yes | no |
| Set after how many days messages are deleted | only owners | no |

These rights apply to channels a person can see. A private channel is closed to owners and admins who do not belong to it.

## Change the settings

Open the menu and choose **Settings**.

![The settings of a channel with name, topic, description and properties](../../../../assets/screenshots/en/channels/settings.webp)

Change what you need and choose **Save**. Links to the channel keep working after it is renamed.

## Add and remove people

1. Open the menu and choose **Members**.
2. Choose **Add**, select people or whole [groups](../space/groups.md) and confirm.

The people added see the full history. To take somebody out, choose **Remove** in their row. They can join a public channel again.

`/invite @member` and `/remove @member` do the same from the composer. Only owners and admins can add guests, and never to the main channel.

## Make a channel private

Switch on **Private** in the settings. Only the current members see the channel from then on. This cannot be undone. A default channel cannot become private.

## Default channels and the main channel

- **Default channel** adds everybody who joins the space from now on. With **Also add all current members of the space** the people already there join as well.
- **Main channel** makes this the channel to which everybody belongs and where the space opens. The previous main channel stays a default channel.

A default channel can be neither archived nor deleted nor made private. Take that property away first.

## Let old messages be deleted

A space can delete its messages after a number of days, and owners can give a channel a period of its own, under **Retention** in its settings: [Retention](../space/retention.md#a-channel-with-a-period-of-its-own). If there is a period, the beginning of the channel says so.

## Archive a channel

Switch on **Archived** in the settings, or type `/archive`. The channel stays readable and can be found by the search, but takes no more messages, reactions or files. Nothing in it can be edited, deleted or pinned either. Switch it off again to continue.

Archive a channel when a project is over: everything stays, except messages whose [period](../space/retention.md) is over, and the sidebar shows it in pale letters.

## Delete a channel

Open the menu and choose **Delete channel**. The channel and everything in it are gone at once for everybody. There is no way back; if in doubt, archive it.

## Related

- [Webhooks](../integrations/webhooks.md) and [workflows](../integrations/workflows.md) of a channel
- [Share a channel with another space](./shared-channels.md)
