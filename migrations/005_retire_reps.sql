update deals
set hbs_name = 'Andrew',
    acquisitions_rep_email = 'andrew@selltoltd.com'
where hbs_name in ('Nadine', 'Devin', 'Ryan')
   or lower(coalesce(acquisitions_rep_email, '')) in ('nadine@selltoltd.com', 'devin@selltoltd.com', 'ryan@selltoltd.com');

update deals
set acq_user_id = (select id from users where lower(email) = 'andrew@selltoltd.com' limit 1)
where hbs_name = 'Andrew'
  and acq_user_id in (
    select id from users
    where lower(email) in ('nadine@selltoltd.com', 'devin@selltoltd.com', 'ryan@selltoltd.com')
  );

update tasks
set assignee_id = (select id from users where lower(email) = 'andrew@selltoltd.com' limit 1)
where assignee_id in (
  select id from users
  where lower(email) in ('nadine@selltoltd.com', 'devin@selltoltd.com', 'ryan@selltoltd.com')
);

update files
set uploaded_by = null
where uploaded_by in (
  select id from users
  where lower(email) in ('nadine@selltoltd.com', 'devin@selltoltd.com', 'ryan@selltoltd.com')
);

delete from users
where lower(email) in ('nadine@selltoltd.com', 'devin@selltoltd.com', 'ryan@selltoltd.com');
