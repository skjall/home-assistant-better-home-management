"""The record of how good the links of the radio mesh were."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import patch

import pytest
from freezegun.api import FrozenDateTimeFactory
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed,
)

from custom_components.better_home_management.mesh import (
    Link,
    Mesh,
    Network,
    Node,
    Source,
    Strength,
)
from custom_components.better_home_management.mesh_log import EVERY, KEPT, MeshLog, Past

T0 = datetime(2026, 1, 5, 12, 0, tzinfo=UTC)


class FakeReader:
    """Gives a mesh of a Thread and a Zigbee link."""

    def __init__(self) -> None:
        self.rssi: int | None = -70
        self.scanned = T0
        self.scans = 0

    async def scan_zigbee(self) -> None:
        self.scans += 1

    async def read(self, refresh: bool = False) -> Mesh:
        assert not refresh, "asking the devices costs their batteries"
        thread, zigbee = Network.THREAD, Network.ZIGBEE
        return Mesh(
            (Node("n", thread, "Heizkörper"), Node("r", thread, None)),
            (
                Link("n", "r", thread, Strength.WEAK, 1, self.rssi),
                Link("z", "c", zigbee, Strength.STRONG, 200),
            ),
            (Source(thread, T0), Source(zigbee, self.scanned)),
            {"climate.n": "n", "sensor.n": "n"},
        )


@pytest.fixture
def folder(hass: HomeAssistant, tmp_path: Path) -> Any:
    """Keep the record out of the shared configuration folder."""
    with patch.object(hass.config, "path", lambda *p: str(tmp_path.joinpath(*p))):
        yield tmp_path / "better_home_management" / "mesh"


async def begin(
    hass: HomeAssistant, reader: FakeReader, freezer: FrozenDateTimeFactory
) -> MeshLog:
    freezer.move_to(T0)
    hass.states.async_set("climate.n", "heat")
    hass.states.async_set("sensor.n", "unavailable")
    log = MeshLog(hass, reader)  # type: ignore[arg-type]
    log.async_start()
    await hass.async_block_till_done(wait_background_tasks=True)
    return log


async def go(
    hass: HomeAssistant, freezer: FrozenDateTimeFactory, by: timedelta
) -> None:
    freezer.tick(by)
    async_fire_time_changed(hass)
    await hass.async_block_till_done(wait_background_tasks=True)


def lines(folder: Path) -> list[dict[str, Any]]:
    files = sorted(folder.glob("*.jsonl"))
    return [json.loads(x) for f in files for x in f.read_text("utf-8").splitlines()]


async def test_every_link_is_written_down_and_a_zigbee_scan_once(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    reader = FakeReader()
    log = await begin(hass, reader, freezer)
    reader.rssi = -80
    await go(hass, freezer, EVERY)
    reader.scanned = T0 + 1.5 * EVERY
    await go(hass, freezer, EVERY)
    log.async_stop()
    await go(hass, freezer, EVERY)
    first, second, third = lines(folder)
    assert first["names"] == {"n": "Heizkörper"}
    assert first["links"][0] == {
        "a": "n",
        "b": "r",
        "network": "thread",
        "strength": "weak",
        "lqi": 1,
        "rssi": -70,
    }
    assert [link["rssi"] for link in second["links"]] == [-80]
    assert [link["network"] for link in third["links"]] == ["thread", "zigbee"]
    at = [datetime.fromisoformat(line["at"]) for line in (first, second, third)]
    assert at == [T0, T0 + EVERY, T0 + 2 * EVERY]


async def test_a_device_that_does_not_answer_is_left_out(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    log = await begin(hass, FakeReader(), freezer)
    hass.states.async_set("climate.n", "unavailable")
    await go(hass, freezer, EVERY)
    assert len(lines(folder)) == 1
    log.async_stop()


def days(folder: Path) -> set[str]:
    return {path.name for path in folder.iterdir()}


def write(folder: Path, *names: str) -> None:
    folder.mkdir(parents=True)
    for name in names:
        (folder / name).write_text("{}")


async def test_old_days_are_deleted_and_nothing_else(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    assert timedelta(days=30) == KEPT
    write(folder, "2025-12-01.jsonl", "2025-12-20.jsonl", "my-notes.jsonl")
    log = await begin(hass, FakeReader(), freezer)
    log.async_stop()
    assert days(folder) == {"2025-12-20.jsonl", "2026-01-05.jsonl", "my-notes.jsonl"}


async def test_zigbee_is_scanned_once_a_night(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    reader = FakeReader()
    log = await begin(hass, reader, freezer)
    for _ in range(24 * 4):
        await go(hass, freezer, EVERY)
    log.async_stop()
    assert reader.scans == 1


async def test_a_full_disk_is_logged(
    hass: HomeAssistant,
    folder: Path,
    freezer: FrozenDateTimeFactory,
    caplog: pytest.LogCaptureFixture,
) -> None:
    with patch.object(MeshLog, "_append", side_effect=OSError("no space left")):
        log = await begin(hass, FakeReader(), freezer)
    log.async_stop()
    assert "no space left" in caplog.text


async def test_the_record_can_be_fetched_for_a_time(
    hass: HomeAssistant,
    setup_entry: MockConfigEntry,
    hass_client: Any,
    tmp_path: Path,
    caplog: pytest.LogCaptureFixture,
) -> None:
    log = setup_entry.runtime_data.mesh_log
    log.folder = tmp_path
    times = [T0 + timedelta(hours=h) for h in (0, 1, 30)]
    for at in times:
        line = json.dumps({"at": at.isoformat(), "names": {}, "links": []})
        with (tmp_path / f"{at.date().isoformat()}.jsonl").open("a") as file:
            file.write(line + "\n")
    with (tmp_path / "2026-01-05.jsonl").open("ab") as file:
        file.write('{"at": "ö'.encode()[:-1])
    client = await hass_client()
    url = "/api/better_home_management/mesh_record"

    async def fetch(**query: str) -> list[datetime]:
        answer = await client.get(url, params=query)
        assert answer.status == 200
        found = (await answer.json())["entries"]
        return [datetime.fromisoformat(line["at"]) for line in found]

    start, later = T0.isoformat(), times[1].isoformat()
    assert await fetch(start=start, end=(T0 + timedelta(days=9)).isoformat()) == times
    assert await fetch(start=start, end=later) == times[:1]
    assert await fetch(end=times[2].isoformat()) == []
    assert await fetch() == []
    assert "line 3, left out" in caplog.text
    for wrong in ("yesterday", "2026-02-30T00:00:00"):
        assert (await client.get(url, params={"start": wrong})).status == 400
    await hass.config_entries.async_unload(setup_entry.entry_id)
    assert (await client.get(url)).status == 503


async def test_the_record_needs_a_token(
    hass: HomeAssistant, setup_entry: MockConfigEntry, hass_client_no_auth: Any
) -> None:
    client = await hass_client_no_auth()
    answer = await client.get("/api/better_home_management/mesh_record")
    assert answer.status == 401


async def test_a_line_cut_short_spoils_only_itself(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    write(folder)
    (folder / "2026-01-05.jsonl").write_bytes(b'{"at": "2026-\xc3')
    log = await begin(hass, FakeReader(), freezer)
    log.async_stop()
    found = await log.read(T0, T0 + EVERY)
    assert len(found) == 1


async def test_a_zigbee_scan_is_not_written_down_again_after_a_restart(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    reader = FakeReader()
    reader.scanned = T0 - EVERY
    log = await begin(hass, reader, freezer)
    log.async_stop()
    again = MeshLog(hass, reader)  # type: ignore[arg-type]
    freezer.tick(EVERY)
    again.async_start()
    await hass.async_block_till_done(wait_background_tasks=True)
    again.async_stop()
    networks = [[link["network"] for link in x["links"]] for x in lines(folder)]
    assert networks == [["thread", "zigbee"], ["thread"]]


async def test_the_power_received_is_given_in_steps(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    await hass.config.async_set_time_zone("Europe/Berlin")
    reader = FakeReader()
    log = await begin(hass, reader, freezer)
    reader.rssi = -80
    await go(hass, freezer, EVERY)
    await go(hass, freezer, timedelta(hours=1))
    log.async_stop()
    found = await log.signals(Network.THREAD, 7)
    steps = found["signals"]["n"]["steps"]
    assert (found["step"], len(steps)) == (3600, 7 * 24)
    assert steps[-2:] == [-75, -80]
    assert set(steps[:-2]) == {None}
    assert found["signals"]["n"]["median"] == -80
    assert found["start"] + 7 * 86400 == int((T0 + timedelta(hours=2)).timestamp())
    # A quarter of a day begins at midnight where the house is.
    month = await log.signals(Network.THREAD, 30)
    assert dt_util.as_local(dt_util.utc_from_timestamp(month["start"])).hour % 6 == 0
    assert found["signals"].keys() == {"n", "r"}


async def test_a_device_counts_by_the_link_it_was_on(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    """Its neighbour hears it best, but it sends through the other."""
    freezer.move_to(T0 + timedelta(minutes=30))
    links = [
        {"a": "n", "b": b, "network": "thread", "lqi": 3, "rssi": rssi}
        for b, rssi in (("near", -30), ("parent", -70))
    ]

    def record() -> None:
        folder.mkdir(parents=True, exist_ok=True)
        with (folder / f"{T0.date().isoformat()}.jsonl").open("w") as file:
            for minutes, more in ((0, {"partners": {"n": "parent"}}), (20, {})):
                at = (T0 + timedelta(minutes=minutes)).isoformat()
                file.write(json.dumps({"at": at, "links": links, **more}) + "\n")

    record()
    log, again = (
        MeshLog(hass, FakeReader()),  # type: ignore[arg-type]
        MeshLog(hass, FakeReader()),  # type: ignore[arg-type]
    )
    log.folder = again.folder = folder
    found = await log.signals(Network.THREAD, 1)
    # One whose partner is not told is on its best link.
    assert [s for s in found["signals"]["n"]["steps"] if s] == [-70, -30]
    whole = Past({("n", "near"): -30, ("n", "parent"): -70}, {"n": "parent"})
    assert await log.past(Network.THREAD, 1) == whole
    assert await again.past(Network.THREAD, 1) == whole
    assert await log.past(Network.THREAD, 1, T0.timestamp()) == whole
    assert await log.past(Network.THREAD, 1, T0.timestamp() - 900) == Past({}, {})


async def test_the_panel_asks_for_the_power_received(
    hass: HomeAssistant, setup_entry: MockConfigEntry, hass_ws_client: Any
) -> None:
    client = await hass_ws_client(hass)
    ask = {
        "type": "better_home_management/mesh_signals",
        "network": "thread",
        "days": 1,
    }
    await client.send_json_auto_id(ask)
    assert (await client.receive_json())["result"]["signals"] == {}
    for wrong in ({"days": 2}, {"network": "zigbee"}, {"network": "wifi"}):
        await client.send_json_auto_id(ask | wrong)
        assert not (await client.receive_json())["success"]
    await client.send_json_auto_id(ask | {"network": "zigbee", "days": 7})
    assert (await client.receive_json())["result"]["step"] == 86400
    await hass.config_entries.async_unload(setup_entry.entry_id)
    await client.send_json_auto_id(ask)
    assert not (await client.receive_json())["success"]


async def test_a_line_written_while_reading_does_not_break_the_steps(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    log = await begin(hass, FakeReader(), freezer)
    log.async_stop()
    freezer.move_to(T0 - timedelta(milliseconds=500))
    assert (await log.signals(Network.THREAD, 1))["signals"] == {}


async def test_a_line_that_cannot_be_read_is_told_of_once(
    hass: HomeAssistant,
    folder: Path,
    freezer: FrozenDateTimeFactory,
    caplog: pytest.LogCaptureFixture,
) -> None:
    log = await begin(hass, FakeReader(), freezer)
    log.async_stop()
    with (folder / "2026-01-05.jsonl").open("a") as file:
        file.write("{\n")
    assert set((await log.signals(Network.THREAD, 1))["signals"]) == {"n", "r"}
    await log.signals(Network.THREAD, 1)
    assert caplog.text.count("left out") == 1


async def test_zigbee_is_given_by_its_link_quality_a_step_a_day(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    log = await begin(hass, FakeReader(), freezer)
    log.async_stop()
    found = await log.signals(Network.ZIGBEE, 7)
    assert found["step"] == 86400
    assert found["signals"]["z"] == {"median": 200, "steps": [None] * 6 + [200]}
    assert found["signals"].keys() == {"z", "c"}
    assert log.days == {"thread": [1, 7, 30], "zigbee": [7, 30]}


async def test_only_a_network_that_was_measured_can_be_looked_back(
    hass: HomeAssistant, folder: Path, freezer: FrozenDateTimeFactory
) -> None:
    reader = FakeReader()
    reader.rssi = None
    log = await begin(hass, reader, freezer)
    log.async_stop()
    assert log.days == {"thread": [], "zigbee": [7, 30]}
    # The same after a restart, from the record.
    reader.scanned = T0 - EVERY
    again = MeshLog(hass, reader)  # type: ignore[arg-type]
    again.async_start()
    await hass.async_block_till_done(wait_background_tasks=True)
    again.async_stop()
    assert again.days == {"thread": [], "zigbee": [7, 30]}
