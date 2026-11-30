# Almacenamiento vía rclone (OneDrive · MEGA · multi)

Ruta genérica para crear carpetas y subir archivos **sin esperar trámites de
aprobación**, usando [rclone](https://rclone.org/) dentro de GitHub Actions.

Por qué así: este entorno solo puede hablar con GitHub/npm/PyPI (egress
bloqueado para el resto), y no existen conectores nativos de OneDrive/MEGA en
Arena. El runner de GitHub Actions sí alcanza todos los destinos → rclone corre
allí; tu única tarea es generar una configuración en **tu** computadora y
pegarla como secreto.

| Servicio | ¿rclone lo soporta? | Espacio gratis | Trámite previo |
|---|---|---|---|
| **OneDrive** | ✅ Tier 1 | 5 GB | **Ninguno** — usa el Client ID compartido de rclone (`client_id` vacío) |
| **MEGA** | ✅ Tier 2 | 20 GB | Ninguno — pero pide email+contraseña |
| MediaFire | ❌ sin backend ([issue #1748](https://github.com/rclone/rclone/issues/1748) cerrada) | 10 GB | — |
| TeraBox | ❌ sin backend oficial (ver `terabox/`) | 1 TB | — |
| Dropbox / Google Drive | ✅ pero **no hace falta**: ya hay conector nativo en Arena | 2 GB / 15 GB | — |

---

## OneDrive (5 GB) — receta

En **tu** computadora:

```bash
# 1) Instalar rclone (Windows: winget install rclone · macOS: brew install rclone)
rclone version

# 2) Configurar
rclone config
#    n  → New remote
#    nombre: od
#    Storage: onedrive
#    client_id:        (Enter — vacío)
#    client_secret:    (Enter — vacío)
#    Edit advanced config: n
#    Use web browser?: y  → inicia sesión con tu cuenta Microsoft
#    Drive: elige "OneDrive Personal or Business"
#    Keep this remote?: y
```

## MEGA (20 GB) — receta

```bash
# 0) IMPORTANTE: entra primero a mega.nz en tu navegador e inicia sesión
#    (sin esto, rclone falla: las llaves de cifrado aún no existen)
rclone config
#    n  → New remote
#    nombre: mg
#    Storage: mega
#    user:    tu email
#    password: tu contraseña (mejor SOLO letras/números — las especiales
#               suelen romper el login de rclone)
#    Keep this remote?: y
```

## Publicar la configuración como secreto

1. Abre tu archivo de configuración:
   - Linux/macOS: `~/.config/rclone/rclone.conf`
   - Windows: `%APPDATA%\rclone\rclone.conf`
2. Copia el bloque completo (varios bloques pueden ir juntos):

   ```ini
   [od]
   type = onedrive
   token = {"access_token":"...","refresh_token":"...",...}
   ```

3. Pégalo como secreto **`RCLONE_REMOTE`** en:
   <https://github.com/gugulplei21-droid/Fts15/settings/secrets/actions>
   → *New repository secret* → Name: `RCLONE_REMOTE`, Secret: el bloque.

> OneDrive guarda un **token OAuth** (no tu contraseña). MEGA guarda email +
> contraseña **ofuscada** (`rclone obscure`) — usa una contraseña dedicada si
> te preocupa.

## Ejecutar

Workflow **«Almacenamiento · rclone»** (`storage.yml`):

| Input | Default | Uso |
|---|---|---|
| `folder` | `Fts Mods Ricos` | Carpeta a crear en la raíz |
| `remote` | vacío | Sección `[nombre]` a usar si pegaste varios remotos |

Pasos del job: detectar config → instalar rclone → `rclone mkdir` →
`rclone lsd` (listado de raíz como confirmación, también va al *summary*).

Sin el secreto, el run **falla explicando las recetas** (patrón igual que los
workflows de TeraBox).

## Caveats de MEGA (los documenta rclone)

- **Bloqueos por uso intensivo**: rclone «loguea» en cada comando; ráfagas
  largas (p. ej. 90 comandos seguidos) bloquean el remoto ~1 semana. Con
  `mkdir` + `lsd` (2 comandos con `sleep 3` entre ellos) no hay problema.
- Contraseñas con caracteres especiales a veces fallan en rclone aunque
  funcionen en la web.
- Sin soporte de tiempos de modificación ni hashes.

## Relación con TeraBox

rclone **no** resuelve TeraBox: no existe backend oficial y el PR estancado
exige las mismas credenciales de la API oficial de TeraBox. Para TeraBox sigue
válido lo de [`terabox/README.md`](../terabox/README.md) (OAuth oficial o
cookie `ndus`).
