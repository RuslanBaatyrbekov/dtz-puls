-- Daily limit for AI checks (Edge Function ai-check). Run once in Supabase → SQL Editor.
create table if not exists ai_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  day date not null,
  n int not null default 0,
  primary key (user_id, day)
);
-- Only the Edge Function (service key) reads and writes it.
alter table ai_usage enable row level security;
