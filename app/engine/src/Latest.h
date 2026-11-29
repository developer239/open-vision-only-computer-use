#pragma once

#include <mutex>
#include <optional>
#include <utility>

namespace computer_use {

// Hands values from one thread to another, keeping only the newest, so a slow
// consumer can never build up a backlog or stall the producer.
template <typename TValue>
class Latest final {
 public:
  void publish(TValue value) {
    const std::scoped_lock lock(mutex_);

    value_ = std::move(value);
  }

  std::optional<TValue> tryTake() {
    const std::scoped_lock lock(mutex_);

    return std::exchange(value_, std::nullopt);
  }

  // Leaves the value in place for whoever asks next.
  std::optional<TValue> peek() {
    const std::scoped_lock lock(mutex_);

    return value_;
  }

 private:
  std::mutex mutex_;
  std::optional<TValue> value_;
};

}  // namespace computer_use
