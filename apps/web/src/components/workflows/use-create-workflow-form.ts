import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useRef, useState } from "react";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { LIMITS } from "@/constants/limits";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, fieldErrors, hasOtherFieldErrors } from "@/lib/api/errors";
import { timeZoneName } from "@/lib/format";
import { botKeys } from "@/lib/queries/bots";
import { memberKeys } from "@/lib/queries/members";
import { workflowKeys, workflowQueries } from "@/lib/queries/workflows";
import { trimSpace } from "@/lib/text";
import {
  type ChosenFile,
  type CreateWay,
  type FileReading,
  filledNames,
  readWorkflowFile,
  type SourceRefusal,
  sourceRefusal,
} from "@/lib/workflow-files";
import { handOver } from "@/lib/workflow-handover";
import {
  createDraftChanged,
  createProblems,
  EMPTY_WORKFLOW_CREATE,
  NEW_BOT,
  proposedTimeZone,
  sourceCreateBody,
  type WorkflowCreateDraft,
  withoutCreation,
  workflowCreateBody,
} from "@/lib/workflows";
import type { Schema, Space, Workflow } from "@/types";

const FIELDS = ["name", "bot.name"];

interface CreateWorkflowForm {
  draft: WorkflowCreateDraft;
  setField: <K extends keyof WorkflowCreateDraft>(field: K, value: WorkflowCreateDraft[K]) => void;
  way: CreateWay;
  setWay: (way: CreateWay) => void;
  template: string | null;
  chooseTemplate: (template: Schema<"WorkflowTemplate">) => void;
  file: ChosenFile | null;
  chooseFile: (file: File | null) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  botNameError: FieldErrorCode | null;
  // No template chosen yet, after the first attempt to create.
  templateMissing: boolean;
  // No file that can be read, after the first attempt to create; the reading says why where it can.
  fileMissing: boolean;
  // Why the server refused the source: at the template, at the file, or above the form for a copy.
  refusal: SourceRefusal | null;
  error: unknown;
}

