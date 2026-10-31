#include <windows.h>

#include "Overlay.h"

namespace familiar {

void configureOverlayWindow(SDL_Window* window) {
  const auto hwnd = static_cast<HWND>(SDL_GetPointerProperty(
      SDL_GetWindowProperties(window),
      SDL_PROP_WINDOW_WIN32_HWND_POINTER,
      nullptr
  ));
  const auto style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);

  SetWindowLongPtrW(
      hwnd,
      GWL_EXSTYLE,
      style | WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE |
          WS_EX_TOOLWINDOW | WS_EX_TOPMOST
  );

  // A layered window stays invisible until its attributes are set.
  SetLayeredWindowAttributes(hwnd, 0, 255, LWA_ALPHA);
  SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE);
}

}  // namespace familiar
