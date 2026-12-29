import { useId, useRef } from "react";
import { MemberFilter } from "@/components/members/member-filter";
import { useDayField } from "@/components/search/use-day-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { AUDIT_GROUPS, type AuditGroup } from "@/constants/audit";
import { actionChoice, actionsOfChoice, auditFilterCount } from "@/lib/audit";
import { textAt } from "@/lib/texts";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { useAuditFilters } from "./use-audit-filters";

// The filters of the audit log: action, who acted and the period.
export function AuditFilters({ space }: { space: Space }) {
  const texts = useMessages().audit.filters;
  const { address, setFilter, reset } = useAuditFilters();
  const since = useDayField(address.since, (day) => setFilter({ since: day }));
  const until = useDayField(address.until, (day) => setFilter({ until: day }));
  const id = useId();
  const actionRef = useRef<HTMLSelectElement>(null);
  const choice = actionChoice(address.action);
  const count = auditFilterCount(address);
  return (
    <fieldset className="flex flex-col gap-3" data-testid="audit-filters" data-count={count}>
      <legend className="mb-2 text-label">{texts.title}</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-2">
          <Label htmlFor={`${id}-action`}>{texts.action}</Label>
          <NativeSelect
            ref={actionRef}
            id={`${id}-action`}
            value={choice}
            onChange={(event) => setFilter({ action: actionsOfChoice(event.target.value, address.action) })}
            data-testid="audit-action"
          >
            <option value="">{texts.anyAction}</option>
            {/* A selection that only the URL can hold stays selected. */}
            {choice === "custom" && (
              <option value="custom">{texts.customActions({ count: address.action?.length ?? 0 })}</option>
            )}
            {(Object.keys(AUDIT_GROUPS) as AuditGroup[]).map((group) => (
              <optgroup key={group} label={texts.groups[group]}>
                <option value={`group:${group}`}>{texts.wholeGroup[group]}</option>
                {AUDIT_GROUPS[group].map((action) => (
                  <option key={action} value={action}>
                    {textAt(texts.actions, action)}
                  </option>
                ))}
              </optgroup>
            ))}
          </NativeSelect>
        </div>
        <MemberFilter
          space={space}
          value={address.actor ?? ""}
          onChange={(actor) => setFilter({ actor })}
          texts={texts.actor}
          testId="audit-actor"
        />
        <div className="flex min-w-0 flex-col gap-2">
          <Label htmlFor={`${id}-since`}>{texts.since}</Label>
          <Input
            id={`${id}-since`}
            type="date"
            value={since.value}
            max={address.until}
            onChange={since.onChange}
            onBlur={since.onBlur}
            data-testid="audit-since"
          />
        </div>
        <div className="flex min-w-0 flex-col gap-2">
          <Label htmlFor={`${id}-until`}>{texts.until}</Label>
          <Input
            id={`${id}-until`}
            type="date"
            value={until.value}
            min={address.since}
            onChange={until.onChange}
            onBlur={until.onBlur}
            data-testid="audit-until"
          />
        </div>
      </div>
      {count > 0 && (
        <div>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              // The button goes with the filters; focus goes to the first of them instead of the start of the page.
              actionRef.current?.focus();
              reset();
            }}
            data-testid="audit-reset"
          >
            {texts.reset}
          </Button>
        </div>
      )}
    </fieldset>
  );
}
