#pragma once

#include <cstdint>
#include <format>
#include <map>
#include <optional>
#include <stdexcept>
#include <string>
#include <variant>
#include <vector>

#include <nlohmann/json.hpp>

// The newline-delimited JSON spoken with the runtime process. Its TypeScript
// counterpart is app/runtime/src/protocol.ts, and the two change together.
namespace familiar {

// A rectangle in global desktop points, across every monitor.
struct DesktopRect {
  float x = 0;
  float y = 0;
  float width = 0;
  float height = 0;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(DesktopRect, x, y, width, height)

struct DetectedObject {
  std::string label;
  float confidence = 0;
  float x = 0;
  float y = 0;
  float width = 0;
  float height = 0;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(
    DetectedObject, label, confidence, x, y, width, height
)

struct Snapshot {
  std::int64_t frameId = 0;
  std::int64_t captureTimeNs = 0;
  std::vector<DetectedObject> objects;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(Snapshot, frameId, captureTimeNs, objects)

struct Color {
  std::uint8_t r = 0;
  std::uint8_t g = 0;
  std::uint8_t b = 0;
  std::uint8_t a = 255;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(Color, r, g, b, a)

// All coordinates are global desktop points, across every monitor.
struct Rect {
  float x = 0;
  float y = 0;
  float width = 0;
  float height = 0;
  Color color;
  bool isFilled = false;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(Rect, x, y, width, height, color, isFilled)

struct Line {
  float x1 = 0;
  float y1 = 0;
  float x2 = 0;
  float y2 = 0;
  Color color;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(Line, x1, y1, x2, y2, color)

struct Text {
  float x = 0;
  float y = 0;
  std::string text;
  Color color;
  float scale = 1;
  // Sized to the text, so it stays out of the way however far a look zooms in.
  Color background{.a = 0};
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE_WITH_DEFAULT(
    Text, x, y, text, color, scale, background
)

using DrawItem = std::variant<Rect, Line, Text>;

inline void from_json(const nlohmann::json& json, DrawItem& item) {
  const auto type = json.at("type").get<std::string>();

  if (type == "rect") {
    item = json.get<Rect>();
  } else if (type == "line") {
    item = json.get<Line>();
  } else if (type == "text") {
    item = json.get<Text>();
  } else {
    throw std::invalid_argument(std::format("Unknown draw item '{}'", type));
  }
}

struct DrawList {
  std::int64_t frameId = 0;
  std::int64_t captureTimeNs = 0;
  std::vector<DrawItem> items;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(DrawList, frameId, captureTimeNs, items)

// A mark that follows what it was put on, in desktop points.
struct TrackedMark {
  std::int64_t id = 0;
  float x = 0;
  float y = 0;
  float width = 0;
  float height = 0;
  bool isLost = false;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE_WITH_DEFAULT(
    TrackedMark, id, x, y, width, height, isLost
)

// Asks for an image of the screen as it looks to the user, overlay included.
struct LookRequest {
  std::string path;
  std::optional<DesktopRect> region;
  bool hasGrid = false;
};

inline void from_json(const nlohmann::json& json, LookRequest& request) {
  json.at("path").get_to(request.path);
  json.at("hasGrid").get_to(request.hasGrid);

  if (const auto& region = json.at("region"); !region.is_null()) {
    request.region = region.get<DesktopRect>();
  }
}

struct LookResult {
  std::string path;
  DesktopRect region;
  int imageWidth = 0;
  int imageHeight = 0;
  std::int64_t captureTimeNs = 0;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(
    LookResult, path, region, imageWidth, imageHeight, captureTimeNs
)

// One line of text on screen, in desktop points.
struct TextLine {
  std::string text;
  float x = 0;
  float y = 0;
  float width = 0;
  float height = 0;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(TextLine, text, x, y, width, height)

// All regions of one read come from the same frame, without any overlay.
struct ReadResult {
  std::int64_t captureTimeNs = 0;
  std::map<std::string, std::vector<TextLine>> regions;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(ReadResult, captureTimeNs, regions)

}  // namespace familiar
