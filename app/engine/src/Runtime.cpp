#include "Runtime.h"

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#endif

#include <chrono>
#include <cstdio>
#include <format>
#include <print>
#include <stdexcept>
#include <utility>

#include "Look.h"

namespace computer_use {

namespace {

// SDL's process pipes are non-blocking, so the reader polls them, as does the
// writer while the pipe is full. This delay is also the most polling can add to
// one direction of a round trip.
constexpr auto kPipePollInterval = std::chrono::milliseconds(1);
constexpr std::size_t kReadChunkBytes = 4096;
constexpr auto kExitGracePeriod = std::chrono::seconds(2);

SDL_Process* createChild(const SDL_PropertiesID properties) {
#ifdef _WIN32
  // A detached engine has no console, so Windows would open a visible one for
  // the child, on top of whatever the user is doing. The child inherits a hidden
  // one, which the engine then lets go of, as capture cannot exclude a console
  // window.
  // Allocating a console also points stderr at it, so the log the child should
  // write to is put back first.
  const auto hasConsole = GetConsoleWindow() != nullptr;
  const auto log = GetStdHandle(STD_ERROR_HANDLE);

  if (!hasConsole && AllocConsole()) {
    ShowWindow(GetConsoleWindow(), SW_HIDE);
    SetStdHandle(STD_ERROR_HANDLE, log);
  }

  const auto process = SDL_CreateProcessWithProperties(properties);

  if (!hasConsole) FreeConsole();

  return process;
#else
  return SDL_CreateProcessWithProperties(properties);
#endif
}

}  // namespace

void requestQuit() {
  SDL_Event event{.type = SDL_EVENT_QUIT};
  SDL_PushEvent(&event);
}

Uint32 drawListEvent() {
  static const Uint32 event = SDL_RegisterEvents(1);

  return event;
}

std::expected<std::unique_ptr<Runtime>, std::string> Runtime::start(
    const std::vector<std::string>& command, Input& input,
    Latest<Frame>& newestFrame, const DesktopRect& shows, SetCapture setCapture,
    SetRecording setRecording
) {
  std::vector<const char*> arguments;
  arguments.reserve(command.size() + 1);

  for (const auto& argument : command) arguments.push_back(argument.c_str());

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
      new Runtime(process, input, newestFrame, shows, std::move(setCapture), std::move(setRecording))
  );
}

Runtime::Runtime(
    SDL_Process* process, Input& input, Latest<Frame>& newestFrame,
    const DesktopRect& shows, SetCapture setCapture, SetRecording setRecording
)
    : process_(process),
      input_(input),
      newestFrame_(newestFrame),
      shows_(shows),
      setCapture_(std::move(setCapture)),
      setRecording_(std::move(setRecording)),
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

void Runtime::sendEvent(const nlohmann::json& event) { responses_.push(event); }

std::optional<std::vector<DrawItem>> Runtime::takeDrawList() {
  return drawLists_.tryTake();
}

int Runtime::stop() {
  writer_ = {};
  reader_ = {};
  observer_ = {};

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

void Runtime::writeLoop(const std::stop_token& stop) {
  const auto stream = SDL_GetProcessInput(process_);

  while (const auto response = responses_.pop(stop)) {
    const auto line = response->dump() + "\n";
    std::size_t written = 0;

    while (written < line.size() && !stop.stop_requested()) {
      written +=
          SDL_WriteIO(stream, line.data() + written, line.size() - written);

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

// Every line is a command with an id. Anything else breaks the protocol.
void Runtime::handleLine(const std::string& line) {
  try {
    const auto command = nlohmann::json::parse(line);
    const auto name = command.at("command").get<std::string>();
    const auto& id = command.at("id");

    if (name == "show") {
      auto response = show(command);

      response["id"] = id;
      responses_.push(std::move(response));
    } else if (name == "track") {
      tracker_.follow(command.at("marks").get<std::vector<TrackedMark>>());
      responses_.push(nlohmann::json{{"id", id}});
    } else if (name == "record") {
      const auto done = setRecording_(command.at("isOn").get<bool>());

      responses_.push(done ? nlohmann::json{{"id", id}} : nlohmann::json{{"id", id}, {"error", done.error()}});
    } else if (name == "capture" || name == "look" || name == "read") {
      observations_.push({.command = command, .items = shownItems_});
    } else {
      throw std::invalid_argument(std::format("Unknown command '{}'", name));
    }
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
    responses_.push(std::move(response));
  }
}

nlohmann::json Runtime::show(const nlohmann::json& command) {
  shownItems_ = command.at("items").get<std::vector<DrawItem>>();

  auto items = shownItems_;
  const auto notes = command.at("notes").get<std::vector<DrawItem>>();

  items.insert(items.end(), notes.begin(), notes.end());
  drawLists_.publish(std::move(items));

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

}  // namespace computer_use
