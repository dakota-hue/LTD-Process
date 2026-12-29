insert into reps (name, email) values
  ('Andrew', 'andrew@selltoltd.com'),
  ('LTD', 'ltd@selltoltd.com'),
  ('Kane', 'kane@selltoltd.com'),
  ('Jonny', 'jonny@selltoltd.com'),
  ('Mike', 'mike@selltoltd.com'),
  ('Dominick', 'dominick@selltoltd.com'),
  ('Dakota', 'dakota@selltoltd.com'),
  ('Rocelie', 'rocelie@selltoltd.com'),
  ('Daphne', 'daphne@selltoltd.com')
on conflict (name) do update set email = case
  when excluded.email <> '' then excluded.email
  else reps.email
end;
