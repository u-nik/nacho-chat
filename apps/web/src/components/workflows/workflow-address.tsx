import { AddressNotice } from "@/components/webhooks/address-notice";
import { curlCall } from "@/lib/webhooks";
import { hookCallExample } from "@/lib/workflows";
import { useMessages } from "@/messages";
import type { WorkflowTrigger } from "@/types";

// An address a workflow with the trigger `webhook` got in a channel, by switching it on or by "New address".
export interface ShownAddress {
  url: string;
  workflowId: string;
  conversationId: string;
  channelName: string;
  // What the call hands over: the example builds its object from the declared variables.
  trigger: WorkflowTrigger;
}

interface WorkflowAddressProps {
  address: ShownAddress;
  onCopied: () => void;
  onDone: () => void;
}

// The address of a workflow in a channel, shown once, with a `curl` call that hands over each declared variable.
export function WorkflowAddress({ address, onCopied, onDone }: WorkflowAddressProps) {
  const texts = useMessages().workflows.address;
  return (
    <AddressNotice
      url={address.url}
      example={curlCall(address.url, hookCallExample(address.trigger, texts.samples))}
      texts={{ ...texts, title: texts.title(address.channelName) }}
      testId="workflow-address"
      toastId="workflow-address"
      onCopied={onCopied}
      onDone={onDone}
    />
  );
}
