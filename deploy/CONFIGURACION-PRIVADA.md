# Configuración privada

Usa `.env.example` para configurar una instalación nueva. Guarda las
credenciales reales en el entorno privado, fuera de Git.

Para instalar en otro equipo:

1. Instala Node.js 20 o posterior y ejecuta `npm ci`.
2. Para un proyecto nuevo, copia `.env.example` a `.env` y completa su identidad
   y las integraciones necesarias. Si trasladas la misma instalación, usa su
   `.env` privado.
3. Coloca las claves JSON de Google en las rutas indicadas por
   `GOOGLE_APPLICATION_CREDENTIALS`, `WAREHOUSE_GOOGLE_APPLICATION_CREDENTIALS`
   y, si se configura por separado, `GOOGLE_SHEETS_CREDENTIALS`. Ajusta estas
   rutas al nuevo equipo; no copies las claves al repositorio.
4. Conserva separados los permisos de lectura de BigQuery y los de su escritor.
   La hoja de Google Sheets debe estar compartida con la identidad que la usa.
5. Ejecuta `npm run build`, inicia el servidor con `npm start` y comprueba las
   conexiones con `npm run status:panel`.

El archivo de credenciales exportado localmente contiene datos privados y no se
sube al repositorio. La contraseña IMAP permanece en el entorno local. El MCP
expone únicamente lectura de metadatos de correo.

Consulta el README para configurar las cargas de BigQuery y la actualización de
Sheets. En Linux, `deploy/systemd/` contiene un temporizador opcional que se
puede adaptar al horario de la instalación.
