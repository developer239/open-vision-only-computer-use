#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <optional>
#include <memory>
#include <print>
#include <span>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#include <SDL3/SDL.h>
#include <SDL3/SDL_main.h>
#include <nlohmann/json.hpp>

#include "Detector.h"
#include "Frame.h"
#include "Input.h"
#include "Latest.h"
#include "Overlay.h"
#include "Runtime.h"
#include "robot/Robot.h"

namespace familiar {

namespace {

constexpr auto kFrameInterval = std::chrono::nanoseconds(1'000'000'000 / 60);
constexpr auto kDetectionInterval = std::chrono::milliseconds(100);
constexpr int kOffscreenWidth = 640;
constexpr int kOffscreenHeight = 360;
constexpr double kNsPerMs = 1'000'000.0;
constexpr auto kPanicKey = robot::Key::F12;

constexpr std::string_view kUsage =
    "Usage: familiar [options] -- <command> [args...]\n"
    "  --overlay-out <file.bmp>  draw offscreen and save the last overlay\n"
    "  --capture-out <file.bmp>  save the last frame captured from the screen\n"
    "  --frame-in <file.bmp>     use this image instead of the screen\n"
    "  --detector <model.onnx>   detect objects with an RF-DETR ONNX model\n"
    "  --allow-input             let the script use the real mouse and keyboard; "
    "F12 stops everything\n"
    "  --actions-out <file>      write the script's actions to a file instead";

struct Options {
  std::optional<std::string> overlayOut;
  std::optional<std::string> captureOut;
  std::optional<std::string> frameIn;
  std::optional<std::string> detector;
  std::optional<std::string> actionsOut;
  bool allowsInput = false;
  std::vector<std::string> command;

  // The screen stays untouched when an image or an offscreen overlay is asked
  // for, so these runs work anywhere, including in CI.
  [[nodiscard]] bool capturesScreen() const { return !overlayOut && !frameIn; }
};

std::optional<Options> parseOptions(const std::span<char*> arguments) {
  Options options;

  for (std::size_t i = 1; i < arguments.size(); i++) {
    const std::string_view argument = arguments[i];

    if (argument == "--") {
      options.command.assign(arguments.begin() + i + 1, arguments.end());
      break;
    }

    if (argument == "--allow-input") {
      options.allowsInput = true;
      continue;
    }

    if (i + 1 == arguments.size()) return std::nullopt;

    i++;

    if (argument == "--overlay-out") {
      options.overlayOut = arguments[i];
    } else if (argument == "--capture-out") {
      options.captureOut = arguments[i];
    } else if (argument == "--frame-in") {
      options.frameIn = arguments[i];
    } else if (argument == "--detector") {
      options.detector = arguments[i];
    } else if (argument == "--actions-out") {
      options.actionsOut = arguments[i];
    } else {
      return std::nullopt;
    }
  }

  if (options.command.empty()) return std::nullopt;
  if (options.captureOut && !options.capturesScreen()) return std::nullopt;
  if (options.allowsInput && options.actionsOut) return std::nullopt;

  return options;
}

struct Percentiles {
  double p50 = 0;
  double p99 = 0;
  double max = 0;
};

NLOHMANN_DEFINE_TYPE_NON_INTRUSIVE(Percentiles, p50, p99, max)

Percentiles percentilesMs(std::vector<std::int64_t> valuesNs) {
  if (valuesNs.empty()) return {};

  std::ranges::sort(valuesNs);

  const auto at = [&](const double fraction) {
    const auto last = static_cast<double>(valuesNs.size() - 1);
    const auto index = static_cast<std::size_t>(fraction * last);

    return static_cast<double>(valuesNs[index]) / kNsPerMs;
  };

  return {.p50 = at(0.5), .p99 = at(0.99), .max = at(1.0)};
}

void requestQuit() {
  SDL_Event event{.type = SDL_EVENT_QUIT};
  SDL_PushEvent(&event);
}

// Everything between frames arriving and scripts seeing them.
class Pipeline final {
 public:
  Pipeline(
      Runtime& runtime, Detector* detector, const DesktopRect& shows,
      Latest<Frame>& newestFrame
  )
      : runtime_(runtime),
        detector_(detector),
        shows_(shows),
        newestFrame_(newestFrame) {
    if (detector_) {
      detection_ = std::jthread([this](const std::stop_token& stop) {
        detectLoop(stop);
      });
    }
  }

  void onFrame(const Frame& frame) {
    const auto frameId = frames_.fetch_add(1);

    if (detector_) {
      latest_.publish({.frame = frame, .frameId = frameId});
    } else {
      runtime_.send({.frameId = frameId, .captureTimeNs = frame.captureTimeNs});
    }

    newestFrame_.publish(frame);
  }

  void stop() {
    if (!detection_.joinable()) return;

    detection_.request_stop();
    detection_.join();
  }

  [[nodiscard]] std::int64_t frames() const { return frames_; }

  // Safe to read only after stop().
  [[nodiscard]] const std::vector<std::int64_t>& detectionsNs() const {
    return detectionsNs_;
  }

 private:
  struct NumberedFrame {
    Frame frame;
    std::int64_t frameId = 0;
  };

  void detectLoop(const std::stop_token& stop) {
    auto next = std::chrono::steady_clock::now();

    while (const auto newest = latest_.take(stop)) {
      const auto started = nowNs();
      auto objects = detector_->detect(newest->frame, shows_);

      detectionsNs_.push_back(nowNs() - started);

      if (!objects) {
        std::println(stderr, "{}", objects.error());
        requestQuit();
        return;
      }

      runtime_.send({
          .frameId = newest->frameId,
          .captureTimeNs = newest->frame.captureTimeNs,
          .objects = std::move(*objects),
      });

      // Measured from now when detection overran, so that a stall is not followed
      // by a burst that catches up on detections nobody needs any more.
      next = std::max(next + kDetectionInterval, std::chrono::steady_clock::now());
      std::this_thread::sleep_until(next);
    }
  }

  Runtime& runtime_;
  Detector* detector_;
  DesktopRect shows_;
  std::atomic<std::int64_t> frames_ = 0;
  std::vector<std::int64_t> detectionsNs_;
  Latest<NumberedFrame> latest_;
  Latest<Frame>& newestFrame_;
  std::jthread detection_;
};

int run(const Options& options) {
  SDL_SetHint(SDL_HINT_MAC_BACKGROUND_APP, "1");

  const auto subsystems = options.overlayOut ? SDL_INIT_EVENTS : SDL_INIT_VIDEO;
  if (!SDL_Init(subsystems)) {
    std::println(stderr, "Start SDL: {}", SDL_GetError());
    return 1;
  }

  Frame source;

  if (options.frameIn) {
    auto loaded = loadFrame(*options.frameIn);
    if (!loaded) {
      std::println(stderr, "{}", loaded.error());
      return 1;
    }

    source = *loaded;
  }

  // A saved image stands in for the screen, one point per pixel.
  const auto offscreenWidth = options.frameIn ? source.width : kOffscreenWidth;
  const auto offscreenHeight = options.frameIn ? source.height : kOffscreenHeight;

  auto overlay = options.overlayOut
                     ? Overlay::offscreen(offscreenWidth, offscreenHeight)
                     : Overlay::onDesktop();
  if (!overlay) {
    std::println(stderr, "{}", overlay.error());
    return 1;
  }

  std::unique_ptr<Detector> detector;
  if (options.detector) {
    auto loaded = Detector::load(*options.detector);
    if (!loaded) {
      std::println(stderr, "{}", loaded.error());
      return 1;
    }

    detector = std::move(*loaded);
  }

  std::unique_ptr<robot::Session> session;
  DesktopRect shows{
      .width = static_cast<float>(offscreenWidth),
      .height = static_cast<float>(offscreenHeight),
  };
  std::uint32_t monitorId = 0;

  if (options.capturesScreen() || options.allowsInput) {
    robot::SessionOptions sessionOptions;
    sessionOptions.requireInputPermission = options.allowsInput;

    auto created = robot::Session::create(sessionOptions);
    if (!created) {
      std::println(stderr, "Start session: {}", created.error().message);
      return 1;
    }

    session = std::move(*created);
  }

  if (options.capturesScreen()) {
    const auto monitors = session->screen().monitors();
    if (!monitors) {
      std::println(stderr, "List monitors: {}", monitors.error().message);
      return 1;
    }

    const auto primary =
        std::ranges::find_if(*monitors, &robot::Monitor::isPrimary);
    if (primary == monitors->end()) {
      std::println(stderr, "No primary monitor");
      return 1;
    }

    const auto& bounds = primary->logicalBounds;
    monitorId = primary->id;
    shows = {
        .x = static_cast<float>(bounds.origin.x),
        .y = static_cast<float>(bounds.origin.y),
        .width = static_cast<float>(bounds.size.width),
        .height = static_cast<float>(bounds.size.height),
    };
  }

  // The panic key comes first: nothing may act before it can be stopped.
  std::jthread panicKey;

  // Runs on every way out, before the thread is joined, which would otherwise
  // never return.
  struct PanicKeyStop {
    robot::Session* session;

    ~PanicKeyStop() {
      if (session) session->eventTap().stop();
    }
  };

  const PanicKeyStop panicKeyStop{.session = options.allowsInput ? session.get() : nullptr};

  if (options.allowsInput) {
    panicKey = std::jthread([&session] {
      const auto started = session->eventTap().start([](const robot::InputEvent& event) {
        const auto key = std::get_if<robot::KeyEvent>(&event);

        if (key && key->down && key->key == kPanicKey) requestQuit();
      });

      if (!started) {
        std::println(stderr, "Panic key: {}", started.error().message);
        requestQuit();
      }
    });
  }

  std::unique_ptr<Input> input;
  if (options.allowsInput) {
    input = std::make_unique<DesktopInput>(*session);
  } else if (options.actionsOut) {
    input = std::make_unique<RecordedInput>(*options.actionsOut);
  } else {
    input = std::make_unique<NoInput>();
  }

  Latest<Frame> newestFrame;
  auto runtime = Runtime::start(options.command, *input, newestFrame, shows);
  if (!runtime) {
    std::println(stderr, "{}", runtime.error());
    return 1;
  }

  Pipeline pipeline(**runtime, detector.get(), shows, newestFrame);
  std::vector<std::int64_t> captureAgesNs;
  std::optional<robot::WindowStream> capture;
  std::jthread clock;

  if (options.capturesScreen()) {
    auto stream = session->windows().streamMonitor(
        monitorId,
        {},
        [&](const robot::VideoFrame& video) {
          const auto captureTimeNs =
              std::chrono::duration_cast<std::chrono::nanoseconds>(
                  video.info().capturedAt.time_since_epoch()
              )
                  .count();

          captureAgesNs.push_back(nowNs() - captureTimeNs);

          auto frame = frameFromCapture(video, captureTimeNs);
          if (!frame) {
            std::println(stderr, "{}", frame.error());
            requestQuit();
            return;
          }

          pipeline.onFrame(*frame);
        },
        [](const robot::Error& error) {
          std::println(stderr, "Capture stopped: {}", error.message);
          requestQuit();
        }
    );
    if (!stream) {
      std::println(stderr, "Start capture: {}", stream.error().message);
      return 1;
    }

    capture = std::move(*stream);
  } else {
    clock = std::jthread([&pipeline, source](const std::stop_token& stop) {
      auto next = std::chrono::steady_clock::now();
      auto frame = source;

      while (!stop.stop_requested()) {
        next += kFrameInterval;
        frame.captureTimeNs = nowNs();
        pipeline.onFrame(frame);
        std::this_thread::sleep_until(next);
      }
    });
  }

  std::int64_t renders = 0;
  SDL_Event event;

  // Blocks while nothing changes, so an idle overlay costs the game no GPU.
  while (SDL_WaitEvent(&event) && event.type != SDL_EVENT_QUIT) {
    if (event.type != drawListEvent()) continue;

    if (const auto list = (*runtime)->takeDrawList()) {
      overlay->render(*list);
      renders++;
    }
  }

  if (clock.joinable()) {
    clock.request_stop();
    clock.join();
  }

  if (capture) capture->stop();

  pipeline.stop();

  const auto exitCode = (*runtime)->stop();

  std::println(
      "{}",
      nlohmann::json{
          {"frames", pipeline.frames()},
          {"drawLists", (*runtime)->latenciesNs().size()},
          {"renders", renders},
          {"captureAgeMs", percentilesMs(captureAgesNs)},
          {"detectionMs", percentilesMs(pipeline.detectionsNs())},
          {"latencyMs", percentilesMs((*runtime)->latenciesNs())},
      }
          .dump()
  );
  std::fflush(stdout);

  if (options.captureOut) {
    const auto frame = newestFrame.peek();
    if (!frame) {
      std::println(stderr, "No frame was captured");
      return 1;
    }

    if (const auto saved = saveFrame(*frame, *options.captureOut); !saved) {
      std::println(stderr, "{}", saved.error());
      return 1;
    }
  }

  if (options.overlayOut) {
    if (const auto saved = overlay->saveImage(*options.overlayOut); !saved) {
      std::println(stderr, "{}", saved.error());
      return 1;
    }
  }

  return exitCode;
}

}  // namespace

}  // namespace familiar

int main(int argc, char* argv[]) {
  const auto options = familiar::parseOptions(std::span(argv, argc));

  if (!options) {
    std::println(stderr, "{}", familiar::kUsage);
    return 2;
  }

  const auto exitCode = familiar::run(*options);
  SDL_Quit();

  return exitCode;
}
