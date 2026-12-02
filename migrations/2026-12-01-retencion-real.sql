-- Retención real de una semana de nómina.
--
-- La app calcula la retención sola (10% después de los primeros $500 del año,
-- ver lib/payrollRetention.js). Pero a veces lo que de verdad se retuvo fue
-- otra cosa: p. ej. pagos hechos fuera del sistema que se entregaron completos
-- sin retener. El 480.6SP tiene que reflejar lo que se retuvo de verdad, no lo
-- que la app habría calculado.
--
--   retention_override → null: la app calcula la retención como siempre.
--                        un monto (incluido 0): esa es la retención real de
--                        la semana y reemplaza el cálculo automático.
--
-- La exención de los $500 se sigue consumiendo con el bruto de la semana, con
-- o sin este campo: lo que cambia es cuánto se retuvo, no cuánto se pagó.
-- Las políticas RLS existentes de payroll_adjustments cubren la columna nueva.

alter table payroll_adjustments
  add column if not exists retention_override numeric
  check (retention_override is null or retention_override >= 0);
