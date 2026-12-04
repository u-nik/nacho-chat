import type { Messages } from "./de";

export const en: Messages = {
  home: {
    title: "Welcome to Nacho",
    signedInAs: (email) => `You are signed in as ${email}.`,
    nothingYet: "Spaces and channels are next. Until then there is nothing to do here yet.",
    signOut: "Sign out",
    signingOut: "Signing out …",
  },
  signedOut: {
    title: "You are signed out",
    text: "Your session has ended in all tabs of this browser.",
    signIn: "Sign in again",
  },
  loginFailed: {
    title: "Sign-in not completed",
    reasons: {
      expired: "Signing in took too long or was started again in another tab.",
      denied: "Signing in was cancelled.",
      unverified: "Your email address is not verified yet. Please open the link in the email from Nacho.",
      unavailable: "Signing in is unavailable right now. Please try again in a few minutes.",
      incomplete:
        "Signing in was not completed. If you end up here again after signing in, your browser does not accept the cookie of this site.",
    },
    retry: "Sign in again",
    register: "Create an account",
  },
  connection: {
    connecting: "Connecting …",
    open: "Connected",
    closed: "No connection. Nacho keeps trying.",
  },
  errors: {
    internal: "Something went wrong on the server.",
    invalid_request: "The request was not valid.",
    not_found: "This does not exist, or not any more.",
    origin_rejected: "The request was rejected for security reasons. Please reload the page.",
    unauthenticated: "You are no longer signed in.",
    network: "The server cannot be reached. Please check your connection.",
    timeout: "The server took too long to answer.",
    unknown: "Something went wrong.",
  },
  errorView: {
    retry: "Try again",
    reference: (requestId) => `Reference: ${requestId}`,
  },
  notFound: {
    title: "Page not found",
    text: "There is nothing at this address.",
    home: "Go to start",
  },
  loading: "Loading …",
};
