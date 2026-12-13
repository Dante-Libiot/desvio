-- Desvío: esquema de Supabase.
-- Pégalo completo en Supabase > SQL Editor > New query y presiona Run.
-- Cada usuario solo puede ver y modificar sus propias filas (Row Level Security).

create table if not exists public.perfiles (
  id uuid primary key references auth.users (id) on delete cascade,
  q_preferido real not null default 0.01 check (q_preferido > 0 and q_preferido <= 0.2),
  creado timestamptz not null default now()
);

create table if not exists public.lugares (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  nombre text not null check (char_length(nombre) between 1 and 80),
  tipo text not null default 'otro' check (tipo in ('casa', 'bodega', 'trabajo', 'otro')),
  lon double precision not null check (lon between -71.5 and -70.0),
  lat double precision not null check (lat between -34.2 and -32.8),
  creado timestamptz not null default now()
);

create table if not exists public.recorridos (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  q real not null,
  paradas jsonb not null,                 -- [[lon, lat], ...]
  min_rapida real not null,
  min_segura real not null,
  criticos_rapida integer not null,
  criticos_segura integer not null,
  creado timestamptz not null default now()
);

create index if not exists lugares_user_idx on public.lugares (user_id);
create index if not exists recorridos_user_idx on public.recorridos (user_id, creado desc);

alter table public.perfiles enable row level security;
alter table public.lugares enable row level security;
alter table public.recorridos enable row level security;

drop policy if exists "perfil propio" on public.perfiles;
create policy "perfil propio" on public.perfiles
  for all to authenticated using ((select auth.uid()) = id) with check ((select auth.uid()) = id);

drop policy if exists "lugares propios" on public.lugares;
create policy "lugares propios" on public.lugares
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

drop policy if exists "recorridos propios" on public.recorridos;
create policy "recorridos propios" on public.recorridos
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Crea el perfil automáticamente cuando alguien se registra.
create or replace function public.crear_perfil()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.perfiles (id) values (new.id) on conflict (id) do nothing;
  return new;
end;
$$;

revoke execute on function public.crear_perfil() from public, anon, authenticated;

drop trigger if exists al_registrarse on auth.users;
create trigger al_registrarse after insert on auth.users
  for each row execute function public.crear_perfil();
