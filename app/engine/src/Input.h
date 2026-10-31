#pragma once

#include <chrono>
#include <expected>
#include <fstream>
#include <memory>
#include <map>
#include <string>

#include <nlohmann/json.hpp>

#include "robot/Robot.h"

namespace familiar {

// Where the actions of a script go. Actions run in order and are never dropped,
// because a lost key release would leave a key held down.
class Input {
 public:
  virtual ~Input() = default;

  // Throws on an action that breaks the protocol.
  virtual std::expected<void, std::string> perform(
      const nlohmann::json& action
  ) = 0;
};

// Performs actions with the real mouse and keyboard, and releases every key
// still held when it is destroyed, however the script ended.
class DesktopInput final : public Input {
 public:
  explicit DesktopInput(robot::Session& session);
  ~DesktopInput() override;

  std::expected<void, std::string> perform(
      const nlohmann::json& action
  ) override;

 private:
  robot::Session& session_;
  std::map<robot::Key, std::chrono::steady_clock::time_point> heldKeys_;
};

// Writes actions to a file, one JSON line each, for tests and agents.
class RecordedInput final : public Input {
 public:
  explicit RecordedInput(const std::string& path);

  std::expected<void, std::string> perform(
      const nlohmann::json& action
  ) override;

 private:
  std::ofstream file_;
};

// Refuses every action, so that a script cannot act without being allowed to.
class NoInput final : public Input {
 public:
  std::expected<void, std::string> perform(
      const nlohmann::json& action
  ) override;
};

}  // namespace familiar
