# Adaptar el motor WebGL2 a FTS15 — qué es posible y qué no

**Fecha:** 2026-11-30 · **Estado:** motor adaptado y probado; la conexión con el juego depende de un dato que falta.

---

## 1. El dato que cambia todo: FTS15 no es un juego web

Medido en el APK real de la Release `apk` (58 758 199 B de contenido; ver `docs/informe_apk.md`):

| Hecho | Evidencia |
|---|---|
| El bucle del juego está dentro de `libFTS15.so` | 18 469 símbolos en `.dynsym` (`CFEPanel`, `CDataBase`, `CFEScreen`…), todo C++ nativo |
| **No hay WebView en el APK** | 0 entradas `assets/**/*.html`; nada que cargue `file:///android_asset` |
| Es 32-bit ARM | `armeabi-v7a` (EABI5/softfp) + `x86`. Sin `arm64-v8a` |

Traducción: **un `<canvas>` WebGL no puede dibujar dentro del render del juego**. El
juego escribe píxeles en su propio contexto GL nativo; una página HTML sólo puede
pintar **encima**, en su propia `View` (WebView) o en un `SurfaceView` superpuesto.

## 2. Las tres vías reales (y qué cuesta cada una)

### Vía A — WebView superpuesta *(lo que ya está listo)*
El HTML se pinta en una `WebView` encima del juego; el nativo le empuja el estado
(posiciones, balón, clima) y el pasto reacciona.

- ✅ Ya implementado: `web3d/src/adapter_android.java` + `web3d/src/bridge.js`.
- ✅ El pasto se ve y es tu motor exacto.
- ❌ Necesita **poner o pausar el dibujado nativo del campo** debajo; si no, se ven
  las dos cosas mezcladas (el pasto del juego y el pasto WebGL).
- ❌ Coste: una superficie GL más en un móvil de 32 bits. El gobernador de FPS de tu
  motor ya recorta resolución y pasto, así que es asumible en un menú o en una
  cinemática, arriesgado en partido completo.
- ❌ Requiere editar smali (como ya haces con `menuhook`).

### Vía B — trasladar el shader a ES 2.0 y pintarlo desde `libFTS15`
El pasto es geometría instanciada: pediría `GLES3` (`glDrawElementsInstanced`,
`#version 300 es`). El juego hoy usa ES 2.0 (no hay `libGLESv3` referenciada en el
binario). Para llevarlo al render nativo habría que **reescribir el instanciado con
atributos por vértice o con `glVertexAttribDivisor` de la extensión
`ANGLE_instanced_arrays`**, y engancharse al `eglSwapBuffers` del juego.

- ✅ Sin coste de segunda superficie; el pasto sería parte de la escena.
- ❌ Es un port, no una adaptación: se pierde el "no tocar los shaders".
- ❌ Necesita un hook en el momento de dibujo (`CFEScreen::Render` o similar) cuyos
  símbolos todavía no están verificados.

### Vía C — motor independiente (standalone)
El HTML como visor del campo para replays, editor de tácticas o menú a pantalla
completa. Cero riesgo, cero hooks.

- ✅ Se puede entregar hoy mismo (ya está compilado y probado).
- ❌ No es "el motor de FTS": es una vista paralela.

---

## 2-bis. Lo que dijo el informe ampliado (run #46504465660, `lib/armeabi-v7a`)

### El juego **ya dibuja su propio pasto**

```
_Z14FEBU_DrawPitchffffjj            _ZN9CGfxPitch6RenderEv
_ZN9CGfxPitch11RenderGrassEv  <--  _ZN9CGfxPitch13RenderPatternEi
_ZN9CGfxPitch10RenderWearEi         _ZN8CFEPitch6RenderEv
```

`CGfxPitch::RenderGrass()` existe y es el punto exacto donde el juego pinta la hierba.
Ese es el gancho natural de la vía B, y `CGfxPitch::Render()` el sitio para la vía A.

### Banderas globales de dibujo: `dlsym` directo, **sin hooks**

Son datos exportados (`STT_OBJECT`, tamaño 1 = `bool`). Con `dlsym` basta para apagarlas:

| Símbolo | Dirección | Uso |
|---|---|---|
| `GFXRENDER_bRenderPitch` | `0x006cd874` | **apaga el campo nativo** (y su pasto) |
| `GFXRENDER_bRenderPlayers` | `0x006cd875` | |
| `GFXRENDER_bRenderBall` | `0x006cd877` | |
| `GFXRENDER_bRenderEnv` | `0x006cd878` | |
| `GFXRENDER_bRenderGoals` | `0x006cd87a` | |
| `GFXRENDER_bRenderStadium` | `0x006cd87d` | |
| `GFXRENDER_bRenderSky` | `0x006cd87f` | |
| `GFXRENDER_bRenderHUD` | `0x006cd882` | |
| `GFXRENDER_bRenderWeather` | `0x006cd884` | |

