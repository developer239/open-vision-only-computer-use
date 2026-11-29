#pragma once

#include <expected>
#include <memory>
#include <string>
#include <vector>

#include <SDL3/SDL.h>

#include "Protocol.h"

namespace familiar {

// Applies what SDL has no flag for: click-through, staying above other windows
// and on every Space, and exclusion from screen capture where the OS allows it.
void configureOverlayWindow(SDL_Window* window);

// Draws one item in the renderer's own units, with origin at its top left.
void drawItem(
    SDL_Renderer* renderer, const DrawItem& item, float originX, float originY
);

// Draws what the bot is thinking on top of the whole desktop, or into an
// offscreen image when nothing is allowed on screen.
class Overlay final {
 public:
  static std::expected<Overlay, std::string> onDesktop();
  static std::expected<Overlay, std::string> offscreen(int width, int height);

  void render(const std::vector<DrawItem>& items);
  std::expected<void, std::string> saveImage(const std::string& path) const;

 private:
  struct WindowDeleter {
    void operator()(SDL_Window* window) const { SDL_DestroyWindow(window); }
  };

  struct RendererDeleter {
    void operator()(SDL_Renderer* renderer) const {
      SDL_DestroyRenderer(renderer);
    }
  };

  struct SurfaceDeleter {
    void operator()(SDL_Surface* surface) const { SDL_DestroySurface(surface); }
  };

  // Members declare the destruction order: a renderer dies before its target.
  struct Target {
    std::unique_ptr<SDL_Window, WindowDeleter> window;
    std::unique_ptr<SDL_Surface, SurfaceDeleter> surface;
    std::unique_ptr<SDL_Renderer, RendererDeleter> renderer;
    SDL_FPoint origin{};
  };

  std::vector<Target> targets_;
};

}  // namespace familiar
