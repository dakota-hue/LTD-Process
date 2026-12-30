create table if not exists contract_drafts (
  id text primary key,
  actor_id integer not null,
  pdf bytea not null,
  filename text,
  source_kind text,
  extracted_json text,
  created_at text
);
