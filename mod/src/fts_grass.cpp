/* fts_grass.cpp — renderer de briznas GLES2 para el motor propio de FTS15.
 *
 * - Geometría:1 quad (2 triángulos) por brizna, dispersión fija en el área
 *   de cancha (76×112 m, mismas dimensiones que el motor WebGL de referencia).
 * - Instanciación: GL_EXT_draw_instanced + GL_EXT_instanced_arrays resueltos
 *   con eglGetProcAddress (el juego es GLES2 puro, sin VAOs core).
 * - MVP: la aporta el hook (fase2 la captura de glUniformMatrix4fv del juego;
 *   fase4 la manda el hook de eglSwapBuffers).
 * - Estado: guarda/restaura programa, VBO y atributos usados; no toca más.
 */
#include "fts_grass.h"

#include <GLES2/gl2.h>
#include <GLES2/gl2ext.h>
#include <EGL/egl.h>
#include <android/log.h>

/* Redefinición idéntica permitida en C++11: segura exista o no en gl2ext.h. */
typedef void (GL_APIENTRYP PFNGLDRAWARRAYSINSTANCEDEXTPROC)(GLenum mode, GLint first, GLsizei count, GLsizei primcount);
typedef void (GL_APIENTRYP PFNGLVERTEXATTRIBDIVISOREXTPROC)(GLuint index, GLuint divisor);

#include <cmath>
#include <cstring>
#include <cstdlib>
#include <vector>

#define LOGI(...) __android_log_print(ANDROID_LOG_INFO, "ftsgrass", __VA_ARGS__)
#define LOGE(...) __android_log_print(ANDROID_LOG_ERROR, "ftsgrass", __VA_ARGS__)

/* GLES2 no trae VAOs; el contexto real es ES3.2 (medido en el dispositivo),
   así que resolvemos glGenVertexArrays/glBindVertexArray por eglGetProcAddress. */
#ifndef GL_VERTEX_ARRAY_BINDING
#define GL_VERTEX_ARRAY_BINDING 0x85B5
#endif
typedef void (GL_APIENTRYP PFNGLGENVERTEXARRAYSPROC)(GLsizei n, GLuint *arrays);
typedef void (GL_APIENTRYP PFNGLBINDVERTEXARRAYPROC)(GLuint array);

