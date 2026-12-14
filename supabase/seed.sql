-- Semilla para desarrollo local (`supabase start` / `supabase db reset`).
-- Crea la organización inicial y un usuario de prueba listo para iniciar sesión en local.
-- NO ejecutar estas credenciales de prueba en entornos productivos (ver docs/PENDIENTES_NUBE.md).

insert into public.organizations (name, slug)
values ('Organización Piloto', 'organizacion-inicial')
on conflict (slug) do nothing;

do $$
declare
  v_org_id uuid;
  v_user_id uuid := '00000000-0000-4000-8000-000000000001';
  v_email text := 'piloto@vial.local';
  v_password text := 'Piloto2026!';
begin
  select id into v_org_id
  from public.organizations
  where slug = 'organizacion-inicial';

  if not exists (select 1 from auth.users where id = v_user_id or email = v_email) then
    insert into auth.users (
      instance_id,
      id,
      aud,
      role,
      email,
      encrypted_password,
      email_confirmed_at,
      raw_app_meta_data,
      raw_user_meta_data,
      created_at,
      updated_at,
      confirmation_token,
      email_change,
      email_change_token_new,
      recovery_token
    )
    values (
      '00000000-0000-0000-0000-000000000000',
      v_user_id,
      'authenticated',
      'authenticated',
      v_email,
      extensions.crypt(v_password, extensions.gen_salt('bf')),
      now(),
      '{"provider":"email","providers":["email"]}'::jsonb,
      '{"full_name":"Usuario Piloto Local"}'::jsonb,
      now(),
      now(),
      '',
      '',
      '',
      ''
    );
  else
    select id into v_user_id
    from auth.users
    where email = v_email
    limit 1;
  end if;

  insert into auth.identities (
    id,
    user_id,
    provider_id,
    identity_data,
    provider,
    last_sign_in_at,
    created_at,
    updated_at
  )
  values (
    v_user_id,
    v_user_id,
    v_user_id::text,
    jsonb_build_object(
      'sub', v_user_id::text,
      'email', v_email,
      'email_verified', true
    ),
    'email',
    now(),
    now(),
    now()
  )
  on conflict (provider_id, provider) do nothing;

  insert into public.organization_members (org_id, user_id, role)
  values (v_org_id, v_user_id, 'admin')
  on conflict (org_id, user_id) do nothing;

  -- Usuario lector del comitente (solo para pruebas locales de RLS Hito 2.6)
  declare
    v_client_id uuid := '00000000-0000-4000-8000-000000000002';
    v_client_email text := 'comitente@vial.local';
    v_client_pass text := 'Comitente2026!';
  begin
    if not exists (select 1 from auth.users where id = v_client_id or email = v_client_email) then
      insert into auth.users (
        instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
        raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
        confirmation_token, email_change, email_change_token_new, recovery_token
      )
      values (
        '00000000-0000-0000-0000-000000000000', v_client_id, 'authenticated', 'authenticated',
        v_client_email, extensions.crypt(v_client_pass, extensions.gen_salt('bf')), now(),
        '{"provider":"email","providers":["email"]}'::jsonb,
        '{"full_name":"Lector del Comitente Local"}'::jsonb,
        now(), now(), '', '', '', ''
      );
    else
      select id into v_client_id from auth.users where email = v_client_email limit 1;
    end if;

    insert into auth.identities (
      id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
    )
    values (
      v_client_id, v_client_id, v_client_id::text,
      jsonb_build_object('sub', v_client_id::text, 'email', v_client_email, 'email_verified', true),
      'email', now(), now(), now()
    )
    on conflict (provider_id, provider) do nothing;

    insert into public.organization_members (org_id, user_id, role)
    values (v_org_id, v_client_id, 'client_reader')
    on conflict (org_id, user_id) do nothing;
  end;

  -- Operador e ingeniero (validador): pruebas E2E (web/e2e) y pruebas manuales por rol.
  declare
    v_extra record;
    v_extra_id uuid;
  begin
    for v_extra in
      select * from (values
        ('00000000-0000-4000-8000-000000000003'::uuid, 'operador@vial.local', 'Operador2026!', 'Operador Local', 'operator'),
        ('00000000-0000-4000-8000-000000000004'::uuid, 'ingeniero@vial.local', 'Ingeniero2026!', 'Ingeniera Local', 'validator')
      ) as t(id, email, pass, full_name, role)
    loop
      v_extra_id := v_extra.id;
      if not exists (select 1 from auth.users where id = v_extra.id or email = v_extra.email) then
        insert into auth.users (
          instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
          confirmation_token, email_change, email_change_token_new, recovery_token
        )
        values (
          '00000000-0000-0000-0000-000000000000', v_extra.id, 'authenticated', 'authenticated',
          v_extra.email, extensions.crypt(v_extra.pass, extensions.gen_salt('bf')), now(),
          '{"provider":"email","providers":["email"]}'::jsonb,
          jsonb_build_object('full_name', v_extra.full_name),
          now(), now(), '', '', '', ''
        );
      else
        select id into v_extra_id from auth.users where email = v_extra.email limit 1;
      end if;

      insert into auth.identities (
        id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at
      )
      values (
        v_extra_id, v_extra_id, v_extra_id::text,
        jsonb_build_object('sub', v_extra_id::text, 'email', v_extra.email, 'email_verified', true),
        'email', now(), now(), now()
      )
      on conflict (provider_id, provider) do nothing;

      insert into public.organization_members (org_id, user_id, role)
      values (v_org_id, v_extra_id, v_extra.role)
      on conflict (org_id, user_id) do nothing;
    end loop;
  end;
end;
$$;
