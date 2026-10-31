#include "Frame.h"

#include <format>

#include <SDL3/SDL.h>

namespace familiar {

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

std::expected<void, std::string> saveFrame(
    const Frame& frame, const std::string& path
) {
  // SDL only reads through this pointer when saving.
  const auto surface = SDL_CreateSurfaceFrom(
      frame.width,
      frame.height,
      SDL_PIXELFORMAT_BGRA32,
      const_cast<std::uint8_t*>(frame.pixels.get()),
      frame.bytesPerRow
  );
  const auto isSaved = surface && SDL_SaveBMP(surface, path.c_str());

  SDL_DestroySurface(surface);

  if (!isSaved) {
    return std::unexpected(std::format("Save {}: {}", path, SDL_GetError()));
  }

  return {};
}

}  // namespace familiar