namespace {

/* ---------------- estado ---------------- */
GLuint prog = 0, vbo = 0, instVbo = 0, ebo = 0, vao = 0;
GLint aPos = -1, aIPos = -1, aIRnd = -1;
GLint uMVP = -1, uTime = -1, uH = -1, uFlat = -1;
static int diagN = 0;
PFNGLDRAWELEMENTSINSTANCEDEXTPROC pDrawInst = nullptr;
PFNGLVERTEXATTRIBDIVISOREXTPROC pDivisor = nullptr;
PFNGLGENVERTEXARRAYSPROC pGenVA = nullptr;
PFNGLBINDVERTEXARRAYPROC pBindVA = nullptr;
bool ready = false, failed = false;
int nMax = 24000;
float density = 1.0f;
static float ctr[3] = {0, 0, 0}, ctrUp[3] = {0, 0, 0};
static bool ctrDirty = true;

/* dispersion determinista alrededor de (cx, cz) — semilla fija */
void rellenarInst(std::vector<GLfloat>& inst, float cx, float cz) {
    unsigned s = 1234567u;
    auto rnd = [&s]() {
        s = s * 1664525u + 1013904223u;
        return (s >> 8) * (1.0f / 16777216.0f);
    };
    for (int i = 0; i < nMax; i++) {
        float x = (rnd() - 0.5f) * 74.0f + cx;
        float z = (rnd() - 0.5f) * 110.0f + cz;
        float ph = rnd();
        float sc = 0.55f + rnd() * 0.9f;
        inst[i * 5 + 0] = x;
        inst[i * 5 + 1] = 0.01f;
        inst[i * 5 + 2] = z;
        inst[i * 5 + 3] = ph;
        inst[i * 5 + 4] = sc;
    }
}

/* ---------------- shaders ---------------- */
const char *VS =
    "attribute vec2 aPos;\n"          // esquina del quad (-w..w,0..1)
    "attribute vec3 iPos;\n"          // posición mundo de la brizna
    "attribute vec2 iRnd;\n"          // fase (0..1), escala (0..1)
    "uniform mat4 uMVP;\n"
    "uniform float uTime;\n"
    "uniform float uH;\n"
    "uniform mediump float uFlat;\n"
    "varying float vT;\n"
    "varying float vR;\n"
    "void main(){\n"
    "  float t = aPos.y;\n"           //0 base →1 punta
    "  float ph = iRnd.x * 6.2831853;\n"
    "  float sway = sin(uTime * 2.1 + ph) * (0.05 + 0.09 * iRnd.y) * t * t;\n"
    "  vec3 w = vec3(iPos.x + aPos.x + sway,\n"
    "                iPos.y + t * iRnd.y * uH,\n"
    "                iPos.z + t * 0.04 + sway * 0.35);\n"
    "  vT = t; vR = iRnd.x;\n"
    "  if (uFlat > 0.5) {\n"
    "    gl_Position = vec4(aPos.x, aPos.y, 0.0, 1.0);\n"
    "  } else {\n"
    "    gl_Position = uMVP * vec4(w, 1.0);\n"
    "  }\n"
    "}\n";

const char *FS =
    "precision mediump float;\n"
    "varying float vT;\n"
    "varying float vR;\n"
    "uniform mediump float uFlat;\n"
    "void main(){\n"
    "  vec3 base = vec3(0.055, 0.235, 0.048);\n"   // sombra (verde FTS15)
    "  vec3 tip  = vec3(0.165, 0.470, 0.130);\n"   // punta iluminada
    "  vec3 c = mix(base, tip, vT) * (0.82 + 0.34 * fract(vR * 7.31));\n"
    "  gl_FragColor = (uFlat > 0.5) ? vec4(0.0, 1.0, 0.35, 1.0) : vec4(c, 1.0);\n"
    "}\n";

GLuint comp(GLenum type, const char *src) {
    GLuint s = glCreateShader(type);
    glShaderSource(s, 1, &src, nullptr);
    glCompileShader(s);
    GLint ok = 0;
    glGetShaderiv(s, GL_COMPILE_STATUS, &ok);
    if (!ok) {
        char log[512];
        glGetShaderInfoLog(s, sizeof(log), nullptr, log);
        LOGE("shader: %s", log);
        glDeleteShader(s);
        return 0;
    }
    return s;
}

/* ---------------- init ---------------- */
int initImpl() {
    if (ready) return 0;
    if (failed) return -1;

    /* ES3+ trae instanciado en núcleo (glDrawElementsInstanced); fallback EXT
       para contextos ES2 puros. PowerVR ES3.2 no exporta la variante EXT. */
    pDrawInst = (PFNGLDRAWELEMENTSINSTANCEDEXTPROC)
        eglGetProcAddress("glDrawElementsInstanced");
    if (!pDrawInst)
        pDrawInst = (PFNGLDRAWELEMENTSINSTANCEDEXTPROC)
            eglGetProcAddress("glDrawElementsInstancedEXT");
    pDivisor = (PFNGLVERTEXATTRIBDIVISOREXTPROC)
        eglGetProcAddress("glVertexAttribDivisor");
    if (!pDivisor)
        pDivisor = (PFNGLVERTEXATTRIBDIVISOREXTPROC)
            eglGetProcAddress("glVertexAttribDivisorEXT");
    if (!pDrawInst || !pDivisor) {
        LOGE("instancing no disponible (ni núcleo ni EXT)");
        failed = true;
        return -5;
    }
    pGenVA = (PFNGLGENVERTEXARRAYSPROC)eglGetProcAddress("glGenVertexArrays");
    pBindVA = (PFNGLBINDVERTEXARRAYPROC)eglGetProcAddress("glBindVertexArray");
    if (!pGenVA || !pBindVA) {
        LOGE("VAO ES3 no disponible");
        failed = true;
        return -6;
    }

    GLuint vs = comp(GL_VERTEX_SHADER, VS);
    GLuint fs = comp(GL_FRAGMENT_SHADER, FS);
    if (!vs || !fs) { failed = true; return -3; }
    prog = glCreateProgram();
    glAttachShader(prog, vs);
    glAttachShader(prog, fs);
    glLinkProgram(prog);
    glDeleteShader(vs);
    glDeleteShader(fs);
    GLint ok = 0;
    glGetProgramiv(prog, GL_LINK_STATUS, &ok);
    if (!ok) {
        char log[512];
        glGetProgramInfoLog(prog, sizeof(log), nullptr, log);
        LOGE("link: %s", log);
        failed = true;
        return -4;
    }
    aPos  = glGetAttribLocation(prog, "aPos");
    aIPos = glGetAttribLocation(prog, "iPos");
    aIRnd = glGetAttribLocation(prog, "iRnd");
    uMVP  = glGetUniformLocation(prog, "uMVP");
    uTime = glGetUniformLocation(prog, "uTime");
    uH    = glGetUniformLocation(prog, "uH");
    uFlat = glGetUniformLocation(prog, "uFlat");

    /* quad de brizna: x -0.12..0.12 (30 cm — visible a60 m), y0..1 */
    const GLfloat quad[] = {-0.12f, 0.f,  0.12f, 0.f,  0.12f, 1.f,  -0.12f, 1.f};
    const GLuint idx[] = {0, 1, 2, 0, 2, 3};
    glGenBuffers(1, &vbo);
    glBindBuffer(GL_ARRAY_BUFFER, vbo);
    glBufferData(GL_ARRAY_BUFFER, sizeof(quad), quad, GL_STATIC_DRAW);
    glBindBuffer(GL_ARRAY_BUFFER, 0);
    glGenBuffers(1, &ebo);
    glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo);
    glBufferData(GL_ELEMENT_ARRAY_BUFFER, sizeof(idx), idx, GL_STATIC_DRAW);
    glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, 0);

    /* instancias: dispersión determinista (semilla fija) */
    std::vector<GLfloat> inst(nMax * 5);
    rellenarInst(inst, ctr[0], ctr[2]);
    ctrUp[0] = ctr[0]; ctrUp[2] = ctr[2]; ctrDirty = false;
    glGenBuffers(1, &instVbo);
    glBindBuffer(GL_ARRAY_BUFFER, instVbo);
    glBufferData(GL_ARRAY_BUFFER, inst.size() * sizeof(GLfloat), inst.data(), GL_STATIC_DRAW);
    glBindBuffer(GL_ARRAY_BUFFER, 0);

    ready = true;
    LOGI("listo: %d instancias max, EXT_draw_instanced ok", nMax);
    return 0;
}

}  // namespace

