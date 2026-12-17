-- Finance v2: Liam view-only, edit + safe delete (void), expense categories, cash sessions.
-- ALREADY APPLIED to the live Triangle project. Keep this file so the database can be rebuilt:
-- run supabase/schema.sql first, then this file.
-- Before this migration a copy of the data was saved in the private schema backup_20261216 (you may drop it later).

-- ===== names =====
update public.team_allowlist set full_name = 'Sajjad' where lower(email) = 'staffbeaconofficial@gmail.com';
update public.profiles set full_name = 'Sajjad' where lower(email) = 'staffbeaconofficial@gmail.com';

-- ===== who may edit finance: Shifat and Sajjad (role member). Liam (boss) is view-only =====
create function public.is_finance_editor() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.profiles where id = (select auth.uid()) and role = 'member');
$$;
revoke execute on function public.is_finance_editor() from public, anon;
grant execute on function public.is_finance_editor() to authenticated;

-- ===== drop views that depend on the old structure (recreated below) =====
drop view public.reconciliation_status;
drop view public.monthly_totals;
drop view public.business_funds;
drop view public.member_summary;
drop view public.ledger_signed;
drop view public.wallet_balances;
drop trigger txn_immutable on public.transactions;
drop policy txn_insert on public.transactions;

-- ===== transactions: category, cash session link, safe delete (void), edit tracking =====
alter table public.transactions
  add column category text,
  add column session_id uuid references public.transactions(id),
  add column voided_at timestamptz,
  add column voided_by uuid references public.profiles(id),
  add column void_reason text,
  add column updated_at timestamptz,
  add column updated_by uuid references public.profiles(id);
alter table public.transactions add constraint txn_category_chk check (category is null or category in
  ('Restaurant','Uber / Transport','Salon','Entertainment','Foodpanda','Hospital','Resort','Rent','Service Charge','Salary','Tips','Donate / Donation','Others'));
create index txn_session_idx on public.transactions(session_id) where session_id is not null;
create index txn_voided_by_idx on public.transactions(voided_by);
create index txn_updated_by_idx on public.transactions(updated_by);

-- trial data: entries that were reversed (original + reversal) are now simply deleted (voided); net effect unchanged
update public.transactions t set voided_at = now(), void_reason = 'Reversed during trial (migrated)'
 where t.reverses_id is not null or exists (select 1 from public.transactions r where r.reverses_id = t.id);
update public.transactions set category = 'Salary' where txn_type in ('worker_salary','personal_salary') and category is null;
update public.transactions set category = 'Others' where txn_type = 'business_expense' and category is null;

-- ===== cash session expense breakdown =====
create table public.session_expenses (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.transactions(id) on delete restrict,
  category text not null check (category in
    ('Restaurant','Uber / Transport','Salon','Entertainment','Foodpanda','Hospital','Resort','Rent','Service Charge','Salary','Tips','Donate / Donation','Others')),
  amount numeric(12,2) not null check (amount > 0),
  description text,
  spent_on date not null default current_date,
  created_by uuid not null default auth.uid() references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz,
  updated_by uuid references public.profiles(id),
  voided_at timestamptz,
  voided_by uuid references public.profiles(id),
  void_reason text
);
create index sexp_session_idx on public.session_expenses(session_id);
create index sexp_created_by_idx on public.session_expenses(created_by);
create index sexp_updated_by_idx on public.session_expenses(updated_by);
create index sexp_voided_by_idx on public.session_expenses(voided_by);
alter table public.session_expenses enable row level security;
create policy sexp_select on public.session_expenses for select to authenticated using (public.is_team_member());
create policy sexp_insert on public.session_expenses for insert to authenticated
  with check (public.is_finance_editor() and created_by = (select auth.uid()));
create policy sexp_update on public.session_expenses for update to authenticated
  using (public.is_finance_editor()) with check (public.is_finance_editor());
revoke update, delete, truncate on public.session_expenses from authenticated;
grant update (category, amount, description, spent_on, voided_at, void_reason) on public.session_expenses to authenticated;

