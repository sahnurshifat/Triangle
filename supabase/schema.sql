-- Triangle database schema (Supabase / Postgres 17)
-- This is a copy of what is already running in the Triangle project. Keep it for recovery.
-- Run it in the SQL editor of a NEW project to rebuild the structure, then:
--   1. insert your people into public.team_allowlist
--   2. create their logins under Authentication > Users
--   3. insert VAPID keys and a webhook_secret into public.push_config (never commit real values)
--   4. deploy supabase/functions/send-push with JWT verification OFF
-- Replace the project URL inside trg_push_notification() with your own.
-- After this file, run supabase/migrations/20261217_finance_v2.sql (Liam view-only, edit/delete, cash sessions).

-- ============ ENUMS ============
create type public.user_role as enum ('boss','member');
create type public.txn_type as enum ('money_received','business_expense','worker_salary','personal_salary','transfer','cash_to_boss','cash_from_boss','refund','adjustment');
create type public.booking_status as enum ('pending','confirmed','started','completed','cancelled','no_show');
create type public.priority_level as enum ('normal','important','urgent');
create type public.visibility_type as enum ('personal','shared');
create type public.reminder_status as enum ('pending','completed');

-- ============ TEAM / PROFILES ============
create table public.team_allowlist (
  email text primary key,
  full_name text not null,
  role public.user_role not null default 'member'
);
alter table public.team_allowlist enable row level security;

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  full_name text not null,
  role public.user_role not null default 'member',
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;

create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare a record;
begin
  select * into a from public.team_allowlist where lower(email) = lower(new.email);
  if found then
    insert into public.profiles(id, email, full_name, role) values (new.id, new.email, a.full_name, a.role);
  end if;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

create function public.is_team_member() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()));
$$;
revoke execute on function public.is_team_member() from public, anon;
grant execute on function public.is_team_member() to authenticated;
revoke execute on function public.handle_new_user() from public, anon, authenticated;

create function public.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;

create policy profiles_select on public.profiles for select to authenticated using (public.is_team_member());
create policy profiles_update_own on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));
revoke insert, update, delete on public.profiles from authenticated;
grant update (full_name) on public.profiles to authenticated;

-- ============ WORKERS & BOOKINGS ============
create table public.workers (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  phone text,
  notes text,
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger workers_updated before update on public.workers for each row execute function public.set_updated_at();

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  worker_id uuid not null references public.workers(id) on delete restrict,
  site_name text not null,
  booking_date date not null,
  hourly_rate numeric(8,2) check (hourly_rate >= 0),
  booked_by uuid not null default auth.uid() references public.profiles(id),
  status public.booking_status not null default 'pending',
  notes text,
  feedback text,
  rating smallint check (rating between 1 and 5),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger bookings_updated before update on public.bookings for each row execute function public.set_updated_at();
create index bookings_worker_idx on public.bookings(worker_id, booking_date desc);
create index bookings_date_idx on public.bookings(booking_date);
create index bookings_booked_by_idx on public.bookings(booked_by);
create index workers_created_by_idx on public.workers(created_by);

-- ============ TRANSACTION LEDGER (append-only) ============
create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  client_id uuid unique,
  txn_type public.txn_type not null,
  amount numeric(12,2) not null check (amount > 0),
  currency char(3) not null default 'GBP',
  occurred_at timestamptz not null default now(),
  from_user uuid references public.profiles(id),
  to_user uuid references public.profiles(id),
  description text,
  receipt_path text,
  worker_id uuid references public.workers(id),
  reverses_id uuid unique references public.transactions(id),
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  check (from_user is not null or to_user is not null),
  check (from_user is distinct from to_user)
);
create index txn_occurred_idx on public.transactions(occurred_at desc);
create index txn_from_idx on public.transactions(from_user);
create index txn_to_idx on public.transactions(to_user);
create index txn_type_idx on public.transactions(txn_type);
create index txn_worker_idx on public.transactions(worker_id);
create index txn_created_by_idx on public.transactions(created_by);

