"""One router's table of neighbours, taken into a Zigbee2MQTT network map.

A map is every router's table put together. Reading one of them anew measures
the devices it hears within a second or so, where a scan of all takes minutes.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any, Final

# The Zigbee requests for a table, by their cluster.
NEIGHBOURS: Final = 0x0031
ROUTES: Final = 0x0032
# What each of them calls the number of its lines.
TOTAL: Final = {NEIGHBOURS: "neighborTableEntries", ROUTES: "routingTableEntries"}
# What a neighbour is to the router that let it join through itself.
CHILD: Final = 1
# From here on a line tells of a device that is no neighbour any more.
FORMER: Final = 4
# Some devices leave their neighbour's address out.
NO_ADDRESS: Final = "0x0000000000000000"
KINDS: Final = {0: "Coordinator", 1: "Router", 2: "EndDevice"}


def network_address(value: dict[str, Any], ieee: str) -> int | None:
    """Give the short address a map has for a device."""
    return next(
        (n["networkAddress"] for n in value.get("nodes", []) if n["ieeeAddr"] == ieee),
        None,
    )


def lines_of(
    value: dict[str, Any],
    router: str,
    neighbours: Iterable[dict[str, Any]],
    routes: list[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """Give a router's table as the links of a map.

    Without its routes read, those the map has stay.
    """
    by_address = {n["networkAddress"]: n["ieeeAddr"] for n in value.get("nodes", [])}
    before = {
        link["source"]["ieeeAddr"]: link.get("routes") or []
        for link in value.get("links", [])
        if link["target"]["ieeeAddr"] == router
    }
    target = {"ieeeAddr": router, "networkAddress": network_address(value, router)}
    found = []
    for raw in neighbours:
        if raw["relationship"] >= FORMER:
            continue
        ieee, short = raw["eui64"], raw["nwkAddress"]
        if ieee == NO_ADDRESS:
            ieee = by_address.get(short, ieee)
        found.append(
            {
                "source": {"ieeeAddr": ieee, "networkAddress": short},
                "target": target,
                "deviceType": raw.get("deviceType"),
                "relationship": raw["relationship"],
                "lqi": raw["lqi"],
                "routes": before.get(ieee, [])
                if routes is None
                else [r for r in routes if r.get("nextHopAddress") == short],
            }
        )
    return found


def child_line(lines: list[dict[str, Any]], ieee: str) -> dict[str, Any] | None:
    """Give the line of a device that sends through this router, if it does."""
    return next(
        (
            line
            for line in lines
            if line["source"]["ieeeAddr"] == ieee and line["relationship"] == CHILD
        ),
        None,
    )


def with_table(
    value: dict[str, Any],
    router: str,
    lines: list[dict[str, Any]],
    child: str | None = None,
    name: str | None = None,
) -> dict[str, Any]:
    """Give the map with this router's table in place of the one it had.

    A child found there is in no other table any more, whatever a router it
    left still tells; one the map does not have yet comes with it.
    """

    def stays(link: dict[str, Any]) -> bool:
        if link["target"]["ieeeAddr"] == router:
            return False
        return child is None or link["source"]["ieeeAddr"] != child

    nodes = list(value.get("nodes", []))
    line = child_line(lines, child) if child else None
    if line and all(n["ieeeAddr"] != child for n in nodes):
        nodes.append(
            {
                **line["source"],
                "friendlyName": name,
                "type": KINDS.get(line["deviceType"], "EndDevice"),
            }
        )
    links = [link for link in value.get("links", []) if stays(link)]
    return {**value, "nodes": nodes, "links": [*links, *lines]}
