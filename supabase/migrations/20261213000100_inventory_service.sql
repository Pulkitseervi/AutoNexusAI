begin;

-- Inventory and service permissions extend the existing role catalog without
-- changing the authentication or first-Admin bootstrap flow.
insert into public.permissions (permission_key, description, admin_only)
values
  ('inventory.parts.read', 'View spare parts and available stock', false),
  ('inventory.parts.manage', 'Create and update spare part details', true),
  ('inventory.suppliers.read', 'View supplier details', false),
  ('inventory.suppliers.manage', 'Create and update supplier details', true),
  ('inventory.stock.read', 'View stock movement history', false),
  ('inventory.stock.move', 'Record permitted stock movements', false),
  ('inventory.costs.read', 'View spare part purchase costs', true),
  ('inventory.valuation.read', 'View inventory valuation', true)
on conflict (permission_key) do nothing;

insert into public.role_permissions (role_id, permission_id)
select role.role_id, permission.permission_id
from public.roles as role
cross join public.permissions as permission
where role.role_key = 'admin'
  and permission.permission_key like 'inventory.%'
on conflict do nothing;

insert into public.role_permissions (role_id, permission_id)
select role.role_id, permission.permission_id
from public.roles as role
join public.permissions as permission
  on permission.permission_key in (
    'inventory.parts.read',
    'inventory.suppliers.read',
    'inventory.stock.read',
    'inventory.stock.move'
  )
where role.role_key = 'employee'
on conflict do nothing;

create table public.suppliers (
  supplier_id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 160),
  contact_name text,
  email text,
  phone text,
  address text,
  notes text,
  is_active boolean not null default true,
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.parts (
  part_id uuid primary key default gen_random_uuid(),
  part_number text not null check (length(btrim(part_number)) between 1 and 80),
  name text not null check (length(btrim(name)) between 1 and 160),
  category text not null check (length(btrim(category)) between 1 and 100),
  compatible_vehicle_models text[] not null default '{}',
  supplier_id uuid references public.suppliers (supplier_id) on delete set null,
  selling_price numeric(12, 2) not null check (selling_price >= 0),
  available_quantity integer not null default 0 check (available_quantity >= 0),
  minimum_stock integer not null default 0 check (minimum_stock >= 0),
  is_active boolean not null default true,
  created_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint parts_compatible_models_no_empty_values
    check (array_position(compatible_vehicle_models, '') is null)
);

-- Costs are kept in a separate RLS-protected table so an Employee cannot
-- retrieve purchase prices by selecting a parts row or an API response field.
create table public.part_costs (
  part_id uuid primary key references public.parts (part_id) on delete cascade,
  purchase_price numeric(12, 2) not null check (purchase_price >= 0),
  updated_by uuid not null references auth.users (id) on delete restrict,
  updated_at timestamptz not null default now()
);

create table public.service_records (
  service_id uuid primary key default gen_random_uuid(),
  customer_name text not null check (length(btrim(customer_name)) between 1 and 160),
  customer_phone text,
  vehicle_make text,
  vehicle_model text not null check (length(btrim(vehicle_model)) between 1 and 120),
  vehicle_year smallint check (vehicle_year between 1900 and 2200),
  vehicle_registration text,
  service_description text not null check (length(btrim(service_description)) between 1 and 4000),
  status text not null default 'draft'
    check (status in ('draft', 'confirmed', 'cancelled')),
  created_by uuid not null references auth.users (id) on delete restrict,
  updated_by uuid not null references auth.users (id) on delete restrict,
  cancellation_reason text,
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint service_records_status_timestamps check (
    (status = 'draft' and confirmed_at is null and cancelled_at is null)
    or (status = 'confirmed' and confirmed_at is not null and cancelled_at is null)
    or (status = 'cancelled' and cancelled_at is not null)
  )
);

create table public.service_parts (
  service_id uuid not null references public.service_records (service_id) on delete restrict,
  part_id uuid not null references public.parts (part_id) on delete restrict,
  quantity integer not null check (quantity > 0),
  created_at timestamptz not null default now(),
  primary key (service_id, part_id)
);

