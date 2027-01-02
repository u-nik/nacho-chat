import { useQueryClient } from "@tanstack/react-query";
import { useConversationName } from "@/components/conversation/use-conversation-name";
import { $api } from "@/lib/api/client";
import { hasErrorCode } from "@/lib/api/errors";
import { bringScreen, type CallPlace, CallProblem, joinCall, untilClosed } from "@/lib/call-session";
import { beganWithScreen } from "@/lib/calls";
import { reportMutationError } from "@/lib/queries/client";
import { reloadConversation } from "@/lib/queries/sync";
import { useMessages } from "@/messages";
import type { Call, Conversation, Space } from "@/types";
import { useCallProblem } from "./use-call-problem";

const CALLS_PATH = "/api/v1/spaces/{spaceId}/conversations/{conversationId}/calls";

export interface CallActions {
  starting: boolean;
  // Starts a call in the conversation and joins it; while one runs there, joins that one.
  start: (conversation: Conversation) => void;
  join: (conversation: Conversation, call: Call) => void;
  // Asks the browser for a screen and shows it in a call that begins with it; while one runs there, in that one. Only
  // straight from a click (captureScreen).
  share: (conversation: Conversation) => void;
}

export function useCallActions(space: Space): CallActions {
  const texts = useMessages().call;
  const queryClient = useQueryClient();
  const nameOf = useConversationName(space);
  const sayProblem = useCallProblem();
  const placeOf = (conversation: Conversation, call: Call): CallPlace => ({
    spaceId: space.id,
    slug: space.slug,
    conversationId: conversation.id,
    callId: call.id,
    startedWith: beganWithScreen(call) ? "screen" : "voice",
    title: nameOf(conversation),
  });
  const reload = (conversation: Conversation) => {
    reloadConversation(queryClient, space.id, conversation.id).catch(() => {});
  };
  const report = (title: string, conversation: Conversation, error: unknown) => {
    if (error instanceof CallProblem) {
      sayProblem(error);
      return;
    }
    reportMutationError(title, error);
    // The call ended in the meantime, or the person may no longer: the conversation shows what is now.
    if (hasErrorCode(error, "call_ended") || hasErrorCode(error, "not_found")) {
      reload(conversation);
    }
  };
  const join = (conversation: Conversation, call: Call) => {
    joinCall(placeOf(conversation, call)).catch((error: unknown) => report(texts.joinFailed, conversation, error));
  };
  const start = $api.useMutation("post", CALLS_PATH, { meta: { errorToast: texts.startFailed } });
  const share = $api.useMutation("post", CALLS_PATH, {
    // Offline, this fails at once: waiting for the network, the chosen screen would stay on, and go out unexpectedly.
    networkMode: "always",
    meta: { errorToast: texts.shareFailed },
  });
  return {
    starting: start.isPending,
    // Joins also where the button is gone by then: the dialog that had it closed for the call.
    start: (conversation) => {
      const open = untilClosed();
      start.mutateAsync({ params: { path: { spaceId: space.id, conversationId: conversation.id } } }).then(
        (call) => {
          if (open()) {
            join(conversation, call);
          }
          reload(conversation);
        },
        // The query client has reported it (`errorToast`).
        () => {},
      );
    },
    join,
    share: (conversation) => {
      const path = { spaceId: space.id, conversationId: conversation.id };
      bringScreen(() =>
        share.mutateAsync({ params: { path }, body: { startedWith: "screen" } }).then(
          (call) => {
            reload(conversation);
            return placeOf(conversation, call);
          },
          // Reported as well.
          () => null,
        ),
      ).catch((error: unknown) => report(texts.shareFailed, conversation, error));
    },
  };
}
