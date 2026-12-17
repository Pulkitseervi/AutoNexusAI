begin;

create table public.financial_document_workers (
  worker_id text primary key check (length(btrim(worker_id)) between 1 and 120),
  ai_provider_configured boolean not null,
  last_seen_at timestamptz not null default now()
);

alter table public.financial_document_workers enable row level security;
revoke all on public.financial_document_workers from anon, authenticated;

create or replace function public.heartbeat_financial_document_worker(
  p_worker_id text,
  p_ai_provider_configured boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if (select auth.role()) <> 'service_role' then
    raise exception 'Worker access is required.' using errcode = '42501';
  end if;
  if length(btrim(coalesce(p_worker_id, ''))) not between 1 and 120
    or p_ai_provider_configured is null then
    raise exception 'Worker status is not valid.' using errcode = '22023';
  end if;
  insert into public.financial_document_workers (worker_id, ai_provider_configured, last_seen_at)
  values (p_worker_id, p_ai_provider_configured, now())
  on conflict (worker_id) do update
  set ai_provider_configured = excluded.ai_provider_configured,
      last_seen_at = excluded.last_seen_at;
end;
$function$;

create or replace function public.get_financial_document_worker_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_result jsonb;
begin
  if (select auth.uid()) is null
    or not (select private.has_permission('financial.upload.create')) then
    raise exception 'Document processing status access is required.' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'activeWorkers', count(*) filter (where worker.last_seen_at >= now() - interval '60 seconds'),
    'configuredWorkers', count(*) filter (
      where worker.last_seen_at >= now() - interval '60 seconds'
        and worker.ai_provider_configured
    ),
    'lastSeenAt', max(worker.last_seen_at)
  )
  into v_result
  from public.financial_document_workers as worker;

  return coalesce(v_result, jsonb_build_object(
    'activeWorkers', 0,
    'configuredWorkers', 0,
    'lastSeenAt', null
  ));
end;
$function$;

revoke all on function public.heartbeat_financial_document_worker(text, boolean)
  from public, anon, authenticated;
revoke all on function public.get_financial_document_worker_status()
  from public, anon;
grant execute on function public.heartbeat_financial_document_worker(text, boolean)
  to service_role;
grant execute on function public.get_financial_document_worker_status()
  to authenticated;

commit;
