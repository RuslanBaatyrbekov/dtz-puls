-- Daily limits for AI requests (Edge Function ai-check). Run in Supabase → SQL Editor.
-- Safe to run again; it also upgrades the first version of the table (without "kind").
create table if not exists ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  kind text not null default 'check',
  n int not null default 0,
  primary key (user_id, day, kind)
);
alter table ai_usage add column if not exists kind text not null default 'check';
alter table ai_usage drop constraint if exists ai_usage_pkey;
alter table ai_usage add primary key (user_id, day, kind);
-- Only the Edge Function (service key) reads and writes it.
alter table ai_usage enable row level security;
