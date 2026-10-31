#include "Runtime.h"

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#endif

#include <chrono>
#include <cstdio>
#include <format>
#include <print>
#include <utility>

#include "Look.h"

namespace familiar {

namespace {

// SDL's process pipes are non-blocking, so both loops poll them. This delay is
// also the most it can add to one direction of a round trip.
constexpr auto kPipePollInterval = std::chrono::milliseconds(1);
constexpr std::size_t kReadChunkBytes = 4096;
constexpr auto kExitGracePeriod = std::chrono::seconds(2);

// A detached engine has no console, so Windows would open a visible one for the
// child, on top of whatever the user is doing. The child inherits a hidden one,
// which the engine then lets go of, as capture cannot exclude a console window.
#ifdef _WIN32
SDL_Process* createChild(const SDL_PropertiesID properties) {
  const auto hasConsole = GetConsoleWindow() != nullptr;

  if (!hasConsole && AllocConsole()) ShowWindow(GetConsoleWindow(), SW_HIDE);

  const auto process = SDL_CreateProcessWithProperties(properties);

  if (!hasConsole) FreeConsole();

  return process;
}
#else
SDL_Process* createChild(const SDL_PropertiesID properties) {
  return SDL_CreateProcessWithProperties(properties);
}
#endif

void requestQuit() {
  SDL_Event event{.type = SDL_EVENT_QUIT};
  SDL_PushEvent(&event);
}

}  // namespace

std::int64_t nowNs() {
  return std::chrono::duration_cast<std::chrono::nanoseconds>(
             std::chrono::steady_clock::now().time_since_epoch()
  )
      .count();
}

Uint32 drawListEvent() {
  static const Uint32 event = SDL_RegisterEvents(1);

  return event;
}

std::expected<std::unique_ptr<Runtime>, std::string> Runtime::start(
    const std::vector<std::string>& command, Input& input,
    Latest<Frame>& newestFrame, const DesktopRect& shows, SetCapture setCapture
) {
  std::vector<const char*> arguments;
  arguments.reserve(command.size() + 1);

  for (const auto& argument : command) {
    arguments.push_back(argument.c_str());
  }

  arguments.push_back(nullptr);

  const auto properties = SDL_CreateProperties();
  SDL_SetPointerProperty(
      properties,
      SDL_PROP_PROCESS_CREATE_ARGS_POINTER,
      arguments.data()
  );
  SDL_SetNumberProperty(
      properties,
      SDL_PROP_PROCESS_CREATE_STDIN_NUMBER,
      SDL_PROCESS_STDIO_APP
  );
  SDL_SetNumberProperty(
      properties,
      SDL_PROP_PROCESS_CREATE_STDOUT_NUMBER,
      SDL_PROCESS_STDIO_APP
  );
  SDL_SetNumberProperty(
      properties,
      SDL_PROP_PROCESS_CREATE_STDERR_NUMBER,
      SDL_PROCESS_STDIO_INHERITED
  );

  const auto process = createChild(properties);
  SDL_DestroyProperties(properties);

  if (!process) {
    return std::unexpected(
        std::format("Start '{}': {}", command.front(), SDL_GetError())
    );
  }

  return std::unique_ptr<Runtime>(
      new Runtime(process, input, newestFrame, shows, std::move(setCapture))
  );
}

Runtime::Runtime(
    SDL_Process* process, Input& input, Latest<Frame>& newestFrame,
    const DesktopRect& shows, SetCapture setCapture
)
    : process_(process),
      input_(input),
      newestFrame_(newestFrame),
      shows_(shows),
      setCapture_(std::move(setCapture)),
      tracker_(newestFrame, shows, [this](const std::vector<TrackedMark>& changed) {
        sendEvent({{"event", "tracks"}, {"tracks", changed}});
      }),
      writer_([this](const std::stop_token& stop) { writeLoop(stop); }),
      reader_([this](const std::stop_token& stop) { readLoop(stop); }),
      observer_([this](const std::stop_token& stop) { observeLoop(stop); }) {}

Runtime::~Runtime() {
  stop();
  SDL_DestroyProcess(process_);
}

void Runtime::send(const Snapshot& snapshot) { snapshots_.publish(snapshot); }

void Runtime::sendEvent(const nlohmann::json& event) {
  responses_.push(event.dump());
}

std::optional<DrawList> Runtime::takeDrawList() {
  return drawLists_.tryTake();
}

int Runtime::stop() {
  writer_.request_stop();
  reader_.request_stop();
  observer_.request_stop();

  if (writer_.joinable()) writer_.join();
  if (reader_.joinable()) reader_.join();
  if (observer_.joinable()) observer_.join();

  // Closing stdin asks the script to finish, so its cleanup runs. Only a script
  // that ignores it is killed, and outright: a graceful kill on Windows sends
  // Ctrl+Break to the whole console, including whoever started the engine.
  int exitCode = 0;

  if (!didExit_) {
    SDL_CloseIO(SDL_GetProcessInput(process_));

    const auto deadline = std::chrono::steady_clock::now() + kExitGracePeriod;

    while (!SDL_WaitProcess(process_, false, &exitCode) &&
           std::chrono::steady_clock::now() < deadline) {
      std::this_thread::sleep_for(kPipePollInterval);
    }

    SDL_KillProcess(process_, true);
  }

  SDL_WaitProcess(process_, true, &exitCode);

  if (didBreakProtocol_) return 1;

  return didExit_ ? exitCode : 0;
}

const std::vector<std::int64_t>& Runtime::latenciesNs() const noexcept {
  return latenciesNs_;
}

void Runtime::writeLoop(const std::stop_token& stop) {
  const auto stream = SDL_GetProcessInput(process_);

  while (!stop.stop_requested()) {
    auto response = responses_.tryPop();
    const auto snapshot = response ? std::nullopt : snapshots_.tryTake();

    if (!response && !snapshot) {
      std::this_thread::sleep_for(kPipePollInterval);
      continue;
    }

    const auto line =
        (response ? std::move(*response) : nlohmann::json(*snapshot).dump()) + "\n";
    std::size_t written = 0;

    while (written < line.size() && !stop.stop_requested()) {
      written += SDL_WriteIO(
          stream,
          line.data() + written,
          line.size() - written
      );

      if (written < line.size()) {
        if (SDL_GetIOStatus(stream) != SDL_IO_STATUS_NOT_READY) return;

        std::this_thread::sleep_for(kPipePollInterval);
      }
    }
  }
}

void Runtime::readLoop(const std::stop_token& stop) {
  const auto stream = SDL_GetProcessOutput(process_);
  std::string pending;
  char chunk[kReadChunkBytes];

  while (!stop.stop_requested()) {
    const auto count = SDL_ReadIO(stream, chunk, sizeof(chunk));

    if (count == 0) {
      if (SDL_GetIOStatus(stream) != SDL_IO_STATUS_NOT_READY) {
        didExit_ = true;
        requestQuit();
        return;
      }

      std::this_thread::sleep_for(kPipePollInterval);
      continue;
    }

    pending.append(chunk, count);

    for (auto end = pending.find('\n'); end != std::string::npos;
         end = pending.find('\n')) {
      handleLine(pending.substr(0, end));
      pending.erase(0, end + 1);
    }
  }
}

void Runtime::handleLine(const std::string& line) {
  try {
    const auto reply = nlohmann::json::parse(line);

    if (reply.contains("command")) {
      handleCommand(reply);
      return;
    }

    auto list = reply.get<DrawList>();

    for (const auto& action : reply.at("actions")) {
      if (const auto done = input_.perform(action); !done) {
        std::println(stderr, "{}", done.error());
        didBreakProtocol_ = true;
        requestQuit();
        return;
      }
    }

    latenciesNs_.push_back(nowNs() - list.captureTimeNs);
    drawLists_.publish(std::move(list));

    SDL_Event event{.type = drawListEvent()};
    SDL_PushEvent(&event);
  } catch (const std::exception& error) {
    std::println(stderr, "Runtime sent an invalid message: {}", error.what());
    didBreakProtocol_ = true;
    requestQuit();
  }
}

void Runtime::observeLoop(const std::stop_token& stop) {
  while (const auto observation = observations_.pop(stop)) {
    auto response = observe(*observation);

    response["id"] = observation->command.at("id");
    responses_.push(response.dump());
  }
}

void Runtime::handleCommand(const nlohmann::json& command) {
  if (command.at("command") == "track") {
    tracker_.follow(command.at("marks").get<std::vector<TrackedMark>>());
    responses_.push(nlohmann::json{{"id", command.at("id")}}.dump());
    return;
  }

  if (command.at("command") != "show") {
    observations_.push({.command = command, .items = shownItems_});
    return;
  }

  auto response = show(command);

  response["id"] = command.at("id");
  responses_.push(response.dump());
}

nlohmann::json Runtime::show(const nlohmann::json& command) {
  shownItems_ = command.at("items").get<std::vector<DrawItem>>();

  auto items = shownItems_;
  const auto notes = command.at("notes").get<std::vector<DrawItem>>();

  items.insert(items.end(), notes.begin(), notes.end());
  drawLists_.publish({.items = std::move(items)});

  SDL_Event event{.type = drawListEvent()};
  SDL_PushEvent(&event);

  for (const auto& action : command.at("actions")) {
    if (const auto done = input_.perform(action); !done) {
      return {{"error", done.error()}};
    }
  }

  return nlohmann::json::object();
}

nlohmann::json Runtime::observe(const Observation& observation) {
  const auto& command = observation.command;

  try {
    if (command.at("command") == "capture") {
      const auto done = setCapture_(command.at("isOn").get<bool>());
      if (!done) return {{"error", done.error()}};

      return nlohmann::json::object();
    }

    const auto frame = newestFrame_.peek();
    if (!frame) return {{"error", "No frame was captured yet"}};

    if (command.at("command") == "look") {
      const auto result = saveLook(
          *frame,
          shows_,
          observation.items,
          command.get<LookRequest>()
      );
      if (!result) return {{"error", result.error()}};

      return *result;
    }

    const auto result = readRegions(
        *frame,
        shows_,
        command.at("regions").get<std::map<std::string, DesktopRect>>()
    );
    if (!result) return {{"error", result.error()}};

    return *result;
  } catch (const std::exception& error) {
    return {{"error", error.what()}};
  }
}

}  // namespace familiar
