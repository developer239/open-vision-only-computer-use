#include "FrameImage.h"

#include <format>

#include <SDL3/SDL.h>

#include "robot/mac/VideoFrame.h"

namespace familiar {

std::expected<void, std::string> saveFrameImage(
    const robot::VideoFrame& frame, const std::string& path
) {
  const auto pixels = robot::mac::cvPixelBuffer(frame);

  CVPixelBufferLockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly);

  const auto surface = SDL_CreateSurfaceFrom(
      static_cast<int>(CVPixelBufferGetWidth(pixels)),
      static_cast<int>(CVPixelBufferGetHeight(pixels)),
      SDL_PIXELFORMAT_BGRA32,
      CVPixelBufferGetBaseAddress(pixels),
      static_cast<int>(CVPixelBufferGetBytesPerRow(pixels))
  );
  const auto isSaved = surface != nullptr && SDL_SaveBMP(surface, path.c_str());

  SDL_DestroySurface(surface);
  CVPixelBufferUnlockBaseAddress(pixels, kCVPixelBufferLock_ReadOnly);

  if (!isSaved) {
    return std::unexpected(std::format("Save frame: {}", SDL_GetError()));
  }

  return {};
}

}  // namespace familiar
