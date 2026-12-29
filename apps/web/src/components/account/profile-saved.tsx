import { useMessages } from "@/messages";

// A component, so that the confirmation changes with the interface once the texts of a language just chosen are there.
export function ProfileSaved() {
  return useMessages().profile.saved;
}
