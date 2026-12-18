import math


def calculate_target_dimensions(
    width,
    height,
    megapixels,
    resolution_steps,
    multiply_width=1.0,
    multiply_height=1.0,
    multiply_mode="post resize",
):
    values = (megapixels, multiply_width, multiply_height)
    if width < 1 or height < 1:
        raise ValueError("Image width and height must be positive.")
    if not all(math.isfinite(value) for value in values):
        raise ValueError("Megapixels and dimension multipliers must be finite.")
    if megapixels <= 0 or multiply_width <= 0 or multiply_height <= 0:
        raise ValueError("Megapixels and dimension multipliers must be positive.")
    if resolution_steps < 1:
        raise ValueError("Resolution steps must be positive.")
    if multiply_mode not in ("pre resize", "post resize"):
        raise ValueError(f"Unsupported multiply mode: {multiply_mode}")

    if multiply_mode == "pre resize":
        width *= multiply_width
        height *= multiply_height

    scale = math.sqrt(megapixels * 1024 * 1024 / (width * height))

    def rounded_dimension(value):
        return max(resolution_steps, round(value / resolution_steps) * resolution_steps)

    target_width = rounded_dimension(width * scale)
    target_height = rounded_dimension(height * scale)

    if multiply_mode == "post resize":
        target_width = rounded_dimension(target_width * multiply_width)
        target_height = rounded_dimension(target_height * multiply_height)

    return target_width, target_height
