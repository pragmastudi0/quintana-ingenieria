-- Semilla inicial para la Etapa 1.
-- Cuando definas el nombre definitivo de la organización y crees tu usuario en Supabase Auth,
-- podés actualizar el nombre y vincular el usuario en `public.organization_members`.

insert into public.organizations (name, slug)
values ('Organización Piloto', 'organizacion-inicial')
on conflict (slug) do nothing;

-- Ejemplo para vincular un usuario ya creado en Authentication -> Users:
-- insert into public.organization_members (org_id, user_id, role)
-- select o.id, u.id, 'admin'
-- from public.organizations o
-- cross join auth.users u
-- where o.slug = 'organizacion-inicial'
--   and u.email = 'tu-email@empresa.com'
-- on conflict do nothing;