> Las direcciones cambian con cada versión del APK: **resolver siempre por nombre**
> (`dlsym(h, "GFXRENDER_bRenderPitch")`), nunca por offset fijo.

### GL: ES2 dominante — la vía B necesita reescribir el pasto

| Imports GL/EGL en `libFTS15.so` | 79 |
|---|---|
| De familia ES2 (`glDrawArrays`, `glDrawElements`, `glUseProgram`…) | **78** |
| De ES3 (instanciado / VAO) | **1** |
| Vulkan | 0 |

Tu motor usa `#version 300 es`, `gl_InstanceID` y enteros sin signo: **eso no existe en
ES2**. Portarlo al contexto del juego significa reescribir el instanciado (atributos por
vértice, o `ANGLE_instanced_arrays` + GLSL 1.00). Es un port, no una copia.

### Plan revisado

| Paso | Qué | Riesgo |
|---|---|---|
| 1 | WebView con el motor + `GFXRENDER_bRenderPitch = false` por `dlsym` | Bajo: un booleano exportado, reversible |
| 2 | Si el campo nativo se oculta limpio, añadir cámara del juego a la escena web | Medio: hay que pasar `GFXCAMERA_mProjMatrix`/`mViewMatrix` (también exportadas) |
| 3 | Sólo si hace falta rendimiento: reescribir el pasto en ES2 y hookear `CGfxPitch::RenderGrass` | Alto: port completo |

**`GFXCAMERA_mProjMatrix`, `GFXCAMERA_mViewMatrix`, `GFXCAMERA_vPos`, `GFXCAMERA_fFOV`
también están exportadas** (datos, no funciones): la cámara del juego se puede leer con
`dlsym` sin ningún hook, que era el otro bloqueo de la vía A.

Fragmento listo para pegar en `menuhook.cpp`, dentro de `setup()`:

```cpp
static bool* g_renderPitch = nullptr;
g_renderPitch = (bool*)dlsym(h, "GFXRENDER_bRenderPitch");
if (g_renderPitch) { *g_renderPitch = false; LOG("campo nativo apagado"); }
// volver a encender: *g_renderPitch = true;
```

## 3. Lo que ya está hecho y probado

| Pieza | Estado |
|---|---|
| `web3d/dist/fts15_webgl.html` | 42 040 B, un archivo, sin red, sin Cloudflare. 3 draw calls para 1 000 000 de ramilletes |
| Shaders | Los 8 (`GV/GF/PV/PF/RV/RF/SPV/SPF`) byte por byte; `build.py` aborta si se desincronizan |
| `src/bridge.js` | Valida y recorta el estado, suaviza actores, dispara partículas, **devuelve el control a la demo si el juego calla** |
| Pruebas | 11/11 en verde con `node --test` (saneado, teletransporte, impactos, modos, shaders en el bundle) |
| `src/adapter_android.java` | Esqueleto de WebView + `@JavascriptInterface`. **No compilado**: aquí no hay SDK/Android |
| Protección | `RenderProcessGone` no tumba la app; sin WebGL2 muestra mensaje en vez de pantalla negra |

Dos fallos reales corregidos durante las pruebas:

1. Si el juego mandaba estado sin `intro`, la simulación interna seguía viva y los
   actores temblaban → ahora el primer estado apaga la simulación.
2. La inyección de Cloudflare que traía el HTML guardado (1 114 B, un `iframe`
   oculto que carga `challenge-platform`) se eliminó: dentro del APK sólo habría
   generado un fallo de red silencioso.

## 4. Lo que falta para la vía A

1. ~~Saber cómo se dibuja el campo~~ → **resuelto**: `CGfxPitch::Render` y la bandera
   `GFXRENDER_bRenderPitch`.
2. ~~Los símbolos de render~~ → **resueltos** por el informe ampliado (ver 2-bis). El
   informe completo vive en `docs/informes/informe_apk_ultimo.txt` del repo y se
   regenera en cada corrida del workflow.

   Alternativa sin descargar nada: subir a Drive el `informe_apk.txt` completo del
   run, o correr el workflow ampliado que lista los símbolos `CFEScreen*`.
3. **Probar en dispositivo**: aquí no hay ni SDK ni móvil; el adaptador es un
   esqueleto.

## 5. Recomendación

Empezar por la **vía C** para validar el pasto en el móvil real (abrir el HTML en el
navegador del teléfono, que es exactamente el mismo bundle), y en paralelo cerrar el
punto 4.1. La vía A sólo tiene sentido si el campo del juego se puede ocultar limpio;
si no, se verá doble.

Librería de hooks para este trabajo: **el hook ARM32 propio que ya usas** basta para
el `eglSwapBuffers` (símbolo de `libEGL`, hook de import: ahí **Dobby o ShadowHook
son mejores** que un trampolín casero, porque es una función de PLT y hay que
redirigir la GOT, no el prólogo). Para leer estado en pruebas, **Frida** sigue siendo
lo más rápido; no va en la entrega.
