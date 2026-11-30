# TeraBox · Conexión a tu cuenta

Dos caminos para usar tu TeraBox como almacenamiento de proyectos:

| | **A) OAuth oficial** (elegido) | **B) Cookie `ndus`** (alternativa) |
|---|---|---|
| API | Open Platform documentada | Web no oficial |
| Credenciales | `client_id` + `client_secret` + `private_secret` (las da TeraBox) | Cookie de sesión `ndus` |
| Solicitud | Formulario de ventas → aprobación manual | Inmediata |
| Scripts | [`terabox_oauth.py`](terabox_oauth.py) | [`terabox_tool.py`](terabox_tool.py) |
| Workflow | [`terabox.yml`](../.github/workflows/terabox.yml) (dual: OAuth o ndus) | idem (el workflow detecta la vía) |

> ⚠️ El sandbox del agente **no tiene salida** a `*.terabox.com` (verificado
> con `curl`): todo se ejecuta desde **GitHub Actions** o desde **tu máquina**.

---

## A) Ruta oficial — OAuth (Open Platform)

### A.1 Solicitar credenciales (paso que depende de ti)

No hay portal self-service: TeraBox aprueba cada aplicación manualmente.

1. Abre el formulario oficial:
   **<https://www.terabox.com/integrations/contact-us?from=0>**
2. Rellena:
   - **Services requested**: *Product integration with TeraBox API*
   - Nombre, email de trabajo, empresa, posición…
   - En **Information**, algo breve como:
     > Personal project: I want to use the TeraBox Open API from my own
     > automation to store files (create folders and upload). Non-commercial.
3. Te responderán con:
   - **client_id** (AppKey)
   - **client_secret** (SecretKey)
   - **private_secret** (para firmar `sign = md5(client_id_timestamp_client_secret_private_secret)`)
   - La **carpeta exacta asignada** a tu aplicación (p. ej.
     `/From: Other Applications/MiApp-`) — *no la inventes, la asignan ellos*.

> Realista: es revisión humana; puede tardar días. (Proyectos como rclone
> han reportado respuestas lentas o ninguna.)

### A.2 Guardar las credenciales (4 secretos de GitHub)

<https://github.com/gugulplei21-droid/Fts15/settings/secrets/actions> →
**New repository secret** (×4):

| Name | Valor |
|---|---|
| `TERABOX_CLIENT_ID` | client_id |
| `TERABOX_CLIENT_SECRET` | client_secret |
| `TERABOX_PRIVATE_SECRET` | private_secret |
| `TERABOX_APP_FOLDER` | carpeta asignada (no es secreta, pero así queda junta) |

### A.3 Ejecutar la prueba

Con los secretos guardados, relanza el workflow
**«TeraBox · conexión»** (o haz push a `terabox/`):

1. El runner pide un `device_code` y publica el QR como artefacto
   **`terabox-qr`** (`terabox_qr.png`).
2. **Escanea el QR con la app TeraBox** (caduca ≈ 5 min).
3. El workflow recibe el `access_token` (2 días) + `refresh_token` (30 días),
   consulta cuota y intenta crear **`Fts Mods Ricos`**.
4. Confirma con el listado de la raíz del espacio.

En local es lo mismo:

```bash
export TERABOX_CLIENT_ID=... TERABOX_CLIENT_SECRET=... TERABOX_PRIVATE_SECRET=...
export TERABOX_APP_FOLDER='/From: Other Applications/...'   # cuando la asignen
python3 terabox/terabox_oauth.py auth     # pide QR → escanea → guarda tokens
python3 terabox/terabox_oauth.py check
python3 terabox/terabox_oauth.py mkdir    # crea "Fts Mods Ricos"
python3 terabox/terabox_oauth.py ls
```

### A.4 Letra pequeña (léela)

1. **La API oficial solo opera dentro de la carpeta asignada por TeraBox**
   (`TERABOX_APP_FOLDER`). En tu nube verás algo así como
   *From: Other Applications / MiApp-* → dentro de ahí vive
   `Fts Mods Ricos`. No existe forma documentada de salir a la raíz absoluta
   de la cuenta: es el sandbox que TeraBox da a cada aplicación.
2. **Crear carpetas no está documentado** en la API oficial (ni siquiera
   proyectos como TBox Drive lo implementan). El script lo intenta con
   `isdir=1` (*best-effort*); si TeraBox lo rechaza, créala tú en la web/app
   (10 segundos) y el resto —subidas, listado— funcionará igual dentro de ella.
3. `access_token` dura **2 días**; `refresh_token` **30 días** y es de un solo
   uso (cada refresh emite uno nuevo — el script lo gestiona solo).

---

## B) Ruta alternativa — cookie `ndus` (ya construida)

Si necesitas algo **funcionando hoy** mientras TeraBox responde:

1. Inicia sesión en <https://www.terabox.com/login> → **F12** →
   **Application** → **Cookies** → `www.terabox.com` → copia **`ndus`**.
2. Guárdala como secreto `TERABOX_NDUS`
   (<https://github.com/gugulplei21-droid/Fts15/settings/secrets/actions>)
   o localmente en `TERABOX_NDUS` / `.terabox_ndus` (en `.gitignore`).
3. Ejecuta:

```bash
python3 terabox/terabox_tool.py check     # valida sesión, cuota, raíz
python3 terabox/terabox_tool.py mkdir     # crea /Fts Mods Ricos (raíz real)
python3 terabox/terabox_tool.py ls /
```

Ventaja: crea la carpeta en la **raíz real** de tu cuenta. Inconveniente:
API no oficial (puede cambiar) y la cookie equivale a tu sesión completa.

---

## Comandos de referencia

### `terabox_oauth.py` (oficial)

| Comando | Qué hace |
|---|---|
| `device` | Pide `device_code` y guarda `terabox_qr.png` |
| `wait` | Espera el escaneo → guarda tokens en `.terabox_oauth.json` |
| `auth` | `device` + `wait` (local) |
| `check` | tokeninfo + cuota + usuario + listado de la raíz |
| `mkdir [nombre]` | Crea carpeta (por defecto `Fts Mods Ricos`) — best-effort |
| `ls [subdir]` | Lista la raíz del espacio o una subcarpeta |
| `refresh` | Renueva el `access_token` |

### `terabox_tool.py` (cookie `ndus`)

| Comando | Qué hace |
|---|---|
| `check` | Valida cookie, tokens, cuota y raíz |
| `mkdir [ruta]` | Crea la carpeta (idempotente) |
| `ls [ruta]` | Lista un directorio |

Ambos: Python 3 stdlib, sin dependencias. Los tokens/cookies **nunca** se
imprimen en logs ni se commitean (`.gitignore` los excluye).
