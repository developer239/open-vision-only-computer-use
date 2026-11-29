cmake_minimum_required(VERSION 3.28)
project(familiar LANGUAGES C CXX)

if(APPLE)
    enable_language(OBJCXX)
endif()

set(CMAKE_CXX_STANDARD 23)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_OBJCXX_STANDARD 23)
set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

include(FetchContent)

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
FetchContent_MakeAvailable(SDL3 json robot)

add_executable(familiar-engine
    app/engine/src/main.cpp
    app/engine/src/Frame.cpp
    app/engine/src/Input.cpp
    app/engine/src/Look.cpp
    app/engine/src/Overlay.cpp
    app/engine/src/Runtime.cpp
    app/engine/src/Speech.cpp
    app/engine/src/Tracker.cpp
)

if(APPLE)
    target_sources(familiar-engine PRIVATE app/engine/src/OverlayWindow.mac.mm app/engine/src/Frame.mac.mm app/engine/src/Ocr.mac.mm)
    target_link_libraries(familiar-engine PRIVATE "-framework AppKit" "-framework CoreVideo" "-framework CoreGraphics" "-framework Vision")
elseif(WIN32)
    target_sources(familiar-engine PRIVATE app/engine/src/OverlayWindow.win.cpp app/engine/src/Frame.win.cpp app/engine/src/Ocr.win.cpp)
else()
    message(FATAL_ERROR "Familiar supports macOS and Windows")
endif()

target_compile_options(familiar-engine PRIVATE
    $<$<CXX_COMPILER_ID:MSVC>:/W4 /utf-8>
    $<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-Wall -Wextra>
)
target_link_libraries(familiar-engine PRIVATE SDL3::SDL3 nlohmann_json::nlohmann_json robot::robot)

