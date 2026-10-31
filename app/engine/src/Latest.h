#pragma once

#include <condition_variable>
#include <mutex>
#include <optional>
#include <stop_token>
#include <utility>

namespace familiar {

// Connects two pipeline stages. A slow consumer only ever sees the newest
// value, so it can never build up a backlog or stall the producer.
template <typename TValue>
class Latest final {
 public:
  void publish(TValue value) {
    {
      const std::scoped_lock lock(mutex_);
      value_ = std::move(value);
    }

    changed_.notify_one();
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

  // Returns nullopt only when stop was requested.
  std::optional<TValue> take(const std::stop_token& stop) {
    std::unique_lock lock(mutex_);
    changed_.wait(lock, stop, [this] { return value_.has_value(); });

    return std::exchange(value_, std::nullopt);
  }

 private:
  std::mutex mutex_;
  std::condition_variable_any changed_;
  std::optional<TValue> value_;
};

}  // namespace familiar
