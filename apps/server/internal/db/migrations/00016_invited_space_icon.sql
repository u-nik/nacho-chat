-- +goose Up

-- Whoever is invited sees the icon of the Space as an image too (specification 3.4, 5.10). Until now the image
-- was visible only inside its Space, so the preview of an invitation had the emoji and nothing else. A
-- transaction now also sees the image of the Space behind an open invitation it sees: one whose token it
-- presents or that goes to the address of its account (invitations_select). The condition is that of
-- spaces_select for the Space of an invitation, and as coarse: whether the invitation is still valid is decided
-- by the application. A membership alone shows no image outside the Space, and writing stays bound to the Space.
alter policy space_icons_select on space_icons
    using (space_id = nacho_space()
        or exists (select 1 from invitations i
                   where i.space_id = space_icons.space_id and i.revoked_at is null and i.expires_at > now()
                     and (i.max_uses is null or i.uses < i.max_uses)));

-- +goose Down
alter policy space_icons_select on space_icons
    using (space_id = nacho_space());
