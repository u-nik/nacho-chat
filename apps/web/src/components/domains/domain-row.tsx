import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { checkRemark, type DomainStanding, domainStanding, uncheckedSince } from "@/lib/domains";
import { formatDate } from "@/lib/format";
import { useLocale, useMessages } from "@/messages";
import type { SpaceDomain } from "@/types";
import { DomainRecord } from "./domain-record";
import type { DomainActions } from "./use-domain-actions";

const BADGES = { pending: "muted", proven: "neutral", missing: "warning", lapsed: "danger" } as const satisfies Record<
  DomainStanding,
  string
>;

interface DomainRowProps {
  domain: SpaceDomain;
  actions: DomainActions;
}

// A domain of the Space: how it stands, what there is to do about it, and its record. The record stays in view once the
// domain is proven: it has to stay in the DNS.
export function DomainRow({ domain, actions }: DomainRowProps) {
  const locale = useLocale();
  const texts = useMessages().settings.domains;
  const standing = domainStanding(domain);
  const remark = checkRemark(domain, actions.lastCheck);
  const unchecked = uncheckedSince(domain, Date.now());
  const checking = actions.checking === domain.id;
  const explanation = {
    pending: texts.explain.pending,
    proven:
      unchecked === null ? texts.explain.proven : texts.explain.unchecked({ since: formatDate(locale, unchecked) }),
    missing: texts.explain.missing({
      since: formatDate(locale, domain.missingSince ?? ""),
      lapses: formatDate(locale, domain.lapsesAt ?? ""),
    }),
    lapsed: texts.explain.lapsed({ count: LIMITS.domainGraceDays }),
  }[standing];
  return (
    <li
      className="flex flex-col gap-3 p-4"
      data-testid="domain-row"
      data-domain={domain.domain}
      data-standing={standing}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-48 flex-wrap items-center gap-2">
          <p className="min-w-0 text-label break-all">{domain.domain}</p>
          <Badge variant={BADGES[standing]} data-testid="domain-standing">
            {texts.standing[standing]}
          </Badge>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button
            variant="secondary"
            size="sm"
            aria-label={texts.checkDomain({ domain: domain.domain })}
            aria-busy={checking}
            disabled={actions.busy}
            onClick={() => actions.check(domain)}
            data-testid="domain-check"
          >
            {checking ? texts.checking : texts.check}
          </Button>
          <Button
            variant="dangerGhost"
            size="sm"
            aria-label={texts.remove.domain({ domain: domain.domain })}
            disabled={actions.busy}
            onClick={() => actions.remove(domain)}
            data-testid="domain-remove"
          >
            {texts.remove.open}
          </Button>
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <p className="text-caption text-muted" data-testid="domain-explanation">
          {explanation}
        </p>
        {/* In the document from the start: a screen reader announces what appears in it. */}
        <p role="status" className="text-caption" data-testid="domain-remark" data-result={remark ?? undefined}>
          {remark === null ? null : texts.remarks[remark]}
        </p>
      </div>
      <DomainRecord record={domain.record} />
    </li>
  );
}