-- cash still unaccounted for in one session: given - returned - spent
create function public.session_outstanding(p_session uuid, p_skip_txn uuid default null, p_skip_exp uuid default null)
returns numeric language sql stable security definer set search_path = '' as $$
  select g.amount
    - coalesce((select sum(r.amount) from public.transactions r where r.session_id = g.id and r.voided_at is null and r.id is distinct from p_skip_txn), 0)
    - coalesce((select sum(e.amount) from public.session_expenses e where e.session_id = g.id and e.voided_at is null and e.id is distinct from p_skip_exp), 0)
  from public.transactions g where g.id = p_session;
$$;
revoke execute on function public.session_outstanding(uuid, uuid, uuid) from public, anon, authenticated;

-- ===== transaction rules (shared by insert and edit) =====
create function public.txn_check_rules(p_type public.txn_type, p_from uuid, p_to uuid) returns void
language plpgsql stable security definer set search_path = '' as $$
declare fr public.user_role; tr public.user_role;
begin
  select role into fr from public.profiles where id = p_from;
  select role into tr from public.profiles where id = p_to;
  if p_type = 'money_received' then
    if fr is distinct from 'boss' or tr is distinct from 'member' then raise exception 'Money Received must be from Liam to Shifat or Sajjad'; end if;
  elsif p_type in ('business_expense','worker_salary','personal_salary') then
    if p_from is null or p_to is not null then raise exception 'An expense must be paid by one team member'; end if;
  elsif p_type = 'transfer' then
    if fr is distinct from 'member' or tr is distinct from 'member' then raise exception 'An internal transfer must be between Shifat and Sajjad'; end if;
  elsif p_type = 'cash_to_boss' then
    if fr is distinct from 'member' or tr is distinct from 'boss' then raise exception 'Cash Given must go from Shifat or Sajjad to Liam'; end if;
  elsif p_type = 'cash_from_boss' then
    if fr is distinct from 'boss' or tr is distinct from 'member' then raise exception 'Cash Returned must come from Liam to Shifat or Sajjad'; end if;
  end if;
end $$;
revoke execute on function public.txn_check_rules(public.txn_type, uuid, uuid) from public, anon, authenticated;

create or replace function public.txn_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s public.transactions; left_amt numeric;
begin
  if new.reverses_id is not null then raise exception 'Reversals are no longer used. Edit or delete the entry instead.'; end if;
  new.voided_at := null; new.voided_by := null; new.void_reason := null; new.updated_at := null; new.updated_by := null;
  perform public.txn_check_rules(new.txn_type, new.from_user, new.to_user);
  if new.txn_type = 'business_expense' and new.category is null then raise exception 'Choose a category for this expense'; end if;
  if new.txn_type in ('worker_salary','personal_salary') then new.category := coalesce(new.category, 'Salary');
  elsif new.txn_type <> 'business_expense' then new.category := null; end if;
  if new.txn_type = 'cash_from_boss' then
    if new.session_id is null then raise exception 'Choose which cash session this return belongs to'; end if;
    select * into s from public.transactions where id = new.session_id;
    if not found or s.txn_type <> 'cash_to_boss' or s.voided_at is not null then raise exception 'That cash session is not available'; end if;
    left_amt := public.session_outstanding(new.session_id) - new.amount;
    if left_amt < 0 then raise exception 'That is more than the cash still unaccounted for (% left)', to_char(left_amt + new.amount, 'FM999,999,990.00'); end if;
  else
    new.session_id := null;
  end if;
  return new;
end $$;

create function public.txn_before_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare left_amt numeric; used numeric;
begin
  if old.voided_at is not null then raise exception 'This entry was deleted and cannot be changed'; end if;
  if new.voided_at is not null then   -- delete (void): only reachable through void_transaction()
    new.voided_by := (select auth.uid());
    return new;
  end if;
  if new.txn_type is distinct from old.txn_type or new.session_id is distinct from old.session_id
     or new.created_by is distinct from old.created_by or new.client_id is distinct from old.client_id
     or new.reverses_id is distinct from old.reverses_id then
    raise exception 'The type of an entry cannot be changed. Delete it and add a new one.';
  end if;
  perform public.txn_check_rules(new.txn_type, new.from_user, new.to_user);
  if new.txn_type = 'business_expense' and new.category is null then raise exception 'Choose a category for this expense'; end if;
  if new.txn_type = 'cash_from_boss' and new.session_id is not null then
    left_amt := public.session_outstanding(new.session_id, new.id) - new.amount;
    if left_amt < 0 then raise exception 'That is more than the cash still unaccounted for (% left)', to_char(left_amt + new.amount, 'FM999,999,990.00'); end if;
  elsif new.txn_type = 'cash_to_boss' then
    select coalesce(sum(r.amount), 0) + coalesce((select sum(e.amount) from public.session_expenses e where e.session_id = new.id and e.voided_at is null), 0)
      into used from public.transactions r where r.session_id = new.id and r.voided_at is null;
    if new.amount < used then raise exception 'This cash is already accounted for (% returned and spent). Reduce those first.', to_char(used, 'FM999,999,990.00'); end if;
  end if;
  new.updated_at := now(); new.updated_by := (select auth.uid());
  return new;
