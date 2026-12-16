-- Trabajos: estado nuevo "standby" (Standby).
--
-- Trabajo en pausa: ya empezó o estaba programado, pero está detenido. Va entre
-- 'in_progress' y 'completed'. La app lo cuenta como activo en la lista de
-- Trabajos.
--
-- jobs.status es el enum job_status; solo se añade un valor, las filas
-- existentes no cambian. Correr ANTES de desplegar: sin esto, escoger Standby
-- falla al guardar.
--
-- Tier: no cambia acceso.
--
-- Safe to re-run.

alter type job_status add value if not exists 'standby' before 'completed';
