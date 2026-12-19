import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { LIMITS } from "@/constants/limits";
import { $api, pictureBody } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { emojiNameFromFile, emojiNameProblem, withCustomEmoji } from "@/lib/custom-emoji";
import { prepareEmojiPicture } from "@/lib/picture";
import { customEmojiQueries } from "@/lib/queries/custom-emoji";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

const FIELDS = ["name", "image"];

// The picture as the browser prepared it, with an address to show it before it is sent.
interface Prepared {
  picture: Blob;
  preview: string;
}

export interface AddCustomEmojiForm {
  name: string;
  setName: (name: string) => void;
  choose: (file: File) => void;
  // The prepared picture's address for the preview; null before one is chosen.
  preview: string | null;
  // The browser is reading the chosen file.
  preparing: boolean;
  submit: (event: FormEvent) => void;
  busy: boolean;
  errors: {
    // `taken`: the Space has an emoji of this name (`emoji_name_taken`).
    name: FieldErrorCode | "taken" | null;
    // `unreadable`: the browser cannot read the file as an image.
    image: FieldErrorCode | "unreadable" | null;
  };
  // An error that is not attached to a field; otherwise null.
  error: unknown;
}

// State and flow of "Add emoji" (3.28): the chosen file becomes a PNG in the browser that fits the box the server keeps,
// its name suggests one for the emoji, and the new emoji appears in the list at once.
export function useAddCustomEmojiForm(space: Space): AddCustomEmojiForm {
  const texts = useMessages().customEmoji.add;
  const queryClient = useQueryClient();
  const closeDialog = useCloseFormDialog();
  const [name, setNameValue] = useState("");
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [unreadable, setUnreadable] = useState(false);
  // The name the last file suggested: another file replaces it, as long as the person has not typed their own.
  const suggested = useRef("");
  // Errors at the fields appear only after the first attempt to add.
  const [checked, setChecked] = useState(false);
  const listKey = customEmojiQueries.list(space.id).queryKey;

  // The address of the preview lives as long as its picture.
  useEffect(() => {
    if (prepared === null) {
      return;
    }
    return () => URL.revokeObjectURL(prepared.preview);
  }, [prepared]);

  const mutation = $api.useMutation("post", "/api/v1/spaces/{spaceId}/emoji", {
    onSuccess: (emoji) => {
      queryClient.setQueryData(listKey, (list) => withCustomEmoji(list, emoji));
      void queryClient.invalidateQueries({ queryKey: listKey, exact: true });
      toast.success(texts.added(emoji.name), { testId: "toast-emoji-added" });
      closeDialog();
    },
    // Usually someone else has changed the emoji in the meantime (a name, the limit).
    onError: () => void queryClient.invalidateQueries({ queryKey: listKey, exact: true }),
  });

  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty: name !== "" || prepared !== null, busy: busy || preparing });

  const local = {
    name: emojiNameProblem(name, LIMITS.customEmojiNameLength),
    image: unreadable ? ("unreadable" as const) : prepared === null ? ("required" as const) : null,
  };
  const server = {
    name: hasErrorCode(mutation.error, "emoji_name_taken")
      ? ("taken" as const)
      : fieldErrorCode(mutation.error, "name"),
    image: fieldErrorCode(mutation.error, "image"),
  };
  const atField = server.name !== null || server.image !== null;
  const fieldOnly = atField && !hasOtherFieldErrors(mutation.error, FIELDS);
  const forget = () => {
    // Whoever changes the form has seen the message about the last attempt.
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    name,
    setName: (next) => {
      forget();
      setNameValue(next);
    },
    choose: (file) => {
      if (busy || preparing) {
        return;
      }
      forget();
      setUnreadable(false);
      setPreparing(true);
      prepareEmojiPicture(file)
        .then((picture) => {
          setPrepared({ picture, preview: URL.createObjectURL(picture) });
          // The name of the file suggests one, until the person has typed their own.
          const next = emojiNameFromFile(file.name, LIMITS.customEmojiNameLength);
          const previous = suggested.current;
          suggested.current = next;
          setNameValue((current) => (current === "" || current === previous ? next : current));
        })
        .catch(() => {
          setPrepared(null);
          setUnreadable(true);
        })
        .finally(() => setPreparing(false));
    },
    preview: prepared?.preview ?? null,
    preparing,
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || preparing || prepared === null || local.name !== null) {
        return;
      }
      mutation.mutate({
        params: { path: { spaceId: space.id }, query: { name } },
        ...pictureBody(prepared.picture),
      });
    },
    busy,
    errors: {
      name: checked ? (local.name ?? server.name) : null,
      image: local.image === "unreadable" ? "unreadable" : checked ? (local.image ?? server.image) : null,
    },
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
