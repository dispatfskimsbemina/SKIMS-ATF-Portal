-- SKIMS ATF Follow-up Portal — Supabase schema
-- Run in Supabase Dashboard > SQL Editor.
-- Create staff users first in Authentication > Users (invite users; disable public sign-ups).
-- Then insert each user's auth.users UUID into public.profiles with role admin or nurse.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  role text not null check (role in ('admin','nurse')),
  display_name text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.patients (
  reg text primary key,
  name text not null,
  father text not null default '',
  address text not null default '',
  phone text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.followups (
  id bigint primary key,
  reg text not null references public.patients(reg) on update cascade on delete restrict,
  name text not null default '',
  visit_date date not null,
  medicine text not null default '',
  tablets text not null default '',
  dosage text not null default '',
  advice text not null default '',
  next_date date,
  completed boolean not null default false,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create index if not exists followups_reg_visit_date_idx on public.followups(reg, visit_date desc);
create index if not exists followups_next_date_pending_idx on public.followups(next_date) where completed = false;

create or replace function public.current_staff_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select role from public.profiles where id = (select auth.uid())
$$;

alter table public.profiles enable row level security;
alter table public.patients enable row level security;
alter table public.followups enable row level security;

drop policy if exists "staff can read own profile" on public.profiles;
create policy "staff can read own profile"
on public.profiles for select to authenticated
using (id = (select auth.uid()));

drop policy if exists "staff can read patients" on public.patients;
create policy "staff can read patients"
on public.patients for select to authenticated
using (public.current_staff_role() in ('admin','nurse'));

drop policy if exists "admin can insert patients" on public.patients;
drop policy if exists "Staff can insert patients" on public.patients;
drop policy if exists "staff can insert patients" on public.patients;
create policy "staff can insert patients"
on public.patients for insert to authenticated
with check (public.current_staff_role() in ('admin','nurse'));

drop policy if exists "admin can update patients" on public.patients;
create policy "admin can update patients"
on public.patients for update to authenticated
using (public.current_staff_role() = 'admin')
with check (public.current_staff_role() = 'admin');

drop policy if exists "admin can delete patients" on public.patients;
create policy "admin can delete patients"
on public.patients for delete to authenticated
using (public.current_staff_role() = 'admin');

drop policy if exists "staff can read followups" on public.followups;
create policy "staff can read followups"
on public.followups for select to authenticated
using (public.current_staff_role() in ('admin','nurse'));

drop policy if exists "staff can insert followups" on public.followups;
create policy "staff can insert followups"
on public.followups for insert to authenticated
with check (public.current_staff_role() in ('admin','nurse'));

drop policy if exists "staff can update followups" on public.followups;
create policy "staff can update followups"
on public.followups for update to authenticated
using (public.current_staff_role() in ('admin','nurse'))
with check (public.current_staff_role() in ('admin','nurse'));

drop policy if exists "admin can delete followups" on public.followups;
drop policy if exists "Staff can delete followups" on public.followups;
drop policy if exists "staff can delete followups" on public.followups;
create policy "staff can delete followups"
on public.followups for delete to authenticated
using (public.current_staff_role() in ('admin','nurse'));

grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.patients to authenticated;
grant select, insert, update, delete on public.followups to authenticated;
grant execute on function public.current_staff_role() to authenticated;

-- Important: do not enable public sign-up. Create/invite staff users from the Supabase dashboard.
-- Then run, replacing UUID and display name:
-- insert into public.profiles (id, role, display_name)
-- values ('AUTH_USER_UUID_HERE', 'admin', 'Portal Admin');