create function public.txn_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o public.transactions; fr public.user_role; tr public.user_role;
begin
  if new.reverses_id is not null then
    select * into o from public.transactions where id = new.reverses_id;
    if not found then raise exception 'Original transaction not found'; end if;
    if o.reverses_id is not null then raise exception 'A reversal cannot be reversed'; end if;
    new.txn_type := o.txn_type; new.amount := o.amount; new.currency := o.currency;
    new.from_user := o.to_user; new.to_user := o.from_user; new.worker_id := o.worker_id;
    return new;
  end if;
  select role into fr from public.profiles where id = new.from_user;
  select role into tr from public.profiles where id = new.to_user;
  if new.txn_type = 'money_received' then
    if fr is distinct from 'boss' or tr is distinct from 'member' then
      raise exception 'Money Received must be from the Boss to a team member'; end if;
  elsif new.txn_type in ('business_expense','worker_salary','personal_salary') then
    if new.from_user is null or new.to_user is not null then
      raise exception 'Expenses and salaries must come from one team member with no internal recipient'; end if;
  elsif new.txn_type = 'transfer' then
    if fr is distinct from 'member' or tr is distinct from 'member' then
      raise exception 'Internal transfers must be between two team members'; end if;
  elsif new.txn_type = 'cash_to_boss' then
    if fr is distinct from 'member' or tr is distinct from 'boss' then
      raise exception 'Cash Given to Boss must go from a team member to the Boss'; end if;
  elsif new.txn_type = 'cash_from_boss' then
    if fr is distinct from 'boss' or tr is distinct from 'member' then
      raise exception 'Cash Received from Boss must go from the Boss to a team member'; end if;
  end if;
  return new;
end $$;
create trigger txn_validate before insert on public.transactions
  for each row execute function public.txn_before_insert();

create function public.block_mutation() returns trigger
language plpgsql set search_path = '' as $$
begin raise exception 'Ledger records cannot be edited or deleted. Use a reversal or adjustment instead.'; end $$;
create trigger txn_immutable before update or delete on public.transactions
  for each row execute function public.block_mutation();

alter table public.transactions enable row level security;
create policy txn_select on public.transactions for select to authenticated using (public.is_team_member());
create policy txn_insert on public.transactions for insert to authenticated
  with check (public.is_team_member() and created_by = (select auth.uid()));
revoke update, delete, truncate on public.transactions from authenticated;

-- ============ RECONCILIATION (cash counts) ============
create table public.reconciliations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id),
  counted_at timestamptz not null default now(),
  actual_amount numeric(12,2) not null,
  expected_amount numeric(12,2) not null default 0,
  difference numeric(12,2) generated always as (actual_amount - expected_amount) stored,
  note text,
  created_by uuid not null default auth.uid() references public.profiles(id)
);
create index recon_user_idx on public.reconciliations(user_id, counted_at desc);
create index recon_created_by_idx on public.reconciliations(created_by);

create function public.recon_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.expected_amount :=
    coalesce((select sum(amount) from public.transactions where to_user = new.user_id), 0)
  - coalesce((select sum(amount) from public.transactions where from_user = new.user_id), 0);
  return new;
end $$;
create trigger recon_expected before insert on public.reconciliations
  for each row execute function public.recon_before_insert();
create trigger recon_immutable before update or delete on public.reconciliations
  for each row execute function public.block_mutation();

alter table public.reconciliations enable row level security;
create policy recon_select on public.reconciliations for select to authenticated using (public.is_team_member());
create policy recon_insert on public.reconciliations for insert to authenticated
  with check (public.is_team_member() and created_by = (select auth.uid()));
revoke update, delete, truncate on public.reconciliations from authenticated;

-- ============ WORKERS / BOOKINGS RLS ============
alter table public.workers enable row level security;
create policy workers_select on public.workers for select to authenticated using (public.is_team_member());
create policy workers_insert on public.workers for insert to authenticated
  with check (public.is_team_member() and created_by = (select auth.uid()));
create policy workers_update on public.workers for update to authenticated
  using (public.is_team_member()) with check (public.is_team_member());

alter table public.bookings enable row level security;
create policy bookings_select on public.bookings for select to authenticated using (public.is_team_member());
create policy bookings_insert on public.bookings for insert to authenticated
  with check (public.is_team_member() and booked_by = (select auth.uid()));
create policy bookings_update on public.bookings for update to authenticated
  using (public.is_team_member()) with check (public.is_team_member());

-- ============ VIEWS (balances are always derived from the ledger) ============
create view public.ledger_signed with (security_invoker = true) as
select t.*,
  case when t.reverses_id is null then 1 else -1 end as sign,
  case when t.reverses_id is null then t.amount else -t.amount end as signed_amount,
  case when t.reverses_id is null then t.from_user else t.to_user end as eff_from,
  case when t.reverses_id is null then t.to_user else t.from_user end as eff_to,
  exists (select 1 from public.transactions r where r.reverses_id = t.id) as is_reversed,
  to_char(t.occurred_at at time zone 'Europe/London', 'YYYY-MM') as month
