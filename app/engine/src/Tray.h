#pragma once

#include <expected>
#include <memory>
#include <string>

#include <SDL3/SDL.h>

#include "Overlay.h"
#include "Runtime.h"

namespace computer_use {

using TrayPointer = std::unique_ptr<SDL_Tray, SdlDeleter<SDL_DestroyTray>>;

// The menu bar icon on macOS and the notification area icon on Windows. Its
// menu tells the runtime what the user picked, or quits like the panic key. It
// must outlive neither the runtime nor the main thread that created it.
std::expected<TrayPointer, std::string> createTray(Runtime& runtime);

}  // namespace computer_use
