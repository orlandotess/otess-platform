@AGENTS.md

# Cómo subir cambios

`main` se publica automáticamente en producción (app.otesspr.com vía Vercel), así que:

- **Cambios que tocan dinero o cálculos** (nómina/payroll, timesheet y horas, retenciones, facturas, IVU, rentabilidad, tarifas, migraciones de base de datos): trabajar en una rama aparte y abrir un pull request contra `main`, para revisar la vista previa de Vercel antes de publicar. Unirlo a `main` solo cuando el usuario lo pida.
- **Cambios pequeños** (textos, traducciones, diseño/estilos, documentación): se pueden subir directo a `main`.
- Si hay duda sobre en qué grupo cae un cambio, usar rama y pull request.
