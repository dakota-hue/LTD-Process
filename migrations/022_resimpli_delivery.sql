alter table deals add column if not exists resimpli_delivery_status text;
alter table deals add column if not exists resimpli_delivery_attempts integer default 0;
alter table deals add column if not exists resimpli_delivery_last_attempt_at text;
alter table deals add column if not exists resimpli_delivery_next_retry_at text;
alter table deals add column if not exists resimpli_delivery_last_error text;
alter table deals add column if not exists resimpli_delivery_lock_until text;
alter table deals add column if not exists resimpli_delivery_first_attempt_at text;

-- Pre-existing pushed deals have no delivery record. Mark them settled so the
-- retry sweep never re-fires webhooks for historical Push to TC handoffs.
update deals
set resimpli_delivery_status = 'settled'
where (resimpli_delivery_status is null or resimpli_delivery_status = '')
  and (
    extras like '%"sentToTc":true%'
    or extras like '%"sentToTc": true%'
    or section = 'sent_to_tc'
  );
