/*
 * inspeccion.js — fase2 del proyecto fts-grass (frida-gadget, sin root).
 *
 * Corre dentro del APK reempaquetado. Objetivos:
 *   1. Versión GL + extensiones del dispositivo (¿EXT_draw_instanced?).
 *   2. Capturar las primeras matrices de glUniformMatrix4fv (localizar la MVP).
 *   3. Confirmar el ciclo eglSwapBuffers del juego.
 *
 * Todo sale por logcat (tag: frida) — el usuario solo abre el juego.
 */
(function () {
  var log = function (m) { console.log("[fts15] " + m); };

  /* ---1. strings GL --- */
  try {
    var glGetString = Module.findExportByName(null, "glGetString");
    if (glGetString) {
      Interceptor.attach(glGetString, {
        onEnter: function (a) { this.n = a[0].toInt32(); },
        onLeave: function (r) {
          try {
            var s = r.readUtf8String();
            if (this.n === 0x1f00) log("VENDOR " + s);
            else if (this.n === 0x1f01) log("RENDERER " + s);
            else if (this.n === 0x1f02) log("VERSION " + s);
            else if (this.n === 0x1f03 && s) {
              var keep = s.split(" ").filter(function (e) {
                return /instanced|vertex_array_object|map_buffer/.test(e);
              });
              log("EXTS clave: " + (keep.join(" ") || "(ninguna)"));
            }
          } catch (e) {}
        }
      });
    }
  } catch (e) { log("glGetString: " + e); }

  /* ---2. matrices de MVP (máx.16) --- */
  var n = 0;
  try {
    var um = Module.findExportByName(null, "glUniformMatrix4fv");
    if (um) {
      Interceptor.attach(um, {
        onEnter: function (a) {
          if (n >= 16) return;
          n++;
          var loc = a[0].toInt32();
          var ptr = a[3];
          var v = [];
          for (var i = 0; i < 16; i++) v.push(ptr.add(i * 4).readFloat().toFixed(4));
          log("MAT #" + n + " loc=" + loc + " [" + v.join(",") + "]");
        }
      });
      log("hook glUniformMatrix4fv ok");
    } else log("glUniformMatrix4fv NO encontrado");
  } catch (e) { log("umhook: " + e); }

  /* ---3. swap --- */
  try {
    var sw = Module.findExportByName(null, "eglSwapBuffers");
    if (sw) {
      Interceptor.attach(sw, {
        onEnter: function () {
          if (n === 0) log("swap sin matrices todavía");
        }
      });
      log("hook eglSwapBuffers ok");
    }
  } catch (e) { log("swap: " + e); }

  log("inspeccion fts-grass activa (v0)");
})();
