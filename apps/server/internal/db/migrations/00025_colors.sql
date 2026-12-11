-- +goose Up

-- Light or dark for the account on every device (specification 3.16): `system` follows the browser. A constant
-- default rewrites no rows.
alter table accounts add column color_scheme text not null default 'system'
    check (color_scheme in ('system', 'light', 'dark'));

-- Colors of one's own in a Space (specification 3.16): Navigation, Selected, Accent and Background in this order,
-- as the share code writes them; null without. They belong to the membership, like its picture.
alter table memberships add column colors text;

-- No row has colors yet: `not valid` spares the scan of the table, and every row written from now on is checked.
alter table memberships add constraint memberships_colors_check
    check (colors ~ '^#[0-9a-f]{6}(,#[0-9a-f]{6}){3}$') not valid;

-- +goose Down
alter table memberships drop column colors;
alter table accounts drop column color_scheme;
