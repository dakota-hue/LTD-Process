insert into users (name, email, role, title, hbs_name, tc_name, dispo_code)
select 'Kane', 'kane@selltoltd.com', 'manager', 'Manager', '', '', ''
where not exists (
  select 1 from users where lower(email) = 'kane@selltoltd.com'
);

update users
set role = 'manager',
    title = 'Manager',
    name = case when name is null or name = '' then 'Kane' else name end
where lower(email) = 'kane@selltoltd.com';
