-- Categorías de gastos: alinear la base de datos con la app.
--
-- La app ofrecía parking, equipos y meals, pero expenses_category_check solo
-- aceptaba las 6 originales, así que el INSERT fallaba y el formulario no
-- hacía nada (el error no se mostraba). Se agrega también 'suscripciones'.
--
-- recurring_expenses no tiene CHECK de categoría; no hace falta tocarla.

alter table public.expenses drop constraint if exists expenses_category_check;
alter table public.expenses add constraint expenses_category_check
  check (category in (
    'materiales', 'gasolina', 'herramientas', 'subcontratista', 'oficina',
    'parking', 'equipos', 'meals', 'suscripciones', 'otro'
  ));
