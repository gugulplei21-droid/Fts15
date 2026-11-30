#!/usr/bin/env python3
"""Inspecciona el APK de FTS15 con Python puro (sin readelf ni apktool).

Uso:
    python3 tools/inspect_apk.py <apk> [<carpeta_decodificada_de_apktool>]

Reporta:
  1. Huella del APK (sha256, tamano, numero de entradas).
  2. ABI por carpeta lib/ y tamano de cada .so.
  3. Arquitectura / ABI de punto flotante de cada .so (ELF).
  4. Simbolos que usan los hooks (menuhook / equiposk23) y sus primeros
     words en .text: eso confirma o desmiente los prologos esperados.
  5. Lista de simbolos exportados de interes (CFE*, CDataBase, Scroller, memoria).
  6. Estado de MainActivity.smali (package, onCreate, loadLibrary).
"""

import hashlib
import os
import re
import struct
import sys
import zipfile

MACHINES = {3: "x86", 8: "MIPS", 40: "ARM", 62: "x86-64", 183: "AARCH64", 243: "RISC-V"}
EF_ARM_EABI_VER5 = 0x05000000
EF_ARM_FLOAT_SOFT = 0x200
EF_ARM_FLOAT_HARD = 0x400
PT_LOAD = 1

# Simbolos exactos que resuelven los hooks del repo (menuhook.cpp / equiposk23.cpp)
HOOK_SYMBOLS = [
    ("AddComponent", "_ZN8CFEPanel12AddComponentEP12CFEComponentff7EOffsetbb"),
    ("SetPosition", "_ZN12CFEComponent11SetPositionEff7EOffsetP8CFEPanel"),
    ("SetW", "_ZN12CFEComponent4SetWEf"),
    ("SetH", "_ZN12CFEComponent4SetHEf"),
    ("SetScroller", "_ZN12CFEComponent11SetScrollerEP11CFEScrollerP9CFEScreen"),
    ("Scroller_Init", "_ZN9CFEScreen13Scroller_InitEj"),
    ("Scroller_SetScrollableArea", "_ZN9CFEScreen26Scroller_SetScrollableAreaEjffff"),
    ("Scroller_SetTouchableArea", "_ZN9CFEScreen25Scroller_SetTouchableAreaEjffff"),
    ("Scroller_SetStyle", "_ZN9CFEScreen17Scroller_SetStyleEjii7TPointFf"),
    ("Scroller_SetCharacteristics", "_ZN9CFEScreen27Scroller_SetCharacteristicsEjbfffb"),
    ("LoadPlayers", "_ZN9CDataBase11LoadPlayersEv"),
    ("LoadTeams", "_ZN9CDataBase9LoadTeamsEv"),
    ("ms_pInstance", "_ZN9CDataBase12ms_pInstanceE"),
    ("game new[]", "_Znaj13EXGSMemHeapIDi"),
]

# Prologos esperados por los hooks actuales (primer par de instrucciones ARM).
EXPECTED_PROLOGUE = {
    "_ZN8CFEPanel12AddComponentEP12CFEComponentff7EOffsetbb": (0xE92D48F0, 0xE24DD018),
    "_ZN9CDataBase11LoadPlayersEv": (0xE92D4BF0, 0xE24DDF86),
    "_ZN9CDataBase9LoadTeamsEv": (0xE92D4FF0, 0xE24DDF89),
}

FILTER = re.compile(r"CFE|CDataBase|Scroller|EXGSMemHeap|MScreen|TPointF", re.I)

# Lineas compactas para publicar como anotaciones del run (grep '^RESUMEN|').
SUMMARY = []


def summary(fmt, *args):
    line = fmt % args if args else fmt
    SUMMARY.append(line)
    print("RESUMEN|" + line)


def hdr(title):
    print("\n== %s ==" % title)


def sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


