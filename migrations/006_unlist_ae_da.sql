update deals
set hbs_name = 'Andrew',
    acquisitions_rep_email = 'andrew@selltoltd.com',
    acq_user_id = coalesce(
      (select id from users where lower(email) = 'andrew@selltoltd.com' limit 1),
      acq_user_id
    )
where hbs_name in ('AE & DA', 'AE', 'DA', 'Dakota');

update tasks
set assignee_id = (select id from users where lower(email) = 'andrew@selltoltd.com' limit 1)
where deal_id in (select id from deals where hbs_name = 'Andrew')
  and template_key like 'acq.%'
  and assignee_id in (select id from users where lower(email) = 'dakota@selltoltd.com');
