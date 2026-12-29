import { PASSWORD_MIN_LENGTH } from "@/constants/sign-in";
import type { PasswordErrorCode } from "@/lib/sign-in";
import { useMessages } from "@/messages";

// What the field of a new password says about what is wrong with it, or null.
export function usePasswordErrorText(code: PasswordErrorCode | null): string | null {
  const messages = useMessages();
  const texts = messages.signIn.passwordErrors;
  switch (code) {
    case null:
      return null;
    case "too_short":
      return texts.too_short({ min: PASSWORD_MIN_LENGTH });
    case "too_long":
    case "not_allowed":
    case "too_common":
    case "too_simple":
      return texts[code];
    default:
      return messages.fieldErrors[code];
  }
}