class Elf:
    """Lector minimo de ELF 32/64 bits: cabecera, segmentos, secciones y .dynsym."""

    def __init__(self, data):
        if data[:4] != b"\x7fELF":
            raise ValueError("no es un ELF")
        self.data = data
        self.is64 = data[4] == 2
        if data[5] != 1:
            raise ValueError("ELF big-endian no soportado")
        if self.is64:
            self.machine = struct.unpack_from("<H", data, 18)[0]
            self.e_type = struct.unpack_from("<H", data, 16)[0]
            self.flags = struct.unpack_from("<I", data, 48)[0]
            self.shoff = struct.unpack_from("<Q", data, 40)[0]
            self.phentsize = struct.unpack_from("<H", data, 54)[0]
            self.phnum = struct.unpack_from("<H", data, 56)[0]
            self.shentsize = struct.unpack_from("<H", data, 58)[0]
            self.shnum = struct.unpack_from("<H", data, 60)[0]
            self.shstrndx = struct.unpack_from("<H", data, 62)[0]
        else:
            self.machine = struct.unpack_from("<H", data, 18)[0]
            self.e_type = struct.unpack_from("<H", data, 16)[0]
            self.flags = struct.unpack_from("<I", data, 36)[0]
            self.shoff = struct.unpack_from("<I", data, 32)[0]
            self.phentsize = struct.unpack_from("<H", data, 42)[0]
            self.phnum = struct.unpack_from("<H", data, 44)[0]
            self.shentsize = struct.unpack_from("<H", data, 46)[0]
            self.shnum = struct.unpack_from("<H", data, 48)[0]
            self.shstrndx = struct.unpack_from("<H", data, 50)[0]
        self._segments = self._read_segments()

    def _read_segments(self):
        out = []
        for i in range(self.phnum):
            base = (struct.unpack_from("<Q", self.data, 32)[0]
                    if self.is64 else struct.unpack_from("<I", self.data, 28)[0])
            p = base + i * self.phentsize
            if self.is64:
                p_type, p_flags, p_offset, p_vaddr, _, p_filesz = struct.unpack_from("<IIQQQQ", self.data, p)
            else:
                p_type, p_offset, p_vaddr, _, p_filesz, _, p_flags, _ = struct.unpack_from("<IIIIIIII", self.data, p)
            if p_type == PT_LOAD:
                out.append((p_vaddr, p_offset, p_filesz, p_flags))
        return out

    def sections(self):
        result = []
        if not self.shnum or not self.shoff:
            return result
        raw = []
        for i in range(self.shnum):
            p = self.shoff + i * self.shentsize
            if self.is64:
                name, stype, flags, addr, off, size, link, info, _, entsize = struct.unpack_from("<IIQQQQIIQQ", self.data, p)
            else:
                name, stype, flags, addr, off, size, link, info, _, entsize = struct.unpack_from("<IIIIIIIIII", self.data, p)
            raw.append((name, stype, addr, off, size, link, entsize))
        strtab = raw[self.shstrndx] if self.shstrndx < len(raw) else None
        for name, stype, addr, off, size, link, entsize in raw:
            nm = ""
            if strtab:
                s = self.data[strtab[3] + name:]
                nm = s.split(b"\x00", 1)[0].decode("ascii", "replace")
            result.append({"name": nm, "type": stype, "addr": addr, "off": off,
                           "size": size, "link": link, "entsize": entsize})
        return result

    def va_to_off(self, va):
        for vaddr, off, filesz, _ in self._segments:
            if vaddr <= va < vaddr + filesz:
                return off + (va - vaddr)
        return None

    def read_va(self, va, n):
        off = self.va_to_off(va)
        if off is None:
            return None
        return self.data[off:off + n]

    def dynsyms(self):
        secs = self.sections()
        dynsym = next((s for s in secs if s["name"] == ".dynsym"), None)
        if not dynsym:
            return []
        strtab = secs[dynsym["link"]] if dynsym["link"] < len(secs) else None
        if not strtab:
            return []
        ent = dynsym["entsize"] or (24 if self.is64 else 16)
        syms = []
        for i in range(dynsym["size"] // ent):
            p = dynsym["off"] + i * ent
            if self.is64:
                st_name, st_info, st_other, st_shndx, st_value, st_size = struct.unpack_from("<IBBHQQ", self.data, p)
            else:
                st_name, st_value, st_size, st_info, st_other, st_shndx = struct.unpack_from("<IIIBBH", self.data, p)
            if not st_name:
                continue
            nm = self.data[strtab["off"] + st_name:]
            nm = nm.split(b"\x00", 1)[0].decode("ascii", "replace")
            syms.append({"name": nm, "value": st_value, "size": st_size,
                         "bind": st_info >> 4, "type": st_info & 0xF, "shndx": st_shndx})
        return syms


def vaciar_summary():
    """Deja SUMMARY vacio (recorre las dos copias de libFTS15.so sin duplicar lineas)."""
    del SUMMARY[:]


GL_FAMILY = re.compile(r"gl[A-Z]|egl[A-Z]|EGL_|^egl", re.S)


def graph_graphics(e, label):
    """Que usa el binario para dibujar: GLES2, GLES3, EGL, Vulkan.

    Se mira .dynsym (imports) y tambien los nombres de librerias en .dynamic/DT_NEEDED.
    Los imports GLES aparecen como nombres sin manglar: glDrawArrays, eglSwapBuffers...
    """
    import re as _re
    syms = e.dynsyms()
    imports = [x["name"] for x in syms if x["shndx"] == 0]
    gl = sorted({n for n in imports if _re.match(r"^(gl|egl)", n)})
    # por familia
    fam = {"GLES2 (gl… ES2)": 0, "GLES3 (gl*Instanced/VAO/Buffer3)": 0, "EGL": 0, "Vulkan": 0}
    es3 = _re.compile(r"Instanced|VertexAttribDivisor|BindVertexArray|GenVertexArrays|BufferSubData|"
                      r"MapBufferRange|DrawBuffers|FenceSync|UniformBlock|GetStringi", _re.I)
    for n in imports:
        if n.startswith("egl"):
            fam["EGL"] += 1
        elif n.startswith("vk"):
            fam["Vulkan"] += 1
        elif n.startswith("gl"):
            fam["GLES3 (gl*Instanced/VAO/Buffer3)"] += 1 if es3.search(n) else 0
            fam["GLES2 (gl… ES2)"] += 0 if es3.search(n) else 1

    print("  %s: %d imports totales, %d de GL/EGL" % (label, len(imports), len(gl)))
    for k, v in fam.items():
        print("    %-38s %3d" % (k, v))
    destacados = [n for n in gl if _re.search(
        r"Instanced|Divisor|VertexArray|Shader|Program|TexImage|Framebuffer|SwapBuffers|"
        r"CreateContext|GetString", n)]
    print("    relevantes: %s" % (", ".join(destacados[:26]) or "ninguno"))
    summary("GL %s: %d imports GL/EGL | ES2=%d ES3=%d EGL=%d Vulkan=%d",
            label, len(gl), fam["GLES2 (gl… ES2)"], fam["GLES3 (gl*Instanced/VAO/Buffer3)"],
            fam["EGL"], fam["Vulkan"])
    es3 = fam["GLES3 (gl*Instanced/VAO/Buffer3)"]
    if es3 >= 2 and es3 * 10 >= len(gl):
        summary("GL %s: ES3 real (%d imports de instanciado/VAO) -> el pasto se podria portar", label, es3)
    else:
        summary("GL %s: dominante ES2 (%d de %d); instanciado/VAO=%d -> el pasto habria que REESCRIBIRLO",
                label, fam["GLES2 (gl… ES2)"], len(gl), es3)
    return gl


def clase_de(mangled):
    """Clase dueña de un simbolo Itanium: _ZN<len><Clase>... (respeta el prefijo de longitud)."""
    import re as _re
    m = _re.match(r"_ZN(\d+)", mangled)
    if not m:
        return "?"
    n = int(m.group(1))
    ini = 3 + len(m.group(1))
    return mangled[ini:ini + n] or "?"


def report_render_syms(e, label, limit=400):
    """Simbolos de render / dibujo / pantalla que hacen falta para la via B."""
    import re as _re
    pat = _re.compile(r"Render|Draw|Paint|Present|Frame|Swap|BeginFrame|EndFrame|Update|"
                      r"Scene|Camera|Mesh|Model|Sprite|Texture|GL|Screen|View", _re.I)
    skip = _re.compile(r"Scroller_|SetW$|SetH$|SetPosition")
    by = _re.findall
    syms = [x for x in e.dynsyms() if x["shndx"] != 0 and pat.search(x["name"]) and not skip.search(x["name"])]
    # agrupar por clase
    grupos = {}
    for x in syms:
        cls = clase_de(x["name"])
        grupos.setdefault(cls, []).append(x["name"])
    print("  %s: %d simbolos de render/dibujo en %d clases" % (label, len(syms), len(grupos)))
    for cls in sorted(grupos, key=lambda c: -len(grupos[c])):
        nombres = sorted(grupos[cls])
        print("\n  == %s (%d) ==" % (cls, len(nombres)))
        for n in nombres[:limit]:
            print("    " + n)
        if len(nombres) > limit:
            print("    ... %d mas" % (len(nombres) - limit))
    summary("render %s: %d simbolos en %d clases", label, len(syms), len(grupos))
    for cls in sorted(grupos, key=lambda c: -len(grupos[c]))[:6]:
        summary("render %s: clase %s tiene %d simbolos", label, cls, len(grupos[cls]))
    return grupos


def report_gfx_toggles(e, label):
    """Banderas globales de dibujo del motor (GFX*/CAM_*).

    Son datos exportados (OBJECT): si estan en .dynsym basta dlsym para apuntar al
    booleano y apagar/encender partes del render sin ningun hook.
    """
    import re as _re
    syms = [x for x in e.dynsyms() if x["shndx"] != 0 and _re.match(r"^(GFX|CAM_|FE_b)", x["name"])]
    datos = [x for x in syms if x["type"] == 1]          # STT_OBJECT
    fun = [x for x in syms if x["type"] == 2]            # STT_FUNC
    print("  %s: %d simbolos GFX/CAM (datos=%d, funciones=%d)" % (label, len(syms), len(datos), len(fun)))
    interes = _re.compile(r"Render|Pitch|Field|Grass|Turf|Env|Sky|Stadium|Weather|Shadow|HUD|Ball|Goal|Line", _re.I)
    print("\n  -- datos (banderas) de interes --")
    for x in sorted([d for d in datos if interes.search(d["name"])], key=lambda d: d["name"]):
        tipo = "bool" if x["size"] == 1 else ("int/ptr" if x["size"] in (4, 8) else "size=%d" % x["size"])
        print("    %#010x %-46s %s" % (x["value"], x["name"], tipo))
    print("\n  -- funciones de render --")
    for x in sorted([f for f in fun if _re.search(r"Render|Draw|Present", f["name"])], key=lambda d: d["name"])[:40]:
        print("    %#010x %s" % (x["value"], x["name"]))
    for clave in ("GFXRENDER_bRenderPitch", "GFXRENDER_bRenderStadium", "GFXRENDER_bRenderSky",
                  "GFXRENDER_bRenderEnv", "GFXRENDER_bRenderWeather", "GFXRENDER_bRenderPlayers"):
        x = next((d for d in datos if d["name"] == clave), None)
        if x:
            summary("bandera %s @%#010x size=%d (dlsym directo, sin hook)", clave, x["value"], x["size"])
        else:
            summary("bandera %s: NO exportada", clave)
    summary("GFX %s: %d datos y %d funciones de render", label, len(datos), len(fun))


def describe_elf(name, data):
    try:
        e = Elf(data)
    except Exception as exc:                       # noqa: BLE001
        print("  %-34s ERROR: %s" % (name, exc))
        return None
    arch = MACHINES.get(e.machine, "machine=%d" % e.machine)
    extra = ""
    if e.machine == 40:
        abi = "EABI5" if (e.flags & EF_ARM_EABI_VER5) else "EABI?"
        fl = "softfp" if (e.flags & EF_ARM_FLOAT_SOFT) else ("hard-float" if (e.flags & EF_ARM_FLOAT_HARD) else "sin-marca-float")
        abi4 = "  (ABI4: usar -march=armv5te)" if not (e.flags & EF_ARM_EABI_VER5) else ""
        extra = " %s/%s flags=0x%08x%s" % (abi, fl, e.flags, abi4)
    secs = e.sections()
    has_dynsym = any(s["name"] == ".dynsym" for s in secs)
    print("  %-34s %-8s %8.1f KiB  secciones=%d .dynsym=%s%s"
          % (name, arch, len(data) / 1024.0, len(secs), "si" if has_dynsym else "NO", extra))
    summary("%s: %s%s%s", name, arch, extra, ""
            if has_dynsym else " SIN .dynsym (los hooks no pueden resolver simbolos)")
    return e


def report_symbols(e, label):
    syms = e.dynsyms()
    print("  %s: %d simbolos en .dynsym" % (label, len(syms)))
    by_name = {s["name"]: s for s in syms}
    hdr("Simbolos que usan los hooks")
    print("  %-30s %-10s %-8s %s" % ("rol", "encontrado", "direccion", "primeros words / veredicto"))
    for role, mangled in HOOK_SYMBOLS:
        s = by_name.get(mangled)
        if not s or s["shndx"] == 0:
            print("  %-30s NO       -" % role)
            summary("simbolo %s: NO EXPORTADO (revisar nombre manglado)", role)
            continue
        va = s["value"] & ~1
        thumb = bool(s["value"] & 1)
        raw = e.read_va(va, 16) or b""
        words = struct.unpack_from("<IIII", raw, 0) if len(raw) >= 16 else ()
        if not words:
            print("  %-30s si       %#x  (no legible en .text)" % (role, s["value"]))
            continue
        verdict = ""
        exp = EXPECTED_PROLOGUE.get(mangled)
        if exp:
            if thumb and e.machine == 40:
                verdict = "THUMB: el hook ARM actual NO sirve"
            elif (words[0], words[1]) == exp:
                verdict = "OK: prologo coincide con el hook"
            else:
                verdict = "MISMATCH esperado %08x %08x" % exp
        print("  %-30s si       %#010x %08x %08x %08x %08x  %s"
              % (role, s["value"], words[0], words[1], words[2], words[3], verdict))
        if exp:
            summary("%s @%#010x words=%08x %08x -> %s", role, s["value"], words[0], words[1], verdict)
    return by_name


def report_exported(by_name):
    hdr("Simbolos exportados de interes (CFE*, CDataBase, Scroller, memoria)")
    names = sorted(n for n in by_name if FILTER.search(n) and by_name[n]["shndx"] != 0)
    print("  total=%d (se listan hasta 400)" % len(names))
    for n in names[:400]:
        print("    %#010x %s" % (by_name[n]["value"], n))


def inspect_smali(root):
    hdr("MainActivity.smali")
    hits = []
    for base, _, files in os.walk(root):
        if "MainActivity.smali" in files:
            hits.append(os.path.join(base, "MainActivity.smali"))
    if not hits:
        print("  no encontrado MainActivity.smali")
        summary("MainActivity.smali: NO ENCONTRADO (revisar ruta del package)")
        return
    for path in hits:
        print("  archivo: %s" % os.path.relpath(path, root))
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read()
        pkg = re.search(r"^\.class .*L([\w/]+)/MainActivity;", text, re.M)
        print("  clase:   %s" % (pkg.group(1).replace("/", ".") if pkg else "?"))
        print("  .locals: %s | .registers: %s"
              % (re.findall(r"\.locals (\d+)", text), re.findall(r"\.registers (\d+)", text)))
        libs = re.findall(r'const-string [vp]\d+, "([\w.\-]+)"\s*\n\s*invoke-static \{[^}]+\}, Ljava/lang/System;->loadLibrary', text)
        print("  loadLibrary: %s" % (libs or "ninguno"))
        summary("MainActivity loadLibrary: %s", libs or "ninguno")
        m = re.search(r"\.method[^\n]* onCreate\(Landroid/os/Bundle;\)V\n.*?\n\.end method", text, re.S)
        if not m:
            print("  onCreate: NO (revisar otro entry point)")
            continue
        body = m.group(0)
        sup = re.search(r"\n[ \t]*invoke-super \{[^}]+\}, L[^;]+;->onCreate\(Landroid/os/Bundle;\)V", body)
        print("  onCreate presente, invoke-super: %s" % ("si" if sup else "NO"))
        print("  patch_smali.py aplicable: %s"
              % ("si" if (sup and re.search(r"\.locals \d+", body)) else "NO (revisar)"))


def sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def cross_check(candidates):
    """Compara los bytes de los 3 simbolos hookeables entre las copias de libFTS15.so."""
    arm = next((c for c in candidates if c[1] is not None and c[1].machine == 40), None)
    others = [c for c in candidates if arm and c[1] is not None and c is not arm]
    if not arm or not others:
        return
    hdr("Comparacion entre copias de libFTS15.so")
    arm_names = {n for n, _ in (arm,)}
    for name, e in others:
        arm_syms = {s["name"]: s for s in arm[1].dynsyms()}
        other_syms = {s["name"]: s for s in e.dynsyms()}
        same = total = 0
        for _role, mangled in HOOK_SYMBOLS:
            a, b = arm_syms.get(mangled), other_syms.get(mangled)
            if not a or not b or a["shndx"] == 0 or b["shndx"] == 0:
                continue
            total += 1
            if arm[1].read_va(a["value"], 16) == e.read_va(b["value"], 16):
                same += 1
        print("  %s vs %s (%s): %d/%d simbolos con bytes identicos a la version ARM"
              % (arm_names.pop(), name, MACHINES.get(e.machine, e.machine), same, total))
        summary("%s (%s): %d/%d simbolos identicos a la copia ARM en la misma direccion",
                name, MACHINES.get(e.machine, e.machine), same, total)


def main():
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    apk = sys.argv[1]
    decoded = sys.argv[2] if len(sys.argv) > 2 else None
    size = os.path.getsize(apk)

    hdr("APK")
    print("  archivo: %s" % os.path.basename(apk))
    print("  tamano:  %d bytes (%.1f MiB)" % (size, size / 1048576.0))
    print("  sha256:  %s" % sha256(apk))

    with zipfile.ZipFile(apk) as z:
        names = z.namelist()
        libs = [n for n in names if n.startswith("lib/") and n.endswith(".so")]
        hdr("ABIs en el APK")
        print("  entradas totales: %d | librerias .so: %d" % (len(names), len(libs)))
        abis = {}
        for n in libs:
            abis.setdefault(n.split("/")[1], []).append(n)
        if not abis:
            print("  ninguna libreria nativa en lib/")
        summary("ABIs en el APK: %s", ", ".join(sorted(abis)) or "ninguna")
        for abi in sorted(abis):
            total = sum(z.getinfo(n).file_size for n in abis[abi])
            print("  %-14s %2d .so  %.1f MiB" % (abi, len(abis[abi]), total / 1048576.0))
            for n in sorted(abis[abi]):
                print("      %8.2f MiB  %s" % (z.getinfo(n).file_size / 1048576.0, n))

        hdr("Arquitectura de cada .so")
        candidates = []
        for n in sorted(libs):
            data = z.read(n)
            e = describe_elf(n, data)
            if n.endswith("libFTS15.so"):
                candidates.append((n, e))
        candidates.sort(key=lambda c: (0 if "armeabi-v7a" in c[0] else 1, c[0]))

        for name, e in candidates:
            if e is not None:
                summary("sha256 %s = %s (%d bytes)", name, sha256_bytes(e.data), len(e.data))

        if not candidates:
            hdr("libFTS15.so")
            print("  no encontrada en el APK")
        for name, e in candidates:
            hdr("libFTS15.so: simbolos del hook -> %s" % name)
            if e is None:
                print("  no se pudo parsear como ELF (reportar como error)")
                continue
            print("  (%d bytes)" % len(e.data))
            vaciar_summary()                      # solo resumen de la copia ARM
            if not any("armeabi-v7a" in c[0] for c in candidates):
                pass
            by_name = report_symbols(e, name)
            report_exported(by_name)
            graph_graphics(e, name)
            if "armeabi-v7a" in name or len(candidates) == 1:
                hdr("Simbolos de render (via B: portar el pasto al render nativo)")
                report_render_syms(e, name)
                hdr("Banderas de dibujo GFX (via A: apagar el campo nativo sin hooks)")
                report_gfx_toggles(e, name)

        hdr("Entradas relevantes")
        for n in names:
            if re.search(r"assets/.*\.(txt|json|xml|cfg)$", n) and len(n) < 90:
                info = z.getinfo(n)
                if info.file_size < 200 * 1024:
                    print("  %8d  %s" % (info.file_size, n))

    if decoded:
        inspect_smali(decoded)

    try:
        cross_check(candidates)
    except Exception as exc:                       # noqa: BLE001
        print("  comparacion imposible: %s" % exc)

    hdr("RESUMEN")
    for line in SUMMARY:
        print("  " + line)
    print("\nFIN DEL REPORTE")
    return 0


if __name__ == "__main__":
    sys.exit(main())
