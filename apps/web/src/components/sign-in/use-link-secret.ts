import { useLocation, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { linkSecret } from "@/lib/sign-in";

// The secret of a link from an email (docs/specification.md 5.3). It is in the fragment, which the browser sends to no
// server: the page takes it once and removes it from the address.
export function useLinkSecret(): string | null {
  const hash = useLocation({ select: (location) => location.hash });
  const navigate = useNavigate();
  const [secret] = useState(() => linkSecret(hash));

  useEffect(() => {
    if (hash !== "") {
      void navigate({ to: ".", hash: "", replace: true });
    }
  }, [hash, navigate]);

  return secret;
}
