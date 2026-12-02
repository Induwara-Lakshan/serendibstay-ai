
import os
import re
import asyncio
import time
from collections import OrderedDict
from urllib.parse import quote

import httpx
from dotenv import load_dotenv
from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field
from map_routing import driving_route
from sri_lanka_districts import PROVINCES

load_dotenv("/app/.env")

router = APIRouter(prefix="/directions", tags=["Directions"])

GEOCODE_CACHE_TTL = 24 * 60 * 60
GEOCODE_CACHE_MAX_SIZE = 500
GEOCODE_MIN_INTERVAL = 1.1

geocode_cache = OrderedDict()
geocode_lock = asyncio.Lock()
last_geocode_request_time = 0.0

DISTRICT_NAMES = {name.casefold(): name for name in PROVINCES}


def location_district(item):
    address = item.get("address") or {}
    parts = [address.get(key) for key in ("state_district", "county", "district")]
    parts.extend(item.get("display_name", "").split(","))
    for part in parts:
        if not isinstance(part, str):
            continue
        value = part.strip().casefold()
        if value.endswith(" district") and value[:-9] in DISTRICT_NAMES:
            return DISTRICT_NAMES[value[:-9]]
    for part in (address.get("state_district"), address.get("county"), address.get("district")):
        if isinstance(part, str) and part.strip().casefold() in DISTRICT_NAMES:
            return DISTRICT_NAMES[part.strip().casefold()]
    return None


# Existing aliases and a few common spelling corrections.
LOCATION_ALIASES = {
    "hambanthota": "Hambantota, Sri Lanka",
    "mathara": "Matara, Sri Lanka",
    "rathnapura": "Ratnapura, Sri Lanka",
}

WORD_CORRECTIONS = {
    "hambanthota": "Hambantota",
    "mathara": "Matara",
    "rathnapura": "Ratnapura",
    "nwaloka": "Nawaloka",
    "discrict": "District",
    "trincomale": "Trincomalee",
}


def normalize_location_name(place_name: str) -> str:
    cleaned = " ".join(place_name.strip().split())

    alias = LOCATION_ALIASES.get(cleaned.casefold())
    if alias:
        return alias

    def replace_word(match):
        word = match.group(0)
        return WORD_CORRECTIONS.get(word.casefold(), word)

    return re.sub(r"[A-Za-z]+", replace_word, cleaned)


def build_search_queries(place_name: str) -> list[str]:
    normalized = normalize_location_name(place_name)

    queries = [normalized]

    # Alternative: search without the country suffix.
    without_country = re.sub(
        r",?\s*Sri Lanka\s*$",
        "",
        normalized,
        flags=re.IGNORECASE,
    ).strip(" ,")

    if without_country and without_country.casefold() != normalized.casefold():
        queries.append(without_country)

    # Alternative: for a comma-separated place, try the
    # place name with the nearest city or town.
    parts = [
        part.strip()
        for part in without_country.split(",")
        if part.strip()
    ]

    if len(parts) >= 2:
        alternative = f"{parts[0]}, {parts[-1]}, Sri Lanka"
        if alternative.casefold() not in {
            query.casefold() for query in queries
        }:
            queries.append(alternative)

    # Maximum three attempts, including the original.
    return queries[:3]


class GeocodeRequest(BaseModel):
    place_name: str = Field(min_length=2, max_length=200)


@router.get("/route")
async def get_driving_route(
    start_lat: float = Query(..., ge=-90, le=90),
    start_lng: float = Query(..., ge=-180, le=180),
    end_lat: float = Query(..., ge=-90, le=90),
    end_lng: float = Query(..., ge=-180, le=180),
):
    geometry, distance, duration = await driving_route(
        (start_lng, start_lat), (end_lng, end_lat), primary="ors",
    )
    return {
        "distance_km": round(distance / 1000, 2),
        "duration_minutes": round(duration / 60, 1),
        "route_coordinates": [[lat, lng] for lng, lat in geometry["coordinates"]],
    }


