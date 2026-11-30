# TeraBox · Prueba de conexión

Conexión a tu cuenta de **TeraBox** para usarla como almacenamiento de
proyectos: validación de sesión, creación de carpetas y (más adelante)
subida de archivos.

> ⚠️ **No existe conector nativo de TeraBox.** Se usa la API *web no
> oficial* con tu cookie de sesión `ndus` (mismo enfoque que proyectos
> abiertos como `terabox-remote-gallery`). Quien tenga esa cookie tiene
> acceso a tu cuenta: guárdala como un secreto, nunca en git ni en chat.

## 1. Obtener la cookie `ndus`

1. Abre <https://www.terabox.com/login> e inicia sesión con tu cuenta.
2. Pulsa **F12** → pestaña **Application** (Chrome) o **Storage** (Firefox).
3. En **Cookies** → `https://www.terabox.com` → busca **`ndus`**.
4. Copia su **valor** (no el nombre).

## 2. Dónde pegarla

### Opción A — Secret de GitHub (recomendada, la uso yo desde aquí)

1. Abre: <https://github.com/gugulplei21-droid/Fts15/settings/secrets/actions>
2. **New repository secret**
   - **Name:** `TERABOX_NDUS`
   - **Secret:** *valor de la cookie `ndus`*
3. Aviso: mi token de GitHub **no puede crear secretos por API**
   (probado: HTTP 403), así que ese paso lo haces tú en la web (30 s).
4. Cuando exista el secreto, el workflow
   [`.github/workflows/terabox.yml`](../.github/workflows/terabox.yml)
   valida la sesión y crea la carpeta **`Fts Mods Ricos`** en la raíz.

### Opción B — Script local en tu máquina

```bash
export TERABOX_NDUS='valor_de_ndus'      # o: echo 'valor' > .terabox_ndus
python3 terabox/terabox_tool.py check    # valida sesión + cuota + raíz
python3 terabox/terabox_tool.py mkdir     # crea /Fts Mods Ricos
python3 terabox/terabox_tool.py ls /      # confirma en la raíz
```

El archivo `.terabox_ndus` ya está en `.gitignore`.

## 3. Comandos

| Comando | Qué hace |
|---|---|
| `check` | Valida cookie (`jsToken`/`bdstoken`), cuota y lista la raíz |
| `mkdir [RUTA]` | Crea la carpeta (por defecto `/Fts Mods Ricos`); idempotente |
| `ls [RUTA]` | Lista un directorio |

Sin dependencias externas (solo la biblioteca estándar de Python 3).

## 4. Errores frecuentes

| Salida | Causa / solución |
|---|---|
| `errno -6` / HTML de login | Cookie inválida o expirada → recópiala de terabox.com |
| `Falta la cookie ndus` | Define `TERABOX_NDUS` o crea `.terabox_ndus` |
| `No se pudo alcanzar …` | Este sandbox no tiene salida a terabox.com → usa la Opción A (GitHub Actions) o ejecuta en tu máquina |

## 5. Sobre el entorno del agente

- Sandbox de Arena → **bloqueado** hacia `*.terabox.com` (solo puede
  salir a GitHub/PyPI/npm). Verificado con `curl`.
- GitHub Actions → **sí** alcanza terabox.com (lo comprueba el paso
  *«El runner alcanza terabox.com»* del workflow).

Es decir: la conexión se ejecuta desde el workflow de GitHub con tu
secreto, o localmente con tu cookie — nunca desde el sandbox directo.
