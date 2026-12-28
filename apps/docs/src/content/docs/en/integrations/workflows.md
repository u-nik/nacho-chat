---
title: Build a workflow
description: Automate recurring work without programming – from a template or step by step, shown with a leave request that somebody approves.
---

A workflow is a list of steps that run on their own. Something starts it, such as a click, a keyword or a time, and then it writes messages, asks for a decision or collects answers.

This page builds a leave request: somebody fills in a form, the leads approve or decline with a button, and the answer comes back. All triggers, steps and variables are in the [workflow reference](./workflow-reference.md).

## Use a workflow

If a channel has workflows to start by hand, its composer shows a lightning button; on a phone or in a narrow window once you are in the field.

1. Choose **Start a workflow**, the lightning button.
2. Pick the workflow.
3. If a form opens, fill it in and send it.

![The menu of the lightning button with the workflows of the channel](../../../../assets/screenshots/en/integrations/workflow-start.webp)

![The form of a leave request with first day, last day, deputy and note](../../../../assets/screenshots/en/integrations/workflow-form.webp)

Guests cannot start workflows by hand; a keyword, a reaction or joining counts for them as well. Where [only certain people may post](../channels/manage.md#let-only-certain-people-post), only they start one by hand. Guests can also answer buttons and forms in their channels.

## Create a workflow

You need the permission to [manage bots](./overview.md#who-may-set-them-up).

1. Open the menu of the space and choose **Workflows**, then **New workflow**.
2. Under **Start from**, choose **A template**, **Nothing** or **A file**.
3. Give it a name and choose under **Acts as** the bot in whose name it writes. The bot cannot be changed later.
4. Choose **Create and open**.

The editor opens. The workflow is a draft: nothing runs yet.

![The list of workflows with their trigger and their state](../../../../assets/screenshots/en/integrations/workflow-list.webp)

### Templates

| Template | What it does |
| --- | --- |
| Request with approval | Collects a request in a form and asks one person to approve or decline it |
| Answer a keyword | Replies in the thread of every message that asks for help |
| Collect with a reaction | Links a message in another channel as soon as somebody reacts with 🔖 |
| Report from a system | Posts what another system reports, such as a build or an alert |
| Weekly check-in | Asks every Monday morning what everybody is working on |
| Welcome new members | Greets everybody who joins a channel, by name |

After choosing a template, the editor marks what still needs a choice, such as a person or a channel.

## Example: a leave request with approval

![The editor with a form at the start, a message with two buttons and a branch](../../../../assets/screenshots/en/integrations/workflow-editor.webp)

1. The trigger: under **Starts**, choose **By hand**.
2. The form: choose **Add step** → **Collect answers in a form**. Give it the title “Request leave” and the key `request`. Add the fields First day and Last day as **Date**, the deputy as **Member** and a note as **Long text**. As the first step, the form opens right when somebody starts the workflow.
3. The question: choose **Add step** → **Send a message with buttons**. Under **Send to**, choose **Another channel** and the channel of your leads. Use **Insert variable** to put the answers into the text. Give the step the key `decision`, add the buttons Approve and Decline, and choose under **Who may choose** who decides.
4. The answer: choose **Add step** → **Branch**. The first branch runs if the chosen button of `decision` equals “Approve”, the second if it equals “Decline”. Put a **Send a message** step into each and send it to whoever started the run.
5. Choose **Save**.

This is what the leads see:

![The message of the bot in the channel of the leads, with the buttons Approve and Decline](../../../../assets/screenshots/en/integrations/workflow-request.webp)

The first choice decides. After that the message shows who chose what, and the run goes on.

## Publish and switch on

A workflow runs only when both are done:

1. Choose **Publish**. If something is missing, the editor marks the place.
2. Under **Channels**, choose a channel and then **Switch on**. The bot joins the channel.

Repeat the second step for every channel it is to run in, up to 25. You can switch on a workflow only in channels you belong to and may add people to, and where only certain people may post, only as one of them. The same goes for publishing or changing a workflow that already runs in such a channel or sends messages there.

:::tip
Try a new workflow in a private channel with only you in it before you switch it on for everybody.
:::

## Change a workflow

Change the steps, choose **Save**, and new runs use the new version. The trigger can be changed only in a draft: choose **Make a draft**, change it, save and publish again.

## See what happened

**Runs** in the editor lists the history: when, who, in which channel, and what each step came to. A run that waits for an answer links to its message. It never shows what was sent.

- **Failed** names the step and the reason, for example that the bot no longer belongs to the channel.
- **Cancel** ends a run that has not finished. What it has done stays.
- Runs disappear 30 days after they ended.

If 20 runs in a row fail, Nacho switches the workflow off. Fix the cause and publish it again.

## Pass a workflow on

Behind the three dots of a workflow are **Duplicate** and **Export**. The exported file can be imported in another space with **New workflow** → **A file**. It becomes a draft without channels, and the editor marks what has to be chosen anew.

:::caution
A workflow from somebody else can send what it reads to their system. Before publishing, check the addresses the preview lists under **Calls**.
:::

## Switch off or remove

**Switch off** stops the workflow in one channel. The bot stays there; remove it under **Members** in the menu of the channel if it is no longer needed. **Remove workflow** ends it everywhere and cancels its open runs. Messages it wrote stay.

## Related

- [Workflow reference](./workflow-reference.md): all triggers, steps, variables and limits
- [Webhooks](./webhooks.md): simpler, if another system only has to post
