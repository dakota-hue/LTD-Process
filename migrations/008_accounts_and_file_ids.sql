alter table users add column if not exists password_hash text;
alter table users add column if not exists password_salt text;
alter table files add column if not exists public_id text;
create unique index if not exists files_public_id_idx on files (public_id);
