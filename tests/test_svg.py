"""An uploaded plan keeps its drawing and loses everything else."""

from __future__ import annotations

import pytest

from custom_components.better_home_management.const import MAX_SVG_BYTES
from custom_components.better_home_management.svg import UnsafeSvg, sanitize

NS = (
    'xmlns="http://www.w3.org/2000/svg" '
    'xmlns:xlink="http://www.w3.org/1999/xlink" '
    'xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape"'
)


def test_drawing_survives() -> None:
    out = sanitize(
        f'<svg {NS} viewBox="0 0 10 10"><g>'
        '<rect id="kitchen" x="0" y="0" width="5" height="5" fill="#eee"/>'
        f'<text x="1" y="1">Kitchen</text></g></svg>'
    )
    assert 'id="kitchen"' in out
    assert "Kitchen" in out
    assert 'viewBox="0 0 10 10"' in out


def test_scripts_handlers_and_foreign_content_are_removed() -> None:
    out = sanitize(
        f"<svg {NS}><script>alert(1)</script>"
        f'<rect onclick="alert(1)" width="1" height="1"/>'
        '<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div>'
        "</foreignObject>"
        '<a href="https://example.com"><rect width="1" height="1"/></a></svg>'
    )
    assert "script" not in out
    assert "onclick" not in out
    assert "foreignObject" not in out
    assert "example.com" not in out


def test_links_stay_inside_the_document() -> None:
    out = sanitize(
        f'<svg {NS}><use xlink:href="#a"/><use href="https://example.com/x.svg#a"/>'
        '<rect width="1" height="1" style="fill:url(https://example.com/x)"/>'
        '<rect width="1" height="1" fill="url(#grad)"/></svg>'
    )
    assert 'href="#a"' in out
    assert "example.com" not in out
    assert 'fill="url(#grad)"' in out


def test_raster_backgrounds_are_kept_but_embedded_documents_are_not() -> None:
    png = "data:image/png;base64,iVBORw0KGgo="
    out = sanitize(
        f'<svg {NS}><image href="{png}"/>'
        f'<image href="data:image/svg+xml;base64,PHN2Zz4="/></svg>'
    )
    assert png in out
    assert "svg+xml" not in out


def test_shapes_get_ids_and_labels_are_kept() -> None:
    out = sanitize(f'<svg {NS}><path d="M0 0h1v1z" inkscape:label="Kitchen"/></svg>')
    assert 'id="tz-shape-1"' in out
    assert 'data-label="Kitchen"' in out


@pytest.mark.parametrize(
    ("raw", "reason"),
    [
        ("<svg", "svg_malformed"),
        ('<html xmlns="http://www.w3.org/1999/xhtml"/>', "svg_not_svg"),
        (
            '<!DOCTYPE svg [<!ENTITY a "a">]><svg xmlns="http://www.w3.org/2000/svg"/>',
            "svg_doctype",
        ),
        ("<svg>" + " " * MAX_SVG_BYTES + "</svg>", "svg_too_large"),
    ],
)
def test_unusable_files_are_refused_with_a_reason(raw: str, reason: str) -> None:
    with pytest.raises(UnsafeSvg) as raised:
        sanitize(raw)
    assert raised.value.reason == reason
