-- AutoTO account storage v1
-- Run in Supabase SQL Editor after creating the project.
-- One private snapshot per authenticated user. Optimistic revision checks
-- prevent one device from silently overwriting another device's newer data.

create table if not exists public.garage_snapshots (
  user_id uuid primary key references auth.users(id) on delete cascade,
  payload jsonb not null default '{}'::jsonb
    check (jsonb_typeof(payload) = 'object'),
  revision bigint not null default 1 check (revision > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.garage_snapshots enable row level security;

drop policy if exists "Users can read their own AutoTO snapshot"
  on public.garage_snapshots;
create policy "Users can read their own AutoTO snapshot"
  on public.garage_snapshots
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can delete their own AutoTO snapshot"
  on public.garage_snapshots;
create policy "Users can delete their own AutoTO snapshot"
  on public.garage_snapshots
  for delete
  to authenticated
  using (auth.uid() = user_id);

revoke all on public.garage_snapshots from anon;
revoke insert, update on public.garage_snapshots from authenticated;
grant select, delete on public.garage_snapshots to authenticated;

create or replace function public.save_my_garage_snapshot(
  p_payload jsonb,
  p_expected_revision bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_current_revision bigint;
  v_current_payload jsonb;
  v_updated_at timestamptz;
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '28000';
  end if;

  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    raise exception 'Payload must be a JSON object' using errcode = '22023';
  end if;

  if p_expected_revision is null or p_expected_revision < 0 then
    raise exception 'Invalid expected revision' using errcode = '22023';
  end if;

  -- Serialize first-time writes too, when there is not yet a row to lock.
  perform pg_advisory_xact_lock(
    hashtextextended(v_user_id::text, 0)
  );

  select revision, payload
    into v_current_revision, v_current_payload
    from public.garage_snapshots
    where user_id = v_user_id
    for update;

  if not found then
    if p_expected_revision <> 0 then
      return jsonb_build_object(
        'ok', false,
        'conflict', true,
        'revision', 0,
        'payload', null
      );
    end if;

    insert into public.garage_snapshots (user_id, payload, revision)
      values (v_user_id, p_payload, 1)
      returning updated_at into v_updated_at;

    return jsonb_build_object(
      'ok', true,
      'conflict', false,
      'revision', 1,
      'updated_at', v_updated_at
    );
  end if;

  if v_current_revision <> p_expected_revision then
    return jsonb_build_object(
      'ok', false,
      'conflict', true,
      'revision', v_current_revision,
      'payload', v_current_payload
    );
  end if;

  update public.garage_snapshots
    set payload = p_payload,
        revision = v_current_revision + 1,
        updated_at = now()
    where user_id = v_user_id
    returning updated_at into v_updated_at;

  return jsonb_build_object(
    'ok', true,
    'conflict', false,
    'revision', v_current_revision + 1,
    'updated_at', v_updated_at
  );
end;
$$;

revoke all on function public.save_my_garage_snapshot(jsonb, bigint)
  from public, anon;
grant execute on function public.save_my_garage_snapshot(jsonb, bigint)
  to authenticated;
