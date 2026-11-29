#include "Frame.h"

#include "robot/win/VideoFrame.h"

namespace computer_use {

std::expected<Frame, std::string> frameFromCapture(
    const robot::VideoFrame& capture, const std::int64_t captureTimeNs
) {
  const auto& buffer = robot::win::pixelBuffer(capture);

  return Frame{
      .pixels = std::shared_ptr<const std::uint8_t>(
          buffer.pixels,
          [capture](const std::uint8_t*) {}
      ),
      .width = buffer.width,
      .height = buffer.height,
      .bytesPerRow = buffer.bytesPerRow,
      .captureTimeNs = captureTimeNs,
  };
}

}  // namespace computer_use
