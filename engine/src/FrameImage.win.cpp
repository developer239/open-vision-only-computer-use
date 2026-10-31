#include "FrameImage.h"

namespace familiar {

std::expected<void, std::string> saveFrameImage(
    const robot::VideoFrame& /* frame */, const std::string& /* path */
) {
  return std::unexpected("Saving captured frames is not available on Windows yet");
}

}  // namespace familiar
