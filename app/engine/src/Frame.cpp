#include "Frame.h"

#include <format>

#include <SDL3/SDL.h>

namespace computer_use {

std::expected<Frame, std::string> loadFrame(const std::string& path) {
  const auto loaded = SDL_LoadBMP(path.c_str());
  if (!loaded) {
    return std::unexpected(std::format("Load {}: {}", path, SDL_GetError()));
  }

  const auto converted = SDL_ConvertSurface(loaded, SDL_PIXELFORMAT_BGRA32);
  SDL_DestroySurface(loaded);

  if (!converted) {
    return std::unexpected(std::format("Convert {}: {}", path, SDL_GetError()));
  }

  return Frame{
      .pixels = std::shared_ptr<const std::uint8_t>(
          static_cast<const std::uint8_t*>(converted->pixels),
          [converted](const std::uint8_t*) { SDL_DestroySurface(converted); }
      ),
      .width = converted->w,
      .height = converted->h,
      .bytesPerRow = converted->pitch,
  };
}

}  // namespace computer_use
