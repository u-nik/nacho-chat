import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { type RecordForm, useRecordForm } from "@/components/form/use-record-form";
import { useUnsavedGuard } from "@/components/form/use-unsaved-guard";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { fieldErrors, hasErrorCode } from "@/lib/api/errors";
import { removeListItem, replaceListItem } from "@/lib/lists";
import { codeReader } from "@/lib/markdown-syntax";
import { adoptCancellingRead } from "@/lib/queries/changes";
import { workflowKeys, workflowQueries } from "@/lib/queries/workflows";
import { hasFormulas } from "@/lib/spaces";
import { gapProblems, openGaps, trackGaps } from "@/lib/workflow-files";
import { dropHandover, type Handover, peekHandover } from "@/lib/workflow-handover";
import {
  draftProblems,
  type FieldProblem,
  mergeProblems,
  misplacedProblems,
  type WorkflowDraft,
  withMentionChannel,
  withoutSecret,
  workflowDraft,
  workflowUpdate,
} from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { Schema, Space, Workflow } from "@/types";

export interface WorkflowEditor {
  form: RecordForm<Workflow, WorkflowDraft>;
  submit: (event: FormEvent) => void;
  saving: boolean;
  // What is wrong, by field, as far as it shows: the input's own after the first attempt to save or publish, with a
  // variable a step uses where it is not available (a step moved away from what it needs), which a draft still saves,
  // and what the server named at the last attempt.
  problems: FieldProblem[];
  // The last attempt to save was refused at fields: the save button says so.
  invalid: boolean;
  // An error of saving that belongs to no field.
  saveError: unknown;
  publish: () => void;
  unpublish: () => void;
  publishing: boolean;
  // The last attempt to publish was refused; at fields, `publishInvalid` says so, the fields say what.
  publishError: unknown;
  publishInvalid: boolean;
  remove: () => void;
  removing: boolean;
  // The secret a save or "New secret" just created, shown once; null otherwise.
  secret: { value: string; reissued: boolean } | null;
  closeSecret: () => void;
  // Asks first, then gives the workflow a new secret: the old one ends at once.
  reissue: () => void;
  reissuing: boolean;
  // Where a draft made from a file, a copy or a template came from, and its places that still need a choice, as long
  // as they need it; null for any other workflow.
  arrival: { origin: Handover["origin"]; open: Schema<"WorkflowGap">[] } | null;
}

