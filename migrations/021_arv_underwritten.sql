alter table deals add column if not exists arv_underwritten text;
alter table deals add column if not exists arv_underwrite_email_sent_at text;
alter table deals add column if not exists arv_underwrite_email_error text;
