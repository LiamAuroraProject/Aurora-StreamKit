# Aurora StreamKit (app para Windows)

## Instalar
Descarga `AuroraStreamKit-Setup-x.x.x.exe` desde la sección **Releases** del repositorio y ejecútalo.
Si vienes de la versión web, usa "Importar mi proyecto anterior…". En OBS usa http://localhost:3000/overlay

## Seguimiento automático
Solo se necesita el token. El bot sigue por los canales de voz a la cuenta dueña de la aplicación del bot
(si pertenece a un equipo, al dueño del equipo). Debe estar invitado en el servidor con permiso para
ver el canal y conectarse. Usa **Pausar** antes de entrar a una conversación que no deba salir en el stream.
La pausa se mantiene aunque reinicies la app.

## Actualizaciones
La app busca versiones al abrir y cada 6 horas (o desde el icono de la bandeja > Buscar actualizaciones).
Puedes reiniciar en ese momento o instalar después, al elegir "Salir".

## Publicar una versión
Cada cambio de código en la rama `main` ejecuta GitHub Actions, que compila y publica la versión.
El repositorio debe ser público. Nunca subas `.env`, `config.json` ni la carpeta `data`.
