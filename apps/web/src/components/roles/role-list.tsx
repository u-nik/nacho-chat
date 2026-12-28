import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { ErrorNote } from "@/components/layout/error-note";
import { ErrorPanel } from "@/components/layout/error-panel";
import { LoadingLines } from "@/components/layout/loading-lines";
import { Section } from "@/components/layout/section";
import { buttonVariants } from "@/components/ui/button";
import { LIMITS } from "@/constants/limits";
import { canEditRoles } from "@/lib/permissions";
import { roleQueries } from "@/lib/queries/roles";
import { useMessages } from "@/messages";
import type { Space } from "@/types";
import { RoleRow } from "./role-row";

// The roles of a Space with how many people have each: the four it always has, and below them its own.
export function RoleList({ space }: { space: Space }) {
  const messages = useMessages();
  const texts = messages.roleEditor;
  const query = useQuery(roleQueries.list(space.id));
  const editable = canEditRoles(space.membership.role);

  if (query.isPending) {
    return <LoadingLines label={messages.loading} testId="roles-pending" />;
  }
  if (query.data === undefined) {
    return <ErrorPanel error={query.error} onRetry={() => void query.refetch()} />;
  }
  const { builtIn, items } = query.data;
  return (
    <div className="flex flex-col gap-12">
      {query.isError && <ErrorNote error={query.error} testId="roles-error" />}
      <Section title={texts.builtIn.title} description={texts.builtIn.text} testId="built-in-roles">
        <ul className="flex flex-col divide-y divide-border rounded-surface border border-border">
          {builtIn.map((entry) => (
            <RoleRow
              key={entry.role}
              space={space}
              roleId={entry.role}
              builtIn={entry.role}
              name={messages.roles[entry.role]}
              description={texts.builtIn.hints[entry.role]}
              memberCount={entry.memberCount}
            />
          ))}
        </ul>
      </Section>
      <Section title={texts.own.title} description={texts.own.text({ max: LIMITS.rolesPerSpace })} testId="own-roles">
        {items.length === 0 ? (
          <p className="rounded-surface border border-border p-6 text-center text-muted" data-testid="roles-empty">
            {texts.own.empty}
          </p>
        ) : (
          <ul
            className="flex flex-col divide-y divide-border rounded-surface border border-border"
            data-testid="own-role-list"
          >
            {items.map((role) => (
              <RoleRow
                key={role.id}
                space={space}
                roleId={role.id}
                builtIn={null}
                name={role.name}
                description={role.description}
                memberCount={role.memberCount}
              />
            ))}
          </ul>
        )}
        {!editable ? (
          <p className="text-caption text-muted" data-testid="roles-read-only">
            {texts.own.readOnly}
          </p>
        ) : items.length >= LIMITS.rolesPerSpace ? (
          <p className="text-caption text-muted" data-testid="roles-full">
            {texts.new.limitReached({ max: LIMITS.rolesPerSpace })}
          </p>
        ) : (
          <div>
            <Link
              to="/s/$slug/roles/new"
              params={{ slug: space.slug }}
              className={buttonVariants({ variant: "primary" })}
              data-testid="role-new"
            >
              <Plus aria-hidden="true" />
              {texts.create}
            </Link>
          </div>
        )}
      </Section>
    </div>
  );
}