// State and flow of "New workflow": a draft with its name and its bot, empty in the browser's time zone, from a template
// in the browser's time zone, or from a file, and of "Duplicate" (copyOf), a draft from a copy of a workflow.
// Afterwards the editor opens on it, and what still needs a choice and a secret the answer showed go with it.
export function useCreateWorkflowForm(space: Space, copyOf?: Workflow, copyName?: string): CreateWorkflowForm {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const closeDialog = useCloseFormDialog();
  // What the form starts with: nothing for a new workflow, the proposed name and the original's bot for a copy.
  const [initial] = useState<WorkflowCreateDraft>(() =>
    copyOf === undefined
      ? EMPTY_WORKFLOW_CREATE
      : {
          name: copyName ?? copyOf.name,
          botId: copyOf.bot.status === "active" ? copyOf.bot.id : NEW_BOT,
          botName: "",
        },
  );
  const [draft, setDraft] = useState(initial);
  const [way, setWay] = useState<CreateWay>("empty");
  // Where it starts now, for a file read that finishes later: only while the file is chosen does it name the draft.
  const currentWay = useRef<CreateWay>("empty");
  const [template, setTemplate] = useState<string | null>(null);
  const [file, setFile] = useState<ChosenFile | null>(null);
  // The name and the name of a new bot the client filled in last: a template or a file replaces them as long as the
  // person has not changed them.
  const filled = useRef({ name: "", botName: "" });
  // Counts the files chosen: a read that finishes after another file was chosen changes nothing.
  const reads = useRef(0);
  // Errors at the fields appear only after the first attempt to create.
  const [checked, setChecked] = useState(false);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/workflows", {
    onSuccess: async (created) => {
      const workflow = withoutCreation(created);
      if (copyOf !== undefined || way !== "empty") {
        handOver(workflow.id, {
          origin: copyOf !== undefined ? "copy" : way === "template" ? "template" : "file",
          gaps: created.gaps,
          steps: workflow.steps,
          secret: created.secret,
        });
      }
      // The record the answer carries is in the cache; the editor's loader still asks for the current one.
      queryClient.setQueryData(workflowQueries.detail(space.id, workflow.id).queryKey, workflow);
      void queryClient.invalidateQueries({ queryKey: workflowKeys.ofSpace(space.id) });
      // A new bot is in the list of bots and among the members a selection offers.
      void queryClient.invalidateQueries({ queryKey: botKeys.ofSpace(space.id) });
      void queryClient.invalidateQueries({ queryKey: memberKeys.ofSpace(space.id) });
      await navigate({
        to: "/s/$slug/workflows/$workflowId",
        params: { slug: space.slug, workflowId: workflow.id },
      });
      closeDialog();
    },
    // Somebody may have taken the last place meanwhile: the list shows how it stands.
    onError: () => void queryClient.invalidateQueries({ queryKey: workflowKeys.ofSpace(space.id) }),
  });

  // Disabled even after success: no second workflow may be created until the dialog closes.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({
    dirty:
      copyOf === undefined
        ? createDraftChanged(draft) || way !== "empty" || template !== null || file !== null
        : draft.name !== initial.name || draft.botId !== initial.botId || draft.botName !== initial.botName,
    busy,
  });
  const local = createProblems(draft);
  const server = { name: fieldErrorCode(mutation.error, "name"), botName: fieldErrorCode(mutation.error, "bot.name") };
  const refusal = sourceRefusal(fieldErrors(mutation.error), file?.content ?? null);
  // The fields the form shows: the name, the name of a new bot, and every field of the source, which it names at once.
  const shown = [
    ...FIELDS,
    ...fieldErrors(mutation.error)
      .map(({ field }) => field)
      .filter((field) => field === "source" || field.startsWith("source.")),
  ];
  const fieldOnly =
    (server.name !== null || server.botName !== null || refusal !== null) &&
    !hasOtherFieldErrors(mutation.error, shown);
  const fileReady = file?.reading?.ok === true && file.content !== null;
  const reset = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };
  // A template or a file names the draft, and a new bot after it, unless the person wrote names of their own.
  const fill = (name: string) => {
    const before = filled.current;
    filled.current = { name, botName: name };
    setDraft((current) => ({ ...current, ...filledNames(current, before, name) }));
  };

  return {
    draft,
    setField: (field, value) => {
      reset();
      setDraft((current) => ({ ...current, [field]: value }));
    },
    way,
    setWay: (next) => {
      reset();
      currentWay.current = next;
      setWay(next);
    },
    template,
    chooseTemplate: (chosen) => {
      reset();
      setTemplate(chosen.key);
      fill(chosen.name);
    },
    file,
    chooseFile: (chosen) => {
      reset();
      const read = ++reads.current;
      if (chosen === null) {
        setFile(null);
        return;
      }
      // A file too large is not read at all: it may be a video chosen by mistake.
      if (chosen.size > LIMITS.workflowFileBytes) {
        setFile({ name: chosen.name, content: null, reading: { ok: false, problem: "too_large" } });
        return;
      }
      setFile({ name: chosen.name, content: null, reading: null });
      chosen.text().then(
        (content) => {
          // Another file chosen meanwhile wins.
          if (reads.current !== read) {
            return;
          }
          // A file the browser cannot take apart (one that nests deeper than it reaches) cannot be read either.
          let reading: FileReading;
          try {
            reading = readWorkflowFile(content, chosen.size);
          } catch {
            reading = { ok: false, problem: "unreadable" };
          }
          setFile({ name: chosen.name, content: reading.ok ? content : null, reading });
          if (reading.ok && trimSpace(reading.preview.name) !== "" && currentWay.current === "file") {
            fill(reading.preview.name);
          }
        },
        () => {
          if (reads.current === read) {
            setFile({ name: chosen.name, content: null, reading: { ok: false, problem: "unreadable" } });
          }
        },
      );
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      const sourceMissing =
        copyOf === undefined && ((way === "template" && template === null) || (way === "file" && !fileReady));
      if (busy || local.name !== null || local.botName !== null || sourceMissing) {
        return;
      }
      const zone = proposedTimeZone(timeZoneName());
      const path = { params: { path: { spaceId: space.id } } };
      if (copyOf !== undefined) {
        // A copy may address everybody as its original does, as the server reads it, where the person may let it.
        mutation.mutate({ ...path, body: sourceCreateBody(draft, { kind: "copy", workflowId: copyOf.id }) });
      } else if (way === "template" && template !== null) {
        mutation.mutate({
          ...path,
          body: sourceCreateBody(draft, { kind: "template", key: template }, { timeZone: zone }),
        });
      } else if (way === "file" && file?.content != null) {
        mutation.mutate({ ...path, body: sourceCreateBody(draft, { kind: "file", file: file.content }) });
      } else {
        mutation.mutate({ ...path, body: workflowCreateBody(draft, zone) });
      }
    },
    busy,
    nameError: checked ? (local.name ?? server.name) : null,
    botNameError: checked && draft.botId === NEW_BOT ? (local.botName ?? server.botName) : null,
    templateMissing: checked && way === "template" && template === null,
    fileMissing: checked && way === "file" && !fileReady,
    refusal,
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
