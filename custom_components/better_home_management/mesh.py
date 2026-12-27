"""The radio mesh of the house: which device talks to which, and how well.

Read from what Home Assistant already has: the Matter server's network
topology for Thread, and for Zigbee the neighbour tables ZHA keeps or
Zigbee2MQTT's network map over MQTT. Nothing here writes to a device. A Zigbee
scan slows the Zigbee network for up to two minutes, so it runs only on
request; a Zigbee2MQTT map is kept, also over a restart, until the next one.
The Matter server and ZHA keep their picture themselves, so reading it costs
no traffic unless a refresh is asked for.

Each network is one source, read on its own and failing on its own. All come
in one shape: nodes keyed by the Home Assistant device they belong
to (`device:<id>`), or by their own id where Home Assistant has no device for
them (a border router, a node not yet known), and links between two nodes
with a strength.
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
from collections import defaultdict
from collections.abc import Awaitable, Callable, Iterable, Sequence
from dataclasses import asdict, dataclass, field, is_dataclass, replace
from datetime import UTC, datetime
from enum import StrEnum
from typing import Any, Final
from uuid import uuid4

from homeassistant.const import STATE_UNAVAILABLE
from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.storage import Store

from .announced import BorderRouter, border_routers, device_of
from .const import DOMAIN, STORAGE_KEY
from .devices import one_device
from .zigbee_tables import (
    CHILD,
    NEIGHBOURS,
    ROUTES,
    TOTAL,
    child_line,
    lines_of,
    network_address,
    with_table,
)

_LOGGER = logging.getLogger(__name__)

# The Matter server reports a topology from this schema on.
MATTER_TOPOLOGY_SCHEMA: Final = 13
# How long a Zigbee2MQTT network scan may take; its docs say up to two minutes.
ZIGBEE_SCAN_SECONDS: Final = 300
# How long measuring one device may take, and one part of a router's table.
MEASURE_SECONDS: Final = 90
TABLE_SECONDS: Final = 12
# A router that answers does so in a tenth of a second for each part.
QUICK_SECONDS: Final = 3
# How many of the likeliest routers are asked for a device before its last parent.
ASKED_BEFORE_PARENT: Final = 5
# The integrations whose entities are read over the radio itself.
RADIO_PLATFORMS: Final = frozenset({"matter", "mqtt", "zha"})
# Two radios a metre apart receive less than this, in dBm. Some devices report
# more, whatever the distance: that is no measurement.
RSSI_CREDIBLE: Final = -30
# What the key of a node begins with that is a device of Home Assistant.
DEVICE_KEY: Final = "device:"
# Link quality a Zigbee link needs for each strength, of 255.
ZIGBEE_STRONG: Final = 150
ZIGBEE_MEDIUM: Final = 80

# The Zigbee2MQTT bridge's connection entity names its base topic.
_BRIDGE_ENTITY = re.compile(r"^bridge_(0x[0-9a-f]+)_connection_state_(.+)$")
# How the Matter integration names a device: its fabric, then its number there.
_MATTER_NODE = re.compile(r"^deviceid_[0-9A-F]+-([0-9A-F]+)-MatterNodeDevice$")
# How Zigbee2MQTT names a paired device to Home Assistant, whatever its topic.
_PAIRED = re.compile(r"^zigbee2mqtt_(0x[0-9a-f]+)$")


class Network(StrEnum):
    """The radio a link runs over."""

    THREAD = "thread"
    ZIGBEE = "zigbee"


# The top of each network's link quality scale.
LQI_MAX: Final = {Network.THREAD: 3, Network.ZIGBEE: 255}
# What a link of each network is measured by: Zigbee does not tell the power.
MEASURE: Final = {Network.THREAD: "rssi", Network.ZIGBEE: "lqi"}


class Strength(StrEnum):
    """How good a link is; unknown means not measured, not dead."""

    STRONG = "strong"
    MEDIUM = "medium"
    WEAK = "weak"
    NONE = "none"
    UNKNOWN = "unknown"


class SourceError(StrEnum):
    """Why a network could not be read."""

    NOT_SUPPORTED = "not_supported"
    FAILED = "failed"
    TIMEOUT = "timeout"


@dataclass(frozen=True, slots=True)
class Node:
    """One device of a network."""

    key: str
    network: Network
    # None where nothing names it in words: no device, no model.
    name: str | None
    device_id: str | None = None
    role: str | None = None
    # Its radio address (Thread extended address, Zigbee IEEE), to tell two
    # nameless devices apart.
    address: str | None = None
    # The node its messages go through, where the network says so: the parent
    # of an end device, the next hop of a Zigbee router to the coordinator. A
    # Thread router has none, it talks to all its neighbours alike.
    partner: str | None = None


@dataclass(frozen=True, slots=True)
class Link:
    """A radio link between two nodes, as good as its better direction."""

    a: str
    b: str
    network: Network
    strength: Strength
    lqi: int | None = None
    rssi: int | None = None


@dataclass(frozen=True, slots=True)
class Source:
    """One network as read: when, or why not, or that it waits for a scan."""

    network: Network
    collected: datetime | None = None
    error: SourceError | None = None
    unread: bool = False


@dataclass(frozen=True, slots=True)
class Mesh:
    """Every network of the house that could be found."""

    nodes: tuple[Node, ...] = ()
    links: tuple[Link, ...] = ()
    sources: tuple[Source, ...] = ()
    # Which node each entity of a mesh device belongs to: a door's contact
    # stands for the device it is a sensor of.
    entities: dict[str, str] = field(default_factory=dict)


type DeviceFor = Callable[[tuple[str, str]], dr.DeviceEntry | None]
# What one source gives: its nodes, its links, and how reading it went.
type Part = tuple[list[Node], list[Link], Source]
# Takes a table read anew into the picture: the child found there, and its name.
type Keep = Callable[[str | None, str | None], Awaitable[None]]
# Reads one router's table: its lines, and how to keep them.
type TableOf = Callable[[], Awaitable[tuple[list[dict[str, Any]], Keep]]]


def _plain(value: Any) -> Any:
    """Give a dataclass as a dict, anything else as it is."""
    return (
        asdict(value) if is_dataclass(value) and not isinstance(value, type) else value
    )


def _text(value: Any) -> str | None:
    """Give an enum's value or a string, None for nothing."""
    if value is None:
        return None
    return str(getattr(value, "value", value))


