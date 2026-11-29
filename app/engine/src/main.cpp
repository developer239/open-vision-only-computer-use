#include <algorithm>
#include <atomic>
#include <charconv>
#include <chrono>
#include <cstdio>
#include <expected>
#include <format>
#include <memory>
#include <optional>
#include <print>
#include <set>
#include <utility>
#include <span>
#include <string>
#include <string_view>
#include <thread>
#include <vector>

#include <SDL3/SDL.h>
#include <SDL3/SDL_main.h>

#include "App.h"
#include "Frame.h"
#include "Input.h"
#include "Latest.h"
#include "Overlay.h"
#include "Runtime.h"
#include "Speech.h"
#include "Tray.h"
#include "robot/Robot.h"

namespace computer_use {

namespace {

constexpr auto kFrameInterval = std::chrono::nanoseconds(1'000'000'000 / 60);
constexpr int kOffscreenWidth = 640;
constexpr int kOffscreenHeight = 360;
constexpr auto kPanicKey = robot::Key::F12;
constexpr std::size_t kTicksPerSource = 120;
constexpr auto kFirstFrameTimeout = std::chrono::seconds(3);
constexpr auto kFirstFramePollInterval = std::chrono::milliseconds(5);

constexpr std::string_view kUsage =
    "Usage: computer-use-engine [options] -- <command> [args...]\n"
    "  With no arguments at all, runs as the installed app.\n"
    "  --overlay-out <file.bmp>  draw offscreen and save the last overlay\n"
    "  --frame-in <file.bmp>     use this image instead of the screen; repeat to "
    "change image every 2 seconds\n"
    "  --allow-input             let the script use the real mouse and keyboard; "
    "F12 stops everything\n"
    "  --actions-out <file>      write the script's actions to a file instead\n"
    "  --listen                  hear the microphone and report ctrl+shift+<key>\n"
    "  --audio-in <file.wav>     hear this file instead of the microphone\n"
    "  --hold-key <HID usage>    hold ctrl+shift+<key> while the --audio-in file plays\n"
    "  --hold-from <ms>          press it this far into the file instead of at its start";

struct Options {
  std::optional<std::string> overlayOut;
  std::vector<std::string> framesIn;
  std::optional<std::string> actionsOut;
  std::optional<std::string> audioIn;
  std::optional<int> holdKey;
  int holdFromMs = 0;
  bool allowsInput = false;
  bool listens = false;
  std::vector<std::string> command;

  // The screen stays untouched when an image or an offscreen overlay is asked
  // for, so these runs work anywhere, including in CI.
  [[nodiscard]] bool capturesScreen() const { return !overlayOut && framesIn.empty(); }
};

// The whole argument as a whole number, or none.
std::optional<int> wholeNumber(const std::string_view text) {
  int value = 0;
  const auto [end, error] = std::from_chars(text.data(), text.data() + text.size(), value);

  if (error != std::errc{} || end != text.data() + text.size()) return std::nullopt;

  return value;
}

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
    } else if (argument == "--frame-in") {
      options.framesIn.emplace_back(arguments[i]);
    } else if (argument == "--actions-out") {
      options.actionsOut = arguments[i];
    } else if (argument == "--audio-in") {
      options.audioIn = arguments[i];
    } else if (argument == "--hold-key") {
      const auto key = wholeNumber(arguments[i]);
      if (!key) return std::nullopt;

      options.holdKey = key;
    } else if (argument == "--hold-from") {
      const auto ms = wholeNumber(arguments[i]);
      if (!ms || *ms < 0) return std::nullopt;

      options.holdFromMs = *ms;
    } else {
      return std::nullopt;
    }
  }

  if (options.command.empty()) return std::nullopt;
  if (options.allowsInput && options.actionsOut) return std::nullopt;
  if (options.holdKey && !options.audioIn) return std::nullopt;

  return options;
}

