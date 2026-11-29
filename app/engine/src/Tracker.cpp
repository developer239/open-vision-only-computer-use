#include "Tracker.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <utility>

namespace computer_use {

namespace {

constexpr auto kTrackInterval = std::chrono::milliseconds(100);
constexpr float kPictureLongEdge = 32;
// How alike a picture and a place must be, from -1 to 1. Comparing shapes rather
// than brightness keeps a mark on a menu item that lights up under the cursor.
constexpr float kStillThreshold = 0.92F;
constexpr float kFoundThreshold = 0.65F;
constexpr float kRefreshThreshold = 0.8F;
// Sprites animate, so the picture slowly follows what the object looks like now.
constexpr float kRefreshWeight = 0.2F;
constexpr float kMinimumDetail = 3;
constexpr float kMinimumSearchPoints = 60;
// Among identical objects, the nearest is the same one.
constexpr float kDistancePenalty = 0.1F;
// Measured in frame time, so a slow machine that checks less often loses a mark as soon as a fast one.
constexpr std::int64_t kLostAfterNs = 1'000'000'000;
// Something that has gone is rarely back at once, and searching is the expensive part.
constexpr int kUpdatesPerLostSearch = 10;
constexpr float kMovedPoints = 0.5F;
constexpr float kBlue = 0.114F;
constexpr float kGreen = 0.587F;
constexpr float kRed = 0.299F;

// Grey values of a grid over the frame, repeating the edge outside of it.
std::vector<float> sample(
    const Frame& frame, const float left, const float top, const float step,
    const int width, const int height
) {
  std::vector<float> values(static_cast<std::size_t>(width) * height);

  for (int y = 0; y < height; y++) {
    const auto row = std::clamp(
        static_cast<int>(top + static_cast<float>(y) * step),
        0,
        frame.height - 1
    );
    const auto* line = frame.pixels.get() + static_cast<std::ptrdiff_t>(row) * frame.bytesPerRow;

    for (int x = 0; x < width; x++) {
      const auto column = std::clamp(
          static_cast<int>(left + static_cast<float>(x) * step),
          0,
          frame.width - 1
      );
      const auto* pixel = line + static_cast<std::ptrdiff_t>(column) * 4;

      values[static_cast<std::size_t>(y) * width + x] =
          kBlue * pixel[0] + kGreen * pixel[1] + kRed * pixel[2];
    }
  }

  return values;
}

float similarity(
    const std::vector<float>& area, const int areaWidth, const int atX, const int atY,
    const std::vector<float>& picture, const int width, const int height
) {
  float areaMean = 0;
  float pictureMean = 0;

  for (int y = 0; y < height; y++) {
    const auto* row = &area[static_cast<std::size_t>(y + atY) * areaWidth + atX];
    const auto* other = &picture[static_cast<std::size_t>(y) * width];

    for (int x = 0; x < width; x++) {
      areaMean += row[x];
      pictureMean += other[x];
    }
  }

  const auto count = static_cast<float>(width * height);

  areaMean /= count;
  pictureMean /= count;

  float together = 0;
  float areaEnergy = 0;
  float pictureEnergy = 0;

  for (int y = 0; y < height; y++) {
    const auto* row = &area[static_cast<std::size_t>(y + atY) * areaWidth + atX];
    const auto* other = &picture[static_cast<std::size_t>(y) * width];

    for (int x = 0; x < width; x++) {
      const auto a = row[x] - areaMean;
      const auto b = other[x] - pictureMean;

      together += a * b;
      areaEnergy += a * a;
      pictureEnergy += b * b;
    }
  }

  const auto scale = std::sqrt(areaEnergy * pictureEnergy);

  return scale > 0 ? together / scale : 0;
}

}  // namespace

Tracker::Tracker(
    Latest<Frame>& newestFrame, const DesktopRect& shows, OnChange onChange
)
    : newestFrame_(newestFrame),
      shows_(shows),
      onChange_(std::move(onChange)),
      thread_([this](const std::stop_token& stop) { trackLoop(stop); }) {}

void Tracker::follow(const std::vector<TrackedMark>& marks) {
  const std::scoped_lock lock(mutex_);

  requested_ = marks;
}

Tracker::Picture Tracker::takePicture(
    const TrackedMark& mark, const Frame& frame
) const {
  const auto pixelsPerPoint = static_cast<float>(frame.width) / shows_.width;
  const auto longEdge = std::max(mark.width, mark.height) * pixelsPerPoint;
  const auto step = std::max(1.0F, longEdge / kPictureLongEdge);
  const auto width = std::max(1, static_cast<int>(mark.width * pixelsPerPoint / step));
  const auto height = std::max(1, static_cast<int>(mark.height * pixelsPerPoint / step));
  auto pixels = sample(
      frame,
      (mark.x - shows_.x) * pixelsPerPoint,
      (mark.y - shows_.y) * pixelsPerPoint,
      step,
      width,
      height
  );
  float mean = 0;

  for (const auto value : pixels) mean += value;

  mean /= static_cast<float>(pixels.size());

  float energy = 0;

  for (const auto value : pixels) energy += (value - mean) * (value - mean);

  const auto detail = std::sqrt(energy / static_cast<float>(pixels.size()));

  return {
      .pixels = std::move(pixels),
      .width = width,
      .height = height,
      .pixelStep = step,
      .hasDetail = detail >= kMinimumDetail,
  };
}

bool Tracker::update(Followed& followed, const Frame& frame) const {
  auto& picture = followed.picture;
  auto& mark = followed.mark;

  // A plain patch looks the same everywhere, so there is nothing to follow.
  if (!picture.hasDetail) return false;

  const auto pixelsPerPoint = static_cast<float>(frame.width) / shows_.width;
  const auto left = (mark.x - shows_.x) * pixelsPerPoint;
  const auto top = (mark.y - shows_.y) * pixelsPerPoint;
  const auto here = sample(frame, left, top, picture.pixelStep, picture.width, picture.height);
  const auto stillScore = similarity(here, picture.width, 0, 0, picture.pixels, picture.width, picture.height);
  const auto wasLost = mark.isLost;

  if (stillScore >= kStillThreshold) {
    followed.missingSinceNs.reset();
    mark.isLost = false;

    return wasLost;
  }

  followed.updates += 1;

  if (mark.isLost && followed.updates % kUpdatesPerLostSearch != 0) return false;

  const auto searchPoints = std::max(kMinimumSearchPoints, std::max(mark.width, mark.height));
  const auto margin = static_cast<int>(searchPoints * pixelsPerPoint / picture.pixelStep);
  const auto areaWidth = picture.width + 2 * margin;
  const auto areaHeight = picture.height + 2 * margin;
  const auto area = sample(
      frame,
      left - static_cast<float>(margin) * picture.pixelStep,
      top - static_cast<float>(margin) * picture.pixelStep,
      picture.pixelStep,
      areaWidth,
      areaHeight
  );

  auto bestScore = -1.0F;
  auto bestX = margin;
  auto bestY = margin;

  const auto consider = [&](const int x, const int y) {
    const auto dx = static_cast<float>(x - margin);
    const auto dy = static_cast<float>(y - margin);
    const auto score =
        similarity(area, areaWidth, x, y, picture.pixels, picture.width, picture.height) -
        kDistancePenalty * std::hypot(dx, dy) / static_cast<float>(margin);

    if (score > bestScore) {
      bestScore = score;
      bestX = x;
      bestY = y;
    }
  };

  for (int y = 0; y <= 2 * margin; y++) {
    for (int x = 0; x <= 2 * margin; x++) consider(x, y);
  }

  if (bestScore < kFoundThreshold) {
    if (!followed.missingSinceNs) followed.missingSinceNs = frame.captureTimeNs;

    mark.isLost = frame.captureTimeNs - *followed.missingSinceNs >= kLostAfterNs;

    return mark.isLost != wasLost;
  }

  const auto oldX = mark.x;
  const auto oldY = mark.y;
  const auto pointsPerStep = picture.pixelStep / pixelsPerPoint;

  mark.x += static_cast<float>(bestX - margin) * pointsPerStep;
  mark.y += static_cast<float>(bestY - margin) * pointsPerStep;
  mark.isLost = false;
  followed.missingSinceNs.reset();

  if (bestScore >= kRefreshThreshold) {
    for (int y = 0; y < picture.height; y++) {
      for (int x = 0; x < picture.width; x++) {
        const auto index = static_cast<std::size_t>(y) * picture.width + x;
        const auto seen = area[static_cast<std::size_t>(y + bestY) * areaWidth + x + bestX];

        picture.pixels[index] += (seen - picture.pixels[index]) * kRefreshWeight;
      }
    }
  }

  return wasLost || std::abs(mark.x - oldX) >= kMovedPoints ||
         std::abs(mark.y - oldY) >= kMovedPoints;
}

void Tracker::trackLoop(const std::stop_token& stop) {
  std::int64_t lastFrameTimeNs = -1;

  while (!stop.stop_requested()) {
    std::this_thread::sleep_for(kTrackInterval);

    const auto frame = newestFrame_.peek();
    if (!frame || frame->captureTimeNs == lastFrameTimeNs) continue;

    lastFrameTimeNs = frame->captureTimeNs;

    std::vector<TrackedMark> requested;
    {
      const std::scoped_lock lock(mutex_);

      requested = requested_;
    }

    std::erase_if(followed_, [&](const auto& entry) {
      return std::ranges::none_of(requested, [&](const TrackedMark& mark) {
        return mark.id == entry.first;
      });
    });

    std::vector<TrackedMark> changed;

    for (const auto& mark : requested) {
      const auto found = followed_.find(mark.id);

      if (found == followed_.end()) {
        followed_.emplace(mark.id, Followed{.mark = mark, .picture = takePicture(mark, *frame)});
      } else if (update(found->second, *frame)) {
        changed.push_back(found->second.mark);
      }
    }

    if (!changed.empty()) onChange_(changed);
  }
}

}  // namespace computer_use
