# ComfyUI Multi-Image Loader Neo

Custom ComfyUI nodes for loading and routing images, working with videos, and
keeping multiple prompts in one node.

Original repository: [Latentnaut/ComfyUI-Multi-Image-Loader](https://github.com/Latentnaut/ComfyUI-Multi-Image-Loader) (just 1 og node remains from it, legacy)
## Nodes

### Multi Image Multi Out

Load and manage an image list, save reusable groups, and configure image
outputs. Each image gets its own output socket in list order (`image_1`,
`image_2`, etc.); the socket count grows with the list, up to 30. `fixed_outputs`
sets a minimum socket count, so empty sockets stay available when fewer images
are loaded. The final `images` socket returns the processed batch.

`resize_mode` controls how each image fits the configured width and height:

- `fit` — show the whole image and pad the remaining area.
- `crop` — fill the canvas by cropping the image at the center.
- `zoom` — stretch to the exact dimensions, ignoring aspect ratio.
- `padding` — keep the original size, centered on a padded canvas.

`padding_color` sets the background color used by `fit` and `padding`.

![Multi Image Multi Out node](images_nodes/multi_image%20multi_out.jpg)

The individual outputs follow image-list order. Use `fixed_outputs` to keep
extra sockets visible for wiring before images are loaded.

![Multi Image Multi Out with dynamic sockets connected to separate nodes](images_nodes/multi_image%20multi_out%20-%202.jpg)


### Load Video (Upload)

Load a video as an image batch. Choose chunk-based splitting or a time range,
and optionally set the frame rate, duration cap, and blank-frame padding.

**Chunk mode**

![Load Video node in chunk mode](images_nodes/load%20video%20chunk.jpg)

**Range mode**

![Load Video node in range mode](images_nodes/load%20video%20range.jpg)


### Multi-Tab Prompt

Write and switch between multiple prompts; the active tab is sent to the
`STRING` output.

![Multi-Tab Prompt node](images_nodes/multi%20prompt.jpg)



### Multi Media Loader

Load images, videos, and animated GIF/WebP files in the multi-image loader.
Video and animation files are expanded into frames, controlled by the
`video_fps`, `video_max_frames`, and `gif_max_frames` inputs.

The optional `custom_path` accepts an absolute folder path (for example,
`D:/media`) or a path relative to `ComfyUI/input` (for example, `my_media`).
It is used both when uploading files and resolving filenames.

![Multi Media Loader with custom_path highlighted](images_nodes/multi%20media%20loader.jpg)

### Get Multi Out

Route images from a batch to separate output sockets.

![Get Multi Out node](images_nodes/multi_out.jpg)

### Scale Image to Total Pixels (Info)

Calculates a target width and height like ComfyUI's native **Scale Image to
Total Pixels**, while passing the input image through unchanged. Set width and
height multipliers to adjust the calculated dimensions:

- **Pre resize** independently multiplies the source width and/or height before
  calculating the target megapixel size. For example, a 512 × 512 image with
  width ×2 becomes a virtual 1024 × 512 shape; at 0.7 MP, the output dimensions
  are about 1212 × 606 (with 1-pixel steps).
- **Post resize** applies multipliers to the calculated dimensions (for example,
  `420 × 420` becomes `420 × 840` with height ×2).

Outputs the unchanged image, target width, and target height.

### Other nodes

- **Load Multiple Images - Legacy** — retained for existing workflows.

## Install

Clone this repository into `ComfyUI/custom_nodes/`, then restart ComfyUI:

```bash
git clone https://github.com/neo-editer/ComfyUI-Multi-Image-Loader-neo.git
```
