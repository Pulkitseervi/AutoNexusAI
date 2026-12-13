begin;

-- Validate legacy snapshots before changing any data. The phone and vehicle
-- registration/manufacturer columns are not length-bounded by the predecessor
-- schema, so values copied into the bounded customer/vehicle columns must be
-- checked explicitly. The other copied snapshot fields are checked as a guard
-- against a schema/data drift from the predecessor migration.
do $preflight$
declare
  v_issue_summary text;
begin
  select string_agg(
    format('%s: %s record(s)', issue.field_name, issue.record_count),
    '; ' order by issue.field_name
  )
  into v_issue_summary
  from (
    select 'customer_phone (>80 trimmed characters)'::text as field_name,
           count(*)::bigint as record_count
    from public.service_records as service
    where service.customer_phone is not null
      and length(btrim(service.customer_phone)) > 80

    union all

    select 'vehicle_registration (>80 trimmed characters)', count(*)::bigint
    from public.service_records as service
    where length(btrim(coalesce(service.vehicle_registration, ''))) > 80
      and nullif(upper(regexp_replace(
        btrim(coalesce(service.vehicle_registration, '')), '[[:space:]-]+', '', 'g'
      )), '') is not null

    union all

    select 'vehicle_make (>120 trimmed characters)', count(*)::bigint
    from public.service_records as service
    where nullif(btrim(coalesce(service.vehicle_make, '')), '') is not null
      and length(btrim(service.vehicle_make)) > 120
      and nullif(upper(regexp_replace(
        btrim(coalesce(service.vehicle_registration, '')), '[[:space:]-]+', '', 'g'
      )), '') is not null

    union all

    select 'customer_name (outside 1..160 trimmed characters)', count(*)::bigint
    from public.service_records as service
    where length(btrim(service.customer_name)) not between 1 and 160

    union all

    select 'vehicle_model (outside 1..120 trimmed characters)', count(*)::bigint
    from public.service_records as service
    where length(btrim(service.vehicle_model)) not between 1 and 120

    union all

    select 'vehicle_year (outside 1900..2200)', count(*)::bigint
    from public.service_records as service
    where service.vehicle_year is not null
      and service.vehicle_year not between 1900 and 2200
  ) as issue
  where issue.record_count > 0;

  if v_issue_summary is not null then
    raise exception
      'Customer/vehicle legacy-data preflight failed. The migration was aborted before backfill. Incompatible fields and record counts: %',
      v_issue_summary
      using errcode = '22001';
  end if;
end;
$preflight$;

-- Customer and vehicle access remains operational for both roles. Financial
-- permissions and purchase-cost data are deliberately untouched.
insert into public.permissions (permission_key, description, admin_only)
values
  ('customers.read', 'View customer records and service history', false),
  ('customers.manage', 'Create and update customer records', false),
  ('vehicles.read', 'View vehicle records and service history', false),
  ('vehicles.manage', 'Register and update vehicles', false)
on conflict (permission_key) do nothing;

insert into public.role_permissions (role_id, permission_id)
select role.role_id, permission.permission_id
from public.roles as role
cross join public.permissions as permission
where role.role_key = 'admin'
  and permission.permission_key in (
    'customers.read', 'customers.manage', 'vehicles.read', 'vehicles.manage'
  )
on conflict do nothing;

insert into public.role_permissions (role_id, permission_id)
select role.role_id, permission.permission_id
from public.roles as role
join public.permissions as permission
  on permission.permission_key in (
    'customers.read', 'customers.manage', 'vehicles.read', 'vehicles.manage'
  )
where role.role_key = 'employee'
on conflict do nothing;