async def request_nominatim(
    client: httpx.AsyncClient,
    geocoding_url: str,
    user_agent: str,
    params: dict,
):
    global last_geocode_request_time

    elapsed = time.monotonic() - last_geocode_request_time

    wait_seconds = max(
        0.0,
        GEOCODE_MIN_INTERVAL - elapsed,
    )

    if wait_seconds > 0:
        await asyncio.sleep(wait_seconds)

    last_geocode_request_time = time.monotonic()

    response = await client.get(
        geocoding_url,
        params=params,
        headers={
            "User-Agent": user_agent,
        },
    )

    response.raise_for_status()
    return response.json()


@router.get("/reverse-geocode")
async def reverse_geocode(
    lat: float = Query(..., ge=-90, le=90),
    lng: float = Query(..., ge=-180, le=180),
):
    key = ("reverse", round(lat, 5), round(lng, 5))
    async with geocode_lock:
        cached = geocode_cache.get(key)
        if cached and time.monotonic() - cached[0] < GEOCODE_CACHE_TTL:
            geocode_cache.move_to_end(key)
            return cached[1]

        search_url = os.getenv("GEOCODING_URL", "https://nominatim.openstreetmap.org/search")
        reverse_url = os.getenv("REVERSE_GEOCODING_URL", search_url.rsplit("/", 1)[0] + "/reverse")
        user_agent = os.getenv("GEOCODING_USER_AGENT", "").strip()
        if not user_agent:
            raise HTTPException(status_code=503, detail="Geocoding User-Agent is not configured")

        try:
            async with httpx.AsyncClient(timeout=8.0) as client:
                point = await request_nominatim(client, reverse_url, user_agent, {
                    "format": "jsonv2", "lat": lat, "lon": lng, "zoom": 15,
                    "accept-language": "en",
                })
        except httpx.HTTPStatusError as error:
            if error.response.status_code == 404:
                return {"name": None}
            raise HTTPException(status_code=502, detail="Geocoding service unavailable")
        except (httpx.RequestError, ValueError):
            raise HTTPException(status_code=502, detail="Geocoding service unavailable")

        result = {"name": point.get("name") or point.get("display_name"), "district": location_district(point)}
        geocode_cache[key] = (time.monotonic(), result)
        geocode_cache.move_to_end(key)
        if len(geocode_cache) > GEOCODE_CACHE_MAX_SIZE:
            geocode_cache.popitem(last=False)
        return result


@router.get("/map-tiles/{zoom}/{x}/{y}")
async def get_backup_map_tile(zoom: int, x: int, y: int):
    if not 0 <= zoom <= 19 or not (0 <= x < 2**zoom and 0 <= y < 2**zoom):
        raise HTTPException(status_code=404, detail="Map tile not found")
    api_key = os.getenv("TOMTOM_API_KEY", "").strip()
    if not api_key:
        raise HTTPException(status_code=503, detail="Backup map is not configured")

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            tile = await client.get(
                f"https://api.tomtom.com/maps/orbis/display/raster/tile/{zoom}/{x}/{y}",
                params={"style": "street-light"},
                headers={"TomTom-Api-Key": api_key, "TomTom-Api-Version": "2"},
            )
            tile.raise_for_status()
    except httpx.HTTPError:
        raise HTTPException(status_code=502, detail="Backup map tile unavailable")

    content_type = tile.headers.get("content-type", "")
    if not content_type.startswith("image/"):
        raise HTTPException(status_code=502, detail="Backup map returned an invalid tile")
    headers = {}
    if "cache-control" in tile.headers:
        headers["Cache-Control"] = tile.headers["cache-control"]
    return Response(tile.content, media_type=content_type, headers=headers)


