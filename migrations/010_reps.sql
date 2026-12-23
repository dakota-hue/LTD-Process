create table if not exists reps (
  name text primary key,
  email text not null default ''
);
