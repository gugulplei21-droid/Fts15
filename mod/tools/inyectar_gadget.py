#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
inyectar_gadget.py — crea una Application subclass que carga la lib del
gadget frida al arrancar, y la registra en el AndroidManifest decodificado.

Enfoque determinista (no toca smali ajeno):
  1. Lee <application android:name> del manifiesto (o queda Application base).
  2. Genera smali/<pkg>/GadgetInit.smali que extiende esa clase y en
     onCreate() carga la lib ANTES de llamar a super.onCreate().
  3. Relee/inserta android:name en <application>.

Uso:
  python3 inyectar_gadget.py --decoded DIR --lib ftsgadget
"""
from __future__ import annotations

import argparse
import pathlib
import re
import sys

TPL = """.class public L{cls_path};
.super L{super_path};

.method public constructor <init>()V
    .locals 0
    invoke-direct {{p0}}, L{super_path};-><init>()V
    return-void
.end method

.method public onCreate()V
    .locals 4

    const-string v0, "FTS-INIT: onCreate"
    const/4 v1, 1
    invoke-static {{p0, v0, v1}}, Landroid/widget/Toast;->makeText(Landroid/content/Context;Ljava/lang/CharSequence;I)Landroid/widget/Toast;
    move-result-object v2
    invoke-virtual {{v2}}, Landroid/widget/Toast;->show()V

    :try_start_0
    const-string v0, "{lib}"
    invoke-static {{v0}}, Ljava/lang/System;->loadLibrary(Ljava/lang/String;)V
    :try_end_0
    .catch Ljava/lang/UnsatisfiedLinkError; {{:try_start_0 .. :try_end_0}} :catch_0

    const-string v0, "FTS-INIT: lib OK"
    goto :toast

    :catch_0
    move-exception v0
    const-string v0, "FTS-INIT: lib FAIL"

    :toast
    const/4 v1, 1
    invoke-static {{p0, v0, v1}}, Landroid/widget/Toast;->makeText(Landroid/content/Context;Ljava/lang/CharSequence;I)Landroid/widget/Toast;
    move-result-object v2
    invoke-virtual {{v2}}, Landroid/widget/Toast;->show()V

    invoke-virtual {{p0}}, Landroid/app/Application;->getApplicationInfo()Landroid/content/pm/ApplicationInfo;
    move-result-object v0
    iget-object v0, v0, Landroid/content/pm/ApplicationInfo;->nativeLibraryDir:Ljava/lang/String;
    new-instance v1, Ljava/io/File;
    const-string v2, "lib{lib}.config.so"
    invoke-direct {{v1, v0, v2}}, Ljava/io/File;-><init>(Ljava/lang/String;Ljava/lang/String;)V
    invoke-virtual {{v1}}, Ljava/io/File;->exists()Z
    move-result v3
    new-instance v1, Ljava/io/File;
    const-string v2, "lib{lib}.script.so"
    invoke-direct {{v1, v0, v2}}, Ljava/io/File;-><init>(Ljava/lang/String;Ljava/lang/String;)V
    invoke-virtual {{v1}}, Ljava/io/File;->exists()Z
    move-result v0
    new-instance v1, Ljava/lang/StringBuilder;
    invoke-direct {{v1}}, Ljava/lang/StringBuilder;-><init>()V
    const-string v2, "FTS-INIT: cfg="
    invoke-virtual {{v1, v2}}, Ljava/lang/StringBuilder;->append(Ljava/lang/String;)Ljava/lang/StringBuilder;
    invoke-virtual {{v1, v3}}, Ljava/lang/StringBuilder;->append(I)Ljava/lang/StringBuilder;
    const-string v2, " scr="
    invoke-virtual {{v1, v2}}, Ljava/lang/StringBuilder;->append(Ljava/lang/String;)Ljava/lang/StringBuilder;
    invoke-virtual {{v1, v0}}, Ljava/lang/StringBuilder;->append(I)Ljava/lang/StringBuilder;
    invoke-virtual {{v1}}, Ljava/lang/StringBuilder;->toString()Ljava/lang/String;
    move-result-object v0
    const/4 v1, 1
    invoke-static {{p0, v0, v1}}, Landroid/widget/Toast;->makeText(Landroid/content/Context;Ljava/lang/CharSequence;I)Landroid/widget/Toast;
    move-result-object v2
    invoke-virtual {{v2}}, Landroid/widget/Toast;->show()V

    invoke-super {{p0}}, L{super_path};->onCreate()V
    return-void
