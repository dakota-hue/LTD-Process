alter table deals add column if not exists rep_token text;
create unique index if not exists deals_rep_token_idx on deals (rep_token);
