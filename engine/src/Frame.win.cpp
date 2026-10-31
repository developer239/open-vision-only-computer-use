#include "Frame.h"

namespace familiar {

std::expected<Frame, std::string> frameFromCapture(
    const robot::VideoFrame& /* capture */,
    const std::int64_t /* captureTimeNs */
) {
  return std::unexpected("Reading captured frames is not available on Windows yet");
}

}  // namespace familiar
