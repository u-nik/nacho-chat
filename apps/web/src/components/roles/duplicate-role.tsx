import { Link } from "@tanstack/react-router";
import { Copy } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { useMessages } from "@/messages";
import type { Space } from "@/types";

// The way to a new role that begins with the permissions of this one (lib/roles.ts, roleKey).
export function DuplicateRole({ space, roleId }: { space: Space; roleId: string }) {
  const texts = useMessages().roleEditor;
  return (
    <Link
      to="/s/$slug/roles/new"
      params={{ slug: space.slug }}
      search={{ from: roleId }}
      className={buttonVariants({ variant: "secondary" })}
      data-testid="role-duplicate"
    >
      <Copy aria-hidden="true" />
      {texts.duplicate}
    </Link>
  );
}