def _name(device: dr.BaseDeviceEntry | None, fallback: str | None) -> str | None:
    if device is None:
        return fallback
    return device.name_by_user or device.name or fallback


def _key(device: dr.BaseDeviceEntry | None, network: Network, own: str) -> str:
    return f"{DEVICE_KEY}{device.id}" if device else f"{network}:{own}"


def _with_partners(nodes: list[Node], partners: dict[str, str]) -> list[Node]:
    return [replace(n, partner=partners.get(n.key)) for n in nodes]


def _thread_partners(
    nodes: list[Node], links: list[tuple[str, str, Any]]
) -> dict[str, str]:
    """Give the parent of each end device: the neighbour it reaches at no cost.

    The router it had before may go on listing it for a while.
    """
    children = {n.key for n in nodes if (n.role or "").endswith("end_device")}
    heard: dict[str, list[tuple[str, Any]]] = defaultdict(list)
    for a, b, cost in links:
        for child, other in ((a, b), (b, a)):
            if child in children:
                heard[child].append((other, cost))
    return {
        child: next(
            (other for other, cost in found if cost == 0),
            found[0][0],
        )
        for child, found in heard.items()
        if len(found) == 1 or any(cost == 0 for _, cost in found)
    }


def thread_from(
    topology: dict[str, Any], fabric: int, device_for: DeviceFor
) -> tuple[list[Node], list[Link]]:
    """Read a Matter server topology into nodes and links."""
    keys: dict[str, str] = {}
    nodes: list[Node] = []
    for raw in topology.get("nodes", []):
        node_id = raw.get("node_id")
        device = (
            device_for(
                (
                    "matter",
                    f"deviceid_{fabric:016X}-{node_id:016X}-MatterNodeDevice",
                )
            )
            if node_id is not None
            else None
        )
        key = _key(device, Network.THREAD, str(raw["id"]))
        keys[str(raw["id"])] = key
        # A host name is the device's network id, not a name in words.
        border = raw.get("kind") == "border_router"
        nodes.append(
            Node(
                key,
                Network.THREAD,
                _name(device, raw.get("model_name")),
                device.id if device else None,
                "border_router" if border else _text(raw.get("role")),
                raw.get("ext_address"),
            )
        )
    links: list[Link] = []
    costs: list[tuple[str, str, Any]] = []
    for raw in topology.get("connections", []):
        a, b = keys.get(str(raw["source"])), keys.get(str(raw["target"]))
        if a is None or b is None or a == b:
            continue
        costs.append((a, b, raw.get("path_cost")))
        sides = [raw.get("source_to_target") or {}, raw.get("target_to_source") or {}]
        lqis = [s["lqi"] for s in sides if s.get("lqi") is not None]
        rssis = [
            v for s in sides if (v := s.get("rssi")) is not None and v <= RSSI_CREDIBLE
        ]
        strength = _text(raw.get("strength")) or Strength.UNKNOWN
        links.append(
            Link(
                a,
                b,
                Network.THREAD,
                Strength(strength) if strength in Strength else Strength.UNKNOWN,
                max(lqis) if lqis else None,
                max(rssis) if rssis else None,
            )
        )
    return _with_partners(nodes, _thread_partners(nodes, costs)), links


def zigbee_strength(lqi: int | None) -> Strength:
    """Give how good a Zigbee link of this quality is."""
    if lqi is None:
        return Strength.UNKNOWN
    if lqi >= ZIGBEE_STRONG:
        return Strength.STRONG
    if lqi >= ZIGBEE_MEDIUM:
        return Strength.MEDIUM
    return Strength.WEAK if lqi > 0 else Strength.NONE


