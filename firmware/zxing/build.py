# zxing-cpp has no PlatformIO manifest, so this compiles the files we need from it.
import os

Import("env")  # noqa: F821

source = os.path.join(env.subst("$PROJECT_LIBDEPS_DIR"), env.subst("$PIOENV"), "zxing-cpp", "core", "src")
config = env.subst("$PROJECT_DIR/zxing")
wanted = open(os.path.join(config, "sources.txt")).read().split()

env.Append(CPPPATH=[config, source], CPPDEFINES=["ZXING_INTERNAL"])
env.BuildSources("$BUILD_DIR/zxing", source, ["-<*>"] + ["+<%s>" % name for name in wanted])
env.BuildSources("$BUILD_DIR/zxing_extra", config, ["-<*>", "+<no_film_edge.cpp>"])
