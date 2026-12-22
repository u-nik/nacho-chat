// The steps of the sign-in on Nacho's pages (docs/specification.md 5.3), which specs import from here; what only the
// identity provider of the browser tests has is in provider.ts.
export { completeRegistration, expectSignInPage, expectSignInRefused, register, signIn } from "./nacho-sign-in.ts";
export { newPerson, type Person } from "./person.ts";
