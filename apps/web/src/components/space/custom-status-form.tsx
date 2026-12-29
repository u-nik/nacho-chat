import { SmilePlus } from "lucide-react";
import { useId } from "react";
import { EmojiPicker } from "@/components/emoji/emoji-picker";
import { FormField } from "@/components/form/form-field";
import { SubmitButton } from "@/components/form/submit-button";
import { ErrorNote } from "@/components/layout/error-note";
import { CustomStatusEmoji } from "@/components/members/custom-status-emoji";
import { useStatusEnding } from "@/components/members/use-custom-status";
import { TimeFields } from "@/components/scheduled/time-fields";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogClose, DialogFooter } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { STATUS_ENDS } from "@/constants/custom-status";
import { CUSTOM_STATUS_INPUT_MAX_LENGTH, LIMITS } from "@/constants/limits";
import { customEmojiToken } from "@/lib/custom-emoji";
import { holdsOffer, latestStatusEnd, type StatusEnd, statusEndsAt } from "@/lib/custom-status";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useCustomStatusForm } from "./use-custom-status-form";

// The content of the dialog "Set a status"; it lives only while the dialog is open.
export function CustomStatusForm({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.customStatus;
  const form = useCustomStatusForm(space);
  const ending = useStatusEnding();
  const pauseId = useId();
  const { draft, change } = form;
  // "Today" and "this week" say until when that is; a span of time says it by itself.
  const calendarEnd =
    draft.end === "today" || draft.end === "week" ? statusEndsAt(draft.end, draft.time, new Date()) : null;
  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        form.submit();
      }}
      data-testid="custom-status-form"
    >
      <fieldset disabled={form.busy} className="flex min-w-0 flex-col gap-4">
        <FormField
          label={texts.text}
          error={form.textProblem?.message ?? null}
          errorCode={form.textProblem?.code ?? null}
          testId="custom-status-text"
        >
          {(control) => (
            <div className="flex items-center gap-2">
              <EmojiPicker
                label={texts.pickEmoji}
                variant="outline"
                size="iconLg"
                className="text-title"
                disabled={form.busy}
                onPick={(emoji) => change({ emoji })}
                spaceEmoji={{ spaceId: space.id, onPick: (emoji) => change({ emoji: customEmojiToken(emoji.id) }) }}
                testId="custom-status-emoji"
              >
                {draft.emoji === "" ? (
                  <SmilePlus aria-hidden="true" className="text-muted" />
                ) : (
                  <CustomStatusEmoji emoji={draft.emoji} customEmoji={form.customEmoji(draft.emoji)} />
                )}
              </EmojiPicker>
              <Input
                {...control}
                value={draft.text}
                onChange={(event) => change({ text: event.target.value })}
                placeholder={texts.placeholder}
                maxLength={CUSTOM_STATUS_INPUT_MAX_LENGTH}
                autoComplete="off"
                className="min-w-0 flex-1"
                data-autofocus
                data-testid="custom-status-text"
              />
            </div>
          )}
        </FormField>
        <ul aria-label={texts.offers} className="flex flex-wrap gap-2" data-testid="custom-status-offers">
          {form.offers.map((offer) => (
            <li key={`${offer.emoji} ${offer.text}`} className="max-w-full">
              <Button
                variant="secondary"
                size="sm"
                className="max-w-full font-normal"
                aria-pressed={holdsOffer(draft, offer)}
                onClick={() => form.take(offer)}
                data-testid="custom-status-offer"
                data-text={offer.text}
                data-end={offer.end}
              >
                <CustomStatusEmoji emoji={offer.emoji} customEmoji={form.customEmoji(offer.emoji)} />
                {offer.text !== "" && <span className="truncate">{offer.text}</span>}
                {offer.end !== "never" && offer.end !== "custom" && (
                  <span className="text-caption text-muted">{texts.ends[offer.end]}</span>
                )}
              </Button>
            </li>
          ))}
        </ul>
        <FormField label={texts.end} hint={calendarEnd === null ? undefined : ending(calendarEnd.toISOString())}>
          {(control) => (
            <NativeSelect
              {...control}
              value={draft.end}
              onChange={(event) => {
                const end = STATUS_ENDS.find((choice) => choice === event.target.value);
                if (end !== undefined) {
                  change({ end });
                }
              }}
              data-testid="custom-status-end"
            >
              {STATUS_ENDS.map((end: StatusEnd) => (
                <option key={end} value={end}>
                  {texts.ends[end]}
                </option>
              ))}
            </NativeSelect>
          )}
        </FormField>
        {draft.end === "custom" && (
          <div className="flex flex-wrap gap-4">
            <TimeFields
              draft={draft.time}
              onChange={(time) => change({ time })}
              latest={latestStatusEnd}
              message={form.endProblem?.message ?? null}
              code={form.endProblem?.code ?? null}
            />
          </div>
        )}
        {form.pauseOffered && (
          <div className="flex items-start gap-2 pointer-coarse:min-h-touch">
            <Checkbox
              id={pauseId}
              checked={draft.pause}
              disabled={draft.end === "never"}
              aria-describedby={`${pauseId}-hint`}
              onCheckedChange={(next) => change({ pause: next === true })}
              data-testid="custom-status-pause"
            />
            <div className="flex min-w-0 flex-col gap-1">
              <Label htmlFor={pauseId} className="font-normal">
                {texts.pause}
              </Label>
              <p id={`${pauseId}-hint`} className="text-caption text-muted">
                {draft.end === "never"
                  ? texts.pauseNeedsEnd
                  : texts.pauseHint({ days: LIMITS.notificationPauseMaxDays })}
              </p>
            </div>
          </div>
        )}
      </fieldset>
      {form.error != null && <ErrorNote error={form.error} testId="custom-status-error" />}
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="secondary" disabled={form.busy} data-testid="custom-status-cancel">
            {messages.common.cancel}
          </Button>
        </DialogClose>
        <SubmitButton
          busy={form.busy}
          label={messages.common.save}
          busyLabel={messages.common.saving}
          data-testid="custom-status-submit"
        />
      </DialogFooter>
    </form>
  );
}
