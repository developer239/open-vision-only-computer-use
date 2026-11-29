#pragma once

#include <expected>
#include <string>
#include <vector>

namespace computer_use {

// One line of text, with its box in pixels of the image it was read from.
struct RecognizedLine {
  std::string text;
  float x = 0;
  float y = 0;
  float width = 0;
  float height = 0;
};

// Reads text with the recognizer built into the OS. The pixels are BGRA.
std::expected<std::vector<RecognizedLine>, std::string> recognizeText(
    const unsigned char* pixels, int width, int height, int bytesPerRow
);

}  // namespace computer_use