// The clock of every captureTimeNs, the one the screen capture stamps frames by.
std::int64_t steadyNs(const std::chrono::steady_clock::time_point time) {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(
             time.time_since_epoch()
  )
      .count();
}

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
      // Hotkeys reported down, which are reported up once their key or Ctrl or
      // Shift is let go, so the server knows when a hold ends.
      std::set<robot::Key> hotkeysDown;
      const auto started = session->eventTap().start([&](const robot::InputEvent& event) {
        const auto key = std::get_if<robot::KeyEvent>(&event);
        if (!key) return;

        const auto runtime = hotkeyTarget.load();

        const auto isControl = [](const robot::Key pressed) {
          return pressed == robot::Key::LeftControl ||
                 pressed == robot::Key::RightControl;
        };

        const auto isShift = [](const robot::Key pressed) {
          return pressed == robot::Key::LeftShift ||
                 pressed == robot::Key::RightShift;
        };

        const auto report = [&](const robot::Key hotkey, const bool isDown) {
          if (!runtime) return;

          runtime->sendEvent(
              {{"event", "hotkey"}, {"key", robot::keyToHidUsage(hotkey)}, {"isDown", isDown}}
          );
        };

        if (!key->down) {
          held.erase(key->key);

          const auto isModifierGone = !std::ranges::any_of(held, isControl) ||
                                      !std::ranges::any_of(held, isShift);

          for (const auto hotkey : std::exchange(hotkeysDown, {})) {
            if (hotkey == key->key || isModifierGone) {
              report(hotkey, false);
            } else {
              hotkeysDown.insert(hotkey);
            }
          }

          return;
        }

        if (key->key == kPanicKey) requestQuit();

        const auto isFirstPress = held.insert(key->key).second;

        // A Key's value is its HID usage id, the id actions name keys by, and a
        // key robot cannot name has none.
        if (isFirstPress && runtime && key->key != robot::Key::Unknown &&
            !isControl(key->key) && !isShift(key->key) &&
            std::ranges::any_of(held, isControl) &&
            std::ranges::any_of(held, isShift)) {
          hotkeysDown.insert(key->key);
          report(key->key, true);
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
  std::optional<robot::WindowStream> capture;
  std::jthread clock;

  const auto startCapture = [&]() -> std::expected<void, std::string> {
    auto stream = session->windows().streamMonitor(
        monitorId,
        {},
        [&](const robot::VideoFrame& video) {
          auto frame =
              frameFromCapture(video, steadyNs(video.info().capturedAt));
          if (!frame) {
            std::println(stderr, "{}", frame.error());
            requestQuit();
            return;
          }

          newestFrame.publish(*frame);
        },
        [](const robot::Error& error) {
          std::println(stderr, "Capture stopped: {}", error.message);
          requestQuit();
        }
    );
    if (!stream) {
      return std::unexpected(
          std::format("Start capture: {}", stream.error().message)
      );
    }

    capture = std::move(*stream);

    return {};
  };

  if (options.capturesScreen()) {
    if (const auto started = startCapture(); !started) {
      std::println(stderr, "{}", started.error());
      return 1;
    }
  } else {
    clock = std::jthread([&newestFrame, sources](const std::stop_token& stop) {
      auto next = std::chrono::steady_clock::now();
      std::size_t tick = 0;

      while (!stop.stop_requested()) {
        next += kFrameInterval;

        auto frame = sources.empty()
                         ? Frame{}
                         : sources[(tick / kTicksPerSource) % sources.size()];

        frame.captureTimeNs = steadyNs(std::chrono::steady_clock::now());
        newestFrame.publish(frame);
        tick++;
        std::this_thread::sleep_until(next);
      }
    });
  }

  // Set while the microphone is open, for the runtime's record command.
  std::atomic<SpeechListener*> recorder = nullptr;

  // Only the runtime's observer thread switches capture while the runtime
  // runs, so capture needs no lock: this thread touches it again only once the
  // runtime has stopped.
  auto runtime = Runtime::start(
      options.command,
      *input,
      newestFrame,
      shows,
      [&](const bool isOn) -> std::expected<void, std::string> {
        // A saved image or test run has nothing to turn off.
        if (!options.capturesScreen() || isOn == capture.has_value()) return {};

        if (!isOn) {
          capture->stop();
          capture.reset();
          newestFrame.tryTake();

          return {};
        }

        if (const auto started = startCapture(); !started) return started;

        const auto deadline =
            std::chrono::steady_clock::now() + kFirstFrameTimeout;

        while (!newestFrame.peek() &&
               std::chrono::steady_clock::now() < deadline) {
          std::this_thread::sleep_for(kFirstFramePollInterval);
        }

        return {};
      },
      [&recorder](const bool isOn) -> std::expected<void, std::string> {
        const auto listener = recorder.load();
        if (!listener) return std::unexpected("Vision is not listening: start it with --listen");

        listener->record(isOn);

        return {};
      }
  );
  if (!runtime) {
    std::println(stderr, "{}", runtime.error());
    return 1;
  }

  std::unique_ptr<SpeechListener> speech;

  if (options.listens || options.audioIn) {
    // A recording ends whether or not anybody spoke in it, so it is always reported.
    const auto onSpeech = [&runtime](const std::optional<std::string>& path, const bool isRecorded) {
      auto event = nlohmann::json{{"event", isRecorded ? "recorded" : "speech"}};

      if (path) event["path"] = *path;

      (*runtime)->sendEvent(event);
    };
    // Stands in for the user holding a hotkey, which the key watcher reports.
    const auto hold = options.holdKey.transform([&](const int key) {
      return SpeechListener::Hold{
          .from = std::chrono::milliseconds(options.holdFromMs),
          .press = [&runtime, key](const bool isDown) {
            (*runtime)->sendEvent({{"event", "hotkey"}, {"key", key}, {"isDown", isDown}});
          },
      };
    });
    auto listener = options.audioIn
                        ? SpeechListener::fromFile(*options.audioIn, onSpeech, hold)
                        : SpeechListener::fromMicrophone(onSpeech);
    if (!listener) {
      std::println(stderr, "{}", listener.error());
      return 1;
    }

    speech = std::move(*listener);
    recorder = speech.get();
  }

  TrayPointer tray;

  if (!options.overlayOut) {
    auto created = createTray(**runtime);
    if (!created) {
      std::println(stderr, "{}", created.error());
      return 1;
    }

    tray = std::move(*created);
  }

  hotkeyTarget = runtime->get();

  SDL_Event event;

  // Blocks while nothing changes, so an idle overlay costs the game no GPU.
  while (SDL_WaitEvent(&event) && event.type != SDL_EVENT_QUIT) {
    if (event.type != drawListEvent()) continue;

    if (const auto items = (*runtime)->takeDrawList()) overlay->render(*items);
  }

  hotkeyTarget = nullptr;
  recorder = nullptr;
  speech.reset();

  const auto exitCode = (*runtime)->stop();

  if (capture) capture->stop();

  if (options.overlayOut) {
    if (const auto saved = overlay->saveImage(*options.overlayOut); !saved) {
      std::println(stderr, "{}", saved.error());
      return 1;
    }
  }

  return exitCode;
}

// The Finder and the Start menu start the app with no arguments: it listens,
// may use the mouse and keyboard, and runs the server installed next to it.
int runApp() {
  const auto log = logToFile();
  if (!log) {
    showStopped(log.error());
    return 1;
  }

  const auto server = installedServer();
  if (!server) {
    std::println(stderr, "{}", server.error());
    showStopped(logEnding(*log));
    return 1;
  }

  // Granted permissions only take effect in a new process, so the user turns
  // them on and opens Vision again.
  if (const auto missing = requestPermissions(); !missing.empty()) {
    auto names = missing.front();

    for (const auto& name : std::span(missing).subspan(1)) names += ", " + name;

    SDL_ShowSimpleMessageBox(
        SDL_MESSAGEBOX_INFORMATION,
        "Vision needs your permission",
        std::format(
            "Turn on Vision in System Settings > Privacy & Security for: {}.\n\n"
            "Then open Vision again.",
            names
        )
            .c_str(),
        nullptr
    );

    return 0;
  }

  const auto exitCode = run({
      .allowsInput = true,
      .listens = true,
      .command = {*server, "serve"},
  });
  if (exitCode != 0) showStopped(logEnding(*log));

  return exitCode;
}

}  // namespace

}  // namespace computer_use

int main(int argc, char* argv[]) {
  if (argc == 1) {
    const auto exitCode = computer_use::runApp();
    SDL_Quit();

    return exitCode;
  }

  const auto options = computer_use::parseOptions(std::span(argv, argc));

  if (!options) {
    std::println(stderr, "{}", computer_use::kUsage);
    return 2;
  }

  const auto exitCode = computer_use::run(*options);
  SDL_Quit();

  return exitCode;
}
