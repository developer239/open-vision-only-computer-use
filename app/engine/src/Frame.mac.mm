#include "Frame.h"

#include "robot/mac/VideoFrame.h"

namespace computer_use {

std::expected<Frame, std::string> frameFromCapture(
    const robot::VideoFrame& capture, const std::int64_t captureTimeNs
) {
  const auto buffer = robot::mac::cvPixelBuffer(capture);

  if (CVPixelBufferLockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly) !=
      kCVReturnSuccess) {
    return std::unexpected("Lock captured frame");
  }

  return Frame{
      .pixels = std::shared_ptr<const std::uint8_t>(
          static_cast<const std::uint8_t*>(CVPixelBufferGetBaseAddress(buffer)),
          [capture, buffer](const std::uint8_t*) {
            CVPixelBufferUnlockBaseAddress(buffer, kCVPixelBufferLock_ReadOnly);
          }
      ),
      .width = static_cast<int>(CVPixelBufferGetWidth(buffer)),
      .height = static_cast<int>(CVPixelBufferGetHeight(buffer)),
      .bytesPerRow = static_cast<int>(CVPixelBufferGetBytesPerRow(buffer)),
      .captureTimeNs = captureTimeNs,
  };
}

}  // namespace computer_use
