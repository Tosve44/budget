set client_min_messages = warning;
-- Sale alerts: shop offers (filled once a day by .github/workflows/sales.yml), what each person
-- watches, and where to send their phone notifications.
-- Run once in the Supabase SQL editor. Safe to run again.

-- Current offers of the shops. Public information, so anyone may read it; only the daily job
-- (with the project's secret key, which skips these rules) may write.
create table if not exists public.sale_items (
  id text primary key,                 -- "<shop>:<the shop's product number>"
  store text not null check (store in ('lidl', 'mercator', 'hofer', 'tus', 'spar')),
  name text not null check (char_length(name) <= 300),
  brand text check (char_length(brand) <= 120),
  price integer not null check (price > 0),          -- cents
  old_price integer check (old_price > 0),           -- cents, the price before the offer
  pct integer check (pct between 0 and 100),
  valid_from date,
  valid_to date,
  size text check (char_length(size) <= 80),
  url text check (char_length(url) <= 600),
  image text check (char_length(image) <= 600),
  note text check (char_length(note) <= 200),         -- "Pika kartica", "2+1 gratis", ...
  seen_at timestamptz not null default now()          -- last time the daily job saw it
);
create index if not exists sale_items_store on public.sale_items (store);
alter table public.sale_items enable row level security;
drop policy if exists "anyone reads offers" on public.sale_items;
create policy "anyone reads offers" on public.sale_items for select to anon, authenticated using (true);
revoke insert, update, delete on public.sale_items from anon, authenticated;

-- What a person watches, e.g. "kafa barcaffe" in any shop, or "pelene" at Lidl and dm.
create table if not exists public.sale_watches (
  id text primary key check (char_length(id) <= 64),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  query text not null check (char_length(btrim(query)) between 1 and 80),
  stores text[] not null default '{}' check (cardinality(stores) <= 5),
  max_price integer check (max_price > 0 and max_price < 100000000),
  deleted boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists sale_watches_user on public.sale_watches (user_id);
alter table public.sale_watches enable row level security;
drop policy if exists "read my watches" on public.sale_watches;
drop policy if exists "add my watches" on public.sale_watches;
drop policy if exists "edit my watches" on public.sale_watches;
create policy "read my watches" on public.sale_watches for select to authenticated using (user_id = auth.uid());
create policy "add my watches" on public.sale_watches for insert to authenticated with check (user_id = auth.uid());
create policy "edit my watches" on public.sale_watches for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke delete on public.sale_watches from anon, authenticated;
revoke all on public.sale_watches from anon;

-- Where to send a person's notifications: one row per phone or browser that allowed them.
create table if not exists public.push_subscriptions (
  endpoint text primary key check (endpoint ~ '^https://' and char_length(endpoint) <= 1000),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  p256dh text not null check (char_length(p256dh) <= 200),
  auth text not null check (char_length(auth) <= 100),
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists "read my phones" on public.push_subscriptions;
drop policy if exists "add my phones" on public.push_subscriptions;
drop policy if exists "edit my phones" on public.push_subscriptions;
drop policy if exists "remove my phones" on public.push_subscriptions;
create policy "read my phones" on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
create policy "add my phones" on public.push_subscriptions for insert to authenticated with check (user_id = auth.uid());
create policy "edit my phones" on public.push_subscriptions for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "remove my phones" on public.push_subscriptions for delete to authenticated using (user_id = auth.uid());
revoke all on public.push_subscriptions from anon;

-- Which offers a person was already told about, so each one is announced once.
-- Only the daily job reads and writes this (no rules = nobody else can).
create table if not exists public.sale_alerts_sent (
  user_id uuid not null references auth.users (id) on delete cascade,
  item_id text not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, item_id)
);
alter table public.sale_alerts_sent enable row level security;
revoke all on public.sale_alerts_sent from anon, authenticated;

-- The key pair that signs notifications (made by the daily job on its first run). The private
-- half never leaves the database and the job; phones only get the public half.
create table if not exists public.push_keys (
  id integer primary key default 1 check (id = 1),
  public_key text not null,
  private_key text not null,
  created_at timestamptz not null default now()
);
alter table public.push_keys enable row level security;
revoke all on public.push_keys from anon, authenticated;

create or replace function public.push_public_key() returns text
language sql stable security definer set search_path = public as $$
  select public_key from public.push_keys where id = 1
$$;
revoke execute on function public.push_public_key() from public;
grant execute on function public.push_public_key() to anon, authenticated;
