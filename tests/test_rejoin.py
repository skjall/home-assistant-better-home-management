"""A Zigbee battery device joining anew through one router."""

from __future__ import annotations

import asyncio
import json
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any
from unittest.mock import patch

import pytest
from homeassistant.core import HomeAssistant, ServiceCall
from homeassistant.exceptions import HomeAssistantError
from homeassistant.helpers.dispatcher import async_dispatcher_send

from custom_components.better_home_management import mesh, rejoin
from custom_components.better_home_management.mesh import (
    Link,
    Mesh,
    Network,
    Node,
    Strength,
)
from custom_components.better_home_management.rejoin import Choice, Rejoins

ZIGBEE = Network.ZIGBEE
OLD, NEW, SENSOR = "zigbee:0x0d", "zigbee:0x0e", "zigbee:0x0b"
CLOSE = ("permit_join", {"time": 0})


class Reader:
    """The mesh, with the sensor at its old parent until it is measured."""

    def __init__(self, hass: HomeAssistant, kind: str = "mqtt") -> None:
        self.hass = hass
        self.kind = kind
        self.parent, self.lqi = OLD, 90
        self.asked: list[tuple[str, dict[str, Any]]] = []
        self.errors: dict[str, str] = {}
        self.unheard = 0
        self.roles = "router"
        # Where it really is, which measuring finds.
        self.is_at = OLD
        self.left: list[str | None] = []

    def owner(self, address: str | None) -> tuple[str, str] | None:
        return (self.kind, "z2m") if self.kind else None

    async def read(self) -> Mesh:
        nodes = (
            Node(OLD, ZIGBEE, "Old", role="router", address="0x0d"),
            Node(NEW, ZIGBEE, "New", role=self.roles, address="0x0e"),
            Node(SENSOR, ZIGBEE, "Sensor", address="0x0b", partner=self.parent),
        )
        link = Link(SENSOR, self.parent, ZIGBEE, Strength.STRONG, self.lqi)
        return Mesh(nodes, (link,), (), {})

    async def request(
        self, base: str, what: str, payload: dict[str, Any], seconds: float
    ) -> dict[str, Any]:
        assert base == "z2m"
        self.asked.append((what, payload))
        error = self.errors.get(what)
        return {"status": "error", "error": error} if error else {"status": "ok"}

    async def measure(self, key: str, likely: Any, left: str | None) -> None:
        self.left.append(left)
        if self.unheard:
            self.unheard -= 1
            raise HomeAssistantError
        if self.is_at == left:
            raise HomeAssistantError
        self.parent, self.lqi = self.is_at, 210 if self.is_at == NEW else 90

    async def choose(self, key: str) -> Choice:
        better = self.lqi < 150
        return Choice(NEW if better else None, [NEW, OLD], 210 if better else None)


class Mqtt:
    """The topics of Zigbee2MQTT."""

    def __init__(self) -> None:
        self.told: dict[str, Any] = {}

    async def async_subscribe(self, hass: HomeAssistant, topic: str, cb: Any) -> Any:
        self.told[topic] = cb
        return lambda: self.told.pop(topic)

    def event(self, kind: str, ieee: str = "0x0b") -> None:
        data = {"ieee_address": ieee, "friendly_name": "Sensor"}
        self._say("event", {"type": kind, "data": data})

    def log(self, message: str) -> None:
        self._say("logging", {"message": f"z2m: {message}", "level": "info"})

    def _say(self, topic: str, what: Any) -> None:
        self.told[f"z2m/bridge/{topic}"](SimpleNamespace(payload=json.dumps(what)))


@pytest.fixture(autouse=True)
def quick() -> Iterator[None]:
    with (
        patch.object(rejoin, "QUIET_SECONDS", 0.05),
        patch.object(rejoin, "MEASURE_PAUSE", 0.01),
        patch.object(rejoin, "KEEP_SECONDS", 0.2),
        patch.object(rejoin, "STAYED_SECONDS", 0.03),
    ):
        yield


@pytest.fixture
def mqtt() -> Iterator[Mqtt]:
    fake = Mqtt()
    with patch.object(rejoin, "mqtt_client", return_value=fake):
        yield fake


async def _until(rejoins: Rejoins, step: str) -> dict[str, Any]:
    async with asyncio.timeout(2):
        while (state := rejoins.to_dict().get(SENSOR, {})).get("step") != step:  # noqa: ASYNC110
            await asyncio.sleep(0.005)
    return state


def _rejoins(hass: HomeAssistant, reader: Reader) -> Rejoins:
    return Rejoins(hass, reader, lambda: None)  # type: ignore[arg-type]


async def _to_reset(rejoins: Rejoins, reader: Reader, key: str = SENSOR) -> None:
    """Skip the first stage."""
    await rejoins.start(key, reader.choose)
    rejoins.go_on(key, skip=True)
    async with asyncio.timeout(2):
        while not rejoins.to_dict()[key]["until"]:  # noqa: ASYNC110
            await asyncio.sleep(0.005)


