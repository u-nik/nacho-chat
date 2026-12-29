import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { alert } from "@/lib/alertdialog";
import { $api } from "@/lib/api/client";
import { commandQueries } from "@/lib/queries/commands";
import { customCommandQueries } from "@/lib/queries/custom-commands";
import { spaceQueries } from "@/lib/queries/spaces";
import { useMessages } from "@/messages";
import type { CustomCommand, Space } from "@/types";

interface CommandActions {
  remove: (command: CustomCommand) => void;
  // While an action is running, all of them are disabled.
  busy: boolean;
}

// Removing a custom command: nobody can run it afterwards and later answers of its system no longer arrive, so it asks
// first. Its bot stays.
export function useCommandActions(space: Space): CommandActions {
  const texts = useMessages().integrations.commands;
  const queryClient = useQueryClient();
  const listKey = customCommandQueries.list(space.id).queryKey;
  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: listKey });
    void queryClient.invalidateQueries({ queryKey: commandQueries.list(space.id).queryKey });
  };

  const removal = $api.useMutation("delete", "/api/v1/spaces/{spaceId}/custom-commands/{commandId}", {
    meta: { errorToast: texts.remove.failed },
    onSuccess: (_nothing, variables) => {
      const { commandId } = variables.params.path;
      queryClient.setQueryData(listKey, (list) =>
        list === undefined ? list : { items: list.items.filter((entry) => entry.id !== commandId) },
      );
      reload();
    },
    // After an error the server's state applies: what became of the command and whether the right to manage remains.
    onError: () => {
      reload();
      void queryClient.invalidateQueries({ queryKey: spaceQueries.list().queryKey });
    },
  });

  return {
    remove: async (command) => {
      const confirmed = await alert({
        title: texts.remove.title({ name: command.name }),
        description: texts.remove.text,
        confirm: texts.remove.confirm,
        tone: "danger",
      });
      if (confirmed) {
        removal.mutate(
          { params: { path: { spaceId: space.id, commandId: command.id } } },
          {
            onSuccess: () =>
              toast.success(texts.remove.removed({ name: command.name }), { testId: "toast-command-removed" }),
          },
        );
      }
    },
    busy: removal.isPending,
  };
}
