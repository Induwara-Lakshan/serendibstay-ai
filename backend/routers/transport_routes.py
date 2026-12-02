from fastapi import APIRouter
from pydantic import BaseModel, Field

from map_routing import driving_route

router = APIRouter(prefix="/transport/routes", tags=["Transport Routes"])


class RouteRequest(BaseModel):
    pickup_latitude: float = Field(ge=-90, le=90)
    pickup_longitude: float = Field(ge=-180, le=180)
    destination_latitude: float = Field(ge=-90, le=90)
    destination_longitude: float = Field(ge=-180, le=180)


@router.post("/calculate")
async def calculate_transport_route(request: RouteRequest):
    geometry, distance, duration = await driving_route(
        (request.pickup_longitude, request.pickup_latitude),
        (request.destination_longitude, request.destination_latitude),
        primary="osrm",
    )
    return {
        "pickup": {
            "latitude": request.pickup_latitude,
            "longitude": request.pickup_longitude,
        },
        "destination": {
            "latitude": request.destination_latitude,
            "longitude": request.destination_longitude,
        },
        "distance_km": round(distance / 1000, 2),
        "duration_minutes": round(duration / 60, 1),
        "geometry": geometry,
    }
