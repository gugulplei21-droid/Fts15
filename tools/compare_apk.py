#!/usr/bin/env python3
"""Compara dos APK: md5/sha256 del archivo y, si difieren, entrada por entrada.

Uso:
    python3 tools/compare_apk.py apk_drive.apk apk_release.apk

Salida pensada para el log de CI y para docs/informes/.
"""

import hashlib
import os
import sys
import zipfile


def resumen(ruta):
    h256 = hashlib.sha256()
    hmd5 = hashlib.md5()                                   # noqa: S324 (solo identifica, no protege)
    with open(ruta, "rb") as f:
        for c in iter(lambda: f.read(1 << 20), b""):
            h256.update(c)
            hmd5.update(c)
    return os.path.getsize(ruta), hmd5.hexdigest(), h256.hexdigest()


def inventario(ruta):
    inv = {}
    with zipfile.ZipFile(ruta) as z:
        for i in z.infolist():
            if i.is_dir():
                continue
            inv[i.filename] = (i.file_size, hashlib.sha256(z.read(i.filename)).hexdigest()[:16])
    return inv


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    a, b = sys.argv[1], sys.argv[2]
    for etiqueta, ruta in (("Drive", a), ("Release", b)):
        try:
            n, m, s = resumen(ruta)
        except OSError as exc:
            print("ERROR %s: %s" % (ruta, exc))
            return 1
        print("%-8s %s" % (etiqueta, os.path.basename(ruta)))
        print("  tamano: %d bytes" % n)
        print("  md5:    %s" % m)
        print("  sha256: %s" % s)
        print("RESUMEN|%s sha256 %s (%d bytes)" % (etiqueta, s[:16], n))

    with open(a, "rb") as fa, open(b, "rb") as fb:
        iguales = True
        for ca, cb in iter(lambda: (fa.read(1 << 20), fb.read(1 << 20)), (b"", b"")):
            if ca != cb:
                iguales = False
                break
    if iguales:
        print("\nIDENTICOS: el APK de Drive es el mismo binario que el de la Release")
        print("RESUMEN|apk Drive = Release (byte a byte)")
        return 0

    print("\nDISTINTOS: el APK de Drive no coincide con el de la Release")
    print("RESUMEN|apk Drive != Release (revisar)")
    try:
        ia, ib = inventario(a), inventario(b)
    except Exception as exc:                                # noqa: BLE001
        print("no se pudo comparar contenido: %s" % exc)
        return 0

    solo_a = sorted(set(ia) - set(ib))
    solo_b = sorted(set(ib) - set(ia))
    distintos = sorted(k for k in set(ia) & set(ib) if ia[k] != ib[k])
    print("\nentradas solo en Drive:   %d" % len(solo_a))
    for k in solo_a[:40]:
        print("  + %s (%d bytes)" % (k, ia[k][0]))
    print("entradas solo en Release: %d" % len(solo_b))
    for k in solo_b[:40]:
        print("  - %s (%d bytes)" % (k, ib[k][0]))
    print("entradas distintas:       %d" % len(distintos))
    for k in distintos[:60]:
        print("  ~ %s  Drive=%d  Release=%d" % (k, ia[k][0], ib[k][0]))
    print("RESUMEN|contenido: +%d solo Drive, -%d solo Release, ~%d distintos"
          % (len(solo_a), len(solo_b), len(distintos)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
