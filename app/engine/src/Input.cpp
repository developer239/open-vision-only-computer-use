#include "Input.h"

#include <format>
#include <ranges>
#include <stdexcept>
#include <thread>

namespace computer_use {

namespace {

// Games look at their input once per frame, so a press that starts and ends
// between two frames never happened. These are about what a quick human does,
// and leave room for a game running at 15 frames a second.
constexpr auto kPressDuration = std::chrono::milliseconds(80);
// Long enough for the program under the cursor to notice it arrived.
constexpr auto kSettleAfterMove = std::chrono::milliseconds(50);

robot::MouseButton mouseButton(const std::string& name) {
  if (name == "left") return robot::MouseButton::Left;
  if (name == "right") return robot::MouseButton::Right;
  if (name == "middle") return robot::MouseButton::Middle;

  throw std::invalid_argument(std::format("Unknown mouse button '{}'", name));
}

template <typename TValue>
std::expected<void, std::string> done(
    const std::expected<TValue, robot::Error>& result
) {
  if (!result) return std::unexpected(result.error().message);

  return {};
}

}  // namespace

DesktopInput::DesktopInput(robot::Session& session) : session_(session) {}

DesktopInput::~DesktopInput() {
  // Nothing more can be done about a failure while shutting down.
  for (const auto key : heldKeys_ | std::views::keys) {
    (void)session_.keyboard().release(key);
  }
}

std::expected<void, std::string> DesktopInput::perform(
    const nlohmann::json& action
) {
  const auto type = action.at("type").get<std::string>();
  auto& mouse = session_.mouse();
  auto& keyboard = session_.keyboard();

  if (type == "move-to") {
    return done(mouse.move({
        .x = action.at("x").get<double>(),
        .y = action.at("y").get<double>(),
    }));
  }

  if (type == "move-by") {
    return done(
        mouse.moveBy(action.at("dx").get<double>(), action.at("dy").get<double>())
    );
  }

  if (type == "click") {
    const auto button = mouseButton(action.at("button").get<std::string>());

    std::this_thread::sleep_for(kSettleAfterMove);

    if (const auto pressed = done(mouse.press(button)); !pressed) return pressed;

    std::this_thread::sleep_for(kPressDuration);

    return done(mouse.release(button));
  }

  if (type == "type-text") {
    return done(keyboard.typeText(action.at("text").get<std::string>()));
  }

  if (type == "key-down" || type == "key-up") {
    const auto key = static_cast<robot::Key>(action.at("key").get<std::uint16_t>());

    if (type == "key-down") {
      heldKeys_.insert_or_assign(key, std::chrono::steady_clock::now());

      return done(keyboard.press(key));
    }

    if (const auto held = heldKeys_.find(key); held != heldKeys_.end()) {
      std::this_thread::sleep_until(held->second + kPressDuration);
      heldKeys_.erase(held);
    }

    return done(keyboard.release(key));
  }

  throw std::invalid_argument(std::format("Unknown action '{}'", type));
}

RecordedInput::RecordedInput(const std::string& path) : file_(path) {}

std::expected<void, std::string> RecordedInput::perform(
    const nlohmann::json& action
) {
  file_ << action.dump() << '\n' << std::flush;

  return {};
}

std::expected<void, std::string> NoInput::perform(
    const nlohmann::json& /* action */
) {
  return std::unexpected("The script sent an action, which needs --allow-input");
}

}  // namespace computer_use
