/* jni_bridge.cpp — entrada Java (fase4: System.loadLibrary("ftsgrass")).
   En la fase2 (frida-gadget) la lib se llama desde el script por sus
   exports C, así que este archivo solo aporta el JNI_OnLoad. */
#include <jni.h>
#include "fts_grass.h"

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM *vm, void *reserved) {
    (void)vm; (void)reserved;
    return JNI_VERSION_1_6;
}
