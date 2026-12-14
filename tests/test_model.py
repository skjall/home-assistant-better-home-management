"""The stored house: what is accepted, and that it survives a round trip."""

from __future__ import annotations

import probatio
import pytest

from custom_components.thermal_zones.model import house_from_dict, house_to_dict

from .conftest import house_dict


def test_a_house_survives_the_round_trip() -> None:
    house = house_from_dict(house_dict())
    assert house_from_dict(house_to_dict(house)) == house


def test_an_empty_store_is_an_empty_house() -> None:
    house = house_from_dict({})
    assert house.rooms == ()
    assert house.enabled is True
    assert house.watched_entities == set()


def test_an_area_placed_twice_is_refused() -> None:
    raw = house_dict()
    raw["rooms"].append({"area_id": "hall", "shape": [[0, 0], [1, 0], [1, 1]]})
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_door_needs_two_areas() -> None:
    raw = house_dict()
    raw["doors"][0]["areas"] = ["hall"]
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)


def test_a_delay_beyond_an_hour_is_refused() -> None:
    raw = house_dict()
    raw["openings"][0]["delay"] = 4000
    with pytest.raises(probatio.Invalid):
        house_from_dict(raw)
