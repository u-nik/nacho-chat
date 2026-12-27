// Who somebody is in a Space, as the list of Spaces says it: with a role every Space has, whose permissions follow from
// the settings, as with a server of the previous release, which does not name them.
export function standing(role, settings = {}, memberId = "me") {
  return { membership: { memberId, role }, settings };
}

// The same for whoever has a role of the Space: a member who may just this, whatever the settings say.
export function allowed(permissions, settings = {}, memberId = "me") {
  return { membership: { memberId, role: "member", permissions }, settings };
}