// The editor of a workflow: the whole record as one form with If-Match, publishing, unpublishing and removing. Publishing
// takes what is saved, so it waits for unsaved changes; what it would refuse without the database is checked first.
export function useWorkflowEditor(space: Space, workflow: Workflow): WorkflowEditor {
  const messages = useMessages();
  const texts = messages.workflows.editor;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const detail = workflowQueries.detail(space.id, workflow.id);
  const form = useRecordForm(workflow, workflowDraft);
  // Which checks show: none before the first attempt, then those of the last one.
  const [attempt, setAttempt] = useState<"save" | "publish" | null>(null);
  // What the creation of this workflow handed over, if it opens right after it: where it came from and what still needs a
  // choice, held by the steps the creation made, stay with the editor; the secret its answer showed goes only into the
  // state of the dialog that shows it once.
  const [origin] = useState<Handover["origin"] | null>(() => peekHandover(workflow.id)?.origin ?? null);
  const [tracked] = useState(() => {
    const handed = peekHandover(workflow.id);
    return handed === null ? [] : trackGaps(handed.gaps, handed.steps);
  });
  useEffect(() => dropHandover(workflow.id), [workflow.id]);
  // Only in memory, and only until the person closes it: the server shows a secret once (3.25).
  const [secret, setSecret] = useState<{ value: string; reissued: boolean } | null>(() => {
    const handed = peekHandover(workflow.id)?.secret;
    return handed == null ? null : { value: handed, reissued: false };
  });
  useUnsavedGuard(form.dirty);

  // The record changed: the editor, the list and its count of channels show it. A load still in flight, such as the one
  // after a next run came (scheduleRefresh), started before and would bring back the record from before.
  const adopt = (saved: Workflow) => {
    void adoptCancellingRead(queryClient, detail.queryKey, saved);
    queryClient.setQueryData(workflowQueries.list(space.id).queryKey, (list) => replaceListItem(list, saved));
    void queryClient.invalidateQueries({ queryKey: workflowKeys.ofSpace(space.id) });
  };
  const reload = () => void queryClient.invalidateQueries({ queryKey: detail.queryKey, exact: true });
  // Publishing and unpublishing change whether it runs where it is switched on: its activations say so, and the
  // channels offer it or not.
  const reloadWhereOn = () => {
    void queryClient.invalidateQueries({ queryKey: workflowQueries.channels(space.id, workflow.id).queryKey });
    void queryClient.invalidateQueries({ queryKey: workflowKeys.inChannels(space.id) });
  };

  const save = $api.useMutation("put", "/api/v1/spaces/{spaceId}/workflows/{workflowId}", {
    onSuccess: (answer) => {
      // Another kind of trigger ends the addresses of its activations (to or from `webhook`): they say so.
      const kindBefore = queryClient.getQueryData(detail.queryKey)?.trigger.kind;
      // The first web request step gave the workflow its secret: it is shown once and kept nowhere.
      const saved = withoutSecret(answer);
      form.adopt(saved);
      setAttempt(null);
      adopt(saved);
      if (kindBefore !== saved.trigger.kind) {
        void queryClient.invalidateQueries({ queryKey: workflowQueries.channels(space.id, workflow.id).queryKey });
      }
      // A pod of the previous release answers without the field: it made no secret.
      if (answer.secret != null) {
        setSecret({ value: answer.secret, reissued: false });
      }
      toast.success(texts.saved, { testId: "toast-workflow-saved" });
    },
    onError: async (error) => {
      // The server's state applies (the bot removed meanwhile, a step's channel archived). After a conflict the input
      // stays: the form shows the conflict once the newer state is there and lets the person choose.
      const reloaded = queryClient.invalidateQueries({ queryKey: detail.queryKey, exact: true });
      if (hasErrorCode(error, "precondition_failed")) {
        await reloaded;
      }
    },
  });
  const publication = $api.useMutation("put", "/api/v1/spaces/{spaceId}/workflows/{workflowId}/publication", {
    onSuccess: (published) => {
      setAttempt(null);
      adopt(published);
      reloadWhereOn();
      toast.success(texts.published, { testId: "toast-workflow-published" });
    },
    // Whatever the server refused for, its state applies: a step's channel archived, the bot gone.
    onError: reload,
  });
  const unpublication = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/workflows/{workflowId}/publication", {
    meta: { errorToast: texts.unpublishFailed },
    onSuccess: () => {
      publication.reset();
      // The answer carries nothing: the new state and its version come with the record.
      reload();
      void queryClient.invalidateQueries({ queryKey: workflowKeys.ofSpace(space.id) });
      reloadWhereOn();
      toast.success(texts.unpublished, { testId: "toast-workflow-unpublished" });
    },
    onError: reload,
  });
  const reissue = $api.useMutation("post", "/api/v1/spaces/{spaceId}/workflows/{workflowId}/secrets", {
    meta: { errorToast: texts.secret.failed },
    onSuccess: (created) => {
      setSecret({ value: created.secret, reissued: true });
      // The record now has a secret; its version stays.
      reload();
    },
    // The server's state applies: the workflow removed meanwhile, the right to manage it gone.
    onError: reload,
  });
  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/workflows/{workflowId}", {
    meta: { errorToast: texts.remove.failed },
    onSuccess: async () => {
      queryClient.setQueryData(workflowQueries.list(space.id).queryKey, (list) => removeListItem(list, workflow.id));
      void queryClient.invalidateQueries({ queryKey: workflowKeys.ofSpace(space.id) });
      // The input goes with the workflow: leaving asks nothing.
      form.discard();
      await navigate({ to: "/s/$slug/workflows", params: { slug: space.slug }, ignoreBlocker: true });
      queryClient.removeQueries({ queryKey: detail.queryKey, exact: true });
      toast.success(texts.remove.removed({ name: workflow.name }), { testId: "toast-workflow-removed" });
    },
    onError: reload,
  });

  // A published workflow saves only what publishing would take (3.25).
  const complete = attempt === "publish" || workflow.state !== "draft";
  const local = attempt === null ? [] : draftProblems(form.draft, complete);
  const lastError = attempt === "publish" ? publication.error : save.error;
  const server = fieldErrors(lastError);
  const refused = mergeProblems(local, server);
  // A draft saves a variable that is not available where it stands: its field shows it after an attempt, as every field
  // error does; the step's card says so at once.
  const checked =
    attempt === null ? refused : mergeProblems(refused, misplacedProblems(form.draft.trigger, form.draft.steps));
  // A place a draft from a file, a copy or a template still needs is marked from the start, until it is chosen.
  const publishable = tracked.length === 0 ? [] : draftProblems(form.draft, true);
  const open = openGaps(tracked, publishable, form.draft.steps);
  const problems = mergeProblems(checked, gapProblems(open, publishable));
  // The form itself shows the conflict as soon as the newer state is loaded.
  const conflictShown = hasErrorCode(save.error, "precondition_failed") && form.outdated;
  const busy =
    save.isPending || publication.isPending || unpublication.isPending || removal.isPending || reissue.isPending;

  const clearErrors = () => {
    if (save.isError) {
      save.reset();
    }
    if (publication.isError) {
      publication.reset();
    }
  };
  const path = { params: { path: { spaceId: space.id, workflowId: workflow.id } } };
  const channelCount = () => {
    const list = queryClient.getQueryData(workflowQueries.channels(space.id, workflow.id).queryKey);
    return list === undefined ? workflow.channelCount : list.items.length + list.hiddenCount;
  };

  return {
    form: {
      ...form,
      setField: (field, value) => {
        clearErrors();
        form.setField(field, value);
      },
      change: (edit) => {
        clearErrors();
        form.change(edit);
      },
      discard: () => {
        clearErrors();
        setAttempt(null);
        form.discard();
      },
      rebase: () => {
        clearErrors();
        form.rebase();
        // The other version may have changed "May address everybody": the texts follow it, as when it is switched.
        form.change((current) => withMentionChannel(current, current.mentionChannel, codeReader(hasFormulas(space))));
      },
    },
    submit: (event) => {
      event.preventDefault();
      if (busy || !form.dirty || form.outdated) {
        return;
      }
      publication.reset();
      setAttempt("save");
      if (draftProblems(form.draft, workflow.state !== "draft").length > 0) {
        return;
      }
      save.mutate({
        ...path,
        params: { ...path.params, header: { "If-Match": form.etag } },
        body: workflowUpdate(form.draft),
      });
    },
    saving: save.isPending,
    problems,
    invalid: attempt === "save" && refused.length > 0,
    saveError: save.isError && server.length === 0 && !conflictShown ? save.error : null,
    publish: async () => {
      if (busy || form.dirty) {
        return;
      }
      save.reset();
      setAttempt("publish");
      if (draftProblems(form.draft, true).length > 0) {
        return;
      }
      // What publishing takes as it is but the notice still names (a member left out of a list that names others, a
      // mention that became a name) the person confirms first.
      if (open.length > 0) {
        const confirmed = await alert({
          title: messages.workflows.gaps.publishTitle,
          description: messages.workflows.gaps.publishText({ count: open.length }),
          confirm: texts.publish,
        });
        if (!confirmed) {
          return;
        }
      }
      publication.mutate(path);
    },
    unpublish: () => {
      if (!busy) {
        unpublication.mutate(path);
      }
    },
    publishing: publication.isPending || unpublication.isPending,
    publishError: attempt === "publish" && publication.isError && server.length === 0 ? publication.error : null,
    publishInvalid: attempt === "publish" && refused.length > 0,
    remove: async () => {
      if (busy) {
        return;
      }
      const confirmed = await alert({
        title: texts.remove.confirmTitle({ name: workflow.name }),
        // The activations loaded below know a switch just made; the record learns it with its next reload.
        description: texts.remove.confirmText({ channels: channelCount() }),
        confirm: texts.remove.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(path);
      }
    },
    removing: removal.isPending,
    secret,
    closeSecret: () => {
      setSecret(null);
      // The answers that carried it go as well: the mutation cache keeps a result for as long as it keeps the mutation.
      // A save that failed keeps its errors, which the form still shows.
      if (save.isSuccess) {
        save.reset();
      }
      if (reissue.isSuccess) {
        reissue.reset();
      }
      const mutations = queryClient.getMutationCache();
      for (const key of [
        ["put", "/api/v1/spaces/{spaceId}/workflows/{workflowId}"],
        ["post", "/api/v1/spaces/{spaceId}/workflows/{workflowId}/secrets"],
        // The creation of a copy or an import with a web request step answered with it too.
        ["post", "/api/v1/spaces/{spaceId}/workflows"],
      ]) {
        for (const done of mutations.findAll({ mutationKey: key, status: "success" })) {
          mutations.remove(done);
        }
      }
    },
    reissue: async () => {
      if (busy) {
        return;
      }
      const confirmed = await alert({
        title: texts.secret.confirmTitle,
        description: texts.secret.confirmText,
        confirm: texts.secret.confirm,
        tone: "danger",
      });
      if (confirmed) {
        reissue.mutate(path);
      }
    },
    reissuing: reissue.isPending,
    arrival: origin === null ? null : { origin, open },
  };
}
