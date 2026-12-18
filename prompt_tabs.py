"""neo - Multi-Tab Prompt.

A native-style multiline text box with clickable prompt tabs. The node has a
single STRING output containing the text of the currently active tab.

All tabs (name + text) and the active index are stored as normal node widget
values, so they are saved inside the workflow JSON and restored on reload. The
frontend extension in ``web/prompt_tabs.js`` replaces the raw inputs with the
tab editor and keeps these values in sync.
"""

import json

MAX_TABS = 64
DEFAULT_TAB_NAME = "1"
DEFAULT_TABS_JSON = json.dumps(
    [{"name": DEFAULT_TAB_NAME, "text": ""}],
    ensure_ascii=False,
    separators=(",", ":"),
)


def normalize_tabs(raw):
    """Return a non-empty list of ``{"name", "text"}`` dicts from widget data.

    Tolerates malformed JSON, strings, single objects and missing fields so a
    hand-edited workflow never crashes execution. If the value cannot be parsed
    as JSON, the raw text is kept as the first prompt instead of being dropped.
    """
    data = raw
    if isinstance(raw, str):
        stripped = raw.strip()
        if not stripped:
            data = None
        else:
            try:
                data = json.loads(stripped)
            except (TypeError, ValueError):
                data = [{"name": DEFAULT_TAB_NAME, "text": raw}]

    if isinstance(data, dict):
        data = [data]
    if not isinstance(data, list):
        data = []

    tabs = []
    for item in data[:MAX_TABS]:
        if isinstance(item, str):
            tabs.append({"name": str(len(tabs) + 1), "text": item})
            continue
        if not isinstance(item, dict):
            continue

        text = item.get("text", "")
        if not isinstance(text, str):
            text = "" if text is None else str(text)

        name = item.get("name", "")
        name = name.strip() if isinstance(name, str) else ""
        if not name:
            name = str(len(tabs) + 1)

        tabs.append({"name": name, "text": text})

    if not tabs:
        tabs.append({"name": DEFAULT_TAB_NAME, "text": ""})
    return tabs


class NeoPromptTabs:
    """Multiline prompt editor with multiple tabs; outputs the active tab."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                # Driven by the frontend tab editor. They remain regular
                # widgets so ComfyUI serializes them in the workflow and sends
                # them to the backend on every run.
                "tabs_json": ("STRING", {
                    "default": DEFAULT_TABS_JSON,
                    "multiline": False,
                    "tooltip": "Internal tab data (JSON) managed by the node UI.",
                }),
                "active_tab": ("INT", {
                    "default": 0,
                    "min": 0,
                    "max": MAX_TABS - 1,
                    "step": 1,
                    "display": "number",
                    "tooltip": "Index of the tab whose text is sent to the output.",
                }),
            }
        }

    RETURN_TYPES = ("STRING",)
    FUNCTION = "get_text"
    CATEGORY = "Latentnaut/Text"

    def get_text(self, tabs_json="", active_tab=0):
        tabs = normalize_tabs(tabs_json)
        try:
            index = int(active_tab)
        except (TypeError, ValueError):
            index = 0
        index = max(0, min(index, len(tabs) - 1))
        return (tabs[index]["text"],)


NODE_CLASS_MAPPINGS = {
    "NeoPromptTabs": NeoPromptTabs,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "NeoPromptTabs": "neo - Multi-Tab Prompt 📑",
}
