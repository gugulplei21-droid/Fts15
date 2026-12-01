/*
 * inspeccion.js — fase2 fts-grass (frida-gadget en modo script, sin root).
 *
 * Corre dentro del APK reempaquetado. Escribe TODO a /sdcard/fts15_inspeccion.txt
 * (y por logcat con tag frida). Los hooks se reintenta cada segundo porque
 * libGLESv2/libEGL todavía no están cargados cuando el gadget arranca.
 */
(function () {
  var OUT = "/sdcard/fts15_inspeccion.txt";
  var matrixCount = 0;
  var hooked = { str: false, mat: false, swap: false };

  function out(s) {
    console.log("[fts15] " + s);
    try {
      Java.perform(function () {
        try {
          var W = Java.use("java.io.FileWriter");
          var f = W.$new(OUT, true);
          f.write(s + "\n");
          f.close();
        } catch (e) {}
      });
    } catch (e) {}
  }

  function findExp(name) {
    try { if (Module.findGlobalExportByName) return Module.findGlobalExportByName(name); } catch (e) {}
    try { return Module.findExportByName(null, name); } catch (e) {}
    try { return Module.getExportByName(null, name); } catch (e) {}
    return null;
  }

  /* info del dispositivo (una vez) */
  try {
    Java.perform(function () {
      try {
        var B = Java.use("android.os.Build");
        var V = Java.use("android.os.Build$VERSION");
        out("DEVICE " + B.MANUFACTURER.value + " " + B.MODEL.value +
            " android=" + V.RELEASE.value + " sdk=" + V.SDK_INT.value);
      } catch (e) { out("device err " + e); }
    });
  } catch (e) {}

  function tryHooks() {
    /* ---1. glGetString: versión y extensiones GL --- */
    if (!hooked.str) {
      var p1 = findExp("glGetString");
      if (p1) {
        hooked.str = true;
        Interceptor.attach(p1, {
          onEnter: function (a) { this.n = a[0].toInt32(); },
          onLeave: function (r) {
            try {
              var s = r.readUtf8String();
              if (this.n === 0x1f00) out("GL_VENDOR " + s);
              else if (this.n === 0x1f01) out("GL_RENDERER " + s);
              else if (this.n === 0x1f02) out("GL_VERSION " + s);
              else if (this.n === 0x1f03 && s) {
                var all = s.split(" ");
                var key = all.filter(function (e) {
                  return /instanced|vertex_array_object|map_buffer|multi_draw/.test(e);
                });
                out("GL_EXT_KEYS (" + key.length + "): " + key.join(" "));
                out("GL_EXT_TOTAL " + all.length);
              }
            } catch (e) {}
          }
        });
        out("hook glGetString OK");
      }
    }

    /* ---2. matrices glUniformMatrix4fv (candidatas a MVP, máx.20) --- */
    if (!hooked.mat) {
      var p2 = findExp("glUniformMatrix4fv");
      if (p2) {
        hooked.mat = true;
        Interceptor.attach(p2, {
          onEnter: function (a) {
            if (matrixCount >= 20) return;
            matrixCount++;
            var loc = a[0].toInt32();
            var ptr = a[3];
            var v = [];
            for (var i = 0; i < 16; i++) v.push(ptr.add(i * 4).readFloat().toFixed(4));
            out("MAT #" + matrixCount + " loc=" + loc + " [" + v.join(",") + "]");
          }
        });
        out("hook glUniformMatrix4fv OK");
      }
    }

    /* ---3. eglSwapBuffers: presente (puede venir por dlsym) --- */
    if (!hooked.swap) {
      var p3 = findExp("eglSwapBuffers");
      if (p3) {
        hooked.swap = true;
        Interceptor.attach(p3, {
          onEnter: function () {
            if (matrixCount === 0) out("swap sin matrices todavia");
            else if (this._n === undefined) { this._n = 0; }
          }
        });
        out("hook eglSwapBuffers OK");
      }
    }

    if (hooked.str && hooked.mat && hooked.swap) {
      out(">>> hooks completos, jugando un rato y mandame el archivo <<<");
      clearInterval(timer);
    }
  }

  out("inspeccion fts-grass v1 activa (reintentos on)");
  var timer = setInterval(tryHooks, 1000);
  tryHooks();
})();