def zigbee_from(
    value: dict[str, Any], device_for: DeviceFor
) -> tuple[list[Node], list[Link]]:
    """Read a Zigbee2MQTT raw network map into nodes and links.

    Each router reports its neighbours, so a link between two routers comes
    twice: it is kept once, at its better quality.
    """
    keys: dict[str, str] = {}
    nodes: list[Node] = []
    for raw in value.get("nodes", []):
        ieee = str(raw["ieeeAddr"])
        kind = str(raw.get("type") or "")
        own = (
            f"zigbee2mqtt_bridge_{ieee}"
            if kind == "Coordinator"
            else f"zigbee2mqtt_{ieee}"
        )
        device = device_for(("mqtt", own))
        key = _key(device, Network.ZIGBEE, ieee)
        keys[ieee] = key
        nodes.append(
            Node(
                key,
                Network.ZIGBEE,
                _name(device, raw.get("friendlyName")),
                device.id if device else None,
                kind.lower() or None,
                ieee,
            )
        )
    seen = (
        (
            keys.get(str((raw.get("source") or {}).get("ieeeAddr"))),
            keys.get(str((raw.get("target") or {}).get("ieeeAddr"))),
            raw.get("lqi"),
        )
        for raw in value.get("links", [])
    )
    # A link is a line of the target's table of neighbours: the source is what
    # `relationship` says to it, and what its routes go to next.
    told = [
        (
            keys.get(str((raw.get("target") or {}).get("ieeeAddr"))),
            keys.get(str((raw.get("source") or {}).get("ieeeAddr"))),
            raw.get("relationship"),
            any(
                r.get("destinationAddress") == 0 and r.get("status") in ("ACTIVE", 0)
                for r in raw.get("routes") or []
            ),
        )
        for raw in value.get("links", [])
    ]
    return _with_partners(nodes, _zigbee_partners(nodes, told)), _zigbee_links(seen)


def _zigbee_partners(
    nodes: list[Node], told: list[tuple[str | None, str | None, Any, bool]]
) -> dict[str, str]:
    """Give what each device sends through, from the tables the routers keep.

    A line is the reporter, its neighbour, what that is to it, and whether the
    way to the coordinator goes there. An end device sends through its parent;
    a router's parent only let it join, it sends along its route. A router may go
    on listing a device that has left it: with two parents, neither is given.
    """
    ends = {n.key for n in nodes if n.role == "enddevice"}
    partners: dict[str, str] = {}
    parents: dict[str, set[str]] = defaultdict(set)
    for reporter, neighbour, relation, on_the_way in told:
        if reporter is None or neighbour is None:
            continue
        if relation == CHILD and neighbour in ends:
            parents[neighbour].add(reporter)
        if on_the_way and reporter not in ends:
            partners[reporter] = neighbour
    return partners | {
        child: next(iter(found)) for child, found in parents.items() if len(found) == 1
    }


def _zigbee_links(seen: Iterable[tuple[str | None, str | None, Any]]) -> list[Link]:
    """Keep each Zigbee link once, at its better quality.

    Each router reports its neighbours, so a link between two routers comes
    twice, once from each end.
    """
    best: dict[tuple[str, str], int | None] = {}
    for a, b, raw_lqi in seen:
        if a is None or b is None or a == b:
            continue
        pair = (a, b) if a < b else (b, a)
        lqi = None if raw_lqi is None else int(raw_lqi)
        had = best.get(pair)
        if pair not in best or (lqi is not None and (had is None or lqi > had)):
            best[pair] = lqi
    return [
        Link(a, b, Network.ZIGBEE, zigbee_strength(lqi), lqi)
        for (a, b), lqi in best.items()
    ]


def zha_from(
    devices: list[dict[str, Any]],
    neighbours: dict[str, list[dict[str, Any]]],
    device_named: Callable[[str], dr.BaseDeviceEntry | None],
) -> tuple[list[Node], list[Link]]:
    """Read ZHA's devices and their neighbour tables into nodes and links.

    A device is `{"ieee", "device_id", "name", "role"}`; a neighbour
    `{"ieee", "lqi", "relationship", "on_the_way"}`, listed under the device
    that reported it.
    """
    keys: dict[str, str] = {}
    nodes: list[Node] = []
    for raw in devices:
        ieee = str(raw["ieee"])
        device = device_named(raw["device_id"]) if raw.get("device_id") else None
        key = _key(device, Network.ZIGBEE, ieee)
        keys[ieee] = key
        nodes.append(
            Node(
                key,
                Network.ZIGBEE,
                _name(device, raw.get("name")),
                device.id if device else None,
                (_text(raw.get("role")) or "").lower() or None,
                ieee,
            )
        )
    seen = (
        (keys.get(ieee), keys.get(str(n["ieee"])), n.get("lqi"))
        for ieee, found in neighbours.items()
        for n in found
    )
    told = [
        (
            keys.get(ieee),
            keys.get(str(n["ieee"])),
            n["relationship"],
            n["on_the_way"],
        )
        for ieee, found in neighbours.items()
        for n in found
    ]
    return _with_partners(nodes, _zigbee_partners(nodes, told)), _zigbee_links(seen)