end $$;
create trigger txn_validate_upd before update on public.transactions
  for each row execute function public.txn_before_update();
revoke execute on function public.txn_before_update() from public, anon, authenticated;

create function public.sexp_before_write() returns trigger
language plpgsql security definer set search_path = '' as $$
declare s public.transactions; left_amt numeric;
begin
  if tg_op = 'UPDATE' then
    if old.voided_at is not null then raise exception 'This entry was deleted and cannot be changed'; end if;
    if new.voided_at is not null then new.voided_at := now(); new.voided_by := (select auth.uid()); return new; end if;
    if new.session_id is distinct from old.session_id or new.created_by is distinct from old.created_by then
      raise exception 'The session of an expense cannot be changed'; end if;
    new.updated_at := now(); new.updated_by := (select auth.uid());
  else
    new.voided_at := null; new.voided_by := null; new.void_reason := null; new.updated_at := null; new.updated_by := null;
  end if;
  select * into s from public.transactions where id = new.session_id;
  if not found or s.txn_type <> 'cash_to_boss' or s.voided_at is not null then raise exception 'That cash session is not available'; end if;
  left_amt := public.session_outstanding(new.session_id, null, case when tg_op = 'UPDATE' then new.id else null end) - new.amount;
  if left_amt < 0 then raise exception 'That is more than the cash still unaccounted for (% left)', to_char(left_amt + new.amount, 'FM999,999,990.00'); end if;
  return new;
end $$;
create trigger sexp_validate before insert or update on public.session_expenses
  for each row execute function public.sexp_before_write();
revoke execute on function public.sexp_before_write() from public, anon, authenticated;

