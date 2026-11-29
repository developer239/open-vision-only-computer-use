#include "Tray.h"

#include <algorithm>
#include <cmath>
#include <string_view>

namespace familiar {

namespace {

// SDL shows the macOS menu bar icon at 22x22 points
// (src/tray/cocoa/SDL_tray.m), 44 pixels on a Retina display.
constexpr int kIconSize = 44;
// Windows shows notification area icons at 16 pixels at 100% scale
// (SM_CXSMICON), where this still leaves a ring 2 pixels wide.
constexpr float kRingWidth = 6;
// One pixel short of the border, room for the anti-aliased edge.
constexpr float kRingOuterRadius = kIconSize / 2.0f - 1;
// The color of the overlay's marks, MAGENTA in app/server/overlay.ts, which
// reads on light and dark menu bars alike.
constexpr SDL_Color kRingColor{.r = 255, .g = 0, .b = 255, .a = 255};

std::expected<SurfacePointer, std::string> drawIcon() {
  SurfacePointer icon(
      SDL_CreateSurface(kIconSize, kIconSize, SDL_PIXELFORMAT_RGBA32)
  );
  if (!icon) return std::unexpected(sdlError("Create tray icon"));

  const auto center = kIconSize / 2.0f;
  const auto innerRadius = kRingOuterRadius - kRingWidth;

  for (int y = 0; y < kIconSize; y++) {
    for (int x = 0; x < kIconSize; x++) {
      // How far the pixel's center lies inside the ring, as its coverage.
      const auto distance = std::hypot(
          static_cast<float>(x) + 0.5f - center,
          static_cast<float>(y) + 0.5f - center
      );
      const auto inside =
          std::min(kRingOuterRadius - distance, distance - innerRadius);
      const auto coverage = std::clamp(inside + 0.5f, 0.0f, 1.0f);

      SDL_WriteSurfacePixel(
          icon.get(),
          x,
          y,
          kRingColor.r,
          kRingColor.g,
          kRingColor.b,
          static_cast<Uint8>(std::lround(coverage * kRingColor.a))
      );
    }
  }

  return icon;
}

void sendMenuEvent(void* runtime, const std::string_view item) {
  static_cast<Runtime*>(runtime)->sendEvent(
      {{"event", "menu"}, {"item", item}}
  );
}

}  // namespace

std::expected<TrayPointer, std::string> createTray(Runtime& runtime) {
  const auto icon = drawIcon();
  if (!icon) return std::unexpected(icon.error());

  // SDL copies the icon, so it may go once the tray exists.
  TrayPointer tray(SDL_CreateTray(icon->get(), "Familiar"));
  if (!tray) return std::unexpected(sdlError("Create tray"));

  const auto menu = SDL_CreateTrayMenu(tray.get());
  if (!menu) return std::unexpected(sdlError("Create tray menu"));

  // SDL calls these on the main thread, while it waits for events.
  const auto addEntry = [&](const char* label,
                            const SDL_TrayCallback onSelect) {
    const auto entry =
        SDL_InsertTrayEntryAt(menu, -1, label, SDL_TRAYENTRY_BUTTON);
    if (entry) SDL_SetTrayEntryCallback(entry, onSelect, &runtime);

    return entry != nullptr;
  };

  const auto isFilled =
      addEntry(
          "Listen",
          [](void* target, SDL_TrayEntry*) { sendMenuEvent(target, "listen"); }
      ) &&
      addEntry(
          "Always listening on or off",
          [](void* target, SDL_TrayEntry*) {
            sendMenuEvent(target, "always-listening");
          }
      ) &&
      addEntry(
          "Settings",
          [](void* target, SDL_TrayEntry*) {
            sendMenuEvent(target, "settings");
          }
      ) &&
      SDL_InsertTrayEntryAt(menu, -1, nullptr, 0) &&
      addEntry("Quit Familiar", [](void*, SDL_TrayEntry*) { requestQuit(); });
  if (!isFilled) return std::unexpected(sdlError("Add tray menu entry"));

  return tray;
}

}  // namespace familiar
