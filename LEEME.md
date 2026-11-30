# Aurora StreamKit (app para Windows)

## Instalar
Descarga `AuroraStreamKit-Setup-x.x.x.exe` desde la sección **Releases** del repositorio y ejecútalo.
Si vienes de la versión web, usa "Importar mi proyecto anterior…". En OBS usa http://localhost:3000/overlay

## Actualizaciones
La app busca versiones al abrir y cada 6 horas (o desde el icono de la bandeja > Buscar actualizaciones).
Puedes reiniciar en ese momento o instalar después, al elegir "Salir".

## Publicar una versión
Cada cambio de código en la rama `main` ejecuta GitHub Actions, que compila y publica la versión.
El repositorio debe ser público. Nunca subas `.env`, `config.json` ni la carpeta `data`.
