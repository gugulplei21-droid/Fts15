cmake_minimum_required(VERSION 3.21)
project(ftsgrass C CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(ftsgrass SHARED
    src/fts_grass.cpp
    src/jni_bridge.cpp
)

target_include_directories(ftsgrass PRIVATE src)
target_compile_options(ftsgrass PRIVATE -O2 -fno-exceptions)  # sin -visibility=hidden: todos los symbols exportados

find_library(LOG_LIB log)
find_library(GLESV2_LIB GLESv2)
find_library(EGL_LIB EGL)

target_link_libraries(ftsgrass ${LOG_LIB} ${GLESV2_LIB} ${EGL_LIB})
