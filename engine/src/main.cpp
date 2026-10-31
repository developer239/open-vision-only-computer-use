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

#include "FrameImage.h"
#include "Latest.h"
#include "Overlay.h"
#include "Runtime.h"
#include "robot/Robot.h"

namespace familiar {

namespace {

constexpr auto kFrameInterval = std::chrono::nanoseconds(1'000'000'000 / 60);
constexpr int kOffscreenWidth = 640;
constexpr int kOffscreenHeight = 360;
constexpr double kNsPerMs = 1'000'000.0;

constexpr std::string_view kUsage =
    "Usage: familiar [--overlay-out <file.bmp> | --capture-out <file.bmp>] -- "
    "<command> [args...]\n"
    "  --overlay-out  draw offscreen on a simulated clock and save the last "
    "overlay, touching neither the screen nor the desktop\n"
    "  --capture-out  save the last frame captured from the screen";

struct Options {
  std::optional<std::string> overlayOut;
  std::optional<std::string> captureOut;
  std::vector<std::string> command;
};

std::optional<Options> parseOptions(const std::span<char*> arguments) {
  Options options;

  for (std::size_t i = 1; i < arguments.size(); i++) {
    const std::string_view argument = arguments[i];

    if (argument == "--") {
      options.command.assign(arguments.begin() + i + 1, arguments.end());
      break;
    }

    if (i + 1 == arguments.size()) return std::nullopt;

    i++;

    if (argument == "--overlay-out") {
      options.overlayOut = arguments[i];
    } else if (argument == "--capture-out") {
      options.captureOut = arguments[i];
    } else {
      return std::nullopt;
    }
  }

  if (options.command.empty()) return std::nullopt;
  if (options.overlayOut && options.captureOut) return std::nullopt;

  return options;
}

double percentileMs(
    const std::vector<std::int64_t>& sortedNs, const double percentile
) {
  if (sortedNs.empty()) return 0;

  const auto last = static_cast<double>(sortedNs.size() - 1);
  const auto index = static_cast<std::size_t>(percentile * last);

  return static_cast<double>(sortedNs[index]) / kNsPerMs;
}

void printStats(
    const std::int64_t frames, const std::int64_t renders,
    std::vector<std::int64_t> captureAgesNs,
    std::vector<std::int64_t> latenciesNs
) {
  std::ranges::sort(captureAgesNs);
  std::ranges::sort(latenciesNs);
  std::println(
      R"({{"frames":{},"drawLists":{},"renders":{},"captureAgeMs":{{"p50":{:.2f},"p99":{:.2f},"max":{:.2f}}},"latencyMs":{{"p50":{:.2f},"p99":{:.2f},"max":{:.2f}}}}})",
      frames,
      latenciesNs.size(),
      renders,
      percentileMs(captureAgesNs, 0.5),
      percentileMs(captureAgesNs, 0.99),
      percentileMs(captureAgesNs, 1.0),
      percentileMs(latenciesNs, 0.5),
      percentileMs(latenciesNs, 0.99),
      percentileMs(latenciesNs, 1.0)
  );
}

void requestQuit() {
  SDL_Event event{.type = SDL_EVENT_QUIT};
  SDL_PushEvent(&event);
}

int run(const Options& options) {
  SDL_SetHint(SDL_HINT_MAC_BACKGROUND_APP, "1");

  const auto subsystems = options.overlayOut ? SDL_INIT_EVENTS : SDL_INIT_VIDEO;
  if (!SDL_Init(subsystems)) {
    std::println(stderr, "Start SDL: {}", SDL_GetError());
    return 1;
  }

  auto overlay = options.overlayOut
                     ? Overlay::offscreen(kOffscreenWidth, kOffscreenHeight)
                     : Overlay::onDesktop();
  if (!overlay) {
    std::println(stderr, "{}", overlay.error());
    return 1;
  }

  auto runtime = Runtime::start(options.command);
  if (!runtime) {
    std::println(stderr, "{}", runtime.error());
    return 1;
  }

  std::atomic<std::int64_t> frames = 0;
  std::vector<std::int64_t> captureAgesNs;
  Latest<robot::VideoFrame> lastFrame;
  std::unique_ptr<robot::Session> session;
  std::optional<robot::WindowStream> capture;
  std::jthread clock;

  if (options.overlayOut) {
    clock = std::jthread([&](const std::stop_token& stop) {
      auto next = std::chrono::steady_clock::now();

      while (!stop.stop_requested()) {
        next += kFrameInterval;
        (*runtime)->send({
            .frameId = frames.fetch_add(1),
            .captureTimeNs = nowNs(),
        });
        std::this_thread::sleep_until(next);
      }
    });
  } else {
    auto created = robot::Session::create();
    if (!created) {
      std::println(stderr, "Start capture: {}", created.error().message);
      return 1;
    }

    session = std::move(*created);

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

    auto stream = session->windows().streamMonitor(
        primary->id,
        {},
        [&](const robot::VideoFrame& frame) {
          const auto captureTimeNs =
              std::chrono::duration_cast<std::chrono::nanoseconds>(
                  frame.info().capturedAt.time_since_epoch()
              )
                  .count();

          captureAgesNs.push_back(nowNs() - captureTimeNs);
          (*runtime)->send({
              .frameId = frames.fetch_add(1),
              .captureTimeNs = captureTimeNs,
          });

          if (options.captureOut) lastFrame.publish(frame);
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

  const auto exitCode = (*runtime)->stop();
  printStats(frames, renders, captureAgesNs, (*runtime)->latenciesNs());

  if (options.captureOut) {
    const auto frame = lastFrame.tryTake();
    if (!frame) {
      std::println(stderr, "No frame was captured");
      return 1;
    }

    if (const auto saved = saveFrameImage(*frame, *options.captureOut); !saved) {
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
