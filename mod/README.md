# fts-grass — briznas nativas para FTS15 (APK)

Proyecto de modding: una librería nativa (`libftsgrass.so`) que dibuja **briznas de
pasto instanciadas** encima del frame del juego, enganchada al render loop.

## Fases

| # | Fase | Estado |
|---|---|---|
| 1 | Scaffold + build NDK en Actions (`grass-build.yml`) | ✅ `libftsgrass.so` v7a/arm64 en artefacto |
| 2 | APK de inspección (`grass-inspect.yml`): frida-gadget en modo script → escribe `/sdcard/fts15_inspeccion.txt` | ✅ pipeline listo (workflow_dispatch) |
| 3 | Renderer con MVP real del juego + prueba visual en el teléfono | ⏳ (usa el log de la fase2) |
| 4 | Hook definitivo con **Dobby** dentro de la lib (sin Frida) + `System.loadLibrary` inyectado con apktool | ⏳ |

Firma estable: `mod/keys/inspect.p12` (pass `fts15mod`) — siempre la misma,
así se actualiza encima sin desinstalar.

## Estructura

```
mod/
├── README.md
├── CMakeLists.txt          # NDK (armeabi-v7a + arm64-v8a)
├── src/
│   ├── fts_grass.h         # API C (init/render/density)
│   ├── fts_grass.cpp       # renderer GLES2 + EXT_draw_instanced
│   └── jni_bridge.cpp      # JNI_OnLoad (para fase4)
└── frida/
    └── inspeccion.js       # script de la fase2 (gadget)
```

## API

```c
int  fts_grass_init(void);                       // compila shaders, crea VBOs (una vez)
void fts_grass_render(const float* mvp, float t); // dibuja con la MVP del juego
void fts_grass_set_density(float d01);
```

El renderer **no toca el estado GL del juego más allá del mínimo** (programa,
atributos, VBO) y restaura el programa anterior. Usa `EXT_draw_instanced`
(resuelto con `eglGetProcAddress`); si el dispositivo no lo tiene, no dibuja
y avisa por logcat (`tag: ftsgrass`).

## Build

Actions → workflow **grass-build** → artefacto `libftsgrass.so`
(`armeabi-v7a` para tu APK — es32-bit — y `arm64-v8a` por si se porta).

Local (con NDK instalado):

```bash
cmake -S mod -B build/v7 \
  -DCMAKE_TOOLCHAIN_FILE=$ANDROID_NDK/build/cmake/android.toolchain.cmake \
  -DANDROID_ABI=armeabi-v7a -DANDROID_PLATFORM=android-21
cmake --build build/v7 -j
```

## Notas de arquitectura (regla 2)

- APK destino: **`armeabi-v7a` (Thumb-2)**, sin arm64.
- Fase2: **frida-gadget** empaquetado (inspección, sin root).
- Fase4: **Dobby** para el hook final de `eglSwapBuffers` (soporta Thumb arm32,
  maduro, un solo CMake). Si solo fueran imports de libEGL se valoraría *bhook* (PLT).