@pytest.mark.parametrize("told", [True, False])
async def test_whether_a_moment_without_power_was_enough_the_user_decides(
    hass: HomeAssistant, mqtt: Mqtt, told: bool
) -> None:
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    await rejoins.start(SENSOR, reader.choose)
    state = rejoins.to_dict()[SENSOR]
    # Which router it takes is up to it: none is named.
    assert (state["step"], state["via"], state["before"]) == ("power", None, 90)
    reader.is_at = NEW
    if told:
        rejoins.go_on(SENSOR, skip=False)
    else:
        mqtt.event("device_announce")
    found = await _until(rejoins, "choosing")
    assert (found["parent"], found["lqi"], found["failed"]) == (NEW, 210, ())
    assert (found["better"], found["expected"]) == (None, None)
    # However good it is, it neither ends nor goes on by itself.
    await asyncio.sleep(0.3)
    assert rejoins.to_dict()[SENSOR]["step"] == "choosing"
    # Nor by a word that comes late, meant for the stage before.
    rejoins.go_on(SENSOR, skip=False)
    await asyncio.sleep(0.02)
    assert rejoins.to_dict()[SENSOR]["step"] == "choosing"
    assert reader.asked == []
    await rejoins.stop(SENSOR)
    assert rejoins.to_dict() == {}
    assert reader.asked == []
    rejoins.go_on(SENSOR, skip=False)


async def test_where_that_did_not_help_it_joins_anew_at_one_router(
    hass: HomeAssistant, mqtt: Mqtt
) -> None:
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    await rejoins.start(SENSOR, reader.choose)
    mqtt.event("device_announce", "0x99")
    mqtt.told["z2m/bridge/event"](SimpleNamespace(payload="[]"))
    mqtt.told["z2m/bridge/event"](SimpleNamespace(payload="no json"))
    await asyncio.sleep(0.02)
    assert rejoins.to_dict()[SENSOR]["step"] == "power"
    mqtt.event("device_announce")
    # Set up on coming back, which is no word on the joining to come.
    mqtt.log("Configuring 'Sensor'")
    mqtt.log("Successfully configured 'Sensor'")
    state = await _until(rejoins, "choosing")
    assert (state["better"], state["expected"]) == (NEW, 210)
    assert reader.asked == []
    rejoins.go_on(SENSOR, skip=True)
    state = await _until(rejoins, "joining")
    assert not state["skipped"]
    # It stayed, which is believed only after a while.
    assert (reader.left[0], reader.left[-1]) == (OLD, None)
    assert (state["via"], state["parent"], state["lqi"]) == (NEW, OLD, 90)
    await asyncio.sleep(0.01)
    assert rejoins.to_dict()[SENSOR]["until"]
    # Only that router is opened.
    assert reader.asked == [CLOSE, ("permit_join", {"time": 254, "device": "0x0e"})]
    reader.is_at, reader.unheard = NEW, 2
    mqtt.event("device_joined")
    await _until(rejoins, "setting_up")
    assert reader.asked[2:] == [CLOSE]
    # The first try fails, as it does when the device falls asleep.
    mqtt.log("Configuring 'Sensor'")
    mqtt.log("Failed to configure 'Sensor', attempt 1 (timeout)")
    await asyncio.sleep(0.1)
    assert rejoins.to_dict()[SENSOR]["step"] == "setting_up"
    mqtt.log("Successfully configured 'Sensor' (definition v0.0.0)")
    done = await _until(rejoins, "done")
    assert (done["parent"], done["lqi"], done["failed"]) == (NEW, 210, ())
    assert len(reader.asked) == 3
    assert not mqtt.told
    await rejoins.stop_all()


@pytest.mark.parametrize("error", [None, "Device 'x' cannot be configured"])
async def test_one_that_says_nothing_of_its_setting_up_is_asked(
    hass: HomeAssistant, mqtt: Mqtt, error: str | None
) -> None:
    reader = Reader(hass)
    if error:
        reader.errors["device/configure"] = error
    rejoins = _rejoins(hass, reader)

    async def none(key: str) -> Choice:
        return Choice()

    await rejoins.start(SENSOR, none)
    rejoins.go_on(SENSOR, skip=True)
    await _until(rejoins, "joining")
    await asyncio.sleep(0.01)
    # No router known to be better: all are opened.
    assert reader.asked == [CLOSE, ("permit_join", {"time": 254})]
    reader.is_at = NEW
    mqtt.event("device_joined")
    done = await _until(rejoins, "done")
    assert (done["failed"], done["via"], done["reset"]) == ((), None, True)
    assert reader.asked[-1] == ("device/configure", {"id": "0x0b"})
    await rejoins.stop_all()


