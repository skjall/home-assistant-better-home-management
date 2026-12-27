"""Get a Zigbee battery device to a better parent, and follow it there.

Such a device holds on to the parent it has. Without power for a moment, where it
is mounted, it often finds a better one by itself and keeps its settings. Whether
that is enough, the user decides; if not, it joins anew: joining is then opened at
one router alone, so no other takes it. Either way it is measured whom it sends
through now, not taken from what was asked for. In a network one device joins at a
time: with two routers open, either device could take either.
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections import defaultdict
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from dataclasses import asdict, dataclass, field, replace
from datetime import datetime, timedelta
from enum import StrEnum
from typing import Any, Final

from homeassistant.core import HomeAssistant, callback
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .mesh import Mesh, MeshReader, Node, mqtt_client

_LOGGER = logging.getLogger(__name__)

# The longest Zigbee lets a router be open, in seconds.
OPEN_SECONDS: Final = 254
# How long it is waited for to be without power and back.
POWER_SECONDS: Final = 900
# A device asleep is set up at its next word, which may take some minutes.
SET_UP_SECONDS: Final = 300
# Nothing heard of its setting up for so long, it is asked for.
QUIET_SECONDS: Final = 20
# A router tells of a new child only after a while.
MEASURE_SECONDS: Final = 240
# The router it left goes on telling of it: only after so long is it believed.
LEFT_SECONDS: Final = 120
# The same after a moment without power, when it may well have stayed.
STAYED_SECONDS: Final = 45
MEASURE_PAUSE: Final = 15
# How long the outcome is told.
KEEP_SECONDS: Final = 600
REQUEST_SECONDS: Final = 15

ZHA_SIGNAL: Final = "zha_gateway_message"


class Step(StrEnum):
    """Where joining anew is at."""

    POWER = "power"
    CHECKING = "checking"
    # Whether what the power brought is enough, the user decides.
    CHOOSING = "choosing"
    JOINING = "joining"
    SETTING_UP = "setting_up"
    MEASURING = "measuring"
    DONE = "done"


@dataclass(frozen=True, slots=True)
class Choice:
    """The router a device would do much better at, and all by the link expected."""

    better: str | None = None
    likely: Sequence[str] = ()
    # The link quality expected at the better one.
    expected: int | None = None

    @property
    def router(self) -> str | None:
        """Give the one to join through."""
        return self.better or next(iter(self.likely), None)


type Choose = Callable[[str], Awaitable[Choice]]


@dataclass(frozen=True, slots=True)
class Rejoin:
    """What is known of one device on its way to a better parent."""

    step: Step = Step.POWER
    # It is to join anew at once, without having tried the power.
    skipped: bool = False
    # Whether joining anew was begun.
    reset: bool = False
    # The router joining is opened at; none, where all are, and before that.
    via: str | None = None
    # Until when it is open.
    until: datetime | None = None
    # The device that joins before it.
    after: str | None = None
    # It had joined and left again, as it does when it is reset once more.
    left: bool = False
    failed: tuple[Step, ...] = ()
    # The link quality it had, and where it is now.
    before: int | None = None
    parent: str | None = None
    lqi: int | None = None
    # A parent still better than the one it found, and how well it is expected
    # to be heard there.
    better: str | None = None
    expected: int | None = None
    # Let in at one router alone, it is found at another.
    elsewhere: bool = False


@dataclass(slots=True)
class _Heard:
    """What the Zigbee integration told of the device since."""

    joined: asyncio.Event = field(default_factory=asyncio.Event)
    # It is back, maybe only from being without power and not from a reset.
    back: asyncio.Event = field(default_factory=asyncio.Event)
    # Setting up has begun: its end will be told.
    begun: asyncio.Event = field(default_factory=asyncio.Event)
    set_up: asyncio.Event = field(default_factory=asyncio.Event)
    # It left, and has not joined since.
    left: asyncio.Event = field(default_factory=asyncio.Event)
    # The user says that it has its power again, or wants to go on without.
    told: asyncio.Event = field(default_factory=asyncio.Event)


class _Bridge:
    """Joining through Zigbee2MQTT."""

    def __init__(self, reader: MeshReader, base: str) -> None:
        self._reader = reader
        self._base = base

    async def open(self, seconds: int, router: str | None = None) -> None:
        """Open a router, or all, for so long; 0 closes the whole network."""
        asked: dict[str, Any] = {"time": seconds}
        if router:
            asked["device"] = router
        await self._ask("permit_join", asked)

    async def set_up(self, ieee: str) -> bool:
        """Set the device up; whether that is through, or will be told."""
        try:
            await self._ask("device/configure", {"id": ieee})
        except ValueError as err:
            if "cannot be configured" not in str(err):
                raise
        return True

    async def _ask(self, what: str, payload: dict[str, Any]) -> None:
        answer = await self._reader.request(self._base, what, payload, REQUEST_SECONDS)
        if answer.get("status") != "ok":
            raise ValueError(answer.get("error") or "refused")

    @asynccontextmanager
    async def listen(self, ieee: str, heard: _Heard) -> AsyncIterator[None]:
        """Follow what the bridge tells of the device."""
        name: str | None = None

        @callback
        def event(msg: Any) -> None:
            nonlocal name
            said = _json(msg.payload)
            data = said.get("data") or {}
            if data.get("ieee_address") != ieee:
                return
            name = data.get("friendly_name")
            if said.get("type") == "device_joined":
                heard.left.clear()
                heard.joined.set()
            elif said.get("type") == "device_leave":
                heard.left.set()
            elif said.get("type") == "device_announce":
                heard.back.set()

        @callback
        def logged(msg: Any) -> None:
            # Only its log tells how setting up went, each message behind the
            # part of the bridge it comes from ("z2m: ").
            text = str(_json(msg.payload).get("message") or "")
            if name is None:
                return
            if f"Successfully configured '{name}'" in text:
                heard.set_up.set()
            elif f"Configuring '{name}'" in text:
                heard.begun.set()

        mqtt = mqtt_client()
        hass = self._reader.hass
        stops = [
            await mqtt.async_subscribe(hass, f"{self._base}/bridge/{topic}", told)
            for topic, told in (("event", event), ("logging", logged))
        ]
        try:
            yield
        finally:
            for stop in stops:
                stop()


class _Zha:
    """Joining through ZHA."""

    def __init__(self, reader: MeshReader) -> None:
        self._hass = reader.hass

    async def open(self, seconds: int, router: str | None = None) -> None:
        """Open a router, or all, for so long; 0 closes the whole network."""
        asked: dict[str, Any] = {"duration": seconds}
        if router:
            asked["ieee"] = router
        await self._hass.services.async_call("zha", "permit", asked, blocking=True)

    async def set_up(self, ieee: str) -> bool:
        """Leave it to ZHA, which does it by itself and will tell."""
        return False

    @asynccontextmanager
    async def listen(self, ieee: str, heard: _Heard) -> AsyncIterator[None]:
        """Follow what ZHA tells of the device; that it left is not passed on."""

        @callback
        def told(msg: dict[str, Any]) -> None:
            if (msg.get("device_info") or {}).get("ieee") != ieee:
                return
            if msg.get("type") == "device_joined":
                heard.joined.set()
            elif msg.get("type") == "device_fully_initialized":
                heard.joined.set()
                heard.set_up.set()

        stop = async_dispatcher_connect(self._hass, ZHA_SIGNAL, told)
        try:
            yield
        finally:
            stop()


def _json(payload: Any) -> dict[str, Any]:
    try:
        found = json.loads(payload)
    except ValueError:
        return {}
    return found if isinstance(found, dict) else {}


async def _first(*events: asyncio.Event) -> None:
    """Wait for the first of several."""
    waiting = [asyncio.ensure_future(event.wait()) for event in events]
    try:
        await asyncio.wait(waiting, return_when=asyncio.FIRST_COMPLETED)
    finally:
        for one in waiting:
            one.cancel()


def _link(mesh: Mesh, key: str) -> tuple[str | None, int | None]:
    """Give the parent of a device, and how well they hear each other."""
    parent = next((n.partner for n in mesh.nodes if n.key == key), None)
    pair = {key, parent}
    return parent, next((li.lqi for li in mesh.links if {li.a, li.b} == pair), None)


class Rejoins:
    """The devices on their way to a better parent, each followed on its own."""

    def __init__(
        self, hass: HomeAssistant, reader: MeshReader, tell: Callable[[], None]
    ) -> None:
        """Follow none yet; `tell` is called at every change."""
        self._hass = hass
        self._reader = reader
        self._tell = tell
        self._states: dict[str, Rejoin] = {}
        self._tasks: dict[str, asyncio.Task[None]] = {}
        self._heard: dict[str, _Heard] = {}
        self._changing = asyncio.Lock()
        # By network, the device that joins now holds it.
        self._turns: dict[tuple[str, str], asyncio.Lock] = defaultdict(asyncio.Lock)
        self._turn_of: dict[tuple[str, str], str] = {}

    def to_dict(self) -> dict[str, dict[str, Any]]:
        """Give each device on its way, or that just was."""
        return {
            key: asdict(state)
            | {"until": state.until.isoformat() if state.until else None}
            for key, state in self._states.items()
        }

    async def start(self, key: str, choose: Choose) -> None:
        """Follow a device from being without power on; refuse if it cannot be.

        `choose` gives the routers for it, as they were measured last.
        """
        async with self._changing:
            await self._stop(key)
            mesh = await self._reader.read()
            node = next((n for n in mesh.nodes if n.key == key), None)
            router = await self._node((await choose(key)).router)
            # One on no map yet is where the routers are.
            network = self._reader.owner(node.address if node else None) or (
                self._reader.owner(router.address) if router else None
            )
            if node is None or not node.address or network is None:
                _LOGGER.warning("No Zigbee integration has %s", key)
                raise HomeAssistantError(
                    translation_domain=DOMAIN, translation_key="mesh_not_followed"
                )
            self._states[key] = Rejoin(before=_link(mesh, key)[1])
            self._heard[key] = _Heard()
            self._tasks[key] = self._hass.async_create_background_task(
                self._follow(key, node.address, network, choose),
                f"{DOMAIN} rejoin {key}",
            )
            self._tell()

    def go_on(self, key: str, skip: bool) -> None:
        """Go on to the next stage: measure it, or with `skip` have it join anew."""
        state = self._states.get(key)
        if state is None:
            return
        if state.step is Step.POWER:
            self._now(key, skipped=skip)
        elif state.step is not Step.CHOOSING or not skip:
            return
        self._heard[key].told.set()

    async def stop(self, key: str) -> None:
        """Follow a device no longer, and close what was opened for it."""
        async with self._changing:
            await self._stop(key)

    async def _stop(self, key: str) -> None:
        if (task := self._tasks.pop(key, None)) and not task.done():
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        self._drop(key)

    async def stop_all(self) -> None:
        """Follow none any longer."""
        for key in list(self._states):
            await self.stop(key)

    def _drop(self, key: str) -> None:
        self._heard.pop(key, None)
        if self._states.pop(key, None):
            self._tell()

    def _now(self, key: str, **changes: Any) -> None:
        self._states[key] = replace(self._states[key], **changes)
        self._tell()

    def _fail(self, key: str, at: Step, **changes: Any) -> None:
        _LOGGER.warning("%s did not join anew as it should: %s", key, at)
        self._now(key, failed=(*self._states[key].failed, at), **changes)

    async def _node(self, key: str | None) -> Node | None:
        mesh = await self._reader.read()
        return next((n for n in mesh.nodes if n.key == key), None)

    async def _follow(
        self, key: str, ieee: str, network: tuple[str, str], choose: Choose
    ) -> None:
        heard, (kind, base) = self._heard[key], network
        way = _Zha(self._reader) if kind == "zha" else _Bridge(self._reader, base)
        try:
            async with way.listen(ieee, heard):
                if await self._power(key, heard, choose):
                    choice = await choose(key)
                    if shown := self._states[key].better:
                        # What the user decided on, whatever was measured since.
                        choice = replace(choice, better=shown)
                    while await self._join(key, way, network, heard, choice):
                        if await self._settle(key, way, ieee, heard, choice):
                            break
                        # Gone again, it can only come back where it is open.
                        self._now(key, left=True, failed=())
        except Exception:
            _LOGGER.exception("Getting %s to a better parent broke off", key)
            self._fail(key, self._states[key].step)
        self._now(key, step=Step.DONE, until=None)
        await asyncio.sleep(KEEP_SECONDS)
        self._drop(key)

    async def _settle(
        self, key: str, way: _Bridge | _Zha, ieee: str, heard: _Heard, choice: Choice
    ) -> bool:
        """Set it up and measure it; tell whether it stayed meanwhile."""

        async def settle() -> None:
            await self._set_up(key, way, ieee, heard)
            if await self._measure(
                key, Step.MEASURING, choice.likely, LEFT_SECONDS
            ) and (via := self._states[key].via):
                self._now(key, elsewhere=self._states[key].parent != via)

        settling = asyncio.ensure_future(settle())
        leaving = asyncio.ensure_future(heard.left.wait())
        try:
            await asyncio.wait((settling, leaving), return_when=asyncio.FIRST_COMPLETED)
            if leaving.done():
                return False
            await settling
        finally:
            settling.cancel()
            leaving.cancel()
            await asyncio.gather(settling, leaving, return_exceptions=True)
        return True

    async def _power(self, key: str, heard: _Heard, choose: Choose) -> bool:
        """Wait for it to be back with power, then for whether it is to join anew."""
        try:
            async with asyncio.timeout(POWER_SECONDS):
                await _first(heard.back, heard.joined, heard.told)
        except TimeoutError:
            self._fail(key, Step.POWER)
            return False
        if self._states[key].skipped:
            return True
        self._now(key, step=Step.CHECKING)
        likely = (await choose(key)).likely
        await self._measure(key, Step.CHECKING, likely, STAYED_SECONDS)
        found = await choose(key)
        heard.told.clear()
        self._now(key, step=Step.CHOOSING, better=found.better, expected=found.expected)
        # Nothing is open meanwhile; satisfied with it, the user stops it here.
        await heard.told.wait()
        self._now(key, failed=())
        return True

    async def _join(
        self,
        key: str,
        way: _Bridge | _Zha,
        network: tuple[str, str],
        heard: _Heard,
        choice: Choice,
    ) -> bool:
        """Open joining and wait for the device; close as soon as it is there."""
        router = await self._node(choice.router)
        if router and router.role == "coordinator":
            # Zigbee2MQTT opens the whole network with it: none is named.
            router = None
        turn = self._turns[network]
        waits = self._turn_of.get(network) if turn.locked() else None
        self._now(
            key,
            step=Step.JOINING,
            reset=True,
            via=router.key if router else None,
            after=waits,
        )
        # What was heard before is no word on joining anew.
        for event in (heard.back, heard.joined, heard.begun, heard.set_up):
            event.clear()
        async with turn:
            self._turn_of[network] = key
            for other, state in self._states.items():
                if other != key and state.after:
                    self._now(other, after=key)
            if heard.joined.is_set():
                # Reset while it waited, it went in where another was let in.
                self._now(key, via=None, after=None)
                return True
            try:
                # Open elsewhere too, the device could take any router.
                await way.open(0)
                await way.open(OPEN_SECONDS, router.address if router else None)
                until = dt_util.utcnow() + timedelta(seconds=OPEN_SECONDS)
                self._now(key, until=until, after=None)
                try:
                    async with asyncio.timeout(OPEN_SECONDS):
                        await heard.joined.wait()
                except TimeoutError:
                    # Zigbee2MQTT that missed it leaving tells only that it is
                    # back: measuring shows whether it moved.
                    if heard.left.is_set() or not heard.back.is_set():
                        self._fail(key, Step.JOINING)
                        return False
            finally:
                # Also where it is stopped just now.
                await asyncio.shield(self._hass.async_create_task(self._close(way)))
        return True

    async def _close(self, way: _Bridge | _Zha) -> None:
        try:
            await way.open(0)
        except Exception as err:
            # It closes by itself when its time is up.
            _LOGGER.warning("Could not close joining: %r", err)

    async def _set_up(
        self, key: str, way: _Bridge | _Zha, ieee: str, heard: _Heard
    ) -> None:
        # The parent it had before says nothing any more.
        self._now(
            key, step=Step.SETTING_UP, until=None, left=False, parent=None, lqi=None
        )
        try:
            async with asyncio.timeout(SET_UP_SECONDS):
                try:
                    async with asyncio.timeout(QUIET_SECONDS):
                        await _first(heard.begun, heard.set_up)
                except TimeoutError:
                    try:
                        if await way.set_up(ieee):
                            return
                    except Exception as err:
                        # Asleep, it is set up at its next word.
                        _LOGGER.warning("%s not set up yet: %r", key, err)
                await heard.set_up.wait()
        except TimeoutError:
            self._fail(key, Step.SETTING_UP)

    async def _measure(
        self, key: str, step: Step, likely: Sequence[str], left_for: float
    ) -> bool:
        """Find the parent it has now; a router tells of it only after a while.

        The one it had is not believed for `left_for` seconds, unless it was to
        join there.
        """
        self._now(key, step=step)
        node, begun = await self._node(key), self._hass.loop.time()
        had = node.partner if node else None
        if had == self._states[key].via:
            had = None
        try:
            async with asyncio.timeout(MEASURE_SECONDS):
                while True:
                    waited = self._hass.loop.time() - begun
                    try:
                        await self._reader.measure(
                            key, likely, None if waited > left_for else had
                        )
                        break
                    except HomeAssistantError:
                        await asyncio.sleep(MEASURE_PAUSE)
        except TimeoutError:
            self._fail(key, step)
            return False
        parent, lqi = _link(await self._reader.read(), key)
        self._now(key, parent=parent, lqi=lqi)
        return True