.end method
"""


def notice(msg: str) -> None:
    print(msg)
    if __import__("os").environ.get("GITHUB_ACTIONS"):
        print(f"::notice::{msg}")


def error(msg: str) -> None:
    print(msg, file=sys.stderr)
    if __import__("os").environ.get("GITHUB_ACTIONS"):
        print(f"::error::{msg}")


def norm(name: str, pkg: str) -> str:
    if name.startswith("."):
        return pkg + name
    if "." not in name:
        return pkg + "." + name
    return name


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--decoded", required=True, help="dir decodificado por apktool")
    ap.add_argument("--lib", default="ftsgadget", help="nombre de lib (sin lib/.so)")
    args = ap.parse_args(argv)

    dec = pathlib.Path(args.decoded)
    man_path = dec / "AndroidManifest.xml"
    if not man_path.exists():
        error("AndroidManifest.xml no encontrado")
        return 2
    manifest = man_path.read_text(encoding="utf-8", errors="replace")

    pm = re.search(r'<manifest\b[^>]*\bpackage="([^"]+)"', manifest)
    if not pm:
        error("package no encontrado en el manifiesto")
        return 3
    pkg = pm.group(1)

    super_name = "android.app.Application"
    am = re.search(r"<application\b([^>]*?)>", manifest, re.S)
    if not am:
        error("tag <application> no encontrado")
        return 4
    attrs = am.group(1)
    nm = re.search(r'android:name="([^"]+)"', attrs)
    if nm and nm.group(1):
        super_name = norm(nm.group(1), pkg)
    notice(f"Application original: {super_name}")

    cls_name = pkg + ".GadgetInit"
    cls_path = cls_name.replace(".", "/")
    super_path = super_name.replace(".", "/")

    #1. smali de la nueva Application
    smali = dec / "smali" / (cls_path + ".smali")
    smali.parent.mkdir(parents=True, exist_ok=True)
    smali.write_text(
        TPL.format(cls_path=cls_path, super_path=super_path, lib=args.lib),
        encoding="utf-8",
    )
    notice(f"smali creado: {smali.relative_to(dec)}")

    #2. manifiesto → android:name + extractNativeLibs=true (CRÍTICO: si es
    # false, Android no extrae .so y el gadget no encuentra su config/script
    # en el filesystem → cae en modo listen silencioso).
    if nm:
        new_attrs = attrs[: nm.start()] + f'android:name="{cls_name}"' + attrs[nm.end():]
    else:
        new_attrs = f' android:name="{cls_name}"' + attrs
    if re.search(r'extractNativeLibs="[^"]*"', new_attrs):
        new_attrs = re.sub(r'extractNativeLibs="[^"]*"', 'extractNativeLibs="true"', new_attrs)
        notice("manifest: extractNativeLibs forzado a true")
    else:
        new_attrs = ' android:extractNativeLibs="true"' + new_attrs
        notice("manifest: extractNativeLibs=true insertado")
    nuevo = manifest[: am.start(1)] + new_attrs + manifest[am.end(1):]
    man_path.write_text(nuevo, encoding="utf-8")
    notice(f"manifest: application android:name={cls_name}")
    notice(f"inyeccion lista: System.loadLibrary(\"{args.lib}\") en onCreate (antes de super)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