async def test_one_that_leaves_again_is_let_in_again(
    hass: HomeAssistant, mqtt: Mqtt
) -> None:
    """Its reset button pressed twice, it leaves right after it was set up."""
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    await _to_reset(rejoins, reader)
    reader.is_at, reader.unheard = NEW, 999
    # Leaving first is how a reset begins.
    for kind in ("device_leave", "device_joined"):
        mqtt.event(kind)
    mqtt.log("Configuring 'Sensor'")
    mqtt.log("Successfully configured 'Sensor' (definition v0.0.0)")
    assert not (await _until(rejoins, "measuring"))["left"]
    asked = len(reader.asked)
    mqtt.event("device_leave")
    assert (await _until(rejoins, "joining"))["left"]
    await asyncio.sleep(0.01)
    assert reader.asked[asked:] == [
        CLOSE,
        ("permit_join", {"time": 254, "device": "0x0e"}),
    ]
    reader.unheard = 0
    mqtt.event("device_joined")
    assert not (await _until(rejoins, "setting_up"))["left"]
    mqtt.log("Successfully configured 'Sensor' (definition v0.0.0)")
    done = await _until(rejoins, "done")
    assert (done["parent"], done["failed"], done["left"]) == (NEW, (), False)
    await rejoins.stop_all()


async def test_found_at_another_router_than_let_in_at_is_told(
    hass: HomeAssistant, mqtt: Mqtt
) -> None:
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    await _to_reset(rejoins, reader)
    mqtt.event("device_joined")
    state = await _until(rejoins, "setting_up")
    assert (state["parent"], state["lqi"]) == (None, None)
    with patch.object(rejoin, "LEFT_SECONDS", 0.01):
        mqtt.log("Successfully configured 'Sensor' (definition v0.0.0)")
        done = await _until(rejoins, "done")
    assert (done["via"], done["parent"], done["elsewhere"]) == (NEW, OLD, True)
    await rejoins.stop_all()


async def test_what_goes_wrong_is_told_at_its_step(
    hass: HomeAssistant, mqtt: Mqtt
) -> None:
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    with patch.object(rejoin, "POWER_SECONDS", 0.02):
        await rejoins.start(SENSOR, reader.choose)
        assert (await _until(rejoins, "done"))["failed"] == ("power",)
    with patch.object(rejoin, "OPEN_SECONDS", 0.05):
        await _to_reset(rejoins, reader)
        assert (await _until(rejoins, "done"))["failed"] == ("joining",)
    reader.errors["device/configure"] = "timeout"
    reader.unheard = 999
    with (
        patch.object(rejoin, "SET_UP_SECONDS", 0.1),
        patch.object(rejoin, "MEASURE_SECONDS", 0.1),
    ):
        await _to_reset(rejoins, reader)
        mqtt.event("device_joined")
        done = await _until(rejoins, "done")
        assert done["failed"] == ("setting_up", "measuring")
        assert done["parent"] is None
        # Not found after the power, that is told; joining anew is left to try.
        await rejoins.start(SENSOR, reader.choose)
        rejoins.go_on(SENSOR, skip=False)
        assert (await _until(rejoins, "choosing"))["failed"] == ("checking",)
        rejoins.go_on(SENSOR, skip=True)
        assert (await _until(rejoins, "joining"))["failed"] == ()
    reader.errors = {"permit_join": "no answer"}
    await rejoins.start(SENSOR, reader.choose)
    rejoins.go_on(SENSOR, skip=True)
    assert (await _until(rejoins, "done"))["failed"] == ("joining",)
    await rejoins.stop_all()


async def test_one_no_integration_knows_is_refused(
    hass: HomeAssistant, mqtt: Mqtt
) -> None:
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    for key, kind in (("zigbee:nobody", "mqtt"), (SENSOR, "")):
        reader.kind = kind
        with pytest.raises(HomeAssistantError) as err:
            await rejoins.start(key, reader.choose)
        assert err.value.translation_key == "mesh_not_followed"
    assert rejoins.to_dict() == {}
    assert not mqtt.told


async def test_stopped_it_closes_what_was_opened(
    hass: HomeAssistant, mqtt: Mqtt
) -> None:
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    await _to_reset(rejoins, reader)
    await rejoins.stop_all()
    assert reader.asked[-1] == CLOSE
    assert rejoins.to_dict() == {}
    assert not mqtt.told
    # One that cannot be closed closes by itself.
    await _to_reset(rejoins, reader)
    reader.errors["permit_join"] = "busy"
    await rejoins.stop(SENSOR)
    assert rejoins.to_dict() == {}


