/*
 * inspeccion.js v2 — fase2 fts-grass (frida-gadget modo script).
 * Diagnóstico visible: TOAST al arrancar + toast con éxito/error de escritura.
 * Escribe a /sdcard/fts15_inspeccion.txt y /sdcard/Download/fts15_inspeccion.txt.
 * Hooks con reintento cada1s (libGL aún no cargada al arrancar el gadget).
 */
(function () {
  var OUT1 = "/sdcard/fts15_inspeccion.txt";
  var OUT2 = "/sdcard/Download/fts15_inspeccion.txt";
  var OUT3 = "/sdcard/fts15_resumen.txt";
  var O_APPEND = 0x441; /* ARM generic: O_WRONLY|O_CREAT|O_APPEND */
  var O_TRUNC = 0x241;  /* ARM generic: O_WRONLY|O_CREAT|O_TRUNC */
  var matrixCount = 0;
  var hooked = { str: false, mat: false, swap: false, v4: false, draw: false };
  var avisado = false;
  var escribio = false;
  var clave = [];
  var mvpCand = null;
  var v4Count = 0;
  var lastInsp = 0;
  var lastProg = -1;

  function toast(msg) {
    console.log("[fts15][toast] " + msg);
    try {
      Java.scheduleOnMainThread(function () {
        try {
          var AT = Java.use("android.app.ActivityThread");
          var ctx = AT.currentApplication();
          if (!ctx) { console.log("[fts15] ctx nulo"); return; }
          var T = Java.use("android.widget.Toast");
          T.makeText(ctx.getApplicationContext(), msg, T.LENGTH_SHORT.value).show();
        } catch (e) { console.log("[fts15] toast-err " + e); }
      });
    } catch (e) { console.log("[fts15] toast-post-err " + e); }
  }

  function write1(path, content) {
    try {
      Java.perform(function () {
        var W = Java.use("java.io.FileWriter");
        var f = W.$new(path, true);
        f.write(content);
        f.close();
      });
      return null;
    } catch (e) { return String(e); }
  }

  /* logger nativo → logcat tag fts15i (visible con cualquier lector) */
  var alw = null;
  try {
    var lp = findExpRaw("__android_log_write");
    if (lp) alw = new NativeFunction(lp, "int", ["int", "pointer", "pointer"]);
  } catch (e) {}
  function nlog(s) {
    if (!alw) return;
    try { alw(3, Memory.allocUtf8String("fts15i"), Memory.allocUtf8String(s)); } catch (e) {}
  }

  /* escritura NATIVA vía libc (sin Java, sin puente): open/write/close */
  function nwrite(path, msg, flags) {
    try {
      var openP = findExpRaw("open");
      var writeP = findExpRaw("write");
      var closeP = findExpRaw("close");
      if (!openP || !writeP || !closeP) return "no-libc";
      var open = new NativeFunction(openP, "int", ["pointer", "int", "int"]);
      var write = new NativeFunction(writeP, "int", ["int", "pointer", "int"]);
      var closeF = new NativeFunction(closeP, "int", ["int"]);
      var fd = open(Memory.allocUtf8String(path), flags === undefined ? O_APPEND : flags, 420);
      if (fd < 0) return "fd=" + fd;
      var s = msg + "\n";
      write(fd, Memory.allocUtf8String(s), s.length);
      closeF(fd);
      return null;
    } catch (e) { return String(e); }
  }

  function out(s) {
    console.log("[fts15] " + s);
    nlog(s);
    if (/^(DEVICE|GL_|MVP-|PROG|V4FV|hook |>>>|inspeccion)/.test(s) && clave.length < 120) clave.push(s);
    var en = nwrite(OUT1, s);
    var en2 = nwrite(OUT2, s);
    var okN = (en === null || en2 === null);
    var ej = null;
    if (!okN) ej = write1(OUT1, s + "\n") || write1(OUT2, s + "\n");
    if (!avisado) {
      avisado = true;
      if (okN) toast("fts-inspect: log OK");
      else if (ej === null) toast("fts-inspect: log OK (java)");
      else toast("fts-inspect ERR n=" + en + " j=" + ej);
    }
  }

  function findExpRaw(name) {
    try { if (Module.findGlobalExportByName) return Module.findGlobalExportByName(name); } catch (e) {}
    try { return Module.findExportByName(null, name); } catch (e) {}
    try { return Module.getExportByName(null, name); } catch (e) {}
    return null;
  }
  var findExp = findExpRaw;

  toast("fts-inspect: script activo");
  nlog("script v3 arrancando");

  /* info del dispositivo vía propiedades de sistema (sin Java) */
  function prop(name) {
    try {
      var gp = findExpRaw("__system_property_get");
      if (!gp) return "?";
      var g = new NativeFunction(gp, "int", ["pointer", "pointer"]);
      var buf = Memory.alloc(92);
      g(Memory.allocUtf8String(name), buf);
      return buf.readCString() || "?";
    } catch (e) { return "?"; }
  }
  out("DEVICE " + prop("ro.product.manufacturer") + " " + prop("ro.product.model") +
      " sdk=" + prop("ro.build.version.sdk") + " soc=" + prop("ro.board.platform"));

  function tryHooks() {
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
    if (!hooked.mat) {
      var p2 = findExp("glUniformMatrix4fv");
      if (p2) {
        hooked.mat = true;
        Interceptor.attach(p2, {
          onEnter: function (a) {
            if (matrixCount >= 60) return;
            matrixCount++;
            var loc = a[0].toInt32();
            var ptr = a[3];
            var v = [], f = [];
            for (var i = 0; i < 16; i++) { var x = ptr.add(i * 4).readFloat(); f.push(x); v.push(x.toFixed(4)); }
            /* perspectiva real: [11]=-1, [15]=1, [0] = f/aspect razonable */
            var persp = Math.abs(f[11] + 1) < 0.001 && Math.abs(f[15] - 1) < 0.001 && Math.abs(f[0]) > 0.05 && Math.abs(f[0]) < 10;
            if (persp) {
              mvpCand = { loc: loc, m: f };
              out("MVP-CAND loc=" + loc + " [" + v.join(",") + "]");
            } else if (matrixCount <= 24) {
              out("MAT #" + matrixCount + " loc=" + loc + " [" + v.join(",") + "]");
            }
          }
        });
        out("hook glUniformMatrix4fv OK");
      }
    }
    if (!hooked.swap) {
      var p3 = findExp("eglSwapBuffers");
      if (p3) {
        hooked.swap = true;
        Interceptor.attach(p3, {
          onEnter: function () {
            if (matrixCount === 0 && v4Count === 0) out("swap sin matrices todavia");
          }
        });
        out("hook eglSwapBuffers OK");
      }
    }

    /* glUniform4fv con count=4 = matriz subida como4 columnas */
    if (!hooked.v4) {
      var p4 = findExp("glUniform4fv");
      if (p4) {
        hooked.v4 = true;
        Interceptor.attach(p4, {
          onEnter: function (a) {
            if (v4Count >= 40) return;
            var cnt = a[1].toInt32();
            if (cnt !== 4) return;
            v4Count++;
            var loc = a[0].toInt32();
            var ptr = a[2];
            var f = [], v = [];
            for (var i = 0; i < 16; i++) { var x = ptr.add(i * 4).readFloat(); f.push(x); v.push(x.toFixed(4)); }
            var persp = Math.abs(f[11] + 1) < 0.001 && Math.abs(f[15] - 1) < 0.001 && Math.abs(f[0]) > 0.05 && Math.abs(f[0]) < 10;
            if (persp) { mvpCand = { loc: loc, m: f }; out("MVP-4FV loc=" + loc + " [" + v.join(",") + "]"); }
            else if (v4Count <= 12) out("V4FV #" + v4Count + " loc=" + loc + " [" + v.join(",") + "]");
          }
        });
        out("hook glUniform4fv OK");
      }
    }

    /* inspección en el dibujado: uniforms MAT4 de cada programa (glGetUniformfv) */
    if (!hooked.draw && hooked.str) {
      var pE = findExp("glDrawElements");
      var pA = findExp("glDrawArrays");
      if (pE && pA) {
        hooked.draw = true;
        var gi = new NativeFunction(findExpRaw("glGetIntegerv"), "void", ["int", "pointer"]);
        var gpv = new NativeFunction(findExpRaw("glGetProgramiv"), "void", ["int", "int", "pointer"]);
        var gau = new NativeFunction(findExpRaw("glGetActiveUniform"), "void", ["int", "int", "int", "pointer", "pointer", "pointer", "pointer"]);
        var ggl = new NativeFunction(findExpRaw("glGetUniformLocation"), "int", ["int", "pointer"]);
        var guf = new NativeFunction(findExpRaw("glGetUniformfv"), "void", ["int", "int", "pointer"]);
        var insp = function () {
          var now = Date.now();
          if (now - lastInsp < 500) return;
          try {
            var pbuf = Memory.alloc(4);
            gi(0x8b5d, pbuf); /* GL_CURRENT_PROGRAM */
            var prog = pbuf.readU32();
            if (prog === 0 || prog === lastProg) return;
            lastInsp = now; lastProg = prog;
            var nbuf = Memory.alloc(4);
            gpv(prog, 0x8b86, nbuf); /* GL_ACTIVE_UNIFORMS */
            var n = nbuf.readU32();
            var lenB = Memory.alloc(4), sizeB = Memory.alloc(4), typeB = Memory.alloc(4), nameB = Memory.alloc(96);
            var vistos = 0;
            for (var i = 0; i < n && i < 64 && vistos < 6; i++) {
              gau(prog, i, 96, lenB, sizeB, typeB, nameB);
              if (typeB.readU32() !== 0x8b5c) continue; /* GL_FLOAT_MAT4 */
              var loc = ggl(prog, nameB);
              if (loc < 0) continue;
              var vals = Memory.alloc(64);
              guf(prog, loc, vals);
              var f = [], v = [];
              for (var k = 0; k < 16; k++) { var x = vals.add(k * 4).readFloat(); f.push(x); v.push(x.toFixed(4)); }
              var persp = Math.abs(f[11] + 1) < 0.001 && Math.abs(f[15] - 1) < 0.001 && Math.abs(f[0]) > 0.05 && Math.abs(f[0]) < 10;
              if (persp) mvpCand = { loc: loc, m: f };
              out((persp ? "MVP-PROG " : "PROG ") + "prog=" + prog + " " + nameB.readCString() + " [" + v.join(",") + "]");
              vistos++;
            }
          } catch (e) { out("insp-err " + e); }
        };
        Interceptor.attach(pE, { onEnter: function () { insp(); } });
        Interceptor.attach(pA, { onEnter: function () { insp(); } });
        out("hook draw-inspeccion OK");
      }
    }
    if (hooked.str && hooked.mat && hooked.swap) {
      out(">>> hooks completos, manda el archivo <<<");
      toast("fts-inspect: hooks completos");
      clearInterval(timer);
      setTimeout(function () {
        var cuerpo = "RESUMEN fts-grass\n" + clave.join("\n") +
          (mvpCand ? "\nMVP-FINAL loc=" + mvpCand.loc + " [" + mvpCand.m.join(",") + "]" : "\nMVP-FINAL: ninguna");
        var r = nwrite(OUT3, cuerpo, O_TRUNC);
        toast(r === null ? "resumen OK en fts15_resumen.txt" : "resumen ERR " + r);
      }, 45000);
    }
  }

  out("inspeccion fts-grass v2 activa");
  var timer = setInterval(tryHooks, 1000);
  tryHooks();
})();
