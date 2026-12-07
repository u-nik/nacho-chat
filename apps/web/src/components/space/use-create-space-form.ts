import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { spaceQueries } from "@/lib/queries/spaces";
import { slugFromName, slugProblem } from "@/lib/slug";
import { withSpace } from "@/lib/spaces";
import { trimSpace } from "@/lib/text";
import { iconProblem, nameProblem } from "@/lib/validation";
import { useMessages } from "@/messages";

const FIELDS = ["name", "slug", "icon"];

interface CreateSpaceForm {
  name: string;
  slug: string;
  icon: string;
  setName: (name: string) => void;
  setSlug: (slug: string) => void;
  setIcon: (icon: string) => void;
  submit: (event: FormEvent) => void;
  busy: boolean;
  nameError: FieldErrorCode | null;
  // `taken`: Der Server meldet die Adresse als vergeben (`slug_taken`).
  slugError: FieldErrorCode | "taken" | null;
  iconError: FieldErrorCode | null;
  // Das Icon für die Vorschau: leer, solange die Eingabe kein Emoji ist, auch bevor ein Fehler am Feld steht.
  previewIcon: string;
  // Ein Fehler, der an keinem der Felder hängt; sonst null.
  error: unknown;
}

// Zustand und Ablauf von „Space anlegen“: Der Slug folgt dem Namen, bis ihn jemand selbst ändert.
export function useCreateSpaceForm(): CreateSpaceForm {
  const messages = useMessages();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [icon, setIcon] = useState("");
  const [checked, setChecked] = useState(false);
  const closeDialog = useCloseFormDialog();

  const mutation = $api.useMutation("post", "/api/v1/spaces", {
    onSuccess: async (space) => {
      const listKey = spaceQueries.list().queryKey;
      // Die Route des neuen Space sucht ihn in der Liste: Die Antwort trägt ihn, nachgeladen wird im Hintergrund.
      queryClient.setQueryData(listKey, (list) => withSpace(list, space));
      void queryClient.invalidateQueries({ queryKey: listKey });
      await navigate({ to: "/s/$slug", params: { slug: space.slug } });
      toast.success(messages.createSpace.created(space.name), { testId: "toast-space-created" });
      closeDialog();
    },
  });

  const dirty = name !== "" || slug !== "" || icon !== "";
  // Auch nach dem Erfolg gesperrt: Bis der Dialog schließt, darf kein zweiter Space entstehen.
  const busy = mutation.isPending || mutation.isSuccess;
  useFormDialogGuard({ dirty, busy });

  const trimmedName = trimSpace(name);
  const trimmedIcon = trimSpace(icon);
  const local = {
    name: nameProblem(trimmedName),
    slug: slugProblem(slug),
    icon: iconProblem(trimmedIcon),
  };
  const server = {
    name: fieldErrorCode(mutation.error, "name"),
    slug: hasErrorCode(mutation.error, "slug_taken") ? ("taken" as const) : fieldErrorCode(mutation.error, "slug"),
    icon: fieldErrorCode(mutation.error, "icon"),
  };
  const atField = server.name !== null || server.slug !== null || server.icon !== null;
  const fieldOnly = atField && !hasOtherFieldErrors(mutation.error, FIELDS);

  const edit = () => {
    if (mutation.isError) {
      mutation.reset();
    }
  };

  return {
    name,
    slug,
    icon,
    setName: (next) => {
      edit();
      setName(next);
      if (!slugEdited) {
        setSlug(slugFromName(next));
      }
    },
    setSlug: (next) => {
      edit();
      setSlug(next);
      // Ein geleertes Feld folgt wieder dem Namen.
      setSlugEdited(next !== "");
    },
    setIcon: (next) => {
      edit();
      setIcon(next);
    },
    submit: (event) => {
      event.preventDefault();
      setChecked(true);
      if (busy || local.name !== null || local.slug !== null || local.icon !== null) {
        return;
      }
      mutation.mutate({
        body: { name: trimmedName, slug, ...(trimmedIcon === "" ? {} : { icon: trimmedIcon }) },
      });
    },
    busy,
    nameError: checked ? (local.name ?? server.name) : null,
    slugError: checked ? (local.slug ?? server.slug) : null,
    iconError: checked ? (local.icon ?? server.icon) : null,
    previewIcon: local.icon === null ? trimmedIcon : "",
    error: mutation.isError && !fieldOnly ? mutation.error : null,
  };
}
