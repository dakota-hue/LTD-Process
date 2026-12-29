insert into users (name, email, role, title, hbs_name, tc_name, dispo_code)
select 'Rocelie', 'rocelie@selltoltd.com', 'manager', 'Manager', '', 'Rocelie', ''
where not exists (
  select 1 from users where lower(email) = 'rocelie@selltoltd.com'
);

update users
set role = 'manager',
    title = 'Manager',
    name = case when name is null or name = '' then 'Rocelie' else name end,
    tc_name = case when tc_name is null or tc_name = '' then 'Rocelie' else tc_name end
where lower(email) = 'rocelie@selltoltd.com';