class MeshReader:
    """Reads the networks of the house, and keeps what a Zigbee scan found."""

    def __init__(
        self, hass: HomeAssistant, changed: Callable[[], None] = lambda: None
    ) -> None:
        """Start with no Zigbee scan; `changed` is called when one is through."""
        self.hass = hass
        self._changed = changed
        # Another at every scan and measurement, for who shows the mesh.
        self.version = 0
        self._zigbee: dict[str, Part] = {}
        # Each bridge's last map as it came, by its base topic, and when.
        self._maps: dict[str, dict[str, Any]] | None = None
        self._store: Store[dict[str, dict[str, Any]]] = Store(
            hass, 1, f"{STORAGE_KEY}.mesh"
        )
        self._zha_read: Source | None = None
        self._scanning: asyncio.Task[None] | None = None
        # The border routers announced so far, by radio address: one that does not
        # answer just now keeps its name.
        self._announced: dict[str, BorderRouter] = {}
        self._measuring = asyncio.Lock()
        # The devices being measured: asked for twice, one is measured once.
        self._measured: dict[tuple[str, str | None], asyncio.Task[None]] = {}
        # Where ZHA found a device measured by itself, by their addresses: the
        # router it left may still tell of it.
        self._zha_parents: dict[str, str] = {}

    def _device_for(self) -> DeviceFor:
        registry = dr.async_get(self.hass)
        # Identifiers are unique per config entry only since 2026.10; a radio
        # node is one device, so the first match is it. Before 2026.10 only
        # the older lookup exists.
        if not hasattr(registry, "async_get_devices"):  # pragma: no cover
            return lambda ident: registry.async_get_device(identifiers={ident})
        return lambda ident: next(
            iter(registry.async_get_devices(identifiers={ident})), None
        )

    async def read(self, refresh: bool = False) -> Mesh:
        """Read every network; a refresh asks each for a fresh picture."""
        await self._load_maps()
        if refresh:
            await self.scan_zigbee()
        parts = [*await self._thread(refresh), *self._zha(), *self._zigbee2mqtt()]
        nodes = [n for part in parts for n in part[0]]
        links = [link for part in parts for link in part[1]]
        sources = [part[2] for part in parts]
        merged = _merge(nodes)
        return Mesh(tuple(merged), tuple(links), tuple(sources), self._entities(merged))

    async def _load_maps(self) -> None:
        """Take up the maps kept from before a restart."""
        if self._maps is not None:
            return
        self._maps = await self._store.async_load() or {}
        for base, kept in self._maps.items():
            try:
                when = datetime.fromisoformat(kept["collected"])
                nodes, links = zigbee_from(kept["value"], self._device_for())
            except (KeyError, TypeError, ValueError) as err:
                _LOGGER.warning("The kept map of %s cannot be read: %r", base, err)
                continue
            self._zigbee[base] = nodes, links, Source(Network.ZIGBEE, when)

    def _entities(self, nodes: list[Node]) -> dict[str, str]:
        """Give each entity of a device in the mesh the node it belongs to."""
        return entities_of(
            self.hass, {n.key: n.device_id for n in nodes if n.device_id}
        )

    async def _thread(self, refresh: bool) -> list[Part]:
        """Read the Matter server's topology; nothing without Matter."""
        if not _loaded(self.hass, "matter"):
            return []
        try:
            client, fabric, schema = _matter_client(self.hass)
            if schema < MATTER_TOPOLOGY_SCHEMA:
                _LOGGER.info("The Matter server's schema %s has no topology", schema)
                return [
                    ([], [], Source(Network.THREAD, error=SourceError.NOT_SUPPORTED))
                ]
            topology = _plain(await client.get_network_topology(refresh=refresh))
        except Exception as err:
            _LOGGER.warning("Could not read the Thread network from Matter: %r", err)
            return [([], [], Source(Network.THREAD, error=SourceError.FAILED))]
        nodes, links = thread_from(topology, fabric, self._device_for())
        nodes = await self._name_border_routers(nodes)
        collected = topology.get("collected_at")
        when = datetime.fromtimestamp(collected / 1000, UTC) if collected else None
        return [(nodes, links, Source(Network.THREAD, when))]

    async def _name_border_routers(self, nodes: list[Node]) -> list[Node]:
        """Name the border routers as their owner did, with their device.

        Their key stays: a device is found only while it is announced, and what is
        on the plan or in the record goes by the key.
        """
        routers = [n for n in nodes if n.role == "border_router"]
        # Part of Home Assistant itself, it has no entry to be loaded.
        if not routers or "zeroconf" not in self.hass.config.components:
            return nodes
        try:
            for address, now in (await border_routers(self.hass)).items():
                # One that says only half just now is still the device it was.
                was = self._announced.get(address)
                mac = now.mac or (was.mac if was else None)
                self._announced[address] = replace(now, mac=mac)
        except Exception as err:
            _LOGGER.warning("Could not read the names of border routers: %r", err)
        named: dict[str, Node] = {}
        names = [n.name for n in routers]
        for node in routers:
            found = self._announced.get((node.address or "").upper())
            if found is None:
                continue
            if device := device_of(self.hass, found):
                named[node.key] = replace(
                    node, name=_name(device, found.name), device_id=device.id
                )
            elif names.count(node.name) > 1:
                named[node.key] = replace(node, name=found.name)
        return [named.get(n.key, n) for n in nodes]

    def _zha(self) -> list[Part]:
        """Read the neighbour tables ZHA keeps; nothing without ZHA."""
        if not _loaded(self.hass, "zha"):
            return []
        try:
            devices, tables = _zha_tables(self.hass)
            # Only while that router still has it.
            moved = {
                child: router
                for child, router in self._zha_parents.items()
                if any(
                    n["ieee"] == child and n["relationship"] == CHILD
                    for n in tables.get(router, [])
                )
            }
            neighbours = {
                router: [n for n in table if moved.get(n["ieee"], router) == router]
                for router, table in tables.items()
            }
        except Exception as err:
            _LOGGER.warning("Could not read the Zigbee network from ZHA: %r", err)
            return [([], [], Source(Network.ZIGBEE, error=SourceError.FAILED))]
        registry = dr.async_get(self.hass)
        nodes, links = zha_from(devices, neighbours, registry.async_get)
        return [(nodes, links, self._zha_read or Source(Network.ZIGBEE))]

    def _zigbee2mqtt(self) -> list[Part]:
        """Give each Zigbee2MQTT bridge's last map, or that it has none yet."""
        parts = [
            self._zigbee.get(base) or ([], [], Source(Network.ZIGBEE, unread=True))
            for base in self._bases()
        ]
        if parts:
            # Last of all, so that what a map says of a device goes before.
            nodes, links, source = parts[-1]
            parts[-1] = [*nodes, *self._paired()], links, source
        return parts

    def _paired(self) -> list[Node]:
        """Give the devices Zigbee2MQTT told Home Assistant of.

        One paired since the last scan is on no map yet, but there all the same.
        """
        registry = dr.async_get(self.hass)
        device_for = self._device_for()
        brokers = {e.config_entry_id for e, _ in self._bridges() if e.config_entry_id}
        return [
            Node(
                _key(node, Network.ZIGBEE, found.group(1)),
                Network.ZIGBEE,
                _name(node, None),
                node.id,
                None,
                found.group(1),
            )
            for entry_id in sorted(brokers)
            for device in dr.async_entries_for_config_entry(registry, entry_id)
            if device.disabled_by is None
            for domain, own in device.identifiers
            if domain == "mqtt"
            and (found := _PAIRED.match(own))
            # The entry the map takes for it, or it would be there twice.
            and (node := device_for((domain, own)) or device)
        ]

    def _bases(self) -> list[str]:
        """Give the base topic of every Zigbee2MQTT bridge Home Assistant knows."""
        return sorted({base for _, base in self._bridges()})

    def _bridges(self) -> list[tuple[er.RegistryEntry, str]]:
        """Give the entity of every Zigbee2MQTT bridge, and its base topic."""
        if not _loaded(self.hass, "mqtt"):
            return []
        return [
            (entry, found.group(2))
            for entry in er.async_get(self.hass).entities.values()
            if entry.platform == "mqtt"
            and (found := _BRIDGE_ENTITY.match(entry.unique_id or ""))
        ]

    async def scan_zigbee(self) -> None:
        """Scan every Zigbee network; one scan at a time."""
        if self._scanning is None or self._scanning.done():
            self._scanning = self.hass.async_create_task(self._scan_all())
        await asyncio.shield(self._scanning)

    async def _scan_all(self) -> None:
        # Not while a table is read anew: that one would put the old map back.
        async with self._measuring:
            if _loaded(self.hass, "zha"):
                self._zha_read = await self._scan_zha()
            for base in self._bases():
                nodes, links, source = await self._scan(base)
                if source.error and base in self._zigbee:
                    # What was read before stays, as of when it was.
                    nodes, links, before = self._zigbee[base]
                    source = replace(source, collected=before.collected)
                self._zigbee[base] = nodes, links, source
        self._tell_changed()

    def _tell_changed(self) -> None:
        self.version += 1
        self._changed()

    async def _scan_zha(self) -> Source:
        try:
            async with asyncio.timeout(ZIGBEE_SCAN_SECONDS):
                await _zha_scan(self.hass)
                self._zha_parents.clear()
        except TimeoutError:
            _LOGGER.warning("ZHA did not finish its network scan in time")
            return Source(Network.ZIGBEE, error=SourceError.TIMEOUT)
        except Exception as err:
            _LOGGER.warning("ZHA could not scan the Zigbee network: %r", err)
            return Source(Network.ZIGBEE, error=SourceError.FAILED)
        return Source(Network.ZIGBEE, datetime.now(UTC))

    async def _scan(self, base: str) -> Part:
        try:
            return await self._ask(base)
        except TimeoutError:
            _LOGGER.warning("Zigbee2MQTT at %s sent no network map in time", base)
            return [], [], Source(Network.ZIGBEE, error=SourceError.TIMEOUT)
        except Exception as err:
            _LOGGER.warning(
                "Could not ask Zigbee2MQTT at %s for its map: %r", base, err
            )
            return [], [], Source(Network.ZIGBEE, error=SourceError.FAILED)

    async def _ask(self, base: str) -> Part:
        answer = await self.request(
            base, "networkmap", {"type": "raw", "routes": True}, ZIGBEE_SCAN_SECONDS
        )
        if answer.get("status") != "ok":
            _LOGGER.warning(
                "Zigbee2MQTT at %s refused the network map: %s",
                base,
                answer.get("error"),
            )
            return [], [], Source(Network.ZIGBEE, error=SourceError.FAILED)
        value = (answer.get("data") or {}).get("value") or {}
        nodes, links = zigbee_from(value, self._device_for())
        now = datetime.now(UTC)
        self._maps = (self._maps or {}) | {
            base: {"collected": now.isoformat(), "value": value}
        }
        await self._store.async_save(self._maps)
        return nodes, links, Source(Network.ZIGBEE, now)

    async def request(
        self, base: str, what: str, payload: dict[str, Any], seconds: float
    ) -> dict[str, Any]:
        """Ask Zigbee2MQTT for something and give its answer."""
        mqtt = mqtt_client()
        transaction = uuid4().hex
        reply: asyncio.Future[dict[str, Any]] = self.hass.loop.create_future()

        @callback
        def received(msg: Any) -> None:
            try:
                answer = json.loads(msg.payload)
            except ValueError:
                return
            if answer.get("transaction") == transaction and not reply.done():
                reply.set_result(answer)

        unsubscribe = await mqtt.async_subscribe(
            self.hass, f"{base}/bridge/response/{what}", received
        )
        try:
            await mqtt.async_publish(
                self.hass,
                f"{base}/bridge/request/{what}",
                json.dumps({**payload, "transaction": transaction}),
            )
            async with asyncio.timeout(seconds):
                return await reply
        finally:
            unsubscribe()

    async def measure(
        self, key: str, likely: Sequence[str] = (), left: str | None = None
    ) -> None:
        """Measure one device anew; `likely` are the routers it may be at, best first.

        A battery device is asleep and measures nothing itself: the routers are
        asked, one after the other, until one has it. A router it has `left`
        is not asked, which goes on telling of it for a while.
        """
        task = self._measured.get((key, left))
        if task is None or task.done():
            task = self.hass.async_create_background_task(
                self._measure(key, likely, left), f"{DOMAIN} measure {key}"
            )
            self._measured[key, left] = task
        await asyncio.shield(task)

    async def _measure(self, key: str, likely: Sequence[str], left: str | None) -> None:
        try:
            # Waiting for another to be through counts too.
            async with asyncio.timeout(MEASURE_SECONDS), self._measuring:
                mesh = await self.read()
                node = next((n for n in mesh.nodes if n.key == key), None)
                if node is None:
                    found = False
                elif node.network is Network.THREAD:
                    found = await self._measure_thread(node)
                else:
                    found = await self._measure_zigbee(mesh, node, likely, left)
        except Exception as err:
            _LOGGER.warning("Could not measure %s: %r", key, err)
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="mesh_not_measured"
            ) from err
        finally:
            self._measured.pop((key, left), None)
        if not found:
            raise HomeAssistantError(
                translation_domain=DOMAIN, translation_key="mesh_not_heard"
            )
        self._tell_changed()

    async def _measure_thread(self, node: Node) -> bool:
        """Have the Matter server read one device anew."""
        registry = dr.async_get(self.hass)
        device = registry.async_get(node.device_id) if node.device_id else None
        for domain, own in device.identifiers if device else ():
            if domain == "matter" and (found := _MATTER_NODE.match(own)):
                client, _, _ = _matter_client(self.hass)
                await client.interview_node(int(found.group(1), 16))
                return True
        return False

    async def _measure_zigbee(
        self, mesh: Mesh, node: Node, likely: Sequence[str], left: str | None
    ) -> bool:
        ieee = node.address or ""
        routes = node.role in ("router", "coordinator")
        asked = [node] if routes else self._likeliest(mesh, node, likely, left)
        read = 0
        silent_ones: list[Node] = []
        # One that is silent holds up none of the others: it is asked again last.
        for seconds, routers in ((QUICK_SECONDS, asked), (TABLE_SECONDS, silent_ones)):
            for router in list(routers):
                for table in self._tables_of(router.address or "", routes):
                    try:
                        async with asyncio.timeout(seconds):
                            lines, keep = await table()
                    except TimeoutError:
                        _LOGGER.info("%s was silent for %s s", router.name, seconds)
                        if seconds == QUICK_SECONDS:
                            silent_ones.append(router)
                        continue
                    except Exception as err:
                        _LOGGER.info("%s gave no table: %r", router.name, err)
                        continue
                    read += 1
                    if routes or child_line(lines, ieee):
                        await keep(None if routes else ieee, node.name)
                        return True
        if not read:
            raise ValueError("no router gave its table")
        return False

    def owner(self, address: str | None) -> tuple[str, str] | None:
        """Give the integration a Zigbee device is in, and its base topic if any."""
        if _loaded(self.hass, "zha") and any(
            d["ieee"] == address for d in _zha_tables(self.hass)[0]
        ):
            return "zha", ""
        for base, kept in (self._maps or {}).items():
            if network_address(kept["value"], address or "") is not None:
                return "mqtt", base
        # Not on a map yet: with one bridge, it can only be in that.
        bases = self._bases()
        return ("mqtt", bases[0]) if len(bases) == 1 else None

    def _tables_of(self, router: str, routes: bool) -> list[TableOf]:
        """Give how to read a router's table, by each integration that has it."""
        found: list[TableOf] = []
        if _loaded(self.hass, "zha") and any(
            d["ieee"] == router for d in _zha_tables(self.hass)[0]
        ):
            found.append(lambda: self._zha_table(router))
        for base, kept in (self._maps or {}).items():
            if network_address(kept["value"], router) is not None:
                found.append(
                    lambda base=base, value=kept["value"]: self._bridge_table(  # type: ignore[misc]
                        base, value, router, routes
                    )
                )
        return found

    async def _zha_table(self, router: str) -> tuple[list[dict[str, Any]], Keep]:
        await _zha_scan(self.hass, router)

        async def keep(child: str | None, _: str | None) -> None:
            if child:
                self._zha_parents[child] = router

        table = _zha_tables(self.hass)[1].get(router, [])
        lines = [
            {"source": {"ieeeAddr": n["ieee"]}, "relationship": n["relationship"]}
            for n in table
        ]
        return lines, keep

    async def _bridge_table(
        self, base: str, value: dict[str, Any], router: str, routes: bool
    ) -> tuple[list[dict[str, Any]], Keep]:
        lines = await self._table(base, value, router, routes)

        async def keep(child: str | None, name: str | None) -> None:
            await self._keep_table(base, with_table(value, router, lines, child, name))

        return lines, keep

    def _likeliest(
        self, mesh: Mesh, node: Node, likely: Sequence[str], left: str | None
    ) -> list[Node]:
        """Give the routers in the order a device is likely to be found at them.

        The one it had comes after the likeliest others: for a while it may go
        on telling of a device that has left it.
        """
        others = [key for key in likely if key != node.partner]
        first, rest = others[:ASKED_BEFORE_PARENT], others[ASKED_BEFORE_PARENT:]
        order = [*first, node.partner, *rest]
        at = {key: i for i, key in enumerate(order)}
        gone = silent(self.hass, mesh)
        routers = [
            n
            for n in mesh.nodes
            if n.network is Network.ZIGBEE
            and n.role in ("router", "coordinator")
            and n.key not in gone
            and n.key != left
        ]
        return sorted(
            routers,
            key=lambda n: at.get(n.key, len(at)),
        )

    async def _table(
        self, base: str, value: dict[str, Any], router: str, routes: bool
    ) -> list[dict[str, Any]]:
        """Read the neighbours of one router, and its routes where asked for."""

        async def read(cluster: int) -> list[dict[str, Any]]:
            entries: list[dict[str, Any]] = []
            while True:
                answer = await self.request(
                    base,
                    "action",
                    {
                        "action": "raw",
                        "params": {
                            "ieee_address": router,
                            "network_address": network_address(value, router),
                            "profile_id": 0,
                            "cluster_key": cluster,
                            "zdo_params": [len(entries)],
                        },
                    },
                    TABLE_SECONDS,
                )
                status, table = answer.get("data") or (None, None)
                if answer.get("status") != "ok" or status != 0 or not table:
                    raise ValueError(answer.get("error") or f"status {status}")
                entries += table["entryList"]
                if not table["entryList"] or len(entries) >= table[TOTAL[cluster]]:
                    return entries

        neighbours = await read(NEIGHBOURS)
        return lines_of(
            value, router, neighbours, await read(ROUTES) if routes else None
        )

    async def _keep_table(self, base: str, value: dict[str, Any]) -> None:
        """Keep a map with one table read anew; it stays as of its scan."""
        nodes, links = zigbee_from(value, self._device_for())
        self._maps = (self._maps or {}) | {
            base: {**(self._maps or {})[base], "value": value}
        }
        self._zigbee[base] = nodes, links, self._zigbee[base][2]
        await self._store.async_save(self._maps)


