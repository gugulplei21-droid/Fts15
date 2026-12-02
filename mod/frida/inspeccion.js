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
  var v4c1 = 0;
  var bufCount = 0;
  var lastInsp = 0;
  var lastProg = -1;
  var mvpBuf = null;
  var mvpOk = false;
  var renderFn = null;
  var renderCount = 0;
  var dlopIntentos = 0;
  var dlopUltimo = 0;
  var grassCargada = false;
  var lastRet = -999;
  var dlopHandle = null;   /* handle devuelto por dlopen (para dlsym) */
  var diagHecha = false;   /* diagnosticos de modulo/exports: solo 1 vez */
  var setCenterFn = null;  /* fts_grass_set_center */
  var camLast = [1e9, 1e9, 1e9];
  var camLogged = false;
  var stHecha = false;
  var probeHecha = false;
  var mvpSrc = "none";      /* quien escribio mvpBuf: upload | field */
  var mvpScore = -1;         /* arbitraje por frame: max |m11| */
  var mvpSrcProg = "";
  var mvpSrcLoc = -1;
  var lastGlErr = 0;
  var glErrFn = null;
  var mvpSrcLog = "";
  var camZeroLog = false;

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
    /* resumen = TODO excepto el spam (MAT/LIVE/V4FV/PROG/GL_/MVP-LIVE) */
    if (!/^(MAT |LIVE |MVP-LIVE|V4FV|PROG |GL_VERSION|GL_RENDERER|GL_VENDOR)/.test(s) && clave.length < 160) clave.push(s);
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

  function findExpIn(modName, name) {
    try { if (Module.findExportByName) { var p = Module.findExportByName(modName, name); if (p) return p; } } catch (e) {}
    try { var p2 = Module.getExportByName(modName, name); if (p2) return p2; } catch (e) {}
    try { var m = Process.getModuleByName(modName); if (m.findExportByName) { var p3 = m.findExportByName(name); if (p3) return p3; } } catch (e) {}
    try { var m2 = Process.getModuleByName(modName); if (m2.getExportByName) return m2.getExportByName(name); } catch (e) {}
    try {
      var m3 = Process.getModuleByName(modName);
      var ex = m3.enumerateExports();
      for (var i = 0; i < ex.length; i++) if (ex[i].name === name) return ex[i].address;
    } catch (e) {}
    return null;
  }

  /* ruta absoluta de libftsgrass.so: dladdr sobre libFTS15.so (siempre
     cargada) → dirname del módulo del juego = nativeLibraryDir */
  function rutaGrass() {
    try {
      var m = Process.getModuleByName("libFTS15.so");
      var pd = findExpRaw("dladdr");
      if (!pd || !m) return null;
      var da = new NativeFunction(pd, "int", ["pointer", "pointer"]);
      var info = Memory.alloc(32);
      if (da(m.base, info) === 0) return null;
      var fn = info.readPointer().readCString();
      if (!fn || fn.indexOf("/") < 0) return null;
      return fn.substring(0, fn.lastIndexOf("/")) + "/libftsgrass.so";
    } catch (e) { out("ruta-err " + e); return null; }
  }

  /* El APK de inspección NADIE hace System.loadLibrary("ftsgrass") —
     la lib está empaquetada pero sin cargar. dlopen por soname y,
     si falla, por ruta absoluta. */
  function dlErr() {
    try {
      var pe = findExpRaw("dlerror");
      if (!pe) return "(sin dlerror)";
      var de = new NativeFunction(pe, "pointer", []);
      var p = de();
      return p.isNull() ? "(dlerror vacio)" : p.readCString();
    } catch (e) { return "(dlerror-err " + e + ")"; }
  }

  function cargarGrass() {
    try {
      if (dlopHandle) return true;
      var pd = findExpRaw("dlopen");
      if (!pd) { out("dlopen? no encontrado"); return false; }
      var dlf = new NativeFunction(pd, "pointer", ["pointer", "int"]);
      try { dlErr(); } catch (e) {} /* limpia estado previo */
      var h = dlf(Memory.allocUtf8String("libftsgrass.so"), 2); /* RTLD_NOW */
      out("dlopen soname -> " + h + (h.isNull() ? " err=" + dlErr() : ""));
      if (h.isNull()) {
        var ruta = rutaGrass();
        if (ruta) {
          h = dlf(Memory.allocUtf8String(ruta), 2);
          out("dlopen ruta " + ruta + " -> " + h + (h.isNull() ? " err=" + dlErr() : ""));
        } else out("dlopen ruta: no calculada (libFTS15.so?)");
      }
      if (!h.isNull()) dlopHandle = h;
      return !h.isNull() || !!findExpIn("libftsgrass.so", "fts_grass_render");
    } catch (e) { out("dlopen-err " + e); return false; }
  }

  /* Buscar fts_grass_render: 1) dlsym sobre el handle (canonico),
     2) enumeracion Frida, 3) diagnostico de modulos/exports. */
  function buscarRender() {
    try {
      if (dlopHandle) {
        var ps = findExpRaw("dlsym");
        if (ps) {
          var ds = new NativeFunction(ps, "pointer", ["pointer", "pointer"]);
          var p = ds(dlopHandle, Memory.allocUtf8String("fts_grass_render"));
          if (!p.isNull()) return p;
          out("dlsym(fts_grass_render)=NULL err=" + dlErr());
        } else out("dlsym? no encontrado");
      }
      var pr = findExpIn("libftsgrass.so", "fts_grass_render");
      if (pr) return pr;
      if (!diagHecha) {
        diagHecha = true;
        var mods = Process.enumerateModules();
        var visto = false;
        for (var i = 0; i < mods.length; i++) {
          var mm = mods[i];
          if ((mm.name + " " + mm.path).toLowerCase().indexOf("grass") >= 0) {
            visto = true;
            out("MOD-GRASS name=" + mm.name + " base=" + mm.base + " path=" + mm.path);
            try {
              var ex = mm.enumerateExports();
              var fts = [], s = [];
              for (var j = 0; j < ex.length; j++) {
                var n = ex[j].name;
                if (n.indexOf("fts") >= 0 || n.toLowerCase().indexOf("grass") >= 0) fts.push(n);
                if (j < 6) s.push(n);
              }
              out("MOD-GRASS exports total=" + ex.length +
                  " fts/grass=[" + (fts.length ? fts.join(",") : "NINGUNO") + "]" +
                  " primeros=[" + s.join(",") + "]");
            } catch (e2) { out("MOD-GRASS enumErr " + e2); }
          }
        }
        if (!visto) out("MOD-GRASS: NINGUN modulo con 'grass' (handle=" + dlopHandle + ")");
      }
      return null;
    } catch (e) { out("buscarRender-err " + e); return null; }
  }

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
            var loc = a[0].toInt32();
            var ptr = a[3];
            var f = [];
            for (var i = 0; i < 16; i++) f.push(ptr.add(i * 4).readFloat());
            /* CÁMARA DEL JUEGO: fila-w con perspectiva real (m11 < -0.05).
               Detección SIN cap — el tope de60 solo limita el log. */
            if (f[11] < -0.05 && f[15] > 0.5) {
              var scU = Math.abs(f[11]);
              if (scU > mvpScore) {
                if (!mvpBuf) mvpBuf = Memory.alloc(64);
                for (var k = 0; k < 16; k++) mvpBuf.add(k * 4).writeFloat(f[k]);
                mvpScore = scU;
                mvpSrc = "upload";
                mvpSrcLoc = loc;
              }
              if (!mvpOk) { mvpOk = true; out("MVP-GAME via upload loc=" + loc + " m11=" + f[11].toFixed(3)); }
              mvpCand = { loc: loc, m: f };
            }
            if (matrixCount >= 60) return;
            matrixCount++;
            if (matrixCount <= 24) {
              var v = [];
              for (var j = 0; j < 16; j++) v.push(f[j].toFixed(4));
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
        /* inspección SEGURA en el swap: escanea programas nuevos y lee sus
           uniforms MAT4 (valores persistentes por programa = MVP de la pasada 3D) */
        var gIsP = new NativeFunction(findExpRaw("glIsProgram"), "uchar", ["int"]);
        var gpvS = new NativeFunction(findExpRaw("glGetProgramiv"), "void", ["int", "int", "pointer"]);
        var gauS = new NativeFunction(findExpRaw("glGetActiveUniform"), "void", ["int", "int", "int", "pointer", "pointer", "pointer", "pointer"]);
        var gglS = new NativeFunction(findExpRaw("glGetUniformLocation"), "int", ["int", "pointer"]);
        var gufS = new NativeFunction(findExpRaw("glGetUniformfv"), "void", ["int", "int", "pointer"]);
        var progs = {};
        var nProgs = 0;
        var lastLive = 0;
        Interceptor.attach(p3, {
          onEnter: function () {
            if (matrixCount === 0 && v4Count === 0) out("swap sin matrices todavia");
            try {
              /*1) descubrir programas nuevos (sin cap de16) */
              for (var id = 0; id < 96 && nProgs < 48; id++) {
                if (progs[id]) continue;
                if (!gIsP(id)) continue;
                var mats = [];
                var nbuf = Memory.alloc(4);
                gpvS(id, 0x8b86, nbuf);
                var n = nbuf.readU32();
                var lenB = Memory.alloc(4), sizeB = Memory.alloc(4), typeB = Memory.alloc(4), nameB = Memory.alloc(96);
                for (var i = 0; i < n && i < 64; i++) {
                  gauS(id, i, 96, lenB, sizeB, typeB, nameB);
                  if (typeB.readU32() !== 0x8b5c) continue;
                  var loc = gglS(id, nameB);
                  if (loc < 0) continue;
                  mats.push({ loc: loc, name: nameB.readCString(), leido: false });
                }
                progs[id] = { mats: mats };
                nProgs++;
                if (mats.length) {
                  var nom = [];
                  for (var q = 0; q < mats.length; q++) nom.push(mats[q].name);
                  out("PROG prog=" + id + " mats=" + nom.join(","));
                }
              }
              /*2) re-leer valores cada2s: cuando el juego esté en el campo,
                  g_matWorldViewProj deja de ser cero */
              var ahora = Date.now();
              if (ahora - lastLive > 2000) {
                lastLive = ahora;
                for (var pid in progs) {
                  var P = progs[pid];
                  for (var j = 0; j < P.mats.length; j++) {
                    var M = P.mats[j];
                    var vals = Memory.alloc(64);
                    gufS(parseInt(pid, 10), M.loc, vals);
                    var f = [], v = [], nz = false;
                    for (var k = 0; k < 16; k++) {
                      var x = vals.add(k * 4).readFloat();
                      f.push(x); v.push(x.toFixed(4));
                      if (Math.abs(x) > 1e-6) nz = true;
                    }
                    if (!nz) continue;
                    var persp = f[11] < -0.05 && Math.abs(f[15]) > 0.5;
                    if (persp) mvpCand = { loc: M.loc, m: f };
                    var firma = v.join(",");
                    if (!M.leido || (persp && firma !== M.ult)) {
                      M.leido = true;
                      M.ult = firma;
                      out((persp ? "MVP-LIVE " : "LIVE ") + "prog=" + pid + " " + M.name + " [" + firma + "]");
                    }
                  }
                }
              }
              /*3) FASE3 — cada frame: MEJOR MVP de cancha (max |m11| entre todos) */
              for (var rp in progs) {
                var RP = progs[rp];
                for (var rj = 0; rj < RP.mats.length; rj++) {
                  var RM = RP.mats[rj];
                  if (RM.name !== "g_matWorldViewProj_VSC") continue;
                  var rv = Memory.alloc(64);
                  gufS(parseInt(rp, 10), RM.loc, rv);
                  var rf = [];
                  for (var rk = 0; rk < 16; rk++) rf.push(rv.add(rk * 4).readFloat());
                  if (rf[11] < -0.05 && rf[15] > 0.5) {
                    var scF = Math.abs(rf[11]);
                    if (scF > mvpScore) {
                      if (!mvpBuf) mvpBuf = Memory.alloc(64);
                      for (var wm = 0; wm < 16; wm++) mvpBuf.add(wm * 4).writeFloat(rf[wm]);
                      mvpScore = scF;
                      mvpOk = true;
                      mvpSrc = "field";
                      mvpSrcProg = rp;
                    }
                  }
                }
              }
              /* CAM: centro del scatter = camara + adelanto12 m (g_matViewInv).
                 Se salta programas donde el uniform esta en ceros (sin setear). */
              try {
                if (setCenterFn) {
                  var foundCam = false;
                  for (var cp in progs) {
                    if (foundCam) break;
                    var CP = progs[cp];
                    for (var cj = 0; cj < CP.mats.length; cj++) {
                      var CM = CP.mats[cj];
                      if (CM.name !== "g_matViewInv_VSC") continue;
                      var vb = Memory.alloc(64);
                      gufS(parseInt(cp, 10), CM.loc, vb);
                      var vx = vb.add(48).readFloat(), vy = vb.add(52).readFloat(), vz = vb.add(56).readFloat();
                      var r32 = vb.add(32).readFloat(), r36 = vb.add(36).readFloat(), r40 = vb.add(40).readFloat();
                      /* uniform sin setear = todo cero -> probar otro programa */
                      if (Math.abs(vx) + Math.abs(vy) + Math.abs(vz) < 1e-6 &&
                          Math.abs(r32) + Math.abs(r36) + Math.abs(r40) < 1e-6) {
                        if (!camZeroLog) { camZeroLog = true; out("CAM prog=" + cp + " viewInv en CEROS, busco otro"); }
                        continue;
                      }
                      var fx = -r32, fy = -r36, fz = -r40;
                      var fl = Math.sqrt(fx * fx + fy * fy + fz * fz) || 1;
                      var cx2 = vx + (fx / fl) * 12, cz2 = vz + (fz / fl) * 12;
                      if (Math.abs(cx2 - camLast[0]) > 1 || Math.abs(cz2 - camLast[2]) > 1) {
                        camLast = [cx2, 0, cz2];
                        setCenterFn(cx2, 0, cz2);
                        if (!camLogged) {
                          camLogged = true;
                          out("CAM prog=" + cp + " pos=(" + vx.toFixed(1) + "," + vy.toFixed(1) + "," + vz.toFixed(1) +
                              ") fwd=(" + (fx / fl).toFixed(2) + "," + (fy / fl).toFixed(2) + "," + (fz / fl).toFixed(2) +
                              ") ctr=(" + cx2.toFixed(1) + ",0," + cz2.toFixed(1) + ")");
                        }
                      }
                      foundCam = true;
                      break;
                    }
                  }
                  if (!foundCam && !camZeroLog) { camZeroLog = true; out("CAM: sin g_matViewInv_VSC util (todos ceros)"); }
                }
              } catch (e) { out("CAM-err " + e); }
              if (mvpOk) {
                if (!renderFn && dlopIntentos < 6) {
                  var ahoraD = Date.now();
                  if (ahoraD - dlopUltimo > 2000) {
                    dlopUltimo = ahoraD;
                    dlopIntentos++;
                    if (!grassCargada) grassCargada = cargarGrass();
                    var pr = buscarRender();
                    if (pr) {
                      renderFn = new NativeFunction(pr, "int", ["pointer", "float"]);
                      out("RENDER export encontrado (intento " + dlopIntentos + ")");
                      try {
                        var dsv = findExpRaw("dlsym");
                        if (dsv && dlopHandle) {
                          var dsvF = new NativeFunction(dsv, "pointer", ["pointer", "pointer"]);
                          var pvv = dsvF(dlopHandle, Memory.allocUtf8String("fts_grass_version"));
                          if (!pvv.isNull()) { var vfn = new NativeFunction(pvv, "int", []); out("LIB fts-grass version=" + vfn()); }
                          else out("LIB version: sin simbolo");
                          var pcs = dsvF(dlopHandle, Memory.allocUtf8String("fts_grass_set_center"));
                          if (!pcs.isNull()) setCenterFn = new NativeFunction(pcs, "void", ["float", "float", "float"]);
                          else out("CAM set_center: sin simbolo");
                        }
                      } catch (e) { out("LIB version-err " + e); }
                    } else if (dlopIntentos >= 6) {
                      out("RENDER export NO encontrado — grassCargada=" + grassCargada + " intentos=" + dlopIntentos);
                    } else {
                      out("RENDER export? intento " + dlopIntentos + " grassCargada=" + grassCargada);
                    }
                  }
                }
                if (renderFn) {
                  if (mvpSrc !== mvpSrcLog) {
                    mvpSrcLog = mvpSrc;
                    out("MVP-SRC " + mvpSrc + (mvpSrc === "field" ? " prog=" + mvpSrcProg : " loc=" + mvpSrcLoc) +
                        " m11=" + mvpBuf.add(44).readFloat().toFixed(3));
                  }
                  if (!stHecha) {
                    stHecha = true;
                    try {
                      var fIE = findExpRaw("glIsEnabled"), fGI = findExpRaw("glGetIntegerv"), fGB = findExpRaw("glGetBooleanv");
                      if (fIE && fGI && fGB) {
                        var ie = new NativeFunction(fIE, "uchar", ["int"]);
                        var gi = new NativeFunction(fGI, "void", ["int", "pointer"]);
                        var gb = new NativeFunction(fGB, "void", ["int", "pointer"]);
                        var scJ = ie(0x0C11), stJ = ie(0x0B90), blJ = ie(0x0BE2), dpJ = ie(0x0B71), cuJ = ie(0x0B44);
                        var cmB = Memory.alloc(4); gb(0x0C23, cmB);
                        var dmB = Memory.alloc(1); gb(0x0B76, dmB);
                        var vpB = Memory.alloc(16); gi(0x0BA2, vpB);
                        var fboB = Memory.alloc(4); gi(0x8CA6, fboB);
                        var line = "STATE-JS sciss=" + scJ + " sten=" + stJ + " blend=" + blJ + " depth=" + dpJ + " cull=" + cuJ +
                          " cm=" + cmB.readU8() + cmB.add(1).readU8() + cmB.add(2).readU8() + cmB.add(3).readU8() +
                          " fbo=" + fboB.readInt() + " dm=" + dmB.readU8() +
                          " vp=[" + vpB.readInt() + "," + vpB.add(4).readInt() + "," + vpB.add(8).readInt() + "," + vpB.add(12).readInt() + "]";
                        if (scJ) { var bx = Memory.alloc(16); gi(0x0C10, bx); line += " box=[" + bx.readInt() + "," + bx.add(4).readInt() + "," + bx.add(8).readInt() + "," + bx.add(12).readInt() + "]"; }
                        out(line);
                      } else out("STATE-JS: GL sin resolver ie=" + !!fIE + " gi=" + !!fGI);
                    } catch (e) { out("STATE-JS-err " + e); }
                  }
                  if (!probeHecha) {
                    probeHecha = true;
                    try {
                      var mm16 = [];
                      for (var qi = 0; qi < 16; qi++) mm16.push(mvpBuf.add(qi * 4).readFloat());
                      var ms = [];
                      for (var qj = 0; qj < 16; qj++) ms.push(mm16[qj].toFixed(3));
                      out("MVP-MAT src=" + mvpSrc + " [" + ms.join(",") + "]");
                      var ptsJ = [[0,0,0],[0,0,-30],[0,0,30],[10,1.5,60]];
                      for (var pi = 0; pi < ptsJ.length; pi++) {
                        var X = ptsJ[pi][0], Y = ptsJ[pi][1], Z = ptsJ[pi][2];
                        var kx = mm16[0]*X + mm16[4]*Y + mm16[8]*Z + mm16[12];
                        var ky = mm16[1]*X + mm16[5]*Y + mm16[9]*Z + mm16[13];
                        var kz = mm16[2]*X + mm16[6]*Y + mm16[10]*Z + mm16[14];
                        var kw = mm16[3]*X + mm16[7]*Y + mm16[11]*Z + mm16[15];
                        var iwJ = Math.abs(kw) > 1e-6 ? 1 / kw : 0;
                        out("PROBE-JS (" + X + "," + Y + "," + Z + ") ndc=(" + (kx*iwJ).toFixed(3) + "," + (ky*iwJ).toFixed(3) + "," + (kz*iwJ).toFixed(3) +
                            ") w=" + kw.toFixed(2) + (Math.abs(kw) <= 1e-6 ? " DEGENERADO" : (kw < 0 ? " DETRAS" : "")));
                      }
                    } catch (e) { out("PROBE-JS-err " + e); }
                  }
                  var ret = renderFn(mvpBuf, Date.now() / 1000);
                  try {
                    if (!glErrFn) { var pge = findExpRaw("glGetError"); if (pge) glErrFn = new NativeFunction(pge, "uint", []); }
                    if (glErrFn) {
                      var geJ = glErrFn();
                      if (geJ !== 0 && geJ !== lastGlErr) { lastGlErr = geJ; out("GLERR 0x" + (geJ >>> 0).toString(16) + " tras render ret=" + ret); }
                    }
                  } catch (eGe) {}
                  renderCount++;
                  if (renderCount === 1) {
                    if (ret === 0) out(">>> RENDER ACTIVO — briznas en pantalla <<<");
                    else out("RENDER FALLO en C++ ret=" + ret + " (-3 shader -4 link -5 instancing -6 VAO)");
                  } else if (ret !== lastRet) {
                    lastRet = ret;
                    out("RENDER ret cambio=" + ret);
                  } else if (renderCount % 600 === 0) {
                    out("RENDER frames=" + renderCount + " ret=" + ret);
                  }
                }
              }
              mvpScore = -1; /* arbitraje: cada frame compite de nuevo */
            } catch (e) { out("insp-err " + e); }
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
            var cnt = a[1].toInt32();
            var loc = a[0].toInt32();
            var ptr = a[2];
            if (cnt === 4) {
              if (v4Count >= 40) return;
              v4Count++;
              var f = [], v = [];
              for (var i = 0; i < 16; i++) { var x = ptr.add(i * 4).readFloat(); f.push(x); v.push(x.toFixed(4)); }
              var persp = f[11] < -0.05 && Math.abs(f[15]) > 0.5;
              if (persp) { mvpCand = { loc: loc, m: f }; out("MVP-4FV loc=" + loc + " [" + v.join(",") + "]"); }
              else if (v4Count <= 12) out("V4FV #" + v4Count + " loc=" + loc + " [" + v.join(",") + "]");
            } else if (cnt === 1) {
              /* motor puede subir la matriz por columnas (4 llamadas de1 vec4) */
              if (v4c1 >= 40) return;
              v4c1++;
              if (v4c1 <= 24) {
                var w = [];
                for (var k = 0; k < 4; k++) w.push(ptr.add(k * 4).readFloat().toFixed(4));
                out("V4FV1 #" + v4c1 + " loc=" + loc + " [" + w.join(",") + "]");
              }
            }
          }
        });
        out("hook glUniform4fv OK");
      }
    }

    /* buffers UBO/datos: si la MVP viaja en glBufferSubData/glBufferData */
    if (!hooked.buf) {
      var grabaBuf = function (tam, ptr, tag) {
        if (bufCount >= 30 || tam < 64 || tam > 8192 || ptr.isNull()) return;
        bufCount++;
        var f = [], v = [];
        for (var i = 0; i < 16; i++) { var x = ptr.add(i * 4).readFloat(); f.push(x); v.push(x.toFixed(4)); }
        var persp = f[11] < -0.05 && Math.abs(f[15]) > 0.5;
        if (persp) { mvpCand = { loc: -1, m: f }; out("MVP-BUF " + tag + " [" + v.join(",") + "]"); }
        else if (bufCount <= 8) out("BUF #" + bufCount + " " + tag + " size=" + tam + " [" + v.join(",") + "]");
      };
      var pBS = findExp("glBufferSubData");
      var pBD = findExp("glBufferData");
      if (pBS || pBD) hooked.buf = true;
      if (pBS) {
        Interceptor.attach(pBS, { onEnter: function (a) { grabaBuf(a[2].toInt32(), a[3], "sub"); } });
        out("hook glBufferSubData OK");
      }
      if (pBD) {
        Interceptor.attach(pBD, { onEnter: function (a) { grabaBuf(a[1].toInt32(), a[2], "data"); } });
        out("hook glBufferData OK");
      }
    }

    /* inspección en el dibujado: ELIMINADA en v10 — causaba cierre al abrir.
       Reemplazada por escaneo de programas en eglSwapBuffers (ver arriba). */
    if (hooked.str && hooked.mat && hooked.swap) {
      out(">>> hooks completos, manda el archivo <<<");
      toast("fts-inspect: hooks completos");
      clearInterval(timer);
      setTimeout(function () {
        var nEsc = 0;
        var iv = setInterval(function () {
          var cuerpo = "RESUMEN fts-grass\n" + clave.join("\n") +
            (mvpCand ? "\nMVP-FINAL loc=" + mvpCand.loc + " [" + mvpCand.m.join(",") + "]" : "\nMVP-FINAL: ninguna");
          var r = nwrite(OUT3, cuerpo, O_TRUNC);
          if (nEsc === 0) toast(r === null ? "resumen OK (se reescribe c/20s)" : "resumen ERR " + r);
          if (++nEsc >= 30) clearInterval(iv);
        }, 20000);
      }, 45000);
    }
  }

  out("inspeccion fts-grass v2 activa");
  var timer = setInterval(tryHooks, 1000);
  tryHooks();
})();