create table public.customers (
  customer_id uuid primary key default gen_random_uuid(),
  full_name text not null check (length(btrim(full_name)) between 1 and 160),
  mobile_number text not null check (length(btrim(mobile_number)) between 1 and 80),
  mobile_normalized text generated always as (
    regexp_replace(mobile_number, '[^0-9]', '', 'g')
  ) stored,
  email text check (email is null or length(btrim(email)) <= 254),
  address text check (address is null or length(btrim(address)) <= 2000),
  source_system text check (source_system is null or length(btrim(source_system)) between 1 and 80),
  source_reference text check (source_reference is null or length(btrim(source_reference)) between 1 and 160),
  created_by uuid not null references auth.users (id) on delete restrict,
  updated_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint customers_mobile_digits check (length(mobile_normalized) between 3 and 20),
  constraint customers_source_reference_pair check (
    (source_system is null and source_reference is null)
    or (source_system is not null and source_reference is not null)
  )
);

create table public.vehicles (
  vehicle_id uuid primary key default gen_random_uuid(),
  customer_id uuid not null references public.customers (customer_id) on delete restrict,
  registration_number text not null check (length(btrim(registration_number)) between 1 and 80),
  registration_normalized text generated always as (
    upper(regexp_replace(btrim(registration_number), '[[:space:]-]+', '', 'g'))
  ) stored,
  constraint vehicles_registration_normalized_nonempty
    check (length(registration_normalized) between 1 and 80),
  manufacturer text check (manufacturer is null or length(btrim(manufacturer)) between 1 and 120),
  model_name text check (model_name is null or length(btrim(model_name)) between 1 and 120),
  model_year smallint check (model_year between 1886 and 2200),
  chassis_number text check (chassis_number is null or length(btrim(chassis_number)) between 1 and 120),
  chassis_normalized text generated always as (
    nullif(upper(btrim(chassis_number)), '')
  ) stored,
  engine_number text check (engine_number is null or length(btrim(engine_number)) between 1 and 120),
  vehicle_category text check (vehicle_category is null or length(btrim(vehicle_category)) between 1 and 100),
  registration_date date,
  source_system text check (source_system is null or length(btrim(source_system)) between 1 and 80),
  source_reference text check (source_reference is null or length(btrim(source_reference)) between 1 and 160),
  backfill_conflicts text[] not null default '{}',
  created_by uuid not null references auth.users (id) on delete restrict,
  updated_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint vehicles_source_reference_pair check (
    (source_system is null and source_reference is null)
    or (source_system is not null and source_reference is not null)
  ),
  constraint vehicles_backfill_conflicts_valid check (
    backfill_conflicts <@ array['manufacturer', 'model_name', 'model_year']::text[]
    and array_position(backfill_conflicts, null) is null
  )
);

-- Service snapshot columns remain intact for legacy records and existing API
-- clients. The new foreign keys are nullable until a reliable match exists.
alter table public.service_records
  add column customer_id uuid references public.customers (customer_id) on delete set null,
  add column vehicle_id uuid references public.vehicles (vehicle_id) on delete set null,
  add column job_card_reference text
    check (job_card_reference is null or length(btrim(job_card_reference)) between 1 and 120),
  add column source_system text
    check (source_system is null or length(btrim(source_system)) between 1 and 80),
  add column source_reference text
    check (source_reference is null or length(btrim(source_reference)) between 1 and 160),
  add constraint service_records_source_reference_pair check (
    (source_system is null and source_reference is null)
    or (source_system is not null and source_reference is not null)
  );

-- Repeated name/mobile pairs cannot establish whether the rows are one person
-- or multiple people. Leave those service rows unlinked for manual review.
with normalized_phones as (
  select
    regexp_replace(btrim(coalesce(service.customer_phone, '')), '[^0-9]', '', 'g') as mobile_normalized,
    lower(btrim(service.customer_name)) as normalized_name,
    service.customer_name,
    service.customer_phone,
    service.created_by,
    service.created_at,
    service.service_id
  from public.service_records as service
  where length(regexp_replace(btrim(coalesce(service.customer_phone, '')), '[^0-9]', '', 'g')) between 3 and 20
), identity_counts as (
  select mobile_normalized, lower(btrim(customer_name)) as normalized_name, count(*) as service_count
  from normalized_phones
  group by mobile_normalized, lower(btrim(customer_name))
), customers_to_create as (
  select
    mobile_normalized,
    normalized_name,
    btrim(customer_name) as full_name,
    btrim(customer_phone) as mobile_number,
    created_by,
    created_at
  from normalized_phones
  join identity_counts using (mobile_normalized, normalized_name)
  where identity_counts.service_count = 1
)
insert into public.customers (
  full_name, mobile_number, created_by, updated_by, created_at, updated_at
)
select full_name, mobile_number, created_by, created_by, created_at, created_at
from customers_to_create;

