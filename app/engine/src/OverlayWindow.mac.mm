#import <AppKit/AppKit.h>

#include "Overlay.h"

namespace computer_use {

void configureOverlayWindow(SDL_Window* window) {
  NSWindow* nsWindow = (__bridge NSWindow*)SDL_GetPointerProperty(
      SDL_GetWindowProperties(window),
      SDL_PROP_WINDOW_COCOA_WINDOW_POINTER,
      nullptr
  );

  // SDL resets ignoresMouseEvents on every mouse move over a transparent window,
  // so the window must not receive those events at all.
  nsWindow.acceptsMouseMovedEvents = NO;
  nsWindow.ignoresMouseEvents = YES;
  nsWindow.hasShadow = NO;
  nsWindow.level = NSScreenSaverWindowLevel;
  nsWindow.collectionBehavior = NSWindowCollectionBehaviorCanJoinAllSpaces |
                                NSWindowCollectionBehaviorFullScreenAuxiliary |
                                NSWindowCollectionBehaviorStationary |
                                NSWindowCollectionBehaviorIgnoresCycle;
}

}  // namespace computer_use
