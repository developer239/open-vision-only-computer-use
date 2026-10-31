#pragma once

#include <expected>
#include <string>

#include "robot/VideoFrame.h"

namespace familiar {

// Saves a captured frame as a BMP, so people and agents can see what the engine
// sees.
std::expected<void, std::string> saveFrameImage(
    const robot::VideoFrame& frame, const std::string& path
);

}  // namespace familiar
