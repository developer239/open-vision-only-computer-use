#pragma once

#include <condition_variable>
#include <deque>
#include <mutex>
#include <optional>
#include <stop_token>
#include <utility>

namespace computer_use {

// Connects two stages where every value matters, unlike Latest.
template <typename TValue>
class Queue final {
 public:
  void push(TValue value) {
    {
      const std::scoped_lock lock(mutex_);
      values_.push_back(std::move(value));
    }

    changed_.notify_one();
  }

  // Returns nullopt only when stop was requested.
  std::optional<TValue> pop(const std::stop_token& stop) {
    std::unique_lock lock(mutex_);
    if (!changed_.wait(lock, stop, [this] { return !values_.empty(); })) {
      return std::nullopt;
    }

    auto value = std::move(values_.front());
    values_.pop_front();

    return value;
  }

 private:
  std::mutex mutex_;
  std::condition_variable_any changed_;
  std::deque<TValue> values_;
};

}  // namespace computer_use