update public.service_records as service
set customer_id = customer.customer_id
from public.customers as customer
where customer.mobile_normalized = regexp_replace(
    btrim(coalesce(service.customer_phone, '')), '[^0-9]', '', 'g'
  )
  and lower(btrim(customer.full_name)) = lower(btrim(service.customer_name))
  and (
    select count(*)
    from public.customers as candidate
    where candidate.mobile_normalized = customer.mobile_normalized
      and lower(btrim(candidate.full_name)) = lower(btrim(customer.full_name))
  ) = 1;

-- Summarize every service snapshot for a normalized registration, including
-- records whose customer could not be linked. A vehicle is created only when
-- every matching record has a resolved customer and all resolved customers are
-- the same; unresolved ownership therefore defers both ownership and linking.
with vehicle_field_summary as (
  select
    upper(regexp_replace(btrim(service.vehicle_registration), '[[:space:]-]+', '', 'g')) as registration_normalized,
    count(*) filter (where service.customer_id is null) as unresolved_customer_count,
    count(distinct service.customer_id) as linked_customer_count,
    min(service.customer_id::text)::uuid as customer_id,
    case
      when count(distinct lower(nullif(btrim(service.vehicle_make), ''))) <= 1
        then min(nullif(btrim(service.vehicle_make), ''))
      else null
    end as manufacturer,
    case
      when count(distinct lower(nullif(btrim(service.vehicle_model), ''))) <= 1
        then min(nullif(btrim(service.vehicle_model), ''))
      else null
    end as model_name,
    case
      when count(distinct service.vehicle_year) <= 1 then min(service.vehicle_year)
      else null
    end as model_year,
    array_remove(array[
      case when count(distinct lower(nullif(btrim(service.vehicle_make), ''))) > 1 then 'manufacturer' end,
      case when count(distinct lower(nullif(btrim(service.vehicle_model), ''))) > 1 then 'model_name' end,
      case when count(distinct service.vehicle_year) > 1 then 'model_year' end
    ]::text[], null::text) as backfill_conflicts
  from public.service_records as service
  where nullif(upper(regexp_replace(
    btrim(coalesce(service.vehicle_registration, '')), '[[:space:]-]+', '', 'g'
  )), '') is not null
  group by upper(regexp_replace(btrim(service.vehicle_registration), '[[:space:]-]+', '', 'g'))
), vehicle_candidates as (
  select
    registration_normalized,
    customer_id,
    manufacturer,
    model_name,
    model_year,
    backfill_conflicts
  from vehicle_field_summary
  where unresolved_customer_count = 0
    and linked_customer_count = 1
), vehicle_samples as (
  select distinct on (candidate.registration_normalized)
    candidate.registration_normalized,
    candidate.customer_id,
    btrim(service.vehicle_registration) as registration_number,
    candidate.manufacturer,
    candidate.model_name,
    candidate.model_year,
    candidate.backfill_conflicts,
    service.created_by,
    service.created_at
  from vehicle_candidates as candidate
  join public.service_records as service
    on service.customer_id = candidate.customer_id
   and upper(regexp_replace(btrim(service.vehicle_registration), '[[:space:]-]+', '', 'g')) = candidate.registration_normalized
  order by candidate.registration_normalized, service.created_at, service.service_id
)
insert into public.vehicles (
  customer_id, registration_number, manufacturer, model_name, model_year, backfill_conflicts,
  created_by, updated_by, created_at, updated_at
)
select customer_id, registration_number, manufacturer, model_name, model_year, backfill_conflicts,
       created_by, created_by, created_at, created_at
