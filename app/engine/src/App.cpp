#include "App.h"

#ifdef _WIN32
#define NOMINMAX
#include <io.h>
#include <windows.h>
#else
#include <mach-o/dyld.h>
#endif

#include <cstdint>
#include <cstdio>
#include <deque>
#include <format>
#include <fstream>
#include <print>
#include <string_view>
#include <system_error>

#include <SDL3/SDL.h>

namespace computer_use {

#ifdef _WIN32
std::vector<std::string> requestPermissions() { return {}; }
#endif

namespace {

#ifdef _WIN32
constexpr std::string_view kServerName = "computer-use.exe";
// The longest path Windows allows, in UTF-16 units (Maximum Path Length
// Limitation in the Win32 docs).
constexpr DWORD kMaxPathLength = 32767;
#else
constexpr std::string_view kServerName = "computer-use";
#endif

// Enough for an error and the first frames of its stack trace, while the box
// stays smaller than a laptop screen.
constexpr std::size_t kReasonLines = 12;

// SDL and std::format work in UTF-8, which a Windows path needs converting to.
std::string utf8(const std::filesystem::path& path) {
  const auto text = path.u8string();

  return {text.begin(), text.end()};
}

std::expected<std::filesystem::path, std::string> executablePath() {
#ifdef _WIN32
  std::wstring path(kMaxPathLength, L'\0');
  const auto length = GetModuleFileNameW(nullptr, path.data(), kMaxPathLength);
  if (length == 0 || length == kMaxPathLength) {
    return std::unexpected(
        std::format("Find the engine's path: Windows error {}", GetLastError())
    );
  }

  path.resize(length);
#else
  // The first call only measures the path, terminating null included.
  std::uint32_t size = 0;
  _NSGetExecutablePath(nullptr, &size);

  std::string path(size, '\0');
  if (_NSGetExecutablePath(path.data(), &size) != 0) {
    return std::unexpected("Find the engine's path");
  }

  path.resize(size - 1);
#endif

  // Resolves a symbolic link to the engine, where the server is not.
  std::error_code error;
  auto resolved = std::filesystem::canonical(path, error);
  if (error) {
    return std::unexpected(
        std::format("Resolve the engine's path: {}", error.message())
    );
  }

  return resolved;
}

}  // namespace

std::expected<std::string, std::string> installedServer() {
  const auto engine = executablePath();
  if (!engine) return std::unexpected(engine.error());

  return utf8(engine->parent_path() / kServerName);
}

std::expected<std::filesystem::path, std::string> logToFile() {
  std::error_code error;
  const auto temporary = std::filesystem::temp_directory_path(error);
  if (error) {
    return std::unexpected(
        std::format("Find the temporary folder: {}", error.message())
    );
  }

  const auto directory = temporary / "computer-use";
  std::filesystem::create_directories(directory, error);
  if (error) {
    return std::unexpected(
        std::format("Create {}: {}", utf8(directory), error.message())
    );
  }

  auto log = directory / "engine.log";
#ifdef _WIN32
  const auto isOpen = _wfreopen(log.c_str(), L"w", stderr) != nullptr;
#else
  const auto isOpen = std::freopen(log.c_str(), "w", stderr) != nullptr;
#endif
  if (!isOpen) return std::unexpected(std::format("Open {}", utf8(log)));

  // Unbuffered, as on a terminal, so the log is whole whenever it is read.
  std::setvbuf(stderr, nullptr, _IONBF, 0);

#ifdef _WIN32
  // Started processes inherit Windows' own standard error handle, which
  // freopen leaves pointing at the console.
  SetStdHandle(
      STD_ERROR_HANDLE,
      reinterpret_cast<HANDLE>(_get_osfhandle(_fileno(stderr)))
  );
#endif

  return log;
}

void showStopped(const std::string& reason) {
  const auto isShown = SDL_ShowSimpleMessageBox(
      SDL_MESSAGEBOX_ERROR,
      "Vision stopped",
      reason.c_str(),
      nullptr
  );
  if (!isShown) {
    std::println(stderr, "Show why Vision stopped: {}", SDL_GetError());
  }
}

std::string logEnding(const std::filesystem::path& log) {
  std::ifstream file(log);
  if (!file) {
    return std::format("Vision could not read its log, {}", utf8(log));
  }

  std::deque<std::string> lines;

  for (std::string line; std::getline(file, line);) {
    lines.push_back(line);
    if (lines.size() > kReasonLines) lines.pop_front();
  }

  std::string ending;

  for (const auto& line : lines) ending += line + '\n';

  return std::format("{}\nThe whole log is in {}", ending, utf8(log));
}

}  // namespace computer_use
