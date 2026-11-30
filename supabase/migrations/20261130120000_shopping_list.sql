set client_min_messages = warning;
-- Shopping list: each person has their own (on all of their devices). The daily sales job
-- (.github/workflows/sales.yml) tells the person when something on their list is on sale.
-- Run once in the Supabase SQL editor (after 20261128200000_sale_alerts.sql). Safe to run again.

create table if not exists public.shopping_items (
  id text primary key check (char_length(id) <= 64),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 80),
  qty text check (char_length(qty) <= 40),
  done boolean not null default false,
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists shopping_items_user on public.shopping_items (user_id);

-- The most recent change wins: a device that was offline must not undo a newer change.
create or replace function public.keep_newest_shopping_item() returns trigger
language plpgsql as $$
begin
  if new.updated_at < old.updated_at then
    return null;
  end if;
  new.created_at := old.created_at;
  return new;
end $$;
drop trigger if exists keep_newest on public.shopping_items;
create trigger keep_newest before update on public.shopping_items
  for each row execute function public.keep_newest_shopping_item();

alter table public.shopping_items enable row level security;
drop policy if exists "read my list" on public.shopping_items;
drop policy if exists "add to my list" on public.shopping_items;
drop policy if exists "edit my list" on public.shopping_items;
create policy "read my list" on public.shopping_items for select to authenticated using (user_id = auth.uid());
create policy "add to my list" on public.shopping_items for insert to authenticated with check (user_id = auth.uid());
create policy "edit my list" on public.shopping_items for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
-- No deleting: items are marked deleted so the person's other devices learn about it.
revoke all on public.shopping_items from anon;
revoke delete on public.shopping_items from authenticated;
