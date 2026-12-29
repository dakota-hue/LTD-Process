alter table deals add column if not exists resimpli_lead_id text;
alter table deals add column if not exists resimpli_url text;
alter table deals add column if not exists resimpli_sync_status text;
alter table deals add column if not exists resimpli_synced_at text;
alter table deals add column if not exists resimpli_sync_error text;
