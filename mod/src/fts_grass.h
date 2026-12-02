#pragma once
/* API C de libftsgrass — briznas instanciadas para FTS15 */
#include <jni.h>

#if defined(__GNUC__)
#define FTS_API __attribute__((visibility("default")))
#else
#define FTS_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

/* Compila shaders y crea buffers. idempotente. 0 = ok, -1 = error GL. */
FTS_API int fts_grass_init(void);

/* Dibuja las briznas con la matriz MVP del juego (column-major,16 floats).
   time en segundos (animación de viento). Seguro llamar sin init.
   Devuelve:0 ok dibujado · -2 sin mvp · -3 shader · -4 link ·
   -5 sin instanciado · -6 sin VAO · -1 genérico */
FTS_API int fts_grass_render(const float *mvp, float time);
FTS_API int fts_grass_version(void);
FTS_API void fts_grass_set_center(float x, float y, float z);

/* Densidad0..1 (recorta instancias activas). */
FTS_API void fts_grass_set_density(float d);

FTS_API void fts_grass_shutdown(void);

#ifdef __cplusplus
}
#endif