create table public.stock_movements (
  movement_id uuid primary key default gen_random_uuid(),
  part_id uuid not null references public.parts (part_id) on delete restrict,
  movement_type text not null check (movement_type in (
    'initial_stock', 'received', 'service_use', 'separate_sale',
    'damaged', 'returned', 'correction', 'service_restore'
  )),
  quantity_change integer not null check (quantity_change <> 0),
  reason text not null check (length(btrim(reason)) between 1 and 1000),
  performed_by uuid not null references auth.users (id) on delete restrict,
  performed_by_name text not null,
  service_id uuid references public.service_records (service_id) on delete restrict,
  operation_key uuid not null,
  created_at timestamptz not null default now(),
  constraint stock_movement_direction check (
    (movement_type in ('initial_stock', 'received', 'returned', 'service_restore') and quantity_change > 0)
    or (movement_type in ('service_use', 'separate_sale', 'damaged') and quantity_change < 0)
    or movement_type = 'correction'
  ),
  constraint stock_movement_service_link check (
    (movement_type in ('service_use', 'service_restore') and service_id is not null)
    or (movement_type not in ('service_use', 'service_restore') and service_id is null)
  ),
  constraint stock_movement_idempotency unique
    (performed_by, operation_key, part_id, movement_type)
);

-- Idempotency keys are persisted independently from the append-only movement
-- ledger, so replaying a request returns its original event instead of moving
-- stock again.
create table private.stock_operations (
  operation_key uuid primary key,
  movement_id uuid not null unique references public.stock_movements (movement_id) on delete restrict,
  performed_by uuid not null references auth.users (id) on delete restrict,
  created_at timestamptz not null default now()
);

-- Service operation keys make retries safe for create, edit, confirm and cancel.
create table private.service_operations (
  operation_key uuid primary key,
  service_id uuid not null references public.service_records (service_id) on delete restrict,
  operation_type text not null check (operation_type in ('create', 'update', 'confirm', 'cancel')),
  performed_by uuid not null references auth.users (id) on delete restrict,
  request_hash bytea not null,
  created_at timestamptz not null default now()
);

create index suppliers_active_name_idx on public.suppliers (is_active, name);
create unique index parts_part_number_case_insensitive_idx on public.parts (lower(part_number));
create index parts_name_idx on public.parts (name);
create index parts_category_idx on public.parts (category);
create index parts_supplier_idx on public.parts (supplier_id) where supplier_id is not null;
create index parts_low_stock_idx on public.parts (available_quantity, minimum_stock)
  where is_active;
create index stock_movements_part_created_idx
  on public.stock_movements (part_id, created_at desc);
create index stock_movements_type_created_idx
  on public.stock_movements (movement_type, created_at desc);
create index stock_movements_service_idx
  on public.stock_movements (service_id) where service_id is not null;
create index stock_movements_actor_created_idx
  on public.stock_movements (performed_by, created_at desc);
create unique index stock_movements_single_initial_stock_idx
  on public.stock_movements (part_id) where movement_type = 'initial_stock';
create index service_records_status_created_idx
  on public.service_records (status, created_at desc);
create index service_records_actor_created_idx
  on public.service_records (created_by, created_at desc);
create index service_records_registration_idx
  on public.service_records (lower(vehicle_registration))
  where vehicle_registration is not null;
create index service_parts_part_idx on public.service_parts (part_id);

create or replace function private.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  new.updated_at := now();
  return new;
end;
$function$;

create trigger suppliers_set_updated_at
before update on public.suppliers
for each row execute function private.set_updated_at();

create trigger parts_set_updated_at
before update on public.parts
for each row execute function private.set_updated_at();

create trigger service_records_set_updated_at
before update on public.service_records
for each row execute function private.set_updated_at();

