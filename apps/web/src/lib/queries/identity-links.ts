import { queryOptions } from "@tanstack/react-query";
import { $api } from "@/lib/api/client";

export const identityLinkQueries = {
  // What the link of a sign-in through a provider stands for, and what this browser can do with it (docs/specification.md
  // 5.3). It depends on who is signed in: every opening asks again. A POST, so that the secret is in no address.
  lookup: (token: string) =>
    queryOptions({
      ...$api.queryOptions("post", "/auth/identity-lookups", { body: { token } }),
      staleTime: 0,
      gcTime: 0,
    }),
};