async def test_zha_opens_one_router_and_tells_when_it_is_set_up(
    hass: HomeAssistant,
) -> None:
    calls: list[tuple[str, dict[str, Any]]] = []

    async def called(call: ServiceCall) -> None:
        calls.append((call.service, dict(call.data)))

    hass.services.async_register("zha", "permit", called)
    reader = Reader(hass, "zha")
    rejoins = _rejoins(hass, reader)

    def say(kind: str, ieee: str = "0x0b") -> None:
        said = {"type": kind, "device_info": {"ieee": ieee}}
        async_dispatcher_send(hass, rejoin.ZHA_SIGNAL, said)

    await _to_reset(rejoins, reader)
    assert calls == [
        ("permit", {"duration": 0}),
        ("permit", {"duration": 254, "ieee": "0x0e"}),
    ]
    say("device_joined", "0x99")
    reader.is_at = NEW
    say("device_joined")
    await _until(rejoins, "setting_up")
    # Silent, it is waited for: ZHA sets it up by itself.
    await asyncio.sleep(0.1)
    assert rejoins.to_dict()[SENSOR]["step"] == "setting_up"
    say("device_fully_initialized")
    assert (await _until(rejoins, "done"))["parent"] == NEW
    await rejoins.stop_all()


async def test_back_without_a_reset_the_router_stays_open(
    hass: HomeAssistant, mqtt: Mqtt
) -> None:
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    with (
        patch.object(rejoin, "OPEN_SECONDS", 0.1),
        patch.object(rejoin, "LEFT_SECONDS", 0.05),
    ):
        await _to_reset(rejoins, reader)
        mqtt.event("device_announce")
        await asyncio.sleep(0.03)
        assert rejoins.to_dict()[SENSOR]["step"] == "joining"
        done = await _until(rejoins, "done")
    # Still where it was: told as it is.
    assert (done["parent"], done["failed"]) == (OLD, ())
    await rejoins.stop_all()


async def test_the_coordinator_is_not_named(hass: HomeAssistant, mqtt: Mqtt) -> None:
    reader = Reader(hass)
    reader.roles = "coordinator"
    rejoins = _rejoins(hass, reader)
    await _to_reset(rejoins, reader)
    # With it Zigbee2MQTT opens every router.
    assert rejoins.to_dict()[SENSOR]["via"] is None
    assert reader.asked[-1] == ("permit_join", {"time": 254})
    await rejoins.stop_all()


async def test_in_a_network_one_joins_at_a_time(
    hass: HomeAssistant, mqtt: Mqtt
) -> None:
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    await _to_reset(rejoins, reader)
    # Pressed twice, it is followed once.
    await asyncio.gather(
        rejoins.start(OLD, reader.choose), rejoins.start(OLD, reader.choose)
    )
    rejoins.go_on(OLD, skip=True)
    await asyncio.sleep(0.02)
    waiting = rejoins.to_dict()[OLD]
    assert (waiting["after"], waiting["until"]) == (SENSOR, None)
    assert len(reader.asked) == 2
    await rejoins.start(NEW, reader.choose)
    rejoins.go_on(NEW, skip=True)
    await asyncio.sleep(0.02)
    await rejoins.stop(SENSOR)
    await asyncio.sleep(0.02)
    opened = rejoins.to_dict()[OLD]
    assert opened["after"] is None
    assert opened["until"]
    # Whoever waits still learns for whom.
    assert rejoins.to_dict()[NEW]["after"] == OLD
    await rejoins.stop_all()
    assert reader.asked[-1] == CLOSE
    assert not mqtt.told


async def test_reset_while_it_waits_it_is_not_waited_for(
    hass: HomeAssistant, mqtt: Mqtt
) -> None:
    """It went in where the one before it was let in."""
    reader = Reader(hass)
    rejoins = _rejoins(hass, reader)
    await _to_reset(rejoins, reader, OLD)
    await rejoins.start(SENSOR, reader.choose)
    rejoins.go_on(SENSOR, skip=True)
    assert (await _until(rejoins, "joining"))["after"] == OLD
    mqtt.event("device_joined")
    await asyncio.sleep(0.01)
    asked = len(reader.asked)
    await rejoins.stop(OLD)
    state = await _until(rejoins, "setting_up")
    assert (state["via"], state["after"]) == (None, None)
    assert reader.asked[asked:] == [CLOSE]
    await rejoins.stop_all()


async def test_who_has_a_device(hass: HomeAssistant) -> None:
    reader = mesh.MeshReader(hass)
    tables = ([{"ieee": "0x0e"}], {})
    with (
        patch.object(mesh, "_loaded", return_value=True),
        patch.object(mesh, "_zha_tables", return_value=tables),
        patch.object(reader, "_bases", return_value=["z2m"]),
    ):
        assert reader.owner("0x0e") == ("zha", "")
        assert reader.owner("0x0d") == ("mqtt", "z2m")
    with patch.object(reader, "_bases", return_value=["a", "b"]):
        assert reader.owner("0x0d") is None