from public.transactions t;

create view public.wallet_balances with (security_invoker = true) as
select p.id as user_id, p.full_name, p.role,
  coalesce(i.total, 0) as total_in,
  coalesce(o.total, 0) as total_out,
  coalesce(i.total, 0) - coalesce(o.total, 0) as balance
from public.profiles p
left join (select to_user, sum(amount) as total from public.transactions group by to_user) i on i.to_user = p.id
left join (select from_user, sum(amount) as total from public.transactions group by from_user) o on o.from_user = p.id;

create view public.member_summary with (security_invoker = true) as
select p.id as user_id, p.full_name, p.role,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'money_received'  and l.eff_to   = p.id), 0) as received,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'business_expense' and l.eff_from = p.id), 0) as business_expenses,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'worker_salary'   and l.eff_from = p.id), 0) as worker_salaries,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'personal_salary' and l.eff_from = p.id), 0) as personal_withdrawn,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'transfer'        and l.eff_from = p.id), 0) as transferred_out,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'transfer'        and l.eff_to   = p.id), 0) as transferred_in,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'cash_to_boss'    and l.eff_from = p.id), 0) as cash_given_to_boss,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'cash_from_boss'  and l.eff_to   = p.id), 0) as cash_from_boss,
  w.balance
from public.profiles p
join public.wallet_balances w on w.user_id = p.id
left join public.ledger_signed l on l.eff_from = p.id or l.eff_to = p.id
group by p.id, p.full_name, p.role, w.balance;

create view public.business_funds with (security_invoker = true) as
select
  coalesce(sum(signed_amount) filter (where txn_type = 'money_received'), 0) as total_received,
  coalesce(sum(signed_amount) filter (where txn_type = 'business_expense'), 0) as business_expenses,
  coalesce(sum(signed_amount) filter (where txn_type = 'worker_salary'), 0) as worker_salaries,
  coalesce(sum(signed_amount) filter (where txn_type = 'personal_salary'), 0) as personal_withdrawals,
  coalesce(sum(signed_amount) filter (where txn_type = 'transfer'), 0) as internal_transfers,
  coalesce(sum(signed_amount) filter (where txn_type = 'cash_to_boss'), 0) as cash_given_to_boss,
  coalesce(sum(signed_amount) filter (where txn_type = 'cash_from_boss'), 0) as cash_from_boss,
  (select coalesce(sum(balance), 0) from public.wallet_balances where role = 'member') as available_balance
from public.ledger_signed;

create view public.monthly_totals with (security_invoker = true) as
select month, txn_type, sum(signed_amount) as total, count(*) as entries
from public.ledger_signed group by month, txn_type;

create view public.reconciliation_status with (security_invoker = true) as
select distinct on (r.user_id)
  r.user_id, p.full_name, r.counted_at, r.actual_amount, r.expected_amount, r.difference,
  w.balance as current_expected, r.actual_amount - w.balance as current_difference
from public.reconciliations r
join public.profiles p on p.id = r.user_id
join public.wallet_balances w on w.user_id = r.user_id
order by r.user_id, r.counted_at desc;

create function public.find_possible_duplicates(
  p_type public.txn_type, p_amount numeric, p_from uuid, p_to uuid, p_at timestamptz
) returns setof public.transactions
language sql stable security invoker set search_path = '' as $$
  select * from public.transactions
  where txn_type = p_type and amount = p_amount
    and from_user is not distinct from p_from and to_user is not distinct from p_to
    and reverses_id is null
    and abs(extract(epoch from (occurred_at - p_at))) < 86400;
$$;

-- ============ SETTINGS ============
create table public.app_settings (key text primary key, value text not null);
insert into public.app_settings(key, value) values ('large_expense_threshold', '100');
alter table public.app_settings enable row level security;
create policy settings_select on public.app_settings for select to authenticated using (public.is_team_member());
create policy settings_update on public.app_settings for update to authenticated
  using (public.is_team_member()) with check (public.is_team_member());
revoke insert, delete on public.app_settings from authenticated;

