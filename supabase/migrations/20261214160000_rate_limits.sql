-- Ratenbegrenzung über alle Isolates (Sicherheitsprüfung 14.12.2026).
-- Bisher zählten chat und contact nur im Speicher eines Isolates: neue Isolates, neue Adressen oder ein
-- fehlgeschlagener chat_log-Eintrag (etwa mit NUL im Text) setzten die Zählung zurück. Hier zählt die
-- Datenbank, atomar je Topf, bevor Claude gerufen oder eine Mail verschickt wird.
-- Nur die Edge Functions (Service-Rolle) dürfen zählen; anon/authenticated haben keinen Zugriff.
-- Wiederholbar.

create table if not exists public.rate_hits (
  bucket text not null,
  at timestamptz not null default now()
);
create index if not exists rate_hits_bucket_at on public.rate_hits (bucket, at);
alter table public.rate_hits enable row level security;   -- keine Regeln: nur die Service-Rolle
revoke all on public.rate_hits from anon, authenticated;

-- true = Anfrage zählt und darf weiter; false = Topf voll.
create or replace function public.rate_take(p_bucket text, p_max integer, p_window_s integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  -- gleichzeitige Anfragen auf denselben Topf nacheinander (sonst zählen alle denselben Stand)
  perform pg_advisory_xact_lock(hashtext(p_bucket));
  delete from public.rate_hits where bucket = p_bucket and at < now() - make_interval(secs => p_window_s);
  select count(*) into n from public.rate_hits where bucket = p_bucket;
  if n >= p_max then
    return false;
  end if;
  insert into public.rate_hits (bucket) values (p_bucket);
  -- gelegentlich alte Einträge anderer Töpfe aufräumen (längstes Fenster: 24 h)
  if random() < 0.01 then
    delete from public.rate_hits where at < now() - interval '2 days';
  end if;
  return true;
end;
$$;

revoke execute on function public.rate_take(text, integer, integer) from public, anon, authenticated;
grant execute on function public.rate_take(text, integer, integer) to service_role;
