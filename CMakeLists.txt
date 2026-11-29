cmake_minimum_required(VERSION 3.28)

# The oldest macOS the app runs on, which tools/package.ts also declares.
set(CMAKE_OSX_DEPLOYMENT_TARGET 14.0 CACHE STRING "")

project(open-vision-only-computer-use LANGUAGES C CXX)

if(APPLE)
    # OBJC is for ggml's Metal backend, which whisper-cli runs on.
    enable_language(OBJC OBJCXX)
endif()

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_OBJCXX_STANDARD 23)
set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

include(FetchContent)

# The C runtime is linked in, so Windows needs no Visual C++ redistributable. The
# policy makes subprojects that declare an older CMake honour it too.
set(CMAKE_POLICY_DEFAULT_CMP0091 NEW)
set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>")

set(SDL_SHARED OFF)
set(SDL_STATIC ON)
set(SDL_TEST_LIBRARY OFF)

FetchContent_Declare(SDL3
    GIT_REPOSITORY https://github.com/libsdl-org/SDL
    GIT_TAG release-3.4.18
    GIT_SHALLOW TRUE
)
FetchContent_Declare(json
    URL https://github.com/nlohmann/json/releases/download/v3.12.0/json.tar.xz
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_Declare(robot
    GIT_REPOSITORY https://github.com/developer239/robot-cpp
    GIT_TAG 7d371688dac7b292526bad994e7d8861c83bb96b
)

# whisper-cli is built here so the installer can ship speech to text. One static
# executable: not tuned to the machine that builds it, so a CI build runs on other
# CPUs (x86 code still uses AVX2, which tools/computer-use.iss checks for), no OpenMP, whose runtime is a separate library on both
# platforms. Metal stays on macOS, its shader library embedded in the binary.
# Its tests, examples and server are off by default for a subproject, and only
# the targets whisper-cli needs are built.
set(CMAKE_POLICY_DEFAULT_CMP0077 NEW)
set(BUILD_SHARED_LIBS OFF)
set(WHISPER_BUILD_EXAMPLES ON)
set(GGML_NATIVE OFF)
set(GGML_OPENMP OFF)
set(GGML_METAL_EMBED_LIBRARY ON)

FetchContent_Declare(whisper
    GIT_REPOSITORY https://github.com/ggml-org/whisper.cpp
    GIT_TAG v1.9.6
    GIT_SHALLOW TRUE
    EXCLUDE_FROM_ALL
)
FetchContent_MakeAvailable(SDL3 json robot whisper)

add_executable(computer-use-engine
    app/engine/src/main.cpp
    app/engine/src/App.cpp
    app/engine/src/Frame.cpp
    app/engine/src/Input.cpp
    app/engine/src/Look.cpp
    app/engine/src/Overlay.cpp
    app/engine/src/Runtime.cpp
    app/engine/src/Speech.cpp
    app/engine/src/Tracker.cpp
    app/engine/src/Tray.cpp
)

if(APPLE)
    target_sources(computer-use-engine PRIVATE app/engine/src/OverlayWindow.mac.mm app/engine/src/Frame.mac.mm app/engine/src/Ocr.mac.mm app/engine/src/Permissions.mac.mm)
    target_link_libraries(computer-use-engine PRIVATE "-framework AppKit" "-framework CoreVideo" "-framework CoreGraphics" "-framework Vision" "-framework AVFoundation" "-framework ApplicationServices")
elseif(WIN32)
    target_sources(computer-use-engine PRIVATE app/engine/src/OverlayWindow.win.cpp app/engine/src/Frame.win.cpp app/engine/src/Ocr.win.cpp)
else()
    message(FATAL_ERROR "Vision supports macOS and Windows")
endif()

target_compile_options(computer-use-engine PRIVATE
    $<$<CXX_COMPILER_ID:MSVC>:/W4 /utf-8>
    $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-Wall -Wextra>
)
# The name people see, kept once in package.json.
file(READ package.json PACKAGE_JSON)
string(JSON PRODUCT_NAME GET "${PACKAGE_JSON}" productName)
target_compile_definitions(computer-use-engine PRIVATE PRODUCT_NAME="${PRODUCT_NAME}")
target_link_libraries(computer-use-engine PRIVATE SDL3::SDL3 nlohmann_json::nlohmann_json robot::robot)

# A Windows app with no console window of its own; computer-use start hands it log files instead.
set_target_properties(computer-use-engine PROPERTIES WIN32_EXECUTABLE TRUE)

# Next to computer-use-engine, where the CLI and the installer look for it. The
# directory is the engine's default one, which multi-config generators also
# extend with the configuration name.
set_target_properties(whisper-cli PROPERTIES RUNTIME_OUTPUT_DIRECTORY ${CMAKE_BINARY_DIR})
add_dependencies(computer-use-engine whisper-cli)