-- ============ REMINDERS (personal + shared on one page) ============
create table public.reminders (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text,
  due_at timestamptz not null,
  priority public.priority_level not null default 'normal',
  reminder_type text not null default 'general',
  visibility public.visibility_type not null default 'personal',
  owner_id uuid not null default auth.uid() references public.profiles(id),
  status public.reminder_status not null default 'pending',
  completed_by uuid references public.profiles(id),
  completed_at timestamptz,
  push_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger reminders_updated before update on public.reminders for each row execute function public.set_updated_at();
create index reminders_owner_idx on public.reminders(owner_id);
create index reminders_due_idx on public.reminders(due_at) where status = 'pending';
create index reminders_completed_by_idx on public.reminders(completed_by);

alter table public.reminders enable row level security;
create policy reminders_select on public.reminders for select to authenticated
  using (public.is_team_member() and (visibility = 'shared' or owner_id = (select auth.uid())));
create policy reminders_insert on public.reminders for insert to authenticated
  with check (public.is_team_member() and owner_id = (select auth.uid()));
create policy reminders_update on public.reminders for update to authenticated
  using (public.is_team_member() and (visibility = 'shared' or owner_id = (select auth.uid())))
  with check (visibility = 'shared' or owner_id = (select auth.uid()));
create policy reminders_delete on public.reminders for delete to authenticated
  using (owner_id = (select auth.uid()));
revoke update on public.reminders from authenticated;
grant update (title, description, due_at, priority, reminder_type, visibility, status, completed_by, completed_at)
  on public.reminders to authenticated;

create view public.reminders_with_status with (security_invoker = true) as
select r.*,
  case when r.status = 'pending' and r.due_at < now() then 'overdue' else r.status::text end as display_status
from public.reminders r;

create table public.reminder_views (
  reminder_id uuid not null references public.reminders(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  seen_at timestamptz not null default now(),
  primary key (reminder_id, user_id)
);
create index reminder_views_user_idx on public.reminder_views(user_id);
alter table public.reminder_views enable row level security;
create policy rv_select on public.reminder_views for select to authenticated
  using (exists (select 1 from public.reminders r where r.id = reminder_id));
create policy rv_insert on public.reminder_views for insert to authenticated
  with check (user_id = (select auth.uid()) and exists (select 1 from public.reminders r where r.id = reminder_id));

-- ============ NOTICE BOARD ============
create table public.notices (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  body text,
  priority public.priority_level not null default 'normal',
  visibility public.visibility_type not null default 'shared',
  owner_id uuid not null default auth.uid() references public.profiles(id),
  attachment_path text,
  notify_all boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger notices_updated before update on public.notices for each row execute function public.set_updated_at();
create index notices_owner_idx on public.notices(owner_id);
create index notices_created_idx on public.notices(created_at desc);

alter table public.notices enable row level security;
create policy notices_select on public.notices for select to authenticated
  using (public.is_team_member() and (visibility = 'shared' or owner_id = (select auth.uid())));
create policy notices_insert on public.notices for insert to authenticated
  with check (public.is_team_member() and owner_id = (select auth.uid()));
create policy notices_update on public.notices for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
create policy notices_delete on public.notices for delete to authenticated
  using (owner_id = (select auth.uid()));

create table public.notice_reads (
  notice_id uuid not null references public.notices(id) on delete cascade,
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  seen_at timestamptz not null default now(),
  primary key (notice_id, user_id)
);
create index notice_reads_user_idx on public.notice_reads(user_id);
alter table public.notice_reads enable row level security;
create policy nr_select on public.notice_reads for select to authenticated
  using (exists (select 1 from public.notices n where n.id = notice_id));
create policy nr_insert on public.notice_reads for insert to authenticated
  with check (user_id = (select auth.uid()) and exists (select 1 from public.notices n where n.id = notice_id));

-- ============ NOTIFICATIONS & PUSH SUBSCRIPTIONS ============
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  type text not null,
  title text not null,
  body text,
  link text,
  entity_type text,
  entity_id uuid,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index notifications_user_idx on public.notifications(user_id, created_at desc);
alter table public.notifications enable row level security;
create policy notif_select on public.notifications for select to authenticated using (user_id = (select auth.uid()));
create policy notif_update on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy notif_delete on public.notifications for delete to authenticated using (user_id = (select auth.uid()));
revoke insert, update on public.notifications from authenticated;
grant update (read_at) on public.notifications to authenticated;

create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
create index push_subs_user_idx on public.push_subscriptions(user_id);
alter table public.push_subscriptions enable row level security;
create policy push_own on public.push_subscriptions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ============ ACTIVITY LOG ============
create table public.activity_log (
  id bigint generated always as identity primary key,
  user_id uuid references public.profiles(id) on delete set null,
  action text not null,
  entity_type text not null,
  entity_id uuid,
  details jsonb,
  created_at timestamptz not null default now()
);
create index activity_created_idx on public.activity_log(created_at desc);
create index activity_user_idx on public.activity_log(user_id);
alter table public.activity_log enable row level security;
create policy activity_select on public.activity_log for select to authenticated using (public.is_team_member());
revoke insert, update, delete, truncate on public.activity_log from authenticated;

create function public.trg_log_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare rec record;
begin
  if tg_op = 'DELETE' then rec := old; else rec := new; end if;
  insert into public.activity_log(user_id, action, entity_type, entity_id, details)
  values (
    (select auth.uid()),
    case when tg_table_name = 'transactions' and to_jsonb(rec)->>'reverses_id' is not null then 'reverse' else lower(tg_op) end,
    tg_table_name,
    (to_jsonb(rec)->>'id')::uuid,
    case when tg_op = 'UPDATE' then jsonb_build_object('old', to_jsonb(old), 'new', to_jsonb(new)) else to_jsonb(rec) end
  );
  return null;
end $$;
create trigger log_transactions after insert on public.transactions for each row execute function public.trg_log_activity();
create trigger log_reconciliations after insert on public.reconciliations for each row execute function public.trg_log_activity();
create trigger log_workers after insert or update on public.workers for each row execute function public.trg_log_activity();
create trigger log_bookings after insert or update on public.bookings for each row execute function public.trg_log_activity();

-- ============ NOTIFICATION FAN-OUT ============
create function public.notify_others(
  p_actor uuid, p_type text, p_title text, p_body text, p_link text, p_entity_type text, p_entity_id uuid
) returns void language sql security definer set search_path = '' as $$
  insert into public.notifications(user_id, type, title, body, link, entity_type, entity_id)
  select id, p_type, p_title, p_body, p_link, p_entity_type, p_entity_id
  from public.profiles where id <> p_actor;
$$;

create function public.trg_txn_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare actor text; thr numeric; label text; fname text; tname text; msg text;
begin
  select full_name into actor from public.profiles where id = new.created_by;
  select full_name into fname from public.profiles where id = new.from_user;
  select full_name into tname from public.profiles where id = new.to_user;
  select nullif(value, '')::numeric into thr from public.app_settings where key = 'large_expense_threshold';
  thr := coalesce(thr, 100);
  if new.reverses_id is not null then label := 'Transaction reversed';
  elsif new.txn_type = 'money_received' then label := 'Money received';
  elsif new.txn_type = 'transfer' then label := 'Money transferred';
  elsif new.txn_type in ('cash_to_boss', 'cash_from_boss') then label := 'Cash handed over';
  elsif new.txn_type = 'personal_salary' then label := 'Personal salary taken';
  elsif new.txn_type = 'refund' then label := 'Refund recorded';
  elsif new.txn_type = 'adjustment' then label := 'Adjustment recorded';
  elsif new.amount >= thr then label := 'Large expense recorded';
  else return new;
  end if;
  msg := new.currency || ' ' || to_char(new.amount, 'FM999,999,990.00');
  if fname is not null or tname is not null then
    msg := msg || ' (' || coalesce(fname, 'outside') || ' → ' || coalesce(tname, 'outside') || ')';
  end if;
  msg := coalesce(actor, 'Someone') || ': ' || msg || coalesce(' – ' || new.description, '');
  perform public.notify_others(new.created_by, 'transaction', label, msg, '#/ledger/' || new.id, 'transaction', new.id);
  return new;
end $$;
create trigger txn_notify after insert on public.transactions for each row execute function public.trg_txn_notify();

create function public.trg_booking_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare actor uuid; wname text; label text; msg text;
begin
  actor := coalesce((select auth.uid()), new.booked_by);
  select full_name into wname from public.workers where id = new.worker_id;
  if tg_op = 'INSERT' then label := 'New worker booking';
  elsif new.status is distinct from old.status then
    label := case when new.status = 'cancelled' then 'Booking cancelled'
                  else 'Booking status: ' || replace(new.status::text, '_', ' ') end;
  elsif new.site_name is distinct from old.site_name or new.booking_date is distinct from old.booking_date
     or new.hourly_rate is distinct from old.hourly_rate or new.worker_id is distinct from old.worker_id then
    label := 'Booking updated';
  else return new;
  end if;
  msg := coalesce(wname, 'Worker') || ' @ ' || new.site_name || ' on ' || to_char(new.booking_date, 'DD Mon YYYY');
  perform public.notify_others(actor, 'booking', label, msg, '#/bookings/' || new.id, 'booking', new.id);
  return new;
end $$;
create trigger booking_notify after insert or update on public.bookings for each row execute function public.trg_booking_notify();

create function public.trg_reminder_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.notify_others(new.owner_id, 'reminder', 'New shared reminder',
    new.title || ' – due ' || to_char(new.due_at at time zone 'Europe/London', 'DD Mon HH24:MI'),
    '#/reminders/' || new.id, 'reminder', new.id);
  return new;
end $$;
create trigger reminder_notify after insert on public.reminders
  for each row when (new.visibility = 'shared') execute function public.trg_reminder_notify();

create function public.trg_notice_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform public.notify_others(new.owner_id, 'notice', 'New notice: ' || new.title,
    left(coalesce(new.body, ''), 140), '#/notices/' || new.id, 'notice', new.id);
  return new;
end $$;
create trigger notice_notify after insert on public.notices
  for each row when (new.visibility = 'shared' and new.notify_all) execute function public.trg_notice_notify();

-- ============ STORAGE (receipts & attachments, private) ============
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('attachments', 'attachments', false, 10485760,
  array['image/jpeg','image/png','image/webp','image/heic','image/heif','application/pdf'])
on conflict (id) do nothing;
create policy attachments_select on storage.objects for select to authenticated
  using (bucket_id = 'attachments' and public.is_team_member());
create policy attachments_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'attachments' and public.is_team_member()
              and (storage.foldername(name))[1] = (select auth.uid())::text);

-- ============ REALTIME ============
alter publication supabase_realtime add table
  public.transactions, public.bookings, public.reminders, public.notices,
  public.notifications, public.reconciliations;

-- ============ BACKGROUND PUSH ============
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

create table public.push_config (key text primary key, value text not null);   -- vapid_public, vapid_private, vapid_subject, webhook_secret
alter table public.push_config enable row level security;
revoke all on public.push_config from anon, authenticated;

create function public.trg_push_notification() returns trigger
language plpgsql security definer set search_path = '' as $$
declare secret text;
begin
  select value into secret from public.push_config where key = 'webhook_secret';
  if secret is null then return new; end if;
  begin
    perform net.http_post(
      url := 'https://jkzhxbqiswfsbbmtpeii.supabase.co/functions/v1/send-push',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', secret),
      body := jsonb_build_object('id', new.id)
    );
  exception when others then
    null;
  end;
  return new;
end $$;
create trigger notif_push after insert on public.notifications
  for each row execute function public.trg_push_notification();

create function public.process_due_reminders() returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in select * from public.reminders
           where status = 'pending' and push_sent_at is null and due_at <= now()
           for update skip locked
  loop
    insert into public.notifications(user_id, type, title, body, link, entity_type, entity_id)
    select p.id, 'reminder_due', 'Reminder: ' || r.title, coalesce(left(r.description, 140), ''),
           '#/reminders/' || r.id, 'reminder', r.id
    from public.profiles p
    where r.visibility = 'shared' or p.id = r.owner_id;
    update public.reminders set push_sent_at = now() where id = r.id;
    n := n + 1;
  end loop;
  return n;
end $$;
select cron.schedule('due-reminders', '* * * * *', 'select public.process_due_reminders()');

-- ============ LOCK DOWN FUNCTIONS / ANON ============
revoke execute on function public.notify_others(uuid,text,text,text,text,text,uuid) from public, anon, authenticated;
revoke execute on function public.trg_txn_notify() from public, anon, authenticated;
revoke execute on function public.trg_booking_notify() from public, anon, authenticated;
revoke execute on function public.trg_reminder_notify() from public, anon, authenticated;
revoke execute on function public.trg_notice_notify() from public, anon, authenticated;
revoke execute on function public.trg_log_activity() from public, anon, authenticated;
revoke execute on function public.txn_before_insert() from public, anon, authenticated;
revoke execute on function public.recon_before_insert() from public, anon, authenticated;
revoke execute on function public.trg_push_notification() from public, anon, authenticated;
revoke execute on function public.process_due_reminders() from public, anon, authenticated;
revoke execute on function public.find_possible_duplicates(public.txn_type, numeric, uuid, uuid, timestamptz) from public, anon;
grant execute on function public.find_possible_duplicates(public.txn_type, numeric, uuid, uuid, timestamptz) to authenticated;
revoke all on all tables in schema public from anon;
