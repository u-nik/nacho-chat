import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { useCloseFormDialog, useFormDialogGuard } from "@/components/form/form-dialog-context";
import { $api } from "@/lib/api/client";
import { type FieldErrorCode, fieldErrorCode, hasErrorCode, hasOtherFieldErrors } from "@/lib/api/errors";
import { accountQueries } from "@/lib/queries/account";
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
  // `taken`: the server reports the address as taken (`slug_taken`).
  slugError: FieldErrorCode | "taken" | null;
  iconError: FieldErrorCode | null;
  // The icon for the preview: empty as long as the input is not an emoji, even before an error appears at the field.
  previewIcon: string;
  // An error that is not attached to any of the fields; otherwise null.
  error: unknown;
}

// State and flow of "Create space": the slug follows the name until someone changes it themselves.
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
      // The new Space's route looks for it in the list: the response carries it, and the list reloads in the
      // background.
      queryClient.setQueryData(listKey, (list) => withSpace(list, space));
      void queryClient.invalidateQueries({ queryKey: listKey });
      await navigate({ to: "/s/$slug", params: { slug: space.slug } });
      toast.success(messages.createSpace.created({ name: space.name }), { testId: "toast-space-created" });
      closeDialog();
    },
    onError: (error) => {
      // The platform admin role was taken away in the meantime: the account says so, and the ways to create disappear.
      // The dialog stays with the error.
      if (hasErrorCode(error, "forbidden")) {
        void queryClient.invalidateQueries({ queryKey: accountQueries.current().queryKey });
      }
    },
  });

  const dirty = name !== "" || slug !== "" || icon !== "";
  // Disabled even after success: no second Space may be created until the dialog closes.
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
      // An emptied field follows the name again.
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
