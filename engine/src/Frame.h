#pragma once

#include <cstdint>
#include <expected>
#include <memory>
#include <string>

#include "robot/VideoFrame.h"

namespace familiar {

// One image moving through the pipeline, from the screen or from a file. The
// pixels are BGRA and stay valid for as long as any copy of the frame exists.
struct Frame {
  std::shared_ptr<const std::uint8_t> pixels;
  int width = 0;
  int height = 0;
  int bytesPerRow = 0;
  std::int64_t captureTimeNs = 0;
};

std::expected<Frame, std::string> frameFromCapture(
    const robot::VideoFrame& capture, std::int64_t captureTimeNs
);

std::expected<Frame, std::string> loadFrame(const std::string& path);
std::expected<void, std::string> saveFrame(
    const Frame& frame, const std::string& path
);

}  // namespace familiar
