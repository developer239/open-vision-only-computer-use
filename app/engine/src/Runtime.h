#pragma once

#include <expected>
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

namespace familiar {

// The child process running the TypeScript side, usually bun. Keeping it out of
// this process means a garbage collection pause, a blocking script or a crash
// can never freeze the overlay, and scripts restart without reloading models.
class Runtime final {
 public:
  static std::expected<std::unique_ptr<Runtime>, std::string> start(
      const std::vector<std::string>& command, Input& input,
      Latest<Frame>& newestFrame, const DesktopRect& shows
  );

  ~Runtime();
  Runtime(const Runtime&) = delete;
  Runtime& operator=(const Runtime&) = delete;
  Runtime(Runtime&&) = delete;
  Runtime& operator=(Runtime&&) = delete;

  void send(const Snapshot& snapshot);
  std::optional<DrawList> takeDrawList();

  // Ends the process if it is still running and waits for it. Returns its exit
  // code if it ended by itself, 1 if it broke the protocol, otherwise 0.
  // Latencies are safe to read only after this.
  int stop();
  const std::vector<std::int64_t>& latenciesNs() const noexcept;

 private:
  Runtime(
      SDL_Process* process, Input& input, Latest<Frame>& newestFrame,
      const DesktopRect& shows
  );

  void writeLoop(const std::stop_token& stop);
  void readLoop(const std::stop_token& stop);
  void handleLine(const std::string& line);
  void handleCommand(const nlohmann::json& command);
  nlohmann::json show(const nlohmann::json& command);
  nlohmann::json look(const nlohmann::json& command);

  SDL_Process* process_;
  Input& input_;
  Latest<Frame>& newestFrame_;
  DesktopRect shows_;
  Latest<Snapshot> snapshots_;
  // The runtime waits for each response before its next command, so this slot
  // never overwrites one.
  Latest<std::string> responses_;
  std::vector<DrawItem> shownItems_;
  Latest<DrawList> drawLists_;
  std::vector<std::int64_t> latenciesNs_;
  bool didBreakProtocol_ = false;
  bool didExit_ = false;
  std::jthread writer_;
  std::jthread reader_;
};

// The clock of every captureTimeNs, and of the latency measured against it.
std::int64_t nowNs();

// Sent to the main loop whenever takeDrawList has something new.
Uint32 drawListEvent();

}  // namespace familiar