from vehicle_samples;

update public.service_records as service
set vehicle_id = vehicle.vehicle_id
from public.vehicles as vehicle
where service.customer_id = vehicle.customer_id
  and vehicle.registration_normalized = upper(
    regexp_replace(btrim(coalesce(service.vehicle_registration, '')), '[[:space:]-]+', '', 'g')
  );

create unique index customers_source_reference_unique_idx
  on public.customers (source_system, source_reference)
  where source_system is not null and source_reference is not null;
create index customers_name_search_idx
  on public.customers (lower(full_name) text_pattern_ops);
create index customers_mobile_search_idx on public.customers (mobile_normalized text_pattern_ops);
create index customers_created_idx on public.customers (created_at desc);

create unique index vehicles_registration_unique_idx
  on public.vehicles (registration_normalized);
create unique index vehicles_chassis_unique_idx
  on public.vehicles (chassis_normalized)
  where chassis_normalized is not null;
create unique index vehicles_source_reference_unique_idx
  on public.vehicles (source_system, source_reference)
  where source_system is not null and source_reference is not null;
create index vehicles_customer_created_idx on public.vehicles (customer_id, created_at desc);
create index vehicles_manufacturer_model_idx on public.vehicles (manufacturer, model_name);
create index vehicles_registration_search_idx
  on public.vehicles (registration_normalized text_pattern_ops);
create index service_records_customer_created_idx
  on public.service_records (customer_id, created_at desc) where customer_id is not null;
create index service_records_vehicle_created_idx
  on public.service_records (vehicle_id, created_at desc) where vehicle_id is not null;
create index service_records_job_card_idx
  on public.service_records (job_card_reference) where job_card_reference is not null;
create unique index service_records_source_reference_unique_idx
  on public.service_records (source_system, source_reference)
  where source_system is not null and source_reference is not null;

-- Metadata only: the later importer must upload PDFs to a private Storage bucket
-- and create these rows through a permission-checked API/function.
create table public.service_record_documents (
  document_id uuid primary key default gen_random_uuid(),
  service_id uuid references public.service_records (service_id) on delete set null,
  customer_id uuid references public.customers (customer_id) on delete set null,
  vehicle_id uuid references public.vehicles (vehicle_id) on delete set null,
  storage_bucket text not null check (length(btrim(storage_bucket)) between 1 and 100),
  storage_object_path text not null check (length(btrim(storage_object_path)) between 1 and 500),
  original_file_name text not null check (length(btrim(original_file_name)) between 1 and 255),
  content_type text not null default 'application/pdf'
    check (content_type = 'application/pdf'),
  source_system text check (source_system is null or length(btrim(source_system)) between 1 and 80),
  source_reference text check (source_reference is null or length(btrim(source_reference)) between 1 and 160),
  parse_status text not null default 'pending'
    check (parse_status in ('pending', 'processing', 'parsed', 'failed')),
  uploaded_by uuid not null references auth.users (id) on delete restrict,
  uploaded_at timestamptz not null default now(),
  parsed_at timestamptz,
  constraint service_record_documents_source_pair check (
    (source_system is null and source_reference is null)
    or (source_system is not null and source_reference is not null)
  ),
  constraint service_record_documents_storage_path_unique unique (storage_bucket, storage_object_path)
);
create index service_record_documents_service_idx
  on public.service_record_documents (service_id, uploaded_at desc) where service_id is not null;
create index service_record_documents_customer_idx
  on public.service_record_documents (customer_id, uploaded_at desc) where customer_id is not null;
create index service_record_documents_vehicle_idx
  on public.service_record_documents (vehicle_id, uploaded_at desc) where vehicle_id is not null;

