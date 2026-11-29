#pragma once

#include <expected>
#include <format>
#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include <SDL3/SDL.h>

#include "Protocol.h"

namespace computer_use {

// Destroys an SDL object with the function SDL has for it.
template <auto destroy>
struct SdlDeleter {
  void operator()(auto* object) const { destroy(object); }
};

using RendererPointer =
    std::unique_ptr<SDL_Renderer, SdlDeleter<SDL_DestroyRenderer>>;
using SurfacePointer =
    std::unique_ptr<SDL_Surface, SdlDeleter<SDL_DestroySurface>>;
using WindowPointer = std::unique_ptr<SDL_Window, SdlDeleter<SDL_DestroyWindow>>;

inline std::string sdlError(const std::string_view action) {
  return std::format("{}: {}", action, SDL_GetError());
}

template <class... TVisitors>
struct Overloaded : TVisitors... {
  using TVisitors::operator()...;
};

// Applies what SDL has no flag for: click-through, staying above other windows
// and on every Space, and exclusion from screen capture where the OS allows it.
void configureOverlayWindow(SDL_Window* window);

// Draws one item in the renderer's own units, with origin at its top left.
void drawItem(SDL_Renderer* renderer, const DrawItem& item, SDL_FPoint origin);

// Draws what the bot is thinking on top of the whole desktop, or into an
// offscreen image when nothing is allowed on screen.
class Overlay final {
 public:
  static std::expected<Overlay, std::string> onDesktop();
  static std::expected<Overlay, std::string> offscreen(int width, int height);

  void render(const std::vector<DrawItem>& items);
  std::expected<void, std::string> saveImage(const std::string& path) const;

 private:
  // Members declare the destruction order: a renderer dies before its target.
  struct Target {
    WindowPointer window;
    SurfacePointer surface;
    RendererPointer renderer;
    SDL_FPoint origin{};
  };

  std::vector<Target> targets_;
};

}  // namespace computer_use
