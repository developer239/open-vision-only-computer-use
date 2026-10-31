#pragma once

#include <cstddef>
#include <expected>
#include <memory>
#include <string>
#include <vector>

#include <onnxruntime_cxx_api.h>

#include "Frame.h"
#include "Protocol.h"

namespace familiar {

// Runs an RF-DETR ONNX export on the GPU. Exports have dynamic input sizes, so
// a JSON file beside the model says which to use and what the classes are:
// model.onnx, model.json with {"inputSize": 384, "labels": ["...", ...]}.
class Detector final {
 public:
  static std::expected<std::unique_ptr<Detector>, std::string> load(
      const std::string& modelPath
  );

  // Boxes come back in the desktop rectangle the frame shows, highest
  // confidence first.
  std::expected<std::vector<DetectedObject>, std::string> detect(
      const Frame& frame, const DesktopRect& shows
  );

 private:
  Detector(
      Ort::Env env, Ort::Session session, std::size_t inputSize,
      std::vector<std::string> labels
  );

  // Released with the detector rather than while the process exits, because
  // stopping GPU threads during DLL unload can hang on Windows.
  Ort::Env env_;
  Ort::Session session_;
  std::vector<std::string> labels_;
  std::size_t inputSize_;
  std::vector<float> input_;
};

}  // namespace familiar
