-- Agenda do Elos: itens pessoais e compromissos com hora, avisados 1h antes
-- Copia o segredo do agendamento do morning-digest, entao nada para trocar aqui

create table if not exists public.agenda_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  contact_id uuid,
  title text not null,
  event_at timestamptz not null,
  all_day boolean not null default false,
  notify_at timestamptz,
  notified_at timestamptz,
  created_at timestamptz not null default now()
);
alter table public.agenda_items enable row level security;
create index if not exists agenda_items_notify_idx on public.agenda_items (notify_at) where notified_at is null;
create index if not exists agenda_items_user_event_idx on public.agenda_items (user_id, event_at);

select cron.unschedule('agenda-reminders')
where exists (select 1 from cron.job where jobname = 'agenda-reminders');

do $$
declare cmd text;
begin
  select command into cmd from cron.job where jobname = 'morning-digest';
  if cmd is null then raise exception 'agendamento morning-digest nao encontrado'; end if;
  perform cron.schedule('agenda-reminders', '*/5 * * * *', replace(cmd, '/functions/v1/morning-digest', '/functions/v1/agenda-reminders'));
end $$;

select jobid, jobname, schedule, active from cron.job;