-- ===== delete = void (history is kept). Deleting a Cash Given also voids its returns and breakdown. =====
create function public.void_transaction(p_id uuid, p_reason text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare t public.transactions;
begin
  if not public.is_finance_editor() then raise exception 'Only Shifat and Sajjad can delete finance entries'; end if;
  select * into t from public.transactions where id = p_id for update;
  if not found then raise exception 'Entry not found'; end if;
  if t.voided_at is not null then raise exception 'This entry is already deleted'; end if;
  if t.txn_type = 'cash_to_boss' then
    update public.session_expenses set voided_at = now(), void_reason = 'Session deleted' where session_id = t.id and voided_at is null;
    update public.transactions set voided_at = now(), void_reason = 'Session deleted' where session_id = t.id and voided_at is null;
  end if;
  update public.transactions set voided_at = now(), void_reason = nullif(trim(coalesce(p_reason, '')), '') where id = p_id;
end $$;
revoke execute on function public.void_transaction(uuid, text) from public, anon;
grant execute on function public.void_transaction(uuid, text) to authenticated;

-- ===== RLS: finance writes only for Shifat and Sajjad =====
create policy txn_insert on public.transactions for insert to authenticated
  with check (public.is_finance_editor() and created_by = (select auth.uid()));
create policy txn_update on public.transactions for update to authenticated
  using (public.is_finance_editor()) with check (public.is_finance_editor());
grant update (amount, occurred_at, from_user, to_user, description, receipt_path, category, worker_id) on public.transactions to authenticated;

drop policy recon_insert on public.reconciliations;
create policy recon_insert on public.reconciliations for insert to authenticated
  with check (public.is_finance_editor() and created_by = (select auth.uid()));

-- bookings can now be deleted by any team member (same people who can already edit them)
create policy bookings_delete on public.bookings for delete to authenticated using (public.is_team_member());

-- changing a reminder's time makes it alert again
create function public.trg_reminder_reset_push() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.due_at is distinct from old.due_at and new.status = 'pending' then new.push_sent_at := null; end if;
  return new;
end $$;
create trigger reminders_reset_push before update on public.reminders
  for each row execute function public.trg_reminder_reset_push();

-- ===== functions that must ignore deleted rows =====
create or replace function public.recon_before_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.expected_amount :=
    coalesce((select sum(amount) from public.transactions where to_user = new.user_id and voided_at is null), 0)
  - coalesce((select sum(amount) from public.transactions where from_user = new.user_id and voided_at is null), 0);
  return new;
end $$;

create or replace function public.find_possible_duplicates(
  p_type public.txn_type, p_amount numeric, p_from uuid, p_to uuid, p_at timestamptz
) returns setof public.transactions
language sql stable security invoker set search_path = '' as $$
  select * from public.transactions
  where txn_type = p_type and amount = p_amount and voided_at is null
    and from_user is not distinct from p_from and to_user is not distinct from p_to
    and abs(extract(epoch from (occurred_at - p_at))) < 86400;
$$;

-- ===== activity log: edits, deletes (voids) and breakdown rows =====
create or replace function public.trg_log_activity() returns trigger
language plpgsql security definer set search_path = '' as $$
declare rec record; act text;
begin
  if tg_op = 'DELETE' then rec := old; else rec := new; end if;
  act := lower(tg_op);
  if tg_op = 'UPDATE' and to_jsonb(new)->>'voided_at' is not null and to_jsonb(old)->>'voided_at' is null then act := 'void'; end if;
  insert into public.activity_log(user_id, action, entity_type, entity_id, details)
  values ((select auth.uid()), act, tg_table_name, (to_jsonb(rec)->>'id')::uuid,
    case when tg_op = 'UPDATE' then jsonb_build_object('old', to_jsonb(old), 'new', to_jsonb(new)) else to_jsonb(rec) end);
  return null;
end $$;
create trigger log_transactions_upd after update on public.transactions for each row execute function public.trg_log_activity();
create trigger log_session_expenses after insert or update on public.session_expenses for each row execute function public.trg_log_activity();
create trigger log_bookings_del after delete on public.bookings for each row execute function public.trg_log_activity();

-- tell the others when a finance entry is edited (amount) or deleted
create function public.trg_txn_changed_notify() returns trigger
language plpgsql security definer set search_path = '' as $$
declare actor uuid; aname text; label text; tlabel text; msg text;
begin
  if new.voided_at is not null and old.voided_at is null then
    if new.void_reason = 'Session deleted' then return new; end if;
    label := 'Entry deleted';
  elsif new.voided_at is null and new.amount is distinct from old.amount then label := 'Entry edited';
  else return new; end if;
  actor := (select auth.uid());
  select full_name into aname from public.profiles where id = actor;
  tlabel := case new.txn_type when 'money_received' then 'Money Received' when 'business_expense' then 'Expense'
    when 'transfer' then 'Internal Transfer' when 'cash_to_boss' then 'Cash Given' when 'cash_from_boss' then 'Cash Returned'
    else initcap(replace(new.txn_type::text, '_', ' ')) end;
  msg := coalesce(aname, 'Someone') || ': ' || tlabel || ' ' || new.currency || ' ' || to_char(new.amount, 'FM999,999,990.00')
    || case when label = 'Entry edited' then ' (was ' || to_char(old.amount, 'FM999,999,990.00') || ')' else '' end;
  perform public.notify_others(actor, 'transaction', label, msg, '#/ledger', 'transaction', new.id);
  return new;
end $$;
create trigger txn_changed_notify after update on public.transactions for each row execute function public.trg_txn_changed_notify();
revoke execute on function public.trg_txn_changed_notify() from public, anon, authenticated;
revoke execute on function public.trg_reminder_reset_push() from public, anon, authenticated;

alter publication supabase_realtime add table public.session_expenses;

-- ===== views (deleted entries never count) =====
create view public.wallet_balances with (security_invoker = true) as
select p.id as user_id, p.full_name, p.role,
  coalesce(i.total, 0) as total_in, coalesce(o.total, 0) as total_out,
  coalesce(i.total, 0) - coalesce(o.total, 0) as balance
from public.profiles p
left join (select to_user, sum(amount) as total from public.transactions where voided_at is null group by to_user) i on i.to_user = p.id
left join (select from_user, sum(amount) as total from public.transactions where voided_at is null group by from_user) o on o.from_user = p.id;

create view public.ledger_signed with (security_invoker = true) as
select t.*, 1 as sign, t.amount as signed_amount, t.from_user as eff_from, t.to_user as eff_to, false as is_reversed,
  to_char(t.occurred_at at time zone 'Europe/London', 'YYYY-MM') as month
from public.transactions t where t.voided_at is null;

create view public.member_summary with (security_invoker = true) as
select p.id as user_id, p.full_name, p.role,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'money_received'  and l.eff_to   = p.id), 0) as received,
  coalesce(sum(l.signed_amount) filter (where l.txn_type in ('business_expense','worker_salary','personal_salary') and l.eff_from = p.id), 0) as expenses_paid,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'transfer'        and l.eff_from = p.id), 0) as transferred_out,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'transfer'        and l.eff_to   = p.id), 0) as transferred_in,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'cash_to_boss'    and l.eff_from = p.id), 0) as cash_given,
  coalesce(sum(l.signed_amount) filter (where l.txn_type = 'cash_from_boss'  and l.eff_to   = p.id), 0) as cash_returned,
  w.balance