create or replace function private.assert_permission(requested_permission text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication is required.' using errcode = '42501';
  end if;

  if not (select private.has_permission(requested_permission)) then
    raise exception 'You do not have permission to perform this operation.' using errcode = '42501';
  end if;
end;
$function$;

create or replace function public.save_part(
  p_part_id uuid,
  p_part_number text,
  p_name text,
  p_category text,
  p_compatible_vehicle_models text[],
  p_supplier_id uuid,
  p_selling_price numeric,
  p_minimum_stock integer,
  p_purchase_price numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_part public.parts%rowtype;
begin
  perform private.assert_permission('inventory.parts.manage');
  perform private.assert_permission('inventory.costs.read');

  if p_purchase_price is null or p_purchase_price < 0 then
    raise exception 'Purchase price must be zero or greater.' using errcode = '22023';
  end if;

  if p_part_id is null then
    insert into public.parts (
      part_number, name, category, compatible_vehicle_models, supplier_id,
      selling_price, minimum_stock, created_by
    ) values (
      btrim(p_part_number), btrim(p_name), btrim(p_category),
      coalesce(p_compatible_vehicle_models, '{}'::text[]), p_supplier_id,
      p_selling_price, p_minimum_stock, (select auth.uid())
    ) returning * into v_part;
  else
    update public.parts as part
    set part_number = btrim(p_part_number),
        name = btrim(p_name),
        category = btrim(p_category),
        compatible_vehicle_models = coalesce(p_compatible_vehicle_models, '{}'::text[]),
        supplier_id = p_supplier_id,
        selling_price = p_selling_price,
        minimum_stock = p_minimum_stock
    where part.part_id = p_part_id
    returning part.* into v_part;

    if not found then
      raise exception 'Part was not found.' using errcode = 'P0002';
    end if;
  end if;

  insert into public.part_costs (part_id, purchase_price, updated_by)
  values (v_part.part_id, p_purchase_price, (select auth.uid()))
  on conflict (part_id) do update
    set purchase_price = excluded.purchase_price,
        updated_by = excluded.updated_by,
        updated_at = now();

  return jsonb_build_object(
    'part_id', v_part.part_id,
    'part_number', v_part.part_number,
    'name', v_part.name,
    'category', v_part.category,
    'compatible_vehicle_models', v_part.compatible_vehicle_models,
    'supplier_id', v_part.supplier_id,
    'selling_price', v_part.selling_price,
    'available_quantity', v_part.available_quantity,
    'minimum_stock', v_part.minimum_stock,
    'is_active', v_part.is_active,
    'created_at', v_part.created_at,
    'updated_at', v_part.updated_at
  );
end;
$function$;

create or replace function public.save_supplier(
  p_supplier_id uuid,
  p_name text,
  p_contact_name text,
  p_email text,
  p_phone text,
  p_address text,
  p_notes text,
  p_is_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_supplier public.suppliers%rowtype;
begin
  perform private.assert_permission('inventory.suppliers.manage');

  if p_supplier_id is null then
    insert into public.suppliers (
      name, contact_name, email, phone, address, notes, is_active, created_by
    ) values (
      btrim(p_name), nullif(btrim(coalesce(p_contact_name, '')), ''),
      nullif(btrim(coalesce(p_email, '')), ''), nullif(btrim(coalesce(p_phone, '')), ''),
      nullif(btrim(coalesce(p_address, '')), ''), nullif(btrim(coalesce(p_notes, '')), ''),
      coalesce(p_is_active, true), (select auth.uid())
    ) returning * into v_supplier;
  else
    update public.suppliers as supplier
    set name = btrim(p_name),
        contact_name = nullif(btrim(coalesce(p_contact_name, '')), ''),
        email = nullif(btrim(coalesce(p_email, '')), ''),
        phone = nullif(btrim(coalesce(p_phone, '')), ''),
        address = nullif(btrim(coalesce(p_address, '')), ''),
        notes = nullif(btrim(coalesce(p_notes, '')), ''),
        is_active = coalesce(p_is_active, supplier.is_active)
    where supplier.supplier_id = p_supplier_id
    returning supplier.* into v_supplier;

    if not found then
      raise exception 'Supplier was not found.' using errcode = 'P0002';
    end if;
  end if;

  return to_jsonb(v_supplier);
end;
$function$;

create or replace function public.record_stock_movement(
  p_part_id uuid,
  p_movement_type text,
  p_quantity_change integer,
  p_reason text,
  p_operation_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_existing public.stock_movements%rowtype;
  v_movement public.stock_movements%rowtype;
  v_quantity integer;
begin
  perform private.assert_permission('inventory.stock.move');

  if p_operation_key is null then
    raise exception 'An operation key is required.' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A reason is required for every stock movement.' using errcode = '22023';
  end if;
  if p_movement_type not in ('initial_stock', 'received', 'separate_sale', 'damaged', 'returned', 'correction') then
    raise exception 'This stock movement type is not available through this operation.' using errcode = '22023';
  end if;

  if p_movement_type in ('initial_stock', 'received', 'returned') and p_quantity_change <= 0 then
    raise exception 'This movement type must increase stock.' using errcode = '22023';
  elsif p_movement_type in ('separate_sale', 'damaged') and p_quantity_change >= 0 then
    raise exception 'This movement type must decrease stock.' using errcode = '22023';
  elsif p_movement_type = 'correction' then
    perform private.assert_permission('inventory.parts.manage');
    if p_quantity_change = 0 then
      raise exception 'A correction must change stock by a non-zero quantity.' using errcode = '22023';
    end if;
  end if;

  select movement.* into v_existing
  from private.stock_operations as operation
  join public.stock_movements as movement on movement.movement_id = operation.movement_id
  where operation.operation_key = p_operation_key;

  if found then
    if v_existing.performed_by <> v_actor
      or v_existing.part_id <> p_part_id
      or v_existing.movement_type <> p_movement_type
      or v_existing.quantity_change <> p_quantity_change
      or v_existing.reason <> btrim(p_reason) then
      raise exception 'The operation key was already used for a different stock movement.' using errcode = '22023';
    end if;
    select part.available_quantity into v_quantity
    from public.parts as part where part.part_id = p_part_id;
    return jsonb_build_object(
      'movement', to_jsonb(v_existing),
      'available_quantity', v_quantity,
      'replayed', true
    );
  end if;

  if p_movement_type = 'initial_stock' then
    if exists (select 1 from public.stock_movements where part_id = p_part_id)
      or exists (
        select 1 from public.parts
        where part_id = p_part_id and available_quantity <> 0
      ) then
      raise exception 'Initial stock can only be entered before any other movement.' using errcode = '55000';
    end if;
  end if;

  update public.parts as part
  set available_quantity = part.available_quantity + p_quantity_change
  where part.part_id = p_part_id
    and part.is_active
    and part.available_quantity + p_quantity_change >= 0
  returning part.available_quantity into v_quantity;

  if not found then
    raise exception 'Part is unavailable or the movement would make stock negative.' using errcode = '55000';
  end if;

  select coalesce(nullif(btrim(profile.display_name), ''), v_actor::text)
  into v_actor_name
  from public.profiles as profile
  where profile.user_id = v_actor;
  v_actor_name := coalesce(v_actor_name, v_actor::text);

  insert into public.stock_movements (
    part_id, movement_type, quantity_change, reason, performed_by,
    performed_by_name, operation_key
  ) values (
    p_part_id, p_movement_type, p_quantity_change, btrim(p_reason), v_actor,
    v_actor_name, p_operation_key
  ) returning * into v_movement;

  insert into private.stock_operations (operation_key, movement_id, performed_by)
  values (p_operation_key, v_movement.movement_id, v_actor);

  return jsonb_build_object(
    'movement', to_jsonb(v_movement),
    'available_quantity', v_quantity,
    'replayed', false
  );
end;
$function$;

create or replace function private.begin_service_operation(
  p_operation_key uuid,
  p_service_id uuid,
  p_operation_type text,
  p_actor uuid,
  p_request_payload jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_existing private.service_operations%rowtype;
  v_request_hash bytea;
begin
  if p_request_payload is null then
    raise exception 'A request payload is required for service operations.' using errcode = '22023';
  end if;

  v_request_hash := pg_catalog.sha256(
    pg_catalog.convert_to(p_request_payload::text, 'UTF8')
  );

  select operation.* into v_existing
  from private.service_operations as operation
  where operation.operation_key = p_operation_key;

  if found then
    if v_existing.performed_by = p_actor
      and v_existing.service_id = p_service_id
      and v_existing.operation_type = p_operation_type then
      if v_existing.request_hash is distinct from v_request_hash then
        raise exception 'The operation key was already used with a different request payload.' using errcode = '22023';
      end if;
      return false;
    end if;
    raise exception 'The operation key was already used for another service operation.' using errcode = '22023';
  end if;

  insert into private.service_operations (
    operation_key, service_id, operation_type, performed_by, request_hash
  ) values (p_operation_key, p_service_id, p_operation_type, p_actor, v_request_hash);

  return true;
end;
$function$;

create or replace function private.replace_service_parts(
  p_service_id uuid,
  p_parts jsonb,
  p_actor uuid,
  p_operation_key uuid,
  p_adjust_stock boolean,
  p_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_item_count integer;
  v_distinct_count integer;
  v_part_id uuid;
  v_old_quantity integer;
  v_new_quantity integer;
  v_delta integer;
  v_balance integer;
  v_actor_name text;
begin
  if p_parts is null or jsonb_typeof(p_parts) <> 'array' then
    raise exception 'Parts must be supplied as an array.' using errcode = '22023';
  end if;

  select count(*), count(distinct item.part_id)
  into v_item_count, v_distinct_count
  from jsonb_to_recordset(p_parts) as item(part_id uuid, quantity integer);

  if v_item_count > 100 or v_item_count <> v_distinct_count
    or exists (
      select 1 from jsonb_to_recordset(p_parts) as item(part_id uuid, quantity integer)
      where item.part_id is null or item.quantity is null or item.quantity <= 0
    ) then
    raise exception 'Each service part must have a unique part ID and a positive quantity.' using errcode = '22023';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(p_parts) as item(part_id uuid, quantity integer)
    left join public.parts as part on part.part_id = item.part_id
    where part.part_id is null or not part.is_active
  ) then
    raise exception 'A selected part is missing or inactive.' using errcode = '22023';
  end if;

  select coalesce(nullif(btrim(profile.display_name), ''), p_actor::text)
  into v_actor_name
  from public.profiles as profile
  where profile.user_id = p_actor;
  v_actor_name := coalesce(v_actor_name, p_actor::text);

  for v_part_id in
    select affected.part_id
    from (
      select service_part.part_id
      from public.service_parts as service_part
      where service_part.service_id = p_service_id
      union
      select item.part_id
      from jsonb_to_recordset(p_parts) as item(part_id uuid, quantity integer)
    ) as affected
    order by affected.part_id
  loop
    select coalesce((
      select service_part.quantity
      from public.service_parts as service_part
      where service_part.service_id = p_service_id
        and service_part.part_id = v_part_id
    ), 0) into v_old_quantity;

    select coalesce((
      select item.quantity
      from jsonb_to_recordset(p_parts) as item(part_id uuid, quantity integer)
      where item.part_id = v_part_id
    ), 0) into v_new_quantity;

    v_delta := v_new_quantity - v_old_quantity;

    if p_adjust_stock and v_delta > 0 then
      update public.parts as part
      set available_quantity = part.available_quantity - v_delta
      where part.part_id = v_part_id
        and part.is_active
        and part.available_quantity >= v_delta
      returning part.available_quantity into v_balance;

      if not found then
        raise exception 'Insufficient stock for a service part.' using errcode = '55000';
      end if;

      insert into public.stock_movements (
        part_id, movement_type, quantity_change, reason, performed_by,
        performed_by_name, service_id, operation_key
      ) values (
        v_part_id, 'service_use', -v_delta, p_reason, p_actor,
        v_actor_name, p_service_id, p_operation_key
      );
    elsif p_adjust_stock and v_delta < 0 then
      update public.parts as part
      set available_quantity = part.available_quantity - v_delta
      where part.part_id = v_part_id
      returning part.available_quantity into v_balance;

      insert into public.stock_movements (
        part_id, movement_type, quantity_change, reason, performed_by,
        performed_by_name, service_id, operation_key
      ) values (
        v_part_id, 'service_restore', -v_delta, p_reason, p_actor,
        v_actor_name, p_service_id, p_operation_key
      );
    end if;
  end loop;

  delete from public.service_parts where service_id = p_service_id;
  insert into public.service_parts (service_id, part_id, quantity)
  select p_service_id, item.part_id, item.quantity
  from jsonb_to_recordset(p_parts) as item(part_id uuid, quantity integer);
end;
$function$;

create or replace function public.create_service_record(
  p_operation_key uuid,
  p_customer_name text,
  p_customer_phone text,
  p_vehicle_make text,
  p_vehicle_model text,
  p_vehicle_year smallint,
  p_vehicle_registration text,
  p_service_description text,
  p_parts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_existing private.service_operations%rowtype;
  v_service public.service_records%rowtype;
  v_request_payload jsonb;
  v_request_hash bytea;
begin
  perform private.assert_permission('service_records.create');
  perform private.assert_permission('inventory.parts.read');
  if p_operation_key is null then
    raise exception 'An operation key is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_key::text, 0)
  );

  v_request_payload := jsonb_build_object(
    'customer_name', btrim(p_customer_name),
    'customer_phone', nullif(btrim(coalesce(p_customer_phone, '')), ''),
    'vehicle_make', nullif(btrim(coalesce(p_vehicle_make, '')), ''),
    'vehicle_model', btrim(p_vehicle_model),
    'vehicle_year', p_vehicle_year,
    'vehicle_registration', nullif(upper(btrim(coalesce(p_vehicle_registration, ''))), ''),
    'service_description', btrim(p_service_description),
    'parts', p_parts
  );
  v_request_hash := pg_catalog.sha256(
    pg_catalog.convert_to(v_request_payload::text, 'UTF8')
  );

  select operation.* into v_existing
  from private.service_operations as operation
  where operation.operation_key = p_operation_key;
  if found then
    if v_existing.performed_by <> v_actor or v_existing.operation_type <> 'create' then
      raise exception 'The operation key was already used for another service operation.' using errcode = '22023';
    end if;
    if v_existing.request_hash is distinct from v_request_hash then
      raise exception 'The operation key was already used with a different request payload.' using errcode = '22023';
    end if;
    select service.* into v_service
    from public.service_records as service
    where service.service_id = v_existing.service_id;
    return to_jsonb(v_service);
  end if;

  insert into public.service_records (
    customer_name, customer_phone, vehicle_make, vehicle_model, vehicle_year,
    vehicle_registration, service_description, created_by, updated_by
  ) values (
    btrim(p_customer_name), nullif(btrim(coalesce(p_customer_phone, '')), ''),
    nullif(btrim(coalesce(p_vehicle_make, '')), ''), btrim(p_vehicle_model),
    p_vehicle_year, nullif(upper(btrim(coalesce(p_vehicle_registration, ''))), ''),
    btrim(p_service_description), v_actor, v_actor
  ) returning * into v_service;

  perform private.begin_service_operation(
    p_operation_key, v_service.service_id, 'create', v_actor, v_request_payload
  );
  perform private.replace_service_parts(
    v_service.service_id, p_parts, v_actor, p_operation_key, false, 'Service parts recorded.'
  );

  return to_jsonb(v_service);
end;
$function$;

create or replace function public.update_service_record(
  p_service_id uuid,
  p_operation_key uuid,
  p_customer_name text,
  p_customer_phone text,
  p_vehicle_make text,
  p_vehicle_model text,
  p_vehicle_year smallint,
  p_vehicle_registration text,
  p_service_description text,
  p_parts jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_service public.service_records%rowtype;
  v_is_new_operation boolean;
  v_request_payload jsonb;
begin
  perform private.assert_permission('service_records.update');
  perform private.assert_permission('inventory.parts.read');
  if p_operation_key is null then
    raise exception 'An operation key is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_key::text, 0)
  );

  select service.* into v_service
  from public.service_records as service
  where service.service_id = p_service_id
  for update;
  if not found then
    raise exception 'Service record was not found.' using errcode = 'P0002';
  end if;

  v_request_payload := jsonb_build_object(
    'customer_name', btrim(p_customer_name),
    'customer_phone', nullif(btrim(coalesce(p_customer_phone, '')), ''),
    'vehicle_make', nullif(btrim(coalesce(p_vehicle_make, '')), ''),
    'vehicle_model', btrim(p_vehicle_model),
    'vehicle_year', p_vehicle_year,
    'vehicle_registration', nullif(upper(btrim(coalesce(p_vehicle_registration, ''))), ''),
    'service_description', btrim(p_service_description),
    'parts', p_parts
  );

  v_is_new_operation := private.begin_service_operation(
    p_operation_key, p_service_id, 'update', v_actor, v_request_payload
  );
  if not v_is_new_operation then
    return to_jsonb(v_service);
  end if;
  if v_service.status = 'cancelled' then
    raise exception 'A cancelled service cannot be edited.' using errcode = '55000';
  end if;
  if v_service.status = 'confirmed' then
    perform private.assert_permission('inventory.stock.move');
  end if;

  update public.service_records as service
  set customer_name = btrim(p_customer_name),
      customer_phone = nullif(btrim(coalesce(p_customer_phone, '')), ''),
      vehicle_make = nullif(btrim(coalesce(p_vehicle_make, '')), ''),
      vehicle_model = btrim(p_vehicle_model),
      vehicle_year = p_vehicle_year,
      vehicle_registration = nullif(upper(btrim(coalesce(p_vehicle_registration, ''))), ''),
      service_description = btrim(p_service_description),
      updated_by = v_actor
  where service.service_id = p_service_id
  returning service.* into v_service;

  perform private.replace_service_parts(
    p_service_id, p_parts, v_actor, p_operation_key,
    v_service.status = 'confirmed', 'Service parts adjusted during service edit.'
  );

  return to_jsonb(v_service);
end;
$function$;

create or replace function public.confirm_service_record(
  p_service_id uuid,
  p_operation_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_service public.service_records%rowtype;
  v_service_part record;
  v_balance integer;
  v_is_new_operation boolean;
  v_request_payload jsonb;
begin
  perform private.assert_permission('service_records.update');
  perform private.assert_permission('inventory.parts.read');
  perform private.assert_permission('inventory.stock.move');
  if p_operation_key is null then
    raise exception 'An operation key is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_key::text, 0)
  );

  select service.* into v_service
  from public.service_records as service
  where service.service_id = p_service_id
  for update;
  if not found then
    raise exception 'Service record was not found.' using errcode = 'P0002';
  end if;

  v_request_payload := jsonb_build_object('service_id', p_service_id);

  v_is_new_operation := private.begin_service_operation(
    p_operation_key, p_service_id, 'confirm', v_actor, v_request_payload
  );
  if not v_is_new_operation then
    return to_jsonb(v_service);
  end if;
  if v_service.status <> 'draft' then
    raise exception 'Only a draft service can be confirmed.' using errcode = '55000';
  end if;

  select coalesce(nullif(btrim(profile.display_name), ''), v_actor::text)
  into v_actor_name
  from public.profiles as profile where profile.user_id = v_actor;
  v_actor_name := coalesce(v_actor_name, v_actor::text);

  for v_service_part in
    select item.part_id, item.quantity
    from public.service_parts as item
    where item.service_id = p_service_id
    order by item.part_id
  loop
    update public.parts as part
    set available_quantity = part.available_quantity - v_service_part.quantity
    where part.part_id = v_service_part.part_id
      and part.is_active
      and part.available_quantity >= v_service_part.quantity
    returning part.available_quantity into v_balance;

    if not found then
      raise exception 'Insufficient stock for a service part.' using errcode = '55000';
    end if;

    insert into public.stock_movements (
      part_id, movement_type, quantity_change, reason, performed_by,
      performed_by_name, service_id, operation_key
    ) values (
      v_service_part.part_id, 'service_use', -v_service_part.quantity,
      'Part used for confirmed service.', v_actor, v_actor_name,
      p_service_id, p_operation_key
    );
  end loop;

  update public.service_records as service
  set status = 'confirmed', confirmed_at = now(), updated_by = v_actor
  where service.service_id = p_service_id
  returning service.* into v_service;

  return to_jsonb(v_service);
end;
$function$;

create or replace function public.cancel_service_record(
  p_service_id uuid,
  p_operation_key uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_actor uuid := (select auth.uid());
  v_actor_name text;
  v_service public.service_records%rowtype;
  v_service_part record;
  v_balance integer;
  v_is_new_operation boolean;
  v_request_payload jsonb;
begin
  perform private.assert_permission('service_records.update');
  perform private.assert_permission('inventory.parts.read');
  perform private.assert_permission('inventory.stock.move');
  if p_operation_key is null then
    raise exception 'An operation key is required.' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_reason, ''))) = 0 then
    raise exception 'A cancellation reason is required.' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_operation_key::text, 0)
  );

  select service.* into v_service
  from public.service_records as service
  where service.service_id = p_service_id
  for update;
  if not found then
    raise exception 'Service record was not found.' using errcode = 'P0002';
  end if;

  v_request_payload := jsonb_build_object(
    'service_id', p_service_id,
    'reason', btrim(p_reason)
  );

  v_is_new_operation := private.begin_service_operation(
    p_operation_key, p_service_id, 'cancel', v_actor, v_request_payload
  );
  if not v_is_new_operation then
    return to_jsonb(v_service);
  end if;
  if v_service.status = 'cancelled' then
    raise exception 'The service is already cancelled.' using errcode = '55000';
  end if;

  if v_service.status = 'confirmed' then
    select coalesce(nullif(btrim(profile.display_name), ''), v_actor::text)
    into v_actor_name
    from public.profiles as profile where profile.user_id = v_actor;
    v_actor_name := coalesce(v_actor_name, v_actor::text);

    for v_service_part in
      select item.part_id, item.quantity
      from public.service_parts as item
      where item.service_id = p_service_id
      order by item.part_id
    loop
      update public.parts as part
      set available_quantity = part.available_quantity + v_service_part.quantity
      where part.part_id = v_service_part.part_id
      returning part.available_quantity into v_balance;

      insert into public.stock_movements (
        part_id, movement_type, quantity_change, reason, performed_by,
        performed_by_name, service_id, operation_key
      ) values (
        v_service_part.part_id, 'service_restore', v_service_part.quantity,
        btrim(p_reason), v_actor, v_actor_name, p_service_id, p_operation_key
      );
    end loop;
  end if;

  update public.service_records as service
  set status = 'cancelled', cancellation_reason = btrim(p_reason),
      cancelled_at = now(), updated_by = v_actor
  where service.service_id = p_service_id
  returning service.* into v_service;

  return to_jsonb(v_service);
end;
$function$;

create or replace function public.get_inventory_valuation()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_result jsonb;
begin
  perform private.assert_permission('inventory.valuation.read');

  select jsonb_build_object(
    'total_value', coalesce(sum(part.available_quantity * cost.purchase_price), 0),
    'parts', coalesce(jsonb_agg(jsonb_build_object(
      'part_id', part.part_id,
      'part_number', part.part_number,
      'name', part.name,
      'available_quantity', part.available_quantity,
      'purchase_price', cost.purchase_price,
      'stock_value', part.available_quantity * cost.purchase_price
    ) order by part.name), '[]'::jsonb)
  )
  into v_result
  from public.parts as part
  join public.part_costs as cost on cost.part_id = part.part_id
  where part.is_active;

  return v_result;
end;
$function$;

create or replace function private.reject_stock_movement_change()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  raise exception 'Stock movement history is append-only.' using errcode = '55000';
end;
$function$;

create trigger stock_movements_append_only
before update or delete on public.stock_movements
for each row execute function private.reject_stock_movement_change();

alter table public.suppliers enable row level security;
alter table public.parts enable row level security;
alter table public.part_costs enable row level security;
alter table public.stock_movements enable row level security;
alter table public.service_records enable row level security;
alter table public.service_parts enable row level security;
alter table private.stock_operations enable row level security;
alter table private.service_operations enable row level security;

revoke all on table public.suppliers, public.parts, public.part_costs,
  public.stock_movements, public.service_records, public.service_parts
  from anon, authenticated;
grant select on table public.suppliers, public.parts, public.stock_movements,
  public.service_records, public.service_parts, public.part_costs to authenticated;
revoke all on table private.stock_operations, private.service_operations from public, anon, authenticated;

create policy suppliers_read_permission
on public.suppliers for select to authenticated
using ((select private.has_permission('inventory.suppliers.read')));
create policy suppliers_admin_manage
on public.suppliers for all to authenticated
using ((select private.has_permission('inventory.suppliers.manage')))
with check ((select private.has_permission('inventory.suppliers.manage')));

create policy parts_read_permission
on public.parts for select to authenticated
using ((select private.has_permission('inventory.parts.read')));
create policy parts_admin_manage
on public.parts for all to authenticated
using ((select private.has_permission('inventory.parts.manage')))
with check ((select private.has_permission('inventory.parts.manage')));

create policy part_costs_read_admin
on public.part_costs for select to authenticated
using ((select private.has_permission('inventory.costs.read')));

create policy part_costs_insert_admin
on public.part_costs for insert to authenticated
with check ((select private.has_permission('inventory.parts.manage')));

create policy part_costs_update_admin
on public.part_costs for update to authenticated
using ((select private.has_permission('inventory.parts.manage')))
with check ((select private.has_permission('inventory.parts.manage')));

create policy part_costs_delete_admin
on public.part_costs for delete to authenticated
using ((select private.has_permission('inventory.parts.manage')));

create policy stock_movements_read_permission
on public.stock_movements for select to authenticated
using ((select private.has_permission('inventory.stock.read')));

create policy service_records_read_permission
on public.service_records for select to authenticated
using ((select private.has_permission('service_records.read')));

create policy service_parts_read_permission
on public.service_parts for select to authenticated
using ((select private.has_permission('service_records.read')));

revoke all on function private.set_updated_at() from public, anon, authenticated;
revoke all on function private.assert_permission(text) from public, anon, authenticated;
revoke all on function private.begin_service_operation(uuid, uuid, text, uuid, jsonb) from public, anon, authenticated;
revoke all on function private.replace_service_parts(uuid, jsonb, uuid, uuid, boolean, text) from public, anon, authenticated;
revoke all on function private.reject_stock_movement_change() from public, anon, authenticated;

revoke all on function public.save_part(uuid, text, text, text, text[], uuid, numeric, integer, numeric) from public, anon;
revoke all on function public.save_supplier(uuid, text, text, text, text, text, text, boolean) from public, anon;
revoke all on function public.record_stock_movement(uuid, text, integer, text, uuid) from public, anon;
revoke all on function public.create_service_record(uuid, text, text, text, text, smallint, text, text, jsonb) from public, anon;
revoke all on function public.update_service_record(uuid, uuid, text, text, text, text, smallint, text, text, jsonb) from public, anon;
revoke all on function public.confirm_service_record(uuid, uuid) from public, anon;
revoke all on function public.cancel_service_record(uuid, uuid, text) from public, anon;
revoke all on function public.get_inventory_valuation() from public, anon;

grant execute on function public.save_part(uuid, text, text, text, text[], uuid, numeric, integer, numeric) to authenticated;
grant execute on function public.save_supplier(uuid, text, text, text, text, text, text, boolean) to authenticated;
grant execute on function public.record_stock_movement(uuid, text, integer, text, uuid) to authenticated;
grant execute on function public.create_service_record(uuid, text, text, text, text, smallint, text, text, jsonb) to authenticated;
grant execute on function public.update_service_record(uuid, uuid, text, text, text, text, smallint, text, text, jsonb) to authenticated;
grant execute on function public.confirm_service_record(uuid, uuid) to authenticated;
grant execute on function public.cancel_service_record(uuid, uuid, text) to authenticated;
grant execute on function public.get_inventory_valuation() to authenticated;

commit;
