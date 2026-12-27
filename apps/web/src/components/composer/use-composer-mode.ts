import { useClientSetting } from "@/components/account/use-client-setting";
import { COMPOSER_SETTING, type ComposerMode, composerModeOf } from "@/lib/composer";
import { useMessages } from "@/messages";

export interface ComposerModeSetting {
  // null while the account has not answered: the text field shows until then.
  mode: ComposerMode | null;
  // Whether the switch can change it now: the account's choice and its version are known, and no change is on its way
  // (from any composer or edit field).
  changeable: boolean;
  // The account's choice could not be read: rich text applies, and the switch waits for the next attempt.
  unknown: boolean;
  // false: nothing changes (the same field, or the switch cannot change it now).
  change: (mode: ComposerMode) => boolean;
}

// Which field the person writes in, the same on all of their devices (client setting `composer`, specification 3.7):
// rich text unless they chose the text field with Markdown. If the account cannot be asked, rich text applies. A change
// shows at once; if it fails, what the account keeps comes back.
export function useComposerMode(): ComposerModeSetting {
  const texts = useMessages().composer.format;
  const setting = useClientSetting(COMPOSER_SETTING, texts.modeFailed);
  const mode = setting.state === "loading" ? null : composerModeOf(setting.value);
  return {
    mode,
    changeable: setting.changeable,
    unknown: setting.state === "unknown",
    change: (next) => next !== mode && setting.change(next),
  };
}