from public.profiles p
join public.wallet_balances w on w.user_id = p.id
left join public.ledger_signed l on l.eff_from = p.id or l.eff_to = p.id
group by p.id, p.full_name, p.role, w.balance;

create view public.cash_sessions with (security_invoker = true) as
select x.*, x.given - x.returned - x.spent as outstanding,
  case when x.given - x.returned - x.spent = 0 then 'completed' else 'open' end as status
from (
  select g.id, g.occurred_at as given_at, g.amount as given, g.description, g.from_user as given_by, g.to_user as given_to,
    g.created_by, g.created_at, to_char(g.occurred_at at time zone 'Europe/London', 'YYYY-MM') as month,
    coalesce((select sum(r.amount) from public.transactions r where r.session_id = g.id and r.voided_at is null), 0) as returned,
    coalesce((select sum(e.amount) from public.session_expenses e where e.session_id = g.id and e.voided_at is null), 0) as spent
  from public.transactions g where g.txn_type = 'cash_to_boss' and g.voided_at is null
) x;

create view public.expense_lines with (security_invoker = true) as
select t.id, 'direct'::text as source, coalesce(t.category, 'Others') as category, t.amount, t.occurred_at as spent_at,
  t.description, t.from_user as paid_by, null::uuid as session_id, t.created_by,
  to_char(t.occurred_at at time zone 'Europe/London', 'YYYY-MM') as month
from public.transactions t
where t.voided_at is null and t.txn_type in ('business_expense','worker_salary','personal_salary')
union all
select e.id, 'cash_session'::text, e.category, e.amount, (e.spent_on::timestamp at time zone 'Europe/London'),
  e.description, g.to_user, e.session_id, e.created_by, to_char(e.spent_on, 'YYYY-MM')
from public.session_expenses e join public.transactions g on g.id = e.session_id
where e.voided_at is null and g.voided_at is null;

create view public.business_funds with (security_invoker = true) as
select
  coalesce(sum(signed_amount) filter (where txn_type = 'money_received'), 0) as total_received,
  coalesce(sum(signed_amount) filter (where txn_type = 'transfer'), 0) as internal_transfers,
  coalesce(sum(signed_amount) filter (where txn_type = 'cash_to_boss'), 0) as cash_given,
  coalesce(sum(signed_amount) filter (where txn_type = 'cash_from_boss'), 0) as cash_returned,
  (select coalesce(sum(amount), 0) from public.expense_lines) as total_expenses,
  (select coalesce(sum(amount), 0) from public.expense_lines where source = 'cash_session') as cash_session_expenses,
  (select coalesce(sum(outstanding), 0) from public.cash_sessions) as cash_outstanding,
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

revoke all on all tables in schema public from anon;

-- ===== security cleanup =====
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;