def _loaded(hass: HomeAssistant, domain: str) -> bool:
    """Tell whether an integration is set up here."""
    return bool(hass.config_entries.async_loaded_entries(domain))


def mqtt_client() -> Any:
    """Give Home Assistant's MQTT integration, loaded only where it is used."""
    from homeassistant.components import mqtt

    return mqtt


def _matter_client(hass: HomeAssistant) -> tuple[Any, int, int]:
    """Give the Matter client, its fabric and the server's schema version."""
    from homeassistant.components.matter.helpers import (
        get_matter,
    )

    client = get_matter(hass).matter_client
    info = client.server_info
    if info is None:
        raise RuntimeError("the Matter server is not connected yet")
    return client, int(info.compressed_fabric_id), int(info.schema_version)


def _zha_gateway(hass: HomeAssistant) -> Any:
    """Give ZHA's gateway proxy, loaded only where it is used."""
    from homeassistant.components.zha.helpers import get_zha_gateway_proxy

    return get_zha_gateway_proxy(hass)


def _zha_tables(
    hass: HomeAssistant,
) -> tuple[list[dict[str, Any]], dict[str, list[dict[str, Any]]]]:
    """Give ZHA's devices and the neighbour table each one reported."""
    proxy = _zha_gateway(hass)
    devices = [
        {
            "ieee": str(ieee),
            "device_id": getattr(device, "_ha_device_id", None),
            "name": device.device.name,
            "role": device.device.device_type,
        }
        for ieee, device in proxy.device_proxies.items()
    ]
    topology = proxy.gateway.application_controller.topology
    neighbours = {
        str(ieee): [
            {
                "ieee": str(n.ieee),
                "lqi": n.lqi,
                "relationship": n.relationship,
                "on_the_way": any(
                    r.DstNWK == 0 and r.RouteStatus == 0 and r.NextHop == n.nwk
                    for r in topology.routes.get(ieee, ())
                ),
            }
            for n in found
        ]
        for ieee, found in topology.neighbors.items()
    }
    return devices, neighbours


