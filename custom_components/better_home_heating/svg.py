"""Make an uploaded floor plan safe to show in Home Assistant.

An SVG is a document, not a picture: it can carry scripts, event handlers,
links to other sites and embedded HTML. The panel inserts the plan into the
Home Assistant page, so whatever survives here runs with the user's session.
The rule is therefore an allow list - elements and attributes that draw, and
nothing else - applied before the plan is stored, never on the way out.
"""

from __future__ import annotations

import re
import xml.etree.ElementTree as ET

from homeassistant.exceptions import HomeAssistantError

from .const import DOMAIN, MAX_SVG_BYTES

SVG_NS = "http://www.w3.org/2000/svg"
XLINK_NS = "http://www.w3.org/1999/xlink"
INKSCAPE_NS = "http://www.inkscape.org/namespaces/inkscape"

ALLOWED_ELEMENTS = frozenset(
    {
        "svg", "g", "path", "rect", "circle", "ellipse", "line", "polyline",
        "polygon", "text", "tspan", "title", "desc", "defs", "use", "symbol",
        "clipPath", "mask", "marker", "pattern", "linearGradient",
        "radialGradient", "stop", "image",
    }
)  # fmt: skip

ALLOWED_ATTRIBUTES = frozenset(
    {
        "id", "class", "d", "x", "y", "x1", "y1", "x2", "y2", "cx", "cy", "r",
        "rx", "ry", "width", "height", "points", "transform", "viewBox",
        "preserveAspectRatio", "fill", "fill-opacity", "fill-rule", "stroke",
        "stroke-width", "stroke-opacity", "stroke-dasharray",
        "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "opacity",
        "style", "font-family", "font-size", "font-weight", "text-anchor",
        "dominant-baseline", "offset", "stop-color", "stop-opacity",
        "gradientUnits", "gradientTransform", "patternUnits",
        "patternTransform", "clip-path", "clipPathUnits", "mask", "marker-start",
        "marker-mid", "marker-end", "markerWidth", "markerHeight", "refX",
        "refY", "orient", "visibility", "display", "dx", "dy", "rotate",
        "href",
    }
)  # fmt: skip

# A raster background traced over is common for an architect's plan; an
# embedded SVG image would be a second document that escaped this check.
_SAFE_IMAGE = re.compile(r"^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$")
# url(#id) points inside the document; any other url() fetches from outside.
_FOREIGN_URL = re.compile(r"url\(\s*['\"]?\s*(?!#)", re.IGNORECASE)
# Attributes whose value may name a url(); only these can load from outside.
_URL_ATTRIBUTES = frozenset({"style", "fill", "stroke", "clip-path", "mask"})
_DANGEROUS_STYLE = re.compile(r"expression\s*\(|@import|javascript:", re.IGNORECASE)


class UnsafeSvg(ValueError):
    """The file is not an SVG this integration can store."""

    def __init__(self, reason: str, **placeholders: str) -> None:
        """Keep the reason as a translation key, with its placeholders."""
        super().__init__(reason)
        self.reason = reason
        self.placeholders = placeholders


def _local(name: str) -> tuple[str | None, str]:
    if name.startswith("{"):
        namespace, _, local = name[1:].partition("}")
        return namespace, local
    return None, name


def _clean_attributes(element: ET.Element, tag: str) -> None:
    for name in list(element.attrib):
        value = element.attrib.pop(name)
        namespace, local = _local(name)
        if namespace == INKSCAPE_NS and local == "label":
            # The name a drawing program gave a shape is the best hint for
            # matching it to an area; keep it where the panel can read it.
            element.set("data-label", value)
            continue
        if namespace not in (None, XLINK_NS) or local not in ALLOWED_ATTRIBUTES:
            continue
        if local == "href":
            inside = tag != "image" and value.startswith("#")
            if inside or (tag == "image" and _SAFE_IMAGE.match(value)):
                element.set("href", value)
            continue
        may_load = local in _URL_ATTRIBUTES or local.startswith("marker")
        if may_load and (_FOREIGN_URL.search(value) or _DANGEROUS_STYLE.search(value)):
            continue
        element.set(local, value)


# Shapes the user can tap to assign an area. One without an id gets one, so
# the assignment survives a reload of the plan.
_SHAPES = frozenset({"path", "rect", "circle", "ellipse", "polygon", "polyline"})


def _clean(element: ET.Element, counter: list[int]) -> None:
    for child in list(element):
        namespace, tag = _local(child.tag)
        if namespace != SVG_NS or tag not in ALLOWED_ELEMENTS:
            element.remove(child)
            continue
        child.tag = tag
        _clean_attributes(child, tag)
        if tag in _SHAPES and "id" not in child.attrib:
            counter[0] += 1
            child.set("id", f"tz-shape-{counter[0]}")
        _clean(child, counter)
    if element.text and _local(element.tag)[1] not in (
        "text",
        "tspan",
        "title",
        "desc",
    ):
        element.text = None


def sanitize(raw: str) -> str:
    """Return the plan with everything removed that does more than draw.

    Raises UnsafeSvg when the file is too large, not well formed, not an SVG,
    or declares entities (the classic way to make a parser expand a few bytes
    into gigabytes).
    """
    if len(raw.encode()) > MAX_SVG_BYTES:
        raise UnsafeSvg("svg_too_large", max=f"{MAX_SVG_BYTES // 1_000_000} MB")
    if re.search(r"<!(DOCTYPE|ENTITY)", raw, re.IGNORECASE):
        raise UnsafeSvg("svg_doctype")
    try:
        root = ET.fromstring(raw)
    except ET.ParseError as err:
        raise UnsafeSvg("svg_malformed") from err
    namespace, tag = _local(root.tag)
    if namespace != SVG_NS or tag != "svg":
        raise UnsafeSvg("svg_not_svg")
    root.tag = "svg"
    _clean_attributes(root, "svg")
    _clean(root, [0])
    root.set("xmlns", SVG_NS)
    return ET.tostring(root, encoding="unicode")


def clean_or_raise(raw: str) -> str:
    """Sanitize, and turn a refusal into the error the user reads.

    The one place an UnsafeSvg becomes a HomeAssistantError, so the preview
    and the save report it the same way.
    """
    try:
        return sanitize(raw)
    except UnsafeSvg as err:
        raise HomeAssistantError(
            translation_domain=DOMAIN,
            translation_key=err.reason,
            translation_placeholders=err.placeholders,
        ) from err
