#include "Look.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <format>
#include <memory>
#include <variant>

#include <SDL3/SDL.h>

#include "Overlay.h"

namespace familiar {

namespace {

// Models resize anything larger than this, so more pixels would only cost more.
constexpr float kImageLongEdge = 1568;
constexpr float kGridLinesAcross = 16;
constexpr float kGridLabelScale = 1.5F;
constexpr Color kGridLine{.r = 255, .g = 255, .b = 0, .a = 110};
constexpr Color kGridLabel{.r = 255, .g = 255, .b = 0, .a = 255};
constexpr Color kGridLabelBackground{.r = 0, .g = 0, .b = 0, .a = 190};

struct SurfaceDeleter {
  void operator()(SDL_Surface* surface) const { SDL_DestroySurface(surface); }
};

struct RendererDeleter {
  void operator()(SDL_Renderer* renderer) const { SDL_DestroyRenderer(renderer); }
};

std::string sdlError(const std::string_view action) {
  return std::format("{}: {}", action, SDL_GetError());
}

// The round number of points between lines, so labels are easy to read and add.
float gridStep(const float longEdge) {
  const auto rough = longEdge / kGridLinesAcross;
  const auto magnitude = std::pow(10.0F, std::floor(std::log10(rough)));

  for (const auto factor : std::array{1.0F, 2.0F, 5.0F}) {
    if (factor * magnitude >= rough) return factor * magnitude;
  }

  return 10 * magnitude;
}

void drawLabel(
    SDL_Renderer* renderer, const float x, const float y,
    const std::string& text
) {
  drawItem(
      renderer,
      Text{
          .x = x,
          .y = y,
          .text = text,
          .color = kGridLabel,
          .scale = kGridLabelScale,
          .background = kGridLabelBackground,
      },
      0,
      0
  );
}

void drawGrid(
    SDL_Renderer* renderer, const DesktopRect& region, const float imagePerPoint,
    const float imageWidth, const float imageHeight
) {
  const auto step = gridStep(std::max(region.width, region.height));

  for (auto x = std::ceil(region.x / step) * step; x < region.x + region.width;
       x += step) {
    const auto imageX = (x - region.x) * imagePerPoint;

    drawItem(
        renderer,
        Line{
            .x1 = imageX,
            .y1 = 0,
            .x2 = imageX,
            .y2 = imageHeight,
            .color = kGridLine,
        },
        0,
        0
    );
    drawLabel(renderer, imageX + 1, 0, std::format("{}", x));
  }

  for (auto y = std::ceil(region.y / step) * step; y < region.y + region.height;
       y += step) {
    const auto imageY = (y - region.y) * imagePerPoint;

    drawItem(
        renderer,
        Line{
            .x1 = 0,
            .y1 = imageY,
            .x2 = imageWidth,
            .y2 = imageY,
            .color = kGridLine,
        },
        0,
        0
    );
    drawLabel(renderer, 0, imageY + 1, std::format("{}", y));
  }
}

template <class... TVisitors>
struct Overloaded : TVisitors... {
  using TVisitors::operator()...;
};

DrawItem toImage(
    const DrawItem& item, const DesktopRect& region, const float imagePerPoint
) {
  const auto imageX = [&](const float x) {
    return (x - region.x) * imagePerPoint;
  };
  const auto imageY = [&](const float y) {
    return (y - region.y) * imagePerPoint;
  };

  return std::visit(
      Overloaded{
          [&](Rect rect) -> DrawItem {
            rect.x = imageX(rect.x);
            rect.y = imageY(rect.y);
            rect.width *= imagePerPoint;
            rect.height *= imagePerPoint;

            return rect;
          },
          [&](Line line) -> DrawItem {
            line.x1 = imageX(line.x1);
            line.y1 = imageY(line.y1);
            line.x2 = imageX(line.x2);
            line.y2 = imageY(line.y2);

            return line;
          },
          [&](Text text) -> DrawItem {
            text.x = imageX(text.x);
            text.y = imageY(text.y);

            return text;
          },
      },
      item
  );
}

}  // namespace

std::expected<LookResult, std::string> saveLook(
    const Frame& frame, const DesktopRect& shows,
    const std::vector<DrawItem>& items, const LookRequest& request
) {
  const auto region = request.region.value_or(shows);
  const auto pixelsPerPoint = static_cast<float>(frame.width) / shows.width;
  const auto cropped = SDL_Rect{
      .x = static_cast<int>((region.x - shows.x) * pixelsPerPoint),
      .y = static_cast<int>((region.y - shows.y) * pixelsPerPoint),
      .w = static_cast<int>(region.width * pixelsPerPoint),
      .h = static_cast<int>(region.height * pixelsPerPoint),
  };

  if (cropped.w <= 0 || cropped.h <= 0 ||
      cropped.x < 0 ||
      cropped.y < 0 || cropped.x + cropped.w > frame.width ||
      cropped.y + cropped.h > frame.height) {
    return std::unexpected(std::format(
        "Region {},{} {}x{} is outside the screen {},{} {}x{}",
        region.x,
        region.y,
        region.width,
        region.height,
        shows.x,
        shows.y,
        shows.width,
        shows.height
    ));
  }

  const auto imagePerPoint =
      kImageLongEdge / std::max(region.width, region.height);
  const auto imageWidth = static_cast<int>(std::lround(region.width * imagePerPoint));
  const auto imageHeight = static_cast<int>(std::lround(region.height * imagePerPoint));

  // SDL only reads through this pointer when scaling.
  const std::unique_ptr<SDL_Surface, SurfaceDeleter> source(SDL_CreateSurfaceFrom(
      frame.width,
      frame.height,
      SDL_PIXELFORMAT_BGRA32,
      const_cast<std::uint8_t*>(frame.pixels.get()),
      frame.bytesPerRow
  ));
  const std::unique_ptr<SDL_Surface, SurfaceDeleter> image(
      SDL_CreateSurface(imageWidth, imageHeight, SDL_PIXELFORMAT_RGBA32)
  );
  if (!source || !image) return std::unexpected(sdlError("Create look surface"));

  // Captured alpha means nothing and would make the saved image see-through.
  SDL_SetSurfaceBlendMode(source.get(), SDL_BLENDMODE_NONE);

  if (!SDL_BlitSurfaceScaled(
          source.get(),
          &cropped,
          image.get(),
          nullptr,
          SDL_SCALEMODE_LINEAR
      )) {
    return std::unexpected(sdlError("Scale look"));
  }

  const std::unique_ptr<SDL_Renderer, RendererDeleter> renderer(
      SDL_CreateSoftwareRenderer(image.get())
  );
  if (!renderer) return std::unexpected(sdlError("Create look renderer"));

  SDL_SetRenderDrawBlendMode(renderer.get(), SDL_BLENDMODE_BLEND);

  if (request.hasGrid) {
    drawGrid(
        renderer.get(),
        region,
        imagePerPoint,
        static_cast<float>(imageWidth),
        static_cast<float>(imageHeight)
    );
  }

  for (const auto& item : items) {
    drawItem(renderer.get(), toImage(item, region, imagePerPoint), 0, 0);
  }

  SDL_RenderPresent(renderer.get());

  if (!SDL_SavePNG(image.get(), request.path.c_str())) {
    return std::unexpected(sdlError(std::format("Save {}", request.path)));
  }

  return LookResult{
      .path = request.path,
      .region = region,
      .imageWidth = imageWidth,
      .imageHeight = imageHeight,
  };
}

}  // namespace familiar