extern "C" {

FTS_API int fts_grass_init(void) { return initImpl(); }

FTS_API int fts_grass_version(void) { return 18; }

FTS_API void fts_grass_set_center(float x, float y, float z) {
    (void)y;
    float dx = x - ctr[0], dz = z - ctr[2];
    if (dx * dx + dz * dz > 1.0f) { ctr[0] = x; ctr[2] = z; ctrDirty = true; }
}

FTS_API void fts_grass_set_density(float d) {
    if (d < 0.f) d = 0.f;
    if (d > 1.f) d = 1.f;
    density = d;
}

FTS_API void fts_grass_shutdown(void) {
    if (vbo) glDeleteBuffers(1, &vbo);
    if (instVbo) glDeleteBuffers(1, &instVbo);
    if (prog) glDeleteProgram(prog);
    vbo = instVbo = prog = 0;
    ready = false;
}

FTS_API int fts_grass_render(const float *mvp, float time) {
    if (!mvp) return -2;
    if (!ready) {
        int ir = initImpl();
        if (ir != 0) return ir;
    }
    for (int gei = 0; gei < 8; gei++) if (glGetError() == GL_NO_ERROR) break;

    /* ---- v16: diagnostico en 1a llamada (estado heredado + sonda MVP) ---- */
    if (diagN == 0) {
        diagN = 1;
        GLboolean sc = glIsEnabled(GL_SCISSOR_TEST);
        GLint sb[4] = {0, 0, 0, 0};
        if (sc) glGetIntegerv(GL_SCISSOR_BOX, sb);
        GLboolean st = glIsEnabled(GL_STENCIL_TEST);
        GLboolean bl = glIsEnabled(GL_BLEND);
        GLboolean dp = glIsEnabled(GL_DEPTH_TEST);
        GLint vp[4] = {0, 0, 0, 0};
        glGetIntegerv(GL_VIEWPORT, vp);
        GLboolean cms[4];
        glGetBooleanv(GL_COLOR_WRITEMASK, cms);
        GLboolean dms = GL_TRUE;
        glGetBooleanv(GL_DEPTH_WRITEMASK, &dms);
        __android_log_print(ANDROID_LOG_INFO, "fts15",
            "STATE sciss=%d box=[%d,%d,%d,%d] sten=%d blend=%d depth=%d depthMask=%d colorMask=%d%d%d%d vp=[%d,%d,%d,%d]",
            sc ? 1 : 0, sb[0], sb[1], sb[2], sb[3], st ? 1 : 0, bl ? 1 : 0, dp ? 1 : 0,
            dms ? 1 : 0, cms[0] ? 1 : 0, cms[1] ? 1 : 0, cms[2] ? 1 : 0, cms[3] ? 1 : 0,
            vp[0], vp[1], vp[2], vp[3]);
        __android_log_print(ANDROID_LOG_INFO, "fts15",
            "RENDER locs uMVP=%d uTime=%d uH=%d uFlat=%d prog=%d", uMVP, uTime, uH, uFlat, prog);
        const float pts[4][3] = {{0,0,0},{0,1,0},{10.f,1.5f,60.f},{0,0.1f,20.f}};
        for (int i = 0; i < 4; i++) {
            float x = pts[i][0], y = pts[i][1], z = pts[i][2];
            float cx = mvp[0]*x + mvp[4]*y + mvp[8]*z  + mvp[12];
            float cy = mvp[1]*x + mvp[5]*y + mvp[9]*z  + mvp[13];
            float cz = mvp[2]*x + mvp[6]*y + mvp[10]*z + mvp[14];
            float cw = mvp[3]*x + mvp[7]*y + mvp[11]*z + mvp[15];
            const char* flag = "";
            if (cw > -1e-6f && cw < 1e-6f) flag = " DEGENERADO";
            else if (cw < 0) flag = " DETRAS-CAMARA";
            float iw = (cw > 1e-6f || cw < -1e-6f) ? 1.f / cw : 0.f;
            __android_log_print(ANDROID_LOG_INFO, "fts15",
                "PROBE (%.1f,%.1f,%.1f) -> ndc=(%.3f,%.3f,%.3f) w=%.2f%s",
                x, y, z, cx*iw, cy*iw, cz*iw, cw, flag);
        }
    }

    /* ---- guardar estado global; el VAO propio aísla TODO lo demás ---- */
    GLint prevProg = 0, prevArr = 0, prevVao = 0;
    glGetIntegerv(GL_CURRENT_PROGRAM, &prevProg);
    glGetIntegerv(GL_ARRAY_BUFFER_BINDING, &prevArr);
    glGetIntegerv(GL_VERTEX_ARRAY_BINDING, &prevVao);
    GLboolean cull = glIsEnabled(GL_CULL_FACE);
    GLboolean sciss = glIsEnabled(GL_SCISSOR_TEST);
    GLboolean sten = glIsEnabled(GL_STENCIL_TEST);
    GLboolean bld = glIsEnabled(GL_BLEND);
    GLboolean dep = glIsEnabled(GL_DEPTH_TEST);
    GLboolean cm[4];
    glGetBooleanv(GL_COLOR_WRITEMASK, cm);
    GLboolean dm = GL_TRUE;
    glGetBooleanv(GL_DEPTH_WRITEMASK, &dm);
    GLint prevFbo = 0;
    glGetIntegerv(GL_FRAMEBUFFER_BINDING, &prevFbo);

    if (!vao) pGenVA(1, &vao);
    pBindVA(vao);
    /* bloqueo: nada heredado del juego puede ocultar el dibujo */
    if (cull) glDisable(GL_CULL_FACE);
    if (sciss) glDisable(GL_SCISSOR_TEST);
    if (sten) glDisable(GL_STENCIL_TEST);
    if (bld) glDisable(GL_BLEND);
    glDisable(GL_DEPTH_TEST); /* v19: visibilidad primero, sin depth */
    if (!cm[0] || !cm[1] || !cm[2] || !cm[3]) glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
    if (!dm) glDepthMask(GL_TRUE);
    if (prevFbo) glBindFramebuffer(GL_FRAMEBUFFER, 0); /* v19: dibujar al buffer por defecto */

    glUseProgram(prog);
    glUniformMatrix4fv(uMVP, 1, GL_FALSE, mvp);
    glUniform1f(uTime, time);
    glUniform1f(uH, 0.16f + 0.16f * density);

    glBindBuffer(GL_ARRAY_BUFFER, vbo);
    glEnableVertexAttribArray(aPos);
    glVertexAttribPointer(aPos, 2, GL_FLOAT, GL_FALSE, 8, (const void *)0);

    glBindBuffer(GL_ARRAY_BUFFER, instVbo);
    if (ctrDirty) {
        static std::vector<GLfloat> inst2;
        inst2.resize(nMax * 5);
        rellenarInst(inst2, ctr[0], ctr[2]);
        glBufferSubData(GL_ARRAY_BUFFER, 0, inst2.size() * sizeof(GLfloat), inst2.data());
        ctrUp[0] = ctr[0]; ctrUp[2] = ctr[2]; ctrDirty = false;
    }
    glEnableVertexAttribArray(aIPos);
    glVertexAttribPointer(aIPos, 3, GL_FLOAT, GL_FALSE, 20, (const void *)0);
    pDivisor(aIPos, 1);
    glEnableVertexAttribArray(aIRnd);
    glVertexAttribPointer(aIRnd, 2, GL_FLOAT, GL_FALSE, 20, (const void *)12);
    pDivisor(aIRnd, 1);

    int n = (int)(nMax * density);
    if (n < 1) n = 1;
    glBindBuffer(GL_ELEMENT_ARRAY_BUFFER, ebo);
    pDrawInst(GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, nullptr, n);

    /* v16: overlay de calibracion con MATRIZ IDENTIDAD — rectangulo verde
       centro-superior en coordenadas de clip. Si NO se ve, el estado del
       juego lo tapa; si SÍ se ve, el problema es la matriz/posicion. */
    glUniform1f(uFlat, 1.0f);
    pDrawInst(GL_TRIANGLES, 6, GL_UNSIGNED_SHORT, nullptr, n);
    glUniform1f(uFlat, 0.0f);

    /* ---- restaurar ---- */
    pBindVA((GLuint)prevVao);
    glBindBuffer(GL_ARRAY_BUFFER, prevArr);
    glUseProgram(prevProg);
    if (cull) glEnable(GL_CULL_FACE);
    if (sciss) glEnable(GL_SCISSOR_TEST);
    if (sten) glEnable(GL_STENCIL_TEST);
    if (bld) glEnable(GL_BLEND);
    if (!dep) glDisable(GL_DEPTH_TEST);
    glColorMask(cm[0], cm[1], cm[2], cm[3]);
    glDepthMask(dm);
    if (prevFbo) glBindFramebuffer(GL_FRAMEBUFFER, prevFbo);
    return 0;
}

}  // extern "C"