create or replace function private.link_service_record_entities()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_match_count bigint;
  v_customer_id uuid;
  v_vehicle_id uuid;
  v_vehicle_customer_id uuid;
  v_mobile_normalized text;
  v_registration_normalized text;
  v_relationship_changed boolean;
begin
  if tg_op = 'UPDATE' then
    v_relationship_changed := new.customer_id is distinct from old.customer_id
      or new.vehicle_id is distinct from old.vehicle_id;
  else
    v_relationship_changed := true;
  end if;

  if new.customer_id is null and tg_op = 'INSERT' then
    v_mobile_normalized := regexp_replace(btrim(coalesce(new.customer_phone, '')), '[^0-9]', '', 'g');
    if length(v_mobile_normalized) between 3 and 20 then
      select count(*), (array_agg(customer.customer_id))[1]
      into v_match_count, v_customer_id
      from public.customers as customer
      where customer.mobile_normalized = v_mobile_normalized
        and lower(btrim(customer.full_name)) = lower(btrim(new.customer_name));
      if v_match_count = 1 then
        new.customer_id := v_customer_id;
      end if;
    end if;
  end if;

  if new.vehicle_id is null and new.customer_id is not null then
    v_registration_normalized := upper(regexp_replace(
      btrim(coalesce(new.vehicle_registration, '')), '[[:space:]-]+', '', 'g'
    ));
    if v_registration_normalized <> '' then
      select count(*), (array_agg(vehicle.vehicle_id))[1]
      into v_match_count, v_vehicle_id
      from public.vehicles as vehicle
      where vehicle.customer_id = new.customer_id
        and vehicle.registration_normalized = v_registration_normalized;
      if v_match_count = 1 then
        new.vehicle_id := v_vehicle_id;
      end if;
    end if;
  end if;

  if new.vehicle_id is not null then
    select vehicle.customer_id into v_vehicle_customer_id
    from public.vehicles as vehicle
    where vehicle.vehicle_id = new.vehicle_id;
    if not found then
      raise exception 'The selected vehicle was not found.' using errcode = '23503';
    end if;
    if new.customer_id is null then
      new.customer_id := v_vehicle_customer_id;
    elsif v_relationship_changed and new.customer_id <> v_vehicle_customer_id then
      raise exception 'The selected vehicle does not belong to the selected customer.' using errcode = '23514';
    end if;
  end if;

  return new;
end;
$function$;

create trigger service_records_link_entities
before insert or update of customer_id, vehicle_id, customer_name, customer_phone, vehicle_registration
on public.service_records
for each row execute function private.link_service_record_entities();

