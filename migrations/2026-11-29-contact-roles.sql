-- Cargo y roles de los contactos del cliente.
--
--   job_title  → texto libre: lo que la persona es en su empresa
--                ("IT Manager", "Office Manager"…). Solo informativo.
--   roles      → lo que la persona hace para OTESS. Lista fija, puede tener
--                varios. La app los usa para sugerir destinatarios:
--                  decisor      → propuestas, estimados y órdenes de cambio
--                  facturacion  → facturas y recordatorios de pago
--                  tecnico      → boletos y reportes de servicio
--                  acceso       → abre/coordina la visita al sitio
--                  emergencias  → se le llama fuera de horario
--
-- "Principal" sigue siendo client_contacts.is_primary (no es un rol).
-- Las políticas RLS existentes de client_contacts cubren las columnas nuevas.
--
-- Safe to re-run.

alter table client_contacts add column if not exists job_title text;
alter table client_contacts add column if not exists roles text[] not null default '{}';

alter table client_contacts drop constraint if exists client_contacts_roles_check;
alter table client_contacts add constraint client_contacts_roles_check
  check (roles <@ array['decisor', 'facturacion', 'tecnico', 'acceso', 'emergencias']::text[]);

-- Búsqueda global: que "IT Manager" encuentre al contacto. La columna generada
-- no se puede alterar, así que se recrea (el índice cae con ella).
alter table client_contacts drop column if exists search_vector;
alter table client_contacts add column search_vector tsvector
  generated always as (
    to_tsvector('spanish', coalesce(name, '') || ' ' || coalesce(job_title, '') || ' ' || coalesce(email, '') || ' ' || coalesce(phone, ''))
  ) stored;
create index if not exists client_contacts_search_vector_idx on client_contacts using gin (search_vector);
