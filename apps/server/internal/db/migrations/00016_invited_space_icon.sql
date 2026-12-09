-- +goose Up

-- Whoever is invited sees the icon of the Space as an image too (specification 3.4, 5.10). Until now the image
-- was visible only inside its Space, so the preview of an invitation had the emoji and nothing else. A
-- transaction now sees the image of every Space it sees (spaces_select): in the Space, as an active member, and
-- through an open invitation whose token it presents or that goes to the address of its account. The rule
-- refers to the Space instead of repeating its conditions: the image is never visible further than the name
-- and the emoji next to it. Writing stays bound to the Space.
alter policy space_icons_select on space_icons
    using (space_id = nacho_space()
        or exists (select 1 from spaces s where s.id = space_icons.space_id));

-- +goose Down
alter policy space_icons_select on space_icons
    using (space_id = nacho_space());
