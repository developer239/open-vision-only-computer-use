#include "Overlay.h"

#include <format>
#include <utility>
#include <variant>

namespace familiar {

namespace {

constexpr std::uint8_t kClear = 0;

std::string sdlError(const std::string_view action) {
  return std::format("{}: {}", action, SDL_GetError());
}

template <class... TVisitors>
struct Overloaded : TVisitors... {
  using TVisitors::operator()...;
};

void setColor(SDL_Renderer* renderer, const Color& color) {
  SDL_SetRenderDrawColor(renderer, color.r, color.g, color.b, color.a);
}

}  // namespace

void drawItem(
    SDL_Renderer* renderer, const DrawItem& item, const float originX,
    const float originY
) {
  std::visit(
      Overloaded{
          [&](const Rect& rect) {
            const SDL_FRect area{
                .x = rect.x - originX,
                .y = rect.y - originY,
                .w = rect.width,
                .h = rect.height,
            };

            setColor(renderer, rect.color);

            if (rect.isFilled) {
              SDL_RenderFillRect(renderer, &area);
            } else {
              SDL_RenderRect(renderer, &area);
            }
          },
          [&](const Line& line) {
            setColor(renderer, line.color);
            SDL_RenderLine(
                renderer,
                line.x1 - originX,
                line.y1 - originY,
                line.x2 - originX,
                line.y2 - originY
            );
          },
          [&](const Text& text) {
            float scaleX = 1;
            float scaleY = 1;

            SDL_GetRenderScale(renderer, &scaleX, &scaleY);
            SDL_SetRenderScale(renderer, scaleX * text.scale, scaleY * text.scale);

            const SDL_FRect background{
                .x = (text.x - originX) / text.scale,
                .y = (text.y - originY) / text.scale,
                .w = static_cast<float>(text.text.size()) *
                     SDL_DEBUG_TEXT_FONT_CHARACTER_SIZE,
                .h = SDL_DEBUG_TEXT_FONT_CHARACTER_SIZE,
            };

            setColor(renderer, text.background);
            SDL_RenderFillRect(renderer, &background);
            setColor(renderer, text.color);
            SDL_RenderDebugText(
                renderer,
                (text.x - originX) / text.scale,
                (text.y - originY) / text.scale,
                text.text.c_str()
            );
            SDL_SetRenderScale(renderer, scaleX, scaleY);
          },
      },
      item
  );
}

std::expected<Overlay, std::string> Overlay::onDesktop() {
  int displayCount = 0;
  const std::unique_ptr<SDL_DisplayID[], decltype(&SDL_free)> displays(
      SDL_GetDisplays(&displayCount),
      SDL_free
  );
  if (!displays) return std::unexpected(sdlError("List displays"));

  Overlay overlay;

  for (int i = 0; i < displayCount; i++) {
    SDL_Rect bounds;
    if (!SDL_GetDisplayBounds(displays[i], &bounds)) {
      return std::unexpected(sdlError("Read display bounds"));
    }

    const auto properties = SDL_CreateProperties();
    SDL_SetBooleanProperty(
        properties,
        SDL_PROP_WINDOW_CREATE_TRANSPARENT_BOOLEAN,
        true
    );
    SDL_SetBooleanProperty(
        properties,
        SDL_PROP_WINDOW_CREATE_BORDERLESS_BOOLEAN,
        true
    );
    SDL_SetBooleanProperty(
        properties,
        SDL_PROP_WINDOW_CREATE_ALWAYS_ON_TOP_BOOLEAN,
        true
    );
    SDL_SetBooleanProperty(
        properties,
        SDL_PROP_WINDOW_CREATE_FOCUSABLE_BOOLEAN,
        false
    );
    SDL_SetBooleanProperty(
        properties,
        SDL_PROP_WINDOW_CREATE_HIGH_PIXEL_DENSITY_BOOLEAN,
        true
    );
    SDL_SetNumberProperty(properties, SDL_PROP_WINDOW_CREATE_X_NUMBER, bounds.x);
    SDL_SetNumberProperty(properties, SDL_PROP_WINDOW_CREATE_Y_NUMBER, bounds.y);
    SDL_SetNumberProperty(
        properties,
        SDL_PROP_WINDOW_CREATE_WIDTH_NUMBER,
        bounds.w
    );
    SDL_SetNumberProperty(
        properties,
        SDL_PROP_WINDOW_CREATE_HEIGHT_NUMBER,
        bounds.h
    );

    Target target{
        .window = decltype(Target::window)(
            SDL_CreateWindowWithProperties(properties)
        ),
    };
    SDL_DestroyProperties(properties);
    if (!target.window) return std::unexpected(sdlError("Create overlay"));

    target.renderer.reset(SDL_CreateRenderer(target.window.get(), nullptr));
    if (!target.renderer) return std::unexpected(sdlError("Create renderer"));

    // Draw items use the same points as the mouse and capture: pixels divided by
    // the display's scale. SDL's window units are points on macOS but pixels on
    // Windows, so its bounds convert through the density to reach them.
    const auto scale = SDL_GetWindowDisplayScale(target.window.get());
    const auto pointsPerUnit =
        SDL_GetWindowPixelDensity(target.window.get()) / scale;

    target.origin = {
        .x = static_cast<float>(bounds.x) * pointsPerUnit,
        .y = static_cast<float>(bounds.y) * pointsPerUnit,
    };
    SDL_SetRenderScale(target.renderer.get(), scale, scale);
    SDL_SetRenderDrawBlendMode(target.renderer.get(), SDL_BLENDMODE_BLEND);
    configureOverlayWindow(target.window.get());

    overlay.targets_.push_back(std::move(target));
  }

  return overlay;
}

std::expected<Overlay, std::string> Overlay::offscreen(
    const int width, const int height
) {
  Target target{
      .surface = decltype(Target::surface)(
          SDL_CreateSurface(width, height, SDL_PIXELFORMAT_RGBA32)
      ),
  };
  if (!target.surface) return std::unexpected(sdlError("Create surface"));

  target.renderer.reset(SDL_CreateSoftwareRenderer(target.surface.get()));
  if (!target.renderer) return std::unexpected(sdlError("Create renderer"));

  SDL_SetRenderDrawBlendMode(target.renderer.get(), SDL_BLENDMODE_BLEND);

  Overlay overlay;
  overlay.targets_.push_back(std::move(target));

  return overlay;
}

void Overlay::render(const std::vector<DrawItem>& items) {
  for (const auto& target : targets_) {
    const auto renderer = target.renderer.get();

    // The clear has to be fully transparent or the desktop turns black.
    SDL_SetRenderDrawColor(renderer, kClear, kClear, kClear, kClear);
    SDL_RenderClear(renderer);

    for (const auto& item : items) {
      drawItem(renderer, item, target.origin.x, target.origin.y);
    }

    SDL_RenderPresent(renderer);
  }
}

std::expected<void, std::string> Overlay::saveImage(
    const std::string& path
) const {
  if (!SDL_SaveBMP(targets_.front().surface.get(), path.c_str())) {
    return std::unexpected(sdlError("Save overlay image"));
  }

  return {};
}

}  // namespace familiar
