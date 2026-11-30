# Aurora StreamKit (app para Windows)

## Instalar
Descarga `AuroraStreamKit-Setup-x.x.x.exe` desde la sección **Releases** del repositorio y ejecútalo.
Si vienes de la versión web, usa "Importar mi proyecto anterior…". En OBS usa http://localhost:3000/overlay

## Conectar sin bot (experimental)
1. En https://discord.com/developers/applications crea o abre tu aplicación.
2. En OAuth2 añade el redirect `http://localhost`, activa **Public Client** y guarda.
3. Abre Discord de escritorio, pega el **Application ID** en la app y pulsa **Conectar con Discord**.
4. Acepta la ventana de autorización de Discord.

Discord limita RPC: solo está pensado para el dueño de la aplicación y sus testers, o apps aprobadas.
Nunca se usa el Client Secret ni la contraseña. El permiso se guarda cifrado en el PC.
Usa **Pausar** antes de entrar a una conversación que no deba salir en el stream.

## Actualizaciones
La app busca versiones al abrir y cada 6 horas (o desde el icono de la bandeja > Buscar actualizaciones).
Puedes reiniciar en ese momento o instalar después, al elegir "Salir".

## Publicar una versión
Cada cambio de código en la rama `main` ejecuta GitHub Actions, que compila y publica la versión.
El repositorio debe ser público. Nunca subas `.env`, `config.json` ni la carpeta `data`.
