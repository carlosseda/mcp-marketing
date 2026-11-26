# Puesta en marcha de un proyecto

Esta es una base reutilizable de Marketing MCP. No incluye credenciales,
cuentas conectadas, datos de clientes ni un despliegue activo.

Para una implantación completa, empieza por la
[guía para un negocio y otra IA](docs/IMPLEMENTACION-EN-UN-NEGOCIO.md).
Incluye las fases, las pruebas y el formato de estado para continuar el trabajo.

1. Sigue la instalación y las comprobaciones del [README](README.md).
2. Crea tu propio `.env` desde `.env.example` y configura la identidad del proyecto.
3. Añade únicamente las integraciones que necesites, con cuentas del proyecto nuevo.
4. Revisa el contrato de eventos y de reservas en [docs/ADAPTING.md](docs/ADAPTING.md).
5. Verifica cada cuenta con una lectura real antes de confiar en sus resultados.
6. Para producción, adapta dominio, certificados, usuarios y rutas de `deploy/`.

Los recursos MCP usan `marketing://`. La sincronización y las escrituras
opcionales están desactivadas inicialmente. No se presupone ningún proveedor
conectado ni una base de datos de reservas determinada.

La suite usa adaptadores y datos ficticios. Compilar y pasar las pruebas no
verifica credenciales, permisos, cuotas ni acceso a servicios externos.
