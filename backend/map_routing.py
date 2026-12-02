import logging
import os

import httpx
from fastapi import HTTPException

logger = logging.getLogger(__name__)
ORS_URL = "https://api.heigit.org/openrouteservice/v2/directions/driving-car/geojson"


async def driving_route(start, end, *, primary):
    """Return GeoJSON geometry, distance in meters, and duration in seconds."""
    api_key = os.getenv("ORS_API_KEY", "").strip()
    osrm_url = os.getenv("ROUTING_URL", "https://router.project-osrm.org").rstrip("/")
    providers = ("ors", "osrm") if primary == "ors" else ("osrm", "ors")
    unavailable = False

    async with httpx.AsyncClient(timeout=8.0) as client:
        for provider in providers:
            if (provider == "ors" and not api_key) or (provider == "osrm" and not osrm_url):
                continue
            try:
                if provider == "ors":
                    response = await client.post(
                        ORS_URL, headers={"Authorization": api_key},
                        json={"coordinates": [start, end]},
                    )
                    response.raise_for_status()
                    routes = response.json()["features"]
                    if not routes:
                        continue
                    route = routes[0]
                    summary = route["properties"]["summary"]
                else:
                    coordinates = ";".join(f"{lng},{lat}" for lng, lat in (start, end))
                    response = await client.get(
                        f"{osrm_url}/route/v1/driving/{coordinates}",
                        params={"overview": "full", "geometries": "geojson", "steps": "false"},
                    )
                    if response.status_code in (200, 400) and response.json().get("code") in {"NoRoute", "NoSegment"}:
                        continue
                    response.raise_for_status()
                    route = response.json()["routes"][0]
                    summary = route

                geometry = route["geometry"]
                if geometry["type"] != "LineString" or len(geometry["coordinates"]) < 2:
                    raise ValueError("Missing route geometry")
                points = [[float(lng), float(lat)] for lng, lat, *_ in geometry["coordinates"]]
                if not all(-180 <= lng <= 180 and -90 <= lat <= 90 for lng, lat in points):
                    raise ValueError("Invalid route geometry")
                return {"type": "LineString", "coordinates": points}, float(summary["distance"]), float(summary["duration"])
            except (httpx.HTTPError, ValueError, KeyError, IndexError, TypeError, AttributeError) as error:
                unavailable = True
                logger.warning("Routing provider %s failed (%s)", provider, type(error).__name__)

    if unavailable:
        raise HTTPException(status_code=502, detail="Driving directions are temporarily unavailable")
    raise HTTPException(status_code=404, detail="No driving route found")
