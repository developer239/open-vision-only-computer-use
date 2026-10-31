#include <algorithm>
#include <atomic>
#include <chrono>
#include <cstdio>
#include <expected>
#include <format>
#include <functional>
#include <mutex>
#include <optional>
#include <memory>
#include <print>
#include <set>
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
#include "Speech.h"
#include "robot/Robot.h"

namespace familiar {

namespace {

constexpr auto kFrameInterval = std::chrono::nanoseconds(1'000'000'000 / 60);
constexpr auto kDetectionInterval = std::chrono::milliseconds(100);
constexpr int kOffscreenWidth = 640;
constexpr int kOffscreenHeight = 360;
constexpr double kNsPerMs = 1'000'000.0;
constexpr auto kPanicKey = robot::Key::F12;
constexpr std::size_t kTicksPerSource = 120;
constexpr auto kFirstFrameTimeout = std::chrono::seconds(3);
constexpr auto kFirstFramePollInterval = std::chrono::milliseconds(5);

constexpr std::string_view kUsage =
    "Usage: familiar [options] -- <command> [args...]\n"
    "  --overlay-out <file.bmp>  draw offscreen and save the last overlay\n"
    "  --capture-out <file.bmp>  save the last frame captured from the screen\n"
    "  --frame-in <file.bmp>     use this image instead of the screen; repeat to "
    "change image every 2 seconds\n"
    "  --detector <model.onnx>   detect objects with an RF-DETR ONNX model\n"
    "  --allow-input             let the script use the real mouse and keyboard; "
    "F12 stops everything\n"
    "  --actions-out <file>      write the script's actions to a file instead\n"
    "  --listen                  hear the microphone and report ctrl+shift+space\n"
    "  --audio-in <file.wav>     hear this file instead of the microphone";

struct Options {
  std::optional<std::string> overlayOut;
  std::optional<std::string> captureOut;
  std::vector<std::string> framesIn;
  std::optional<std::string> detector;
  std::optional<std::string> actionsOut;
  std::optional<std::string> audioIn;
  bool allowsInput = false;
  bool listens = false;
  std::vector<std::string> command;

  // The screen stays untouched when an image or an offscreen overlay is asked
  // for, so these runs work anywhere, including in CI.
  [[nodiscard]] bool capturesScreen() const { return !overlayOut && framesIn.empty(); }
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

    if (argument == "--listen") {
      options.listens = true;
      continue;
    }

    if (i + 1 == arguments.size()) return std::nullopt;

    i++;

    if (argument == "--overlay-out") {
      options.overlayOut = arguments[i];
    } else if (argument == "--capture-out") {
      options.captureOut = arguments[i];
    } else if (argument == "--frame-in") {
      options.framesIn.emplace_back(arguments[i]);
    } else if (argument == "--detector") {
      options.detector = arguments[i];
    } else if (argument == "--actions-out") {
      options.actionsOut = arguments[i];
    } else if (argument == "--audio-in") {
      options.audioIn = arguments[i];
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

  const auto subsystems =
      (options.overlayOut ? SDL_INIT_EVENTS : SDL_INIT_VIDEO) |
      (options.listens ? SDL_INIT_AUDIO : 0);
  if (!SDL_Init(subsystems)) {
    std::println(stderr, "Start SDL: {}", SDL_GetError());
    return 1;
  }

  std::vector<Frame> sources;

  for (const auto& path : options.framesIn) {
    auto loaded = loadFrame(path);
    if (!loaded) {
      std::println(stderr, "{}", loaded.error());
      return 1;
    }

    sources.push_back(*loaded);
  }

  // A saved image stands in for the screen, one point per pixel.
  const auto offscreenWidth = sources.empty() ? kOffscreenWidth : sources.front().width;
  const auto offscreenHeight = sources.empty() ? kOffscreenHeight : sources.front().height;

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

  const auto watchesKeys = options.allowsInput || options.listens;

  if (options.capturesScreen() || watchesKeys) {
    robot::SessionOptions sessionOptions;
    sessionOptions.requireInputPermission = watchesKeys;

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

  // Set once the runtime exists. Keys pressed before then have nobody to tell.
  std::atomic<Runtime*> hotkeyTarget = nullptr;

  // The panic key comes first: nothing may act before it can be stopped.
  std::jthread keyWatcher;

  // Runs on every way out, before the thread is joined, which would otherwise
  // never return.
  struct KeyWatcherStop {
    robot::Session* session;

    ~KeyWatcherStop() {
      if (session) session->eventTap().stop();
    }
  };

  const KeyWatcherStop keyWatcherStop{.session = watchesKeys ? session.get() : nullptr};

  if (watchesKeys) {
    keyWatcher = std::jthread([&session, &hotkeyTarget] {
      std::set<robot::Key> held;
      const auto started = session->eventTap().start([&](const robot::InputEvent& event) {
        const auto key = std::get_if<robot::KeyEvent>(&event);
        if (!key) return;

        if (!key->down) {
          held.erase(key->key);
          return;
        }

        if (key->key == kPanicKey) requestQuit();

        const auto isFirstPress = held.insert(key->key).second;
        const auto runtime = hotkeyTarget.load();

        if (isFirstPress && runtime && key->key == robot::Key::Space &&
            held.contains(robot::Key::LeftControl) &&
            held.contains(robot::Key::LeftShift)) {
          runtime->sendEvent({{"event", "hotkey"}});
        }
      });

      if (!started) {
        std::println(stderr, "Watching keys: {}", started.error().message);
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
  std::mutex captureMutex;
  std::function<std::expected<void, std::string>(bool)> setCapture;
  auto runtime = Runtime::start(
      options.command,
      *input,
      newestFrame,
      shows,
      [&](const bool isOn) -> std::expected<void, std::string> {
        const std::scoped_lock lock(captureMutex);

        // The runtime could only ask this early by being very quick about it.
        if (!setCapture) return {};

        return setCapture(isOn);
      }
  );
  if (!runtime) {
    std::println(stderr, "{}", runtime.error());
    return 1;
  }

  Pipeline pipeline(**runtime, detector.get(), shows, newestFrame);
  std::vector<std::int64_t> captureAgesNs;
  std::optional<robot::WindowStream> capture;
  bool isStopping = false;
  std::jthread clock;

  const auto startCapture = [&]() -> std::expected<void, std::string> {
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
      return std::unexpected(std::format("Start capture: {}", stream.error().message));
    }

    capture = std::move(*stream);

    return {};
  };

  const std::function<std::expected<void, std::string>(bool)> switchCapture =
      [&](const bool isOn) -> std::expected<void, std::string> {
    // A saved image or test run has nothing to turn off.
    if (!options.capturesScreen()) return {};

    if (isStopping || isOn == capture.has_value()) return {};

    if (!isOn) {
      capture->stop();
      capture.reset();
      newestFrame.tryTake();

      return {};
    }

    if (const auto started = startCapture(); !started) return started;

    const auto deadline = std::chrono::steady_clock::now() + kFirstFrameTimeout;

    while (!newestFrame.peek() && std::chrono::steady_clock::now() < deadline) {
      std::this_thread::sleep_for(kFirstFramePollInterval);
    }

    return {};
  };

  {
    const std::scoped_lock lock(captureMutex);

    setCapture = switchCapture;
  }

  if (options.capturesScreen()) {
    if (const auto started = startCapture(); !started) {
      std::println(stderr, "{}", started.error());
      return 1;
    }
  } else {
    clock = std::jthread([&pipeline, sources](const std::stop_token& stop) {
      auto next = std::chrono::steady_clock::now();
      std::size_t tick = 0;

      while (!stop.stop_requested()) {
        next += kFrameInterval;

        auto frame = sources.empty()
                         ? Frame{}
                         : sources[(tick / kTicksPerSource) % sources.size()];

        frame.captureTimeNs = nowNs();
        pipeline.onFrame(frame);
        tick++;
        std::this_thread::sleep_until(next);
      }
    });
  }

  std::unique_ptr<SpeechListener> speech;

  if (options.listens || options.audioIn) {
    const auto onSpeech = [&runtime](const std::string& path) {
      (*runtime)->sendEvent({{"event", "speech"}, {"path", path}});
    };
    auto listener = options.audioIn
                        ? SpeechListener::fromFile(*options.audioIn, onSpeech)
                        : SpeechListener::fromMicrophone(onSpeech);
    if (!listener) {
      std::println(stderr, "{}", listener.error());
      return 1;
    }

    speech = std::move(*listener);
  }

  hotkeyTarget = runtime->get();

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

  hotkeyTarget = nullptr;
  speech.reset();

  if (clock.joinable()) {
    clock.request_stop();
    clock.join();
  }

  {
    const std::scoped_lock lock(captureMutex);

    isStopping = true;

    if (capture) capture->stop();
  }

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
