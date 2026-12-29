import { useSignedInAccount } from "@/components/account/use-signed-in-account";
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
  // The member who sees it: the example hands them over for the variables of a member.
  memberId: string;
  // Neither copied nor confirmed yet: the page does not reload by itself.
  unconfirmed: boolean;
  onCopied: () => void;
  onDone: () => void;
}

// The address of a workflow in a channel, shown once, with a `curl` call that hands over each declared variable: the
// person who sees it as the member, this channel as the channel, so that it runs as it is. It appears where the button
// that asked for it was, so the focus moves to it.
export function WorkflowAddress({ address, memberId, unconfirmed, onCopied, onDone }: WorkflowAddressProps) {
  const texts = useMessages().workflows.address;
  const account = useSignedInAccount();
  const samples = {
    text: texts.sampleText,
    member: memberId,
    member_email: account.email,
    channel: address.conversationId,
  };
  return (
    <AddressNotice
      url={address.url}
      example={curlCall(address.url, hookCallExample(address.trigger, samples))}
      texts={{ ...texts, title: texts.title({ channel: address.channelName }) }}
      testId="workflow-address"
      toastId="workflow-address"
      unconfirmed={unconfirmed}
      focusOnShow
      onCopied={onCopied}
      onDone={onDone}
    />
  );
}
