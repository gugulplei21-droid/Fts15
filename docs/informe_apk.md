# Informe de arquitectura — FTS15 + hooks

**Fecha:** 2026-11-30
**Fuente:** APK de la Release `apk` del repo `gugulplei21-droid/Fts15` (`com.firsttouchgames.fts15.apk`, 51,075,133 bytes), procesado en GitHub Actions dentro del propio workflow.
**Run verificado:** #46468258106 · commit `d11a303` · rama `arena/8f27f583-fts15` · conclusión: success.

---

## 1. ABIs que trae el APK

| ABI | Librerías | Tamaño |
|---|---|---|
| `armeabi-v7a` | 1 (`libFTS15.so`) | 6.85 MiB |
| `x86` | 1 (`libFTS15.so`) | 8.00 MiB |

**No existe `arm64-v8a`.** El juego es de 32 bits; en un dispositivo arm64 corre por la vía de compatibilidad 32-bit.

## 2. Datos de `libFTS15.so` (armeabi-v7a)

| Dato | Valor |
|---|---|
| Arquitectura | ARM 32-bit, **EABI5** |
| Punto flotante | **softfp** (`e_flags = 0x05000202`) |
| Tamaño | 7,179,908 bytes |
| sha256 | `5cba7b90d8815f25f54c18774e77ae19f12e5e695de2b8c8035118b6ea72e19b` |
| Símbolos en `.dynsym` | 18,469 |

`lib/x86/libFTS15.so` — 8,386,636 bytes — sha256 `a052f1b78c1f98de2489b060c24e8594726eef4ec6e8cfb49defe21fbb0b2a38`.

Que sea softfp confirma que la compilación de los hooks debe seguir con el clang de NDK por defecto (`-mfloat-abi=softfp`); nunca `hard`.

## 3. Verificación de los prólogos que usan los hooks

Los hooks propios copian las dos primeras instrucciones de cada función a un trampolín. Si el prólogo cambia, el hook debe abortar (no parchear). Comprobado contra el binario real:

| Función | Dirección | Words reales | Esperado por el hook | Veredicto |
|---|---|---|---|---|
| `CFEPanel::AddComponent` | `0x001f80e4` | `e92d48f0` `e24dd018` | `e92d48f0` `e24dd018` | ✅ coincide |
| `CDataBase::LoadPlayers` | `0x001aef6c` | `e92d4bf0` `e24ddf86` | `e92d4bf0` `e24ddf86` | ✅ coincide |
| `CDataBase::LoadTeams` | `0x001aecb8` | `e92d4ff0` `e24ddf89` | `e92d4ff0` `e24ddf89` | ✅ coincide |

Ninguno está en Thumb (bit 0 del símbolo a 0), así que el esquema ARM32 actual es el correcto. **Esto vale para este APK concreto**: si se actualiza el juego, hay que volver a correr el informe antes de dar el hook por bueno.

## 4. Elección de librería de hooks

- **Ahora: hook inline ARM32 propio.** Correcto para este caso: un solo target, un solo ABI, prólogos estables, cero dependencias y builds reproducibles sin red.
- **Cambiaría a ShadowHook** si el APK se actualiza a menudo o si algún día aparece arm64/Thumb: relocaliza instrucciones y evita mantener trampolines a mano.
- **Frida solo como herramienta de investigación** en el dispositivo (confirmar prototipos y offsets), nunca como dependencia del APK entregado.

## 5. Límites operativos del agente (para planear entregas)

| Límite | Valor |
|---|---|
| Subida a Drive por archivo | 100 MB |
| Descarga desde Drive por archivo | 100 MB |
| Artefactos de Actions (descarga directa) | **no accesible desde el sandbox** (`*.blob.core.windows.net`, `release-assets.githubusercontent.com` bloqueados) |
| APK generado por el workflow | 50,339,554 bytes → se baja desde la página del run, no desde el agente |
| Crear repositorios nuevos en GitHub | **bloqueado**: `POST /user/repos` → 403 "Resource not accessible by integration" |

## 6. Estado del repositorio

- Tamaño en GitHub: 96 KB (sin binarios).
- Se añadió `.gitignore` para que `.so`, `.apk`, `work/` y keystores no entren a git.
- Se añadió `tools/inspect_apk.py`: lee el APK y los ELF con Python puro (sin `readelf`, sin `apktool`) y deja el informe como anotación del run.
- El workflow ahora hace `actions/checkout` (antes no traía el repo y cualquier script externo fallaba) y publica `informe_apk.txt` como artefacto.
