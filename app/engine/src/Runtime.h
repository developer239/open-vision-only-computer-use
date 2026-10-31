#pragma once

#include <expected>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <thread>
#include <vector>

#include <SDL3/SDL.h>

#include "Frame.h"
#include "Input.h"
#include "Latest.h"
#include "Protocol.h"
#include "Queue.h"
#include "Tracker.h"

namespace familiar {

// Turns screen capture on, returning once a new frame is in, or off.
using SetCapture = std::function<std::expected<void, std::string>(bool isOn)>;

// The child process running the TypeScript side, usually bun. Keeping it out of
// this process means a garbage collection pause, a blocking script or a crash
// can never freeze the overlay, and scripts restart without reloading models.
class Runtime final {
 public:
  static std::expected<std::unique_ptr<Runtime>, std::string> start(
      const std::vector<std::string>& command, Input& input,
      Latest<Frame>& newestFrame, const DesktopRect& shows, SetCapture setCapture
  );

  ~Runtime();
  Runtime(const Runtime&) = delete;
  Runtime& operator=(const Runtime&) = delete;
  Runtime(Runtime&&) = delete;
  Runtime& operator=(Runtime&&) = delete;

  void send(const Snapshot& snapshot);
  // Tells the runtime something happened, such as a hotkey or speech.
  void sendEvent(const nlohmann::json& event);
  std::optional<DrawList> takeDrawList();

  // Ends the process if it is still running and waits for it. Returns its exit
  // code if it ended by itself, 1 if it broke the protocol, otherwise 0.
  // Latencies are safe to read only after this.
  int stop();
  const std::vector<std::int64_t>& latenciesNs() const noexcept;

 private:
  // Looking and reading take long enough to delay input, so they run apart from
  // it. Items are what was on the overlay when the command arrived.
  struct Observation {
    nlohmann::json command;
    std::vector<DrawItem> items;
  };

  Runtime(
      SDL_Process* process, Input& input, Latest<Frame>& newestFrame,
      const DesktopRect& shows, SetCapture setCapture
  );

  void writeLoop(const std::stop_token& stop);
  void readLoop(const std::stop_token& stop);
  void handleLine(const std::string& line);
  void observeLoop(const std::stop_token& stop);
  void handleCommand(const nlohmann::json& command);
  nlohmann::json show(const nlohmann::json& command);
  nlohmann::json observe(const Observation& observation);

  SDL_Process* process_;
  Input& input_;
  Latest<Frame>& newestFrame_;
  DesktopRect shows_;
  SetCapture setCapture_;
  Latest<Snapshot> snapshots_;
  Queue<std::string> responses_;
  Queue<Observation> observations_;
  std::vector<DrawItem> shownItems_;
  Latest<DrawList> drawLists_;
  std::vector<std::int64_t> latenciesNs_;
  bool didBreakProtocol_ = false;
  bool didExit_ = false;
  Tracker tracker_;
  std::jthread writer_;
  std::jthread reader_;
  std::jthread observer_;
};

// The clock of every captureTimeNs, and of the latency measured against it.
std::int64_t nowNs();

// Sent to the main loop whenever takeDrawList has something new.
Uint32 drawListEvent();

}  // namespace familiar