async def search_tomtom(place_name: str):
    api_key = os.getenv("TOMTOM_API_KEY", "").strip()
    if not api_key:
        return None

    async with httpx.AsyncClient(timeout=6.0) as client:
        response = await client.get(
            f"https://api.tomtom.com/search/2/search/{quote(place_name, safe='')}.json",
            params={"key": api_key, "countrySet": "LK", "limit": 8},
        )
        response.raise_for_status()
        items = response.json()["results"]

    return [
        {
            "display_name": ", ".join(filter(None, (
                (item.get("poi") or {}).get("name"),
                item["address"]["freeformAddress"],
            ))),
            "lat": item["position"]["lat"],
            "lon": item["position"]["lon"],
            "address": {
                "county": item["address"].get("countrySecondarySubdivision"),
            },
        }
        for item in items
    ]


@router.post("/geocode")
async def geocode_location(request: GeocodeRequest, map_search: bool = False):
    place_name = normalize_location_name(
        request.place_name
    )

    if not place_name:
        raise HTTPException(
            status_code=400,
            detail="Location name is required",
        )

    cache_key = place_name.casefold()

    async with geocode_lock:
        current_time = time.monotonic()
        cached = geocode_cache.get(cache_key)

        if cached:
            cached_at, cached_result = cached

            if current_time - cached_at < GEOCODE_CACHE_TTL:
                geocode_cache.move_to_end(cache_key)
                return cached_result

            del geocode_cache[cache_key]

        geocoding_url = os.getenv(
            "GEOCODING_URL",
            "https://nominatim.openstreetmap.org/search",
        )

        user_agent = os.getenv(
            "GEOCODING_USER_AGENT", ""
        ).strip()

        results = []
        source = "nominatim"
        primary_unavailable = not user_agent
        if user_agent:
            try:
                async with httpx.AsyncClient(timeout=6.0) as client:
                    for query in build_search_queries(place_name):
                        results = await request_nominatim(
                            client, geocoding_url, user_agent,
                            {
                                "q": query, "format": "jsonv2", "limit": 8,
                                "countrycodes": "lk", "addressdetails": 1,
                                "accept-language": "en",
                            },
                        )
                        if not isinstance(results, list):
                            raise ValueError("Invalid geocoding response")
                        if results:
                            break
            except (httpx.HTTPError, ValueError):
                primary_unavailable = True

        if primary_unavailable:
            try:
                backup_results = await search_tomtom(place_name)
                if backup_results is not None:
                    results = backup_results
                    source = "tomtom"
                    primary_unavailable = False
            except (httpx.HTTPError, ValueError, KeyError, TypeError):
                pass

        if not results and primary_unavailable:
            if map_search:
                return {"ambiguous": False, "candidates": [], "search_status": "unavailable"}
            raise HTTPException(status_code=502, detail="Geocoding service unavailable")

        if not results:
            if map_search:
                return {"ambiguous": False, "candidates": [], "search_status": "not_found"}
            raise HTTPException(
                status_code=404,
                detail="Location not found",
            )

        candidates = []

        for item in results:
            try:
                name = item["display_name"]
                latitude = float(item["lat"])
                longitude = float(item["lon"])
            except (KeyError, TypeError, ValueError):
                continue
            if not isinstance(name, str) or not name.strip():
                continue
            if not (-90 <= latitude <= 90 and -180 <= longitude <= 180):
                continue
            candidates.append({
                "name": name,
                "latitude": latitude,
                "longitude": longitude,
                "district": location_district(item),
                "source": source,
            })

        if not candidates:
            if map_search:
                return {"ambiguous": False, "candidates": [], "search_status": "unavailable"}
            raise HTTPException(status_code=502, detail="Invalid geocoding results")

        result = {
            "ambiguous": len(candidates) > 1,
            "candidates": candidates,
        }

        # Retry the primary provider on the next search after an outage.
        if source == "tomtom":
            return result

        geocode_cache[cache_key] = (
            time.monotonic(),
            result,
        )

        geocode_cache.move_to_end(cache_key)

        while len(geocode_cache) > GEOCODE_CACHE_MAX_SIZE:
            geocode_cache.popitem(last=False)

        return result
