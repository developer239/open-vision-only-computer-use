#include "Input.h"

#include <format>
#include <stdexcept>

namespace familiar {

namespace {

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
  for (const auto key : heldKeys_) {
    // Nothing more can be done about a failure while shutting down.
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
    return done(mouse.click(mouseButton(action.at("button").get<std::string>())));
  }

  if (type == "type-text") {
    return done(keyboard.typeText(action.at("text").get<std::string>()));
  }

  if (type == "key-down" || type == "key-up") {
    const auto key = static_cast<robot::Key>(action.at("key").get<std::uint16_t>());

    if (type == "key-down") {
      heldKeys_.insert(key);

      return done(keyboard.press(key));
    }

    heldKeys_.erase(key);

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

}  // namespace familiar
