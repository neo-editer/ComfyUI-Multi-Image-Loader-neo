# ComfyUI Multi-Image Loader Neo

Custom ComfyUI nodes for loading and routing images, working with videos, and
keeping multiple prompts in one node.

## Nodes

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

### Multi Image Multi Out

Load and manage an image list, save reusable groups, and configure image
outputs.

![Multi Image Multi Out node](images_nodes/multi_image%20multi_out.jpg)

### Get Multi Out

Route images from a batch to separate output sockets.

![Get Multi Out node](images_nodes/multi_out.jpg)

### Other nodes

- **Load Multiple Images - Legacy** — retained for existing workflows.
- **Multi Media Loader** — load images, videos, and animated images.

## Install

Clone this repository into `ComfyUI/custom_nodes/`, then restart ComfyUI:

```bash
git clone https://github.com/neo-editer/ComfyUI-Multi-Image-Loader-neo.git
```

Original repository: [Latentnaut/ComfyUI-Multi-Image-Loader](https://github.com/Latentnaut/ComfyUI-Multi-Image-Loader)
