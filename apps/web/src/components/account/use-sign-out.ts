import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { DRAFT_SIGN_OUT_MS } from "@/constants/chat";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { settleDrafts } from "@/lib/queries/draft-store";
import { forgetSession } from "@/lib/queries/session";
import { useMessages } from "@/messages";

interface SignOut {
  signOut: () => void;
  // The action stays disabled until the view is left, not just until the response.
  busy: boolean;
  // The error on which signing out failed; otherwise null.
  error: unknown;
}

// Signing out clears the device. What was begun or deleted here and the server does not know yet goes there first; if it
// cannot, the person decides.
export function useSignOut(): SignOut {
  const texts = useMessages().drafts.signOut;
  const [saving, setSaving] = useState(false);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const leave = () => {
    forgetSession(queryClient);
    // Whoever signs out has already decided against unsaved input.
    void navigate({ to: "/signed-out", ignoreBlocker: true });
  };

  const mutation = $api.useMutation("delete", "/api/v1/session", {
    onSuccess: leave,
    onError: (error) => {
      // The session has already ended, for example from another tab: the goal is reached.
      if (hasErrorCode(error, "unauthenticated")) {
        leave();
      }
    },
  });

  const alreadySignedOut = hasErrorCode(mutation.error, "unauthenticated");
  const signOut = async () => {
    setSaving(true);
    const left = await settleDrafts(DRAFT_SIGN_OUT_MS);
    setSaving(false);
    if (
      left.texts + left.deletions > 0 &&
      !(await alert({
        title: texts.title,
        description: [
          ...(left.texts > 0 ? [texts.unsaved({ count: left.texts })] : []),
          ...(left.deletions > 0 ? [texts.deleted({ count: left.deletions })] : []),
        ].join(" "),
        confirm: texts.confirm,
        tone: "danger",
      }))
    ) {
      return;
    }
    mutation.mutate({});
  };
  return {
    signOut: () => void signOut(),
    busy: saving || mutation.isPending || mutation.isSuccess || alreadySignedOut,
    error: mutation.isError && !alreadySignedOut ? mutation.error : null,
  };
}