async def _zha_scan(hass: HomeAssistant, only: str | None = None) -> None:
    """Have ZHA ask every router for its neighbours anew, or only one."""
    app = _zha_gateway(hass).gateway.application_controller
    if only is None:
        await app.topology.scan()
    else:
        await app.topology.scan([d for i, d in app.devices.items() if str(i) == only])


def _merge(nodes: list[Node]) -> list[Node]:
    """Keep one node per key; a device in two networks is one node."""
    seen: dict[str, Node] = {}
    for node in nodes:
        seen.setdefault(node.key, node)
    return list(seen.values())


def entities_of(hass: HomeAssistant, devices: dict[str, str]) -> dict[str, str]:
    """Give the node of each entity, from the device of each node."""
    registry = er.async_get(hass)
    return {
        entry.entity_id: key
        for key, device_id in devices.items()
        for one in one_device(hass, device_id)
        for entry in er.async_entries_for_device(registry, one)
    }


def silent(hass: HomeAssistant, mesh: Mesh) -> set[str]:
    """Give the devices that do not answer.

    The Matter server goes on telling the last it heard of them, which is no
    measurement.
    """
    registry = er.async_get(hass)
    states: dict[str, set[str]] = {}
    for entity_id, key in mesh.entities.items():
        # What another integration keeps of the device says nothing of its radio.
        entry = registry.async_get(entity_id)
        if entry and entry.platform not in RADIO_PLATFORMS:
            continue
        if state := hass.states.get(entity_id):
            states.setdefault(key, set()).add(state.state)
    return {key for key, seen in states.items() if seen == {STATE_UNAVAILABLE}}


