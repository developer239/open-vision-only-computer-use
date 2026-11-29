#pragma once

#include <functional>
#include <map>
#include <mutex>
#include <optional>
#include <thread>
#include <vector>

#include "Frame.h"
#include "Latest.h"
#include "Protocol.h"

namespace computer_use {

// Keeps marks on what they were put on, by looking for each mark's picture near
// where it last was. Something that has not moved costs a single comparison, and
// an unchanged screen costs nothing, so it can stay on for everything marked.
class Tracker final {
 public:
  using OnChange = std::function<void(const std::vector<TrackedMark>& changed)>;

  Tracker(Latest<Frame>& newestFrame, const DesktopRect& shows, OnChange onChange);

  // Starts following new ids and forgets those no longer listed.
  void follow(const std::vector<TrackedMark>& marks);

 private:
  struct Picture {
    std::vector<float> pixels;
    int width = 0;
    int height = 0;
    float pixelStep = 0;
    bool hasDetail = false;
  };

  struct Followed {
    TrackedMark mark;
    Picture picture;
    // When it stopped being found, in frame time.
    std::optional<std::int64_t> missingSinceNs;
    int updates = 0;
  };

  void trackLoop(const std::stop_token& stop);
  bool update(Followed& followed, const Frame& frame) const;
  Picture takePicture(const TrackedMark& mark, const Frame& frame) const;

  Latest<Frame>& newestFrame_;
  DesktopRect shows_;
  OnChange onChange_;
  std::mutex mutex_;
  std::vector<TrackedMark> requested_;
  std::map<std::int64_t, Followed> followed_;
  std::jthread thread_;
};

}  // namespace computer_use