create or replace function public.save_customer(
  p_customer_id uuid,
  p_full_name text,
  p_mobile_number text,
  p_email text,
  p_address text,
  p_source_system text,
  p_source_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_customer public.customers%rowtype;
begin
  perform private.assert_permission('customers.manage');
  perform private.assert_permission('customers.read');
  -- This SECURITY DEFINER function also links eligible legacy service rows.
  perform private.assert_permission('service_records.update');

  if p_customer_id is null then
    insert into public.customers (
      full_name, mobile_number, email, address, source_system, source_reference,
      created_by, updated_by
    ) values (
      btrim(p_full_name), btrim(p_mobile_number),
      nullif(btrim(coalesce(p_email, '')), ''),
      nullif(btrim(coalesce(p_address, '')), ''),
      nullif(btrim(coalesce(p_source_system, '')), ''),
      nullif(btrim(coalesce(p_source_reference, '')), ''),
      (select auth.uid()), (select auth.uid())
    ) returning * into v_customer;
  else
    update public.customers as customer
    set full_name = btrim(p_full_name),
        mobile_number = btrim(p_mobile_number),
        email = nullif(btrim(coalesce(p_email, '')), ''),
        address = nullif(btrim(coalesce(p_address, '')), ''),
        source_system = nullif(btrim(coalesce(p_source_system, '')), ''),
        source_reference = nullif(btrim(coalesce(p_source_reference, '')), ''),
        updated_by = (select auth.uid())
    where customer.customer_id = p_customer_id
    returning customer.* into v_customer;
    if not found then
      raise exception 'Customer was not found.' using errcode = 'P0002';
    end if;
  end if;

  update public.service_records as service
  set customer_id = v_customer.customer_id
  where service.customer_id is null
    and regexp_replace(btrim(coalesce(service.customer_phone, '')), '[^0-9]', '', 'g') = v_customer.mobile_normalized
    and lower(btrim(service.customer_name)) = lower(btrim(v_customer.full_name))
    and (
      select count(*)
      from public.customers as candidate
      where candidate.mobile_normalized = v_customer.mobile_normalized
        and lower(btrim(candidate.full_name)) = lower(btrim(v_customer.full_name))
    ) = 1
    and (
      select count(*)
      from public.service_records as candidate_service
      where regexp_replace(btrim(coalesce(candidate_service.customer_phone, '')), '[^0-9]', '', 'g') = v_customer.mobile_normalized
        and lower(btrim(candidate_service.customer_name)) = lower(btrim(v_customer.full_name))
    ) = 1;

  return jsonb_build_object(
    'customer_id', v_customer.customer_id,
    'full_name', v_customer.full_name,
    'mobile_number', v_customer.mobile_number,
    'email', v_customer.email,
    'address', v_customer.address,
    'source_system', v_customer.source_system,
    'source_reference', v_customer.source_reference,
    'created_at', v_customer.created_at,
    'updated_at', v_customer.updated_at
  );
end;
$function$;

create or replace function public.save_vehicle(
  p_vehicle_id uuid,
  p_customer_id uuid,
  p_registration_number text,
  p_manufacturer text,
  p_model_name text,
  p_model_year smallint,
  p_chassis_number text,
  p_engine_number text,
  p_vehicle_category text,
  p_registration_date date,
  p_source_system text,
  p_source_reference text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_vehicle public.vehicles%rowtype;
begin
  perform private.assert_permission('vehicles.manage');
  perform private.assert_permission('vehicles.read');
  perform private.assert_permission('customers.read');
  -- This SECURITY DEFINER function also links eligible legacy service rows.
  perform private.assert_permission('service_records.update');

  if p_vehicle_id is null then
    insert into public.vehicles (
      customer_id, registration_number, manufacturer, model_name, model_year,
      chassis_number, engine_number, vehicle_category, registration_date,
      source_system, source_reference, created_by, updated_by
    ) values (
      p_customer_id, btrim(p_registration_number), btrim(p_manufacturer),
      btrim(p_model_name), p_model_year,
      nullif(btrim(coalesce(p_chassis_number, '')), ''),
      nullif(btrim(coalesce(p_engine_number, '')), ''),
      btrim(p_vehicle_category), p_registration_date,
      nullif(btrim(coalesce(p_source_system, '')), ''),
      nullif(btrim(coalesce(p_source_reference, '')), ''),
      (select auth.uid()), (select auth.uid())
    ) returning * into v_vehicle;
  else
    update public.vehicles as vehicle
    set customer_id = p_customer_id,
        registration_number = btrim(p_registration_number),
        manufacturer = btrim(p_manufacturer),
        model_name = btrim(p_model_name),
        model_year = p_model_year,
        chassis_number = nullif(btrim(coalesce(p_chassis_number, '')), ''),
        engine_number = nullif(btrim(coalesce(p_engine_number, '')), ''),
        vehicle_category = btrim(p_vehicle_category),
        registration_date = p_registration_date,
        source_system = nullif(btrim(coalesce(p_source_system, '')), ''),
        source_reference = nullif(btrim(coalesce(p_source_reference, '')), ''),
        backfill_conflicts = array_remove(
          array_remove(
            array_remove(
              vehicle.backfill_conflicts,
              case when nullif(btrim(coalesce(p_manufacturer, '')), '') is not null then 'manufacturer' end
            ),
            case when nullif(btrim(coalesce(p_model_name, '')), '') is not null then 'model_name' end
          ),
          case when p_model_year is not null then 'model_year' end
        ),
        updated_by = (select auth.uid())
    where vehicle.vehicle_id = p_vehicle_id
    returning vehicle.* into v_vehicle;
    if not found then
      raise exception 'Vehicle was not found.' using errcode = 'P0002';
    end if;
  end if;

  update public.service_records as service
  set customer_id = v_vehicle.customer_id,
      vehicle_id = v_vehicle.vehicle_id
  where service.vehicle_id is null
    and service.customer_id = v_vehicle.customer_id
    and upper(regexp_replace(btrim(coalesce(service.vehicle_registration, '')), '[[:space:]-]+', '', 'g'))
      = v_vehicle.registration_normalized;

  return jsonb_build_object(
    'vehicle_id', v_vehicle.vehicle_id,
    'customer_id', v_vehicle.customer_id,
    'registration_number', v_vehicle.registration_number,
    'manufacturer', v_vehicle.manufacturer,
    'model_name', v_vehicle.model_name,
    'model_year', v_vehicle.model_year,
    'chassis_number', v_vehicle.chassis_number,
    'engine_number', v_vehicle.engine_number,
    'vehicle_category', v_vehicle.vehicle_category,
    'registration_date', v_vehicle.registration_date,
    'source_system', v_vehicle.source_system,
    'source_reference', v_vehicle.source_reference,
    'backfill_conflicts', v_vehicle.backfill_conflicts,
    'created_at', v_vehicle.created_at,
    'updated_at', v_vehicle.updated_at
  );
end;
$function$;

create trigger customers_set_updated_at
before update on public.customers
for each row execute function private.set_updated_at();
create trigger vehicles_set_updated_at
before update on public.vehicles
for each row execute function private.set_updated_at();

alter table public.customers enable row level security;
alter table public.vehicles enable row level security;
alter table public.service_record_documents enable row level security;

revoke all on table public.customers, public.vehicles, public.service_record_documents
  from anon, authenticated;
grant select on table public.customers, public.vehicles to authenticated;
grant select on table public.service_record_documents to authenticated;

create policy customers_read_permission
on public.customers for select to authenticated
using ((select private.has_permission('customers.read')));
create policy customers_insert_permission
on public.customers for insert to authenticated
with check ((select private.has_permission('customers.manage')));
create policy customers_update_permission
on public.customers for update to authenticated
using ((select private.has_permission('customers.manage')))
with check ((select private.has_permission('customers.manage')));

create policy vehicles_read_permission
on public.vehicles for select to authenticated
using ((select private.has_permission('vehicles.read')));
create policy vehicles_insert_permission
on public.vehicles for insert to authenticated
with check ((select private.has_permission('vehicles.manage')));
create policy vehicles_update_permission
on public.vehicles for update to authenticated
using ((select private.has_permission('vehicles.manage')))
with check ((select private.has_permission('vehicles.manage')));

create policy service_record_documents_read_permission
on public.service_record_documents for select to authenticated
using ((select private.has_permission('service_records.read')));
create policy service_record_documents_insert_permission
on public.service_record_documents for insert to authenticated
with check (
  (select private.has_permission('service_records.update'))
  and uploaded_by = (select auth.uid())
);
create policy service_record_documents_update_permission
on public.service_record_documents for update to authenticated
using ((select private.has_permission('service_records.update')))
with check ((select private.has_permission('service_records.update')));

revoke all on function private.link_service_record_entities() from public, anon, authenticated;
revoke all on function public.save_customer(uuid, text, text, text, text, text, text) from public, anon;
revoke all on function public.save_vehicle(uuid, uuid, text, text, text, smallint, text, text, text, date, text, text) from public, anon;
grant execute on function public.save_customer(uuid, text, text, text, text, text, text) to authenticated;
grant execute on function public.save_vehicle(uuid, uuid, text, text, text, smallint, text, text, text, date, text, text) to authenticated;

commit;