def mesh_to_dict(mesh: Mesh, gone: set[str]) -> dict[str, Any]:
    """Give the mesh as the panel reads it, and which devices do not answer."""
    return {
        "nodes": [
            {
                "key": n.key,
                "network": n.network,
                "name": n.name,
                "device_id": n.device_id,
                "role": n.role,
                "address": n.address,
                "partner": n.partner,
                "silent": n.key in gone,
                # Only what Home Assistant has a device of can be asked for.
                "measurable": n.network is Network.ZIGBEE
                or (n.device_id is not None and n.role != "border_router"),
                # A battery device: what is on the mains finds its way itself.
                "rejoinable": n.network is Network.ZIGBEE
                and n.address is not None
                and n.role not in ("router", "coordinator"),
            }
            for n in mesh.nodes
        ],
        "links": [
            {
                "a": link.a,
                "b": link.b,
                "network": link.network,
                "strength": link.strength,
                "lqi": link.lqi,
                "rssi": link.rssi,
                "lqi_max": LQI_MAX[link.network],
            }
            for link in mesh.links
        ],
        "entities": mesh.entities,
        # The link quality a strong and a medium Zigbee link begin at.
        "measures": MEASURE,
        "lqi_steps": [ZIGBEE_STRONG, ZIGBEE_MEDIUM],
        "lqi_top": LQI_MAX[Network.ZIGBEE],
        "sources": [
            {
                "network": s.network,
                "collected": s.collected.isoformat() if s.collected else None,
                "error": s.error,
                "unread": s.unread,
            }
            for s in mesh.sources
        ],
    }
