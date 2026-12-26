import { useQueryClient } from "@tanstack/react-query";
import { ChannelRetention } from "@/components/channel/channel-retention";
import { type RetainedChannel, useChannelRetention } from "@/components/channel/use-channel-retention";
import { useFormDialogGuard } from "@/components/form/form-dialog-context";
import { adoptPrivateRetention } from "@/lib/queries/private-channels";
import type { Space } from "@/types";

interface PrivateChannelRetentionFormProps {
  space: Space;
  channel: RetainedChannel;
  onStale: () => Promise<unknown>;
}

// The period of a private channel the owner does not belong to, in a dialog of its own.
export function PrivateChannelRetentionForm({ space, channel, onStale }: PrivateChannelRetentionFormProps) {
  const queryClient = useQueryClient();
  const retention = useChannelRetention(space, channel, {
    onSaved: (state) => adoptPrivateRetention(queryClient, space.id, channel.id, state),
    onStale,
  });
  useFormDialogGuard({ dirty: retention.form.dirty, busy: retention.busy });
  return <ChannelRetention retention={retention} titled={false} />;
}
