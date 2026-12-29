alter table deals add column if not exists open_house_cancel_token text;
alter table deals add column if not exists open_house_canceled_at text;
alter table deals add column if not exists open_house_canceled_note text;
alter table deals add column if not exists open_house_canceled_slot_start_iso text;
