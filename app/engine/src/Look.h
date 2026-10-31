#pragma once

#include <expected>
#include <string>
#include <vector>

#include "Frame.h"
#include "Protocol.h"

namespace familiar {

// Saves part of a frame as a PNG with the given items drawn on it, so an agent
// sees what the user sees and can check that a mark sits where it should. The
// capture itself never contains the overlay.
std::expected<LookResult, std::string> saveLook(
    const Frame& frame, const DesktopRect& shows,
    const std::vector<DrawItem>& items, const LookRequest& request
);

}  // namespace familiar
