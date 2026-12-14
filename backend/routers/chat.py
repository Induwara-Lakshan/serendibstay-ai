import asyncio
import json

import os
import re

import traceback
from datetime import date
from uuid import uuid4

from dotenv import load_dotenv

from fastapi import APIRouter, Depends, HTTPException

from mcp import ClientSession

from mcp.client.streamable_http import streamable_http_client

from openai import APIConnectionError, APIStatusError, AsyncOpenAI

from pydantic import BaseModel, Field, ValidationError
from schemas import TransportRequestCreate
from booking_dates import today_in_colombo
from database import SessionLocal
from map_routing import driving_route
from models import City, Hotel, RoomSetup
from routers.directions import GeocodeRequest, geocode_location
from routers.rooms import availability, validate_stay
from routers.chat_history import current_customer
from sqlalchemy import func, or_
from sri_lanka_districts import PROVINCES

load_dotenv()

router = APIRouter(prefix="/chat", tags=["AI Chatbot"])

DISTRICT_NAMES = {name.casefold(): name for name in PROVINCES}
DISTRICT_NAMES.update({
    "rathnapura": "Ratnapura",
    "hambanthota": "Hambantota",
    "mathara": "Matara",
    "moneragala": "Monaragala",
    "nuwaraeliya": "Nuwara Eliya",
})


def hotel_search_district(message: str) -> str | None:
    text = " ".join(message.casefold().split()).rstrip(" ?.!").removeprefix("please ")
    text = re.sub(r"^(?:show|find|list|search)(?: me| for)? ", "", text)
    match = re.fullmatch(
        r"(?:(?:hote|hotels?) (?:(?:in|near|at) )?(?P<after>.+?)"
        r"|(?P<before>.+?) (?:hote|hotels?))(?: please)?",
        text,
    )
    if match:
        district = (match["after"] or match["before"]).removesuffix(" district")
        return DISTRICT_NAMES.get(district)
    return None

client = AsyncOpenAI(

    base_url="https://openrouter.ai/api/v1",

    api_key=os.getenv("OPENROUTER_API_KEY"),
    timeout=20.0,
    max_retries=0,

)

OPENROUTER_MODEL = os.getenv("OPENROUTER_MODEL", "openrouter/free")

HOTEL_MCP_SERVER_URL = os.getenv(

    "HOTEL_MCP_SERVER_URL", "http://127.0.0.1:8002/mcp"

)

TRANSPORT_MCP_SERVER_URL = os.getenv(

    "TRANSPORT_MCP_SERVER_URL", "http://127.0.0.1:8003/mcp"

)

class ChatMessage(BaseModel):

    role: str

    content: str

class SelectedLocation(BaseModel):

    name: str

    latitude: float

    longitude: float

class RouteSelection(BaseModel):

    pickup: SelectedLocation | None = None

    destination: SelectedLocation | None = None

    destination_name: str | None = None

    original_request: str | None = None

class ChatRequest(BaseModel):

    message: str

    history: list[ChatMessage] = Field(default_factory=list)

    route_selection: RouteSelection | None = None

class HotelData(BaseModel):

    id: int

    name: str

    address: str | None = None

    district: str | None = None

    accommodation_type: str | None = None

    registration_no: str | None = None

    licence_no: str | None = None

    source: str | None = None

    price_per_night: float | None = None

    rating: float | None = None

    available: bool | None = None

    city_id: int | None = None

    latitude: float | None = None

    longitude: float | None = None

class ChatResponse(BaseModel):

    reply: str

    hotels: list[dict] = Field(default_factory=list)
    show_hotel_reply: bool = False

    transport_providers: list[dict] = Field(default_factory=list)
    booking_payment_token: str | None = None
    hotel_stay: dict | None = None
    room_shortlist: dict | None = None
    transport_draft: dict | None = None

    transport_route: dict | None = None

    location_candidates: list[dict] = Field(default_factory=list)

    location_role: str | None = None

class HotelStay(BaseModel):
    hotel_id: int = Field(gt=0)
    check_in: date
    check_out: date
    adults: int = Field(ge=1, le=100)
    children: int = Field(ge=0, le=99)
    max_nightly_lkr: float | None = Field(default=None, gt=0)


class RoomShortlistSearch(BaseModel):
    destination: str = Field(min_length=2, max_length=100)
    check_in: date
    check_out: date
    adults: int = Field(ge=1, le=100)
    children: int = Field(ge=0, le=99)
    max_nightly_lkr: float | None = Field(default=None, gt=0, allow_inf_nan=False)
    separate_beds: bool = False


def has_separate_beds(description: str) -> bool:
    return bool(re.search(
        r"\b(?:twin|separate)\s+beds?\b|\b(?:[2-9]|two|three|four)\s+(?:(?:single|twin|double|queen|king|separate)\s+)?beds?\b"
        r"|\b(?:two|2)\s+(?:singles|doubles|queens|kings)\b",
        description.casefold(),
    ))


def find_room_shortlist(stay: RoomShortlistSearch) -> ChatResponse:
    validate_stay(stay.check_in, stay.check_out)
    if stay.adults + stay.children > 100:
        raise HTTPException(422, "Enter a maximum of 100 guests.")
    options: list[dict] = []
    hotels_with_matches = {}
    location = stay.destination.strip().casefold().removesuffix(" district").strip()
    location = DISTRICT_NAMES.get(location, location).casefold()
    with SessionLocal() as db:
        city_ids = db.query(City.id).filter(func.lower(City.name) == location)
        hotels = db.query(Hotel).join(RoomSetup, RoomSetup.hotel_id == Hotel.id).filter(
            or_(func.lower(Hotel.district) == location, Hotel.city_id.in_(city_ids)),
            Hotel.is_active.is_(True), Hotel.available.is_(True),
            Hotel.verification_status.in_(("legacy", "verified")), RoomSetup.status == "approved",
        ).order_by(Hotel.id).all()
        for hotel in hotels:
            inventory = availability(hotel.id, stay.check_in, stay.check_out, stay.adults, stay.children, db=db)
            for room in inventory["rooms"]:
                if room["rooms_left"] < room["recommended_quantity"]:
                    continue
                if stay.max_nightly_lkr is not None and float(room["nightly_lkr"]) > stay.max_nightly_lkr:
                    continue
                if stay.separate_beds and not has_separate_beds(room["beds"] or ""):
                    continue
                options.append({"hotel_id": hotel.id, "room_id": room["id"], "name": room["name"],
                                "beds": room["beds"], "nightly_lkr": room["nightly_lkr"],
                                "total_lkr": room["total_lkr"], "quantity": room["recommended_quantity"]})
                hotels_with_matches[hotel.id] = {
                    "id": hotel.id, "name": hotel.name, "district": hotel.district,
                    "address": hotel.address, "latitude": hotel.latitude, "longitude": hotel.longitude,
                }
    if not options:
        return ChatResponse(reply=f"No bookable rooms matched your dates and preferences in {stay.destination}. Would you like to try different dates, a higher nightly budget, or a nearby area?")
    options.sort(key=lambda item: (float(item["total_lkr"]), item["hotel_id"], item["room_id"]))
    return ChatResponse(
        reply=f"Available rooms in {stay.destination} for {stay.check_in:%d %b} to {stay.check_out:%d %b %Y}.",
        show_hotel_reply=True,
        hotels=list(hotels_with_matches.values()),
        room_shortlist={"stay": stay.model_dump(mode="json"), "options": options},
    )


async def transport_preview(draft: TransportRequestCreate):
    async def resolve(place: str):
        data = await geocode_location(GeocodeRequest(place_name=place), map_search=True)
        candidates = data["candidates"]
        exact = [point for point in candidates if point["name"].split(",", 1)[0].strip().casefold() == place.strip().casefold()]
        matches = exact or candidates
        return matches[0] if len(matches) == 1 else None

    try:
        async with asyncio.timeout(12):
            pickup, destination = await asyncio.gather(resolve(draft.pickup_location), resolve(draft.destination))
            if not pickup or not destination:
                return None
            geometry, distance, duration = await driving_route(
                (pickup["longitude"], pickup["latitude"]),
                (destination["longitude"], destination["latitude"]),
                primary="ors",
            )
    except (TimeoutError, HTTPException, ValidationError):
        return None

    return {
        "pickup": pickup, "destination": destination, "geometry": geometry,
        "distance_km": round(distance / 1000, 2), "duration_minutes": round(duration / 60, 1),
    }


async def get_openai_tools(session: ClientSession):

    """Convert MCP tools into the OpenRouter Chat Completions format."""

    result = await session.list_tools()

    return [

        {

            "type": "function",

            "function": {

                "name": tool.name,

                "description": tool.description or "",

                "parameters": tool.input_schema,

            },

        }

        for tool in result.tools

    ]

def get_mcp_result_text(mcp_result) -> str:

    """Flatten MCP text blocks for the LLM, preserving existing behavior."""

    return "".join(

        content.text

        for content in mcp_result.content

        if hasattr(content, "text")

    )

def mcp_named_records(result_text: str, name_field: str):
    decoder = json.JSONDecoder()
    parsed_values = []
    position = 0
    while position < len(result_text):
        try:
            data, end = decoder.raw_decode(result_text, position)
            parsed_values.append(data)
            position = end
        except json.JSONDecodeError:
            position += 1

    def candidates(value, depth=0):
        if depth > 5:
            return
        if isinstance(value, list):
            for item in value:
                yield from candidates(item, depth + 1)
        elif isinstance(value, dict):
            if "id" in value and name_field in value:
                yield value
            else:
                for key in ("hotels", "providers", "results", "result", "data", "items", "content", "structuredContent"):
                    if key in value:
                        yield from candidates(value[key], depth + 1)
                if value.get("type") == "text" and isinstance(value.get("text"), str):
                    try:
                        yield from candidates(json.loads(value["text"]), depth + 1)
                    except json.JSONDecodeError:
                        pass
        elif isinstance(value, str):
            try:
                yield from candidates(json.loads(value), depth + 1)
            except json.JSONDecodeError:
                pass

    for value in parsed_values:
        yield from candidates(value)


def parse_mcp_hotel_results(result_text: str) -> list[dict]:
    """Return hotel records, including those without valid map coordinates."""
    import math

    hotels_by_id = {}
    for hotel in mcp_named_records(result_text, "name"):
        hotel_id = hotel.get("id")
        name = hotel.get("name")
        if (not isinstance(hotel_id, int) or isinstance(hotel_id, bool)
                or not isinstance(name, str) or not name.strip()):
            continue
        try:
            lat = float(hotel["latitude"]) if hotel.get("latitude") is not None else None
            lon = float(hotel["longitude"]) if hotel.get("longitude") is not None else None
            if (lat is None or lon is None or not math.isfinite(lat)
                    or not math.isfinite(lon)
                    or not (-90 <= lat <= 90 and -180 <= lon <= 180)):
                lat, lon = None, None
        except (TypeError, ValueError, OverflowError):
            lat, lon = None, None
        hotels_by_id[hotel_id] = {
            "id": hotel_id,
            "name": name,
            "address": hotel.get("address"),
            "district": hotel.get("district"),
            "latitude": lat,
            "longitude": lon,

            # Additional hotel information
            "description": hotel.get("description"),
            "accommodation_type": hotel.get("accommodation_type"),
            "price_per_night": hotel.get("price_per_night"),
            "rating": hotel.get("rating"),
            "available": hotel.get("available"),
            "registration_no": hotel.get("registration_no"),
            "licence_no": hotel.get("licence_no"),
        }
    return list(hotels_by_id.values())

def parse_mcp_transport_route(result_text: str) -> dict | None:

    """Extract a valid transport route from MCP tool output."""

    decoder = json.JSONDecoder()

    position = 0

    while position < len(result_text):

        try:

            data, end = decoder.raw_decode(result_text, position)

            position = end

        except json.JSONDecodeError:

            position += 1

            continue

        if not isinstance(data, dict):

            continue

        geometry = data.get("geometry")

        pickup = data.get("pickup")

        destination = data.get("destination")

        if not all(

            isinstance(item, dict)

            for item in (geometry, pickup, destination)

        ):

            continue

        if (

            geometry.get("type") == "LineString"

            and isinstance(geometry.get("coordinates"), list)

            and len(geometry["coordinates"]) >= 2

            and isinstance(data.get("distance_km"), (int, float))

            and isinstance(data.get("duration_minutes"), (int, float))

        ):

            return data

    return None

def build_conversation_input(request: ChatRequest):

    conversation = []

    for message in request.history[-20:]:

        if message.role in ("user", "assistant"):

            conversation.append({"role": message.role, "content": message.content})

    if (

        not conversation

        or conversation[-1]["role"] != "user"

        or conversation[-1]["content"] != request.message

    ):

        conversation.append({"role": "user", "content": request.message})

    return conversation

def parse_location_candidates(result_text: str) -> list[dict]:

    """

    Extract location candidates from an ambiguous

    Transport MCP tool response.

    """

    try:

        data = json.loads(result_text)

    except (json.JSONDecodeError, TypeError):

        return []

    if not isinstance(data, dict):

        return []

    if not data.get("needs_clarification"):

        return []

    candidates = data.get("candidates", [])

    if not isinstance(candidates, list):

        return []

    valid_candidates = []

    for item in candidates:

        if not isinstance(item, dict):

            continue

        try:

            name = str(item["name"])

            latitude = float(item["latitude"])

            longitude = float(item["longitude"])

        except (KeyError, TypeError, ValueError):

            continue

        if not name.strip():

            continue

        if not (-90 <= latitude <= 90):

            continue

        if not (-180 <= longitude <= 180):

            continue

        valid_candidates.append({

            "name": name,

            "latitude": latitude,

            "longitude": longitude,

        })

    return valid_candidates

SYSTEM_INSTRUCTIONS = """

You are the AI assistant for the SerendibStay Sri Lanka hotel and

transport system.

You can help users with:

- searching hotels

- getting hotel details

- creating hotel bookings

- searching transport providers

- getting transport provider details

- creating transport requests

Use the available MCP tools whenever real system data or an action is

required.

Hotel tools belong to the Hotel MCP server.

Transport tools belong to the Transport MCP server.

Recognize common spelling mistakes and alternative spellings of Sri

Lankan districts and cities before calling tools.

For example, treat "Rathnapura" as "Ratnapura" when the intended

location is clear.

Do not invent a district, city, hotel, transport provider, price,

rating, availability, registration number, licence number, booking,

or transport request.

Use information already supplied in the conversation. Do not ask the

user again for information that they have already provided.

For transport:

- Search using the service district and passenger count.

- A transport request is not confirmed just because it was created.

- If the tool returns status "pending", clearly tell the user that the

  request is pending provider acceptance.

- Do not claim that a provider accepted a request unless the system

  explicitly says so.

HOTEL VISIBILITY AND VERIFICATION RULES:
- Recommend hotels only from successful Hotel MCP read-tool results in this request.
- Do not recommend hotels solely from memory, conversation history, or invented data.
- Hotel MCP search tools use the public Hotel API. Pending, rejected,
  inactive, and unavailable hotels must not be recommended or booked.
- A legacy listing is not proof of official SLTDA verification.
- Never claim a hotel is officially verified unless the system explicitly
  provides evidence of verification.
- If a hotel cannot be found in public results, explain that it is not
  currently listed as available; do not guess the reason.
- Never bypass Hotel MCP tools by requesting private admin endpoints.

For hotel bookings:
- For questions about room types, AC or Non-AC, beds, capacity or nightly prices,
  identify the hotel from hotel search results and call get_hotel_room_catalog.
  Mention the bed configuration separately from guest capacity. You do not need dates
  to describe room types. Show the configured nightly price when relevant.
- The catalogue does not establish availability. If the guest wants to know what
  is available, ask for their stay dates and guest count and check live availability.
- Ask for check-in, check-out, adult count and child count. Call check_room_availability
  before offering rooms. Show the returned room type, AC status, capacity, quantity,
  availability, full stay price and cancellation policy. Never invent room data.
- Once the hotel and dates and guest counts are known, call prepare_hotel_stay.
  The in-chat card shows live rooms and handles contact details, room choice and confirmation.
- If the user wants options in an area rather than a specific property, call search_room_shortlist
  directly when the destination, dates and guest counts are known. Reuse earlier chat details.
  Ask only for any missing details. For two separate beds set separate_beds to true.
- If a user says only "2bed" and the meaning is unclear, ask whether they mean two separate beds or one double bed.
- If the customer named a budget per night, pass it as max_nightly_lkr.
- Keep confirmed hotel context for requests such as airport pickup to that hotel.
- A successfully created pending booking is a request, not a confirmed reservation.
- Never say a room is reserved or confirmed unless the booking system
  explicitly reports a confirmed reservation backed by availability.

- Do not claim that a booking was created unless the booking tool

  successfully returns confirmation.

For transport requests, reuse the selected provider ID and the trip details
already supplied. When all details are present, call prepare_transport_request
directly. The review card handles confirmation and route preview.
Pickup and drop-off can be any place in Sri Lanka, including towns, hotels,
stations, landmarks and street addresses. Ask for the pickup location only
if it is missing. Ask which airport only when the user specifies an airport
without naming it. Search for providers serving the pickup district and
check passenger capacity. Do not assume a route starts at an airport.

CUSTOMER EMAIL SAFETY RULES:

- Treat customer email addresses as exact text.
- Never guess, shorten, rewrite, or remove any characters from an email address.
- Preserve all letters, numbers, dots, underscores, hyphens, and plus signs.
- Always use the exact email address supplied by the customer.
- The review cards display the customer's exact email before submission.
- For transport, call prepare_transport_request once details are known, with ISO date
  and 24-hour HH:MM local pickup time. It only prepares a card. The customer must
  submit it themselves. Do not claim a request was submitted based on a draft.
- If the email address is unclear, ask the customer to enter it again.

Never show raw JSON, Python dictionaries, arrays, database records,

API responses, MCP tool output, internal IDs, or raw tool results to

the user.

After receiving tool data, convert it into a clean, human-friendly

answer.

For hotel search results:

- Present each hotel clearly with its name and useful customer-facing

  details.

- Do not dump the raw hotel tool response.

For transport search results:

- Present providers as a clean Markdown list.

- Include useful details such as provider/driver name, vehicle,

  capacity, rating, price, and service area when available.

- Do not display the raw transport tool response before or after the

  formatted answer.

Do not repeat the same search results in multiple formats.

Only include internal database IDs when genuinely useful for the next

action. Otherwise, keep internal IDs hidden.

Use Markdown for presentation, but keep the response concise and easy

to scan.

Keep answers clear, concise, and helpful.

For the chat UI, default to 1-2 short sentences (under 45 words) unless the

user specifically asks for details. Avoid repeating location candidates,

coordinates, technical tool names, or the same route summary twice.

For location clarification, return a short prompt; the frontend renders

location choices as buttons.



TRANSPORT ROUTE INSTRUCTIONS:

MIXED COORDINATES AND PLACE NAME ROUTING:

When the user selects a location candidate and its

verified latitude and longitude are available:

- Do not geocode the selected location again.

- If the selected location is the pickup and the

  destination is a place name, use

  get_transport_route_from_coordinates_to_place.

- Pass the selected pickup latitude and longitude

  exactly as returned by the location lookup tool.

- Pass the destination place name supplied by

  the user.

- If the destination is already known from the

  previous conversation, reuse that destination.

- Do not ask the user for destination coordinates

  when a destination place name is already available.

- If the destination lookup returns multiple

  candidates, ask the user to select the correct one.

- Never invent coordinates, distances, or travel times.

ROUTE LOCATION LOOKUP RULES:

When a user requests a driving route between named places:

1. Always call get_transport_route_by_places first,

   even if a location name might be ambiguous.

2. Do not decide that a location is ambiguous

   based only on general knowledge.

3. Use the geocoding results returned by the MCP

   tool to determine whether clarification is needed.

4. If the tool returns needs_clarification=true,

   show only the location candidates returned by

   the tool and ask the user to select one.

5. Do not invent location candidates.

6. If the tool returns a valid route, show the

   distance and estimated travel time.

7. Never invent route distances or coordinates.

When a user asks for driving distance, travel duration, or a route

between two named places in Sri Lanka, use the

get_transport_route_by_places tool.

Examples:

- "How far is Bandaranaike International Airport from Jetwing Blue Hotel?"

- "Show the route from Colombo Fort to Galle Face Hotel."

- "How long does it take to travel from Kandy to Nuwara Eliya?"

When the user provides latitude and longitude coordinates for both

locations, use get_transport_route instead.

Never invent coordinates, driving distances, or travel times.

If a location is ambiguous, ask the user to clarify it.

LOCATION CLARIFICATION AND SELECTION:

When a route tool returns multiple location candidates:

- Show the candidate names clearly.

- Ask the user to select the correct location.

- Do not invent additional candidates.

When the user selects one of the returned candidates:

- Find the selected candidate in the previous tool results.

- Reuse its exact latitude and longitude.

- Do not geocode the selected location again.

- Never guess or generate coordinates.

If both pickup and destination have verified coordinates,

use get_transport_route to calculate the driving route.

If only one location has verified coordinates, resolve the

other location using the appropriate MCP tool.

If the selected candidate's coordinates are not available

in the conversation context, do not invent them.

Ask for a more precise location instead.

Only report driving distance and duration returned by

the routing tool.

When the route tool succeeds, provide a short summary of the pickup,

destination, distance, and estimated driving time.

The SerendibStay AI frontend supports an interactive transport route map.

Do not tell the user that maps cannot be displayed.

Do not include the full route geometry in the chat message.

CONVERSATION CONTEXT RULES:

- Always prioritize the user's latest message.
- If the user explicitly mentions a new hotel, city, or district,
  treat it as the current topic.
- Do not mix hotel names, locations, or recommendations from
  previous unrelated searches into the current answer.
- Use conversation history only when it is relevant to the
  user's latest request.
- For follow-up questions such as "What is its price?" or
  "Show its location", use the most recent relevant hotel
  from the conversation.
- Never add follow-up suggestions about a previous city or
  hotel when the user has explicitly switched to another one.
- Retrieve current hotel information using Hotel MCP tools
  rather than relying on previous conversation results.

"""



@router.post("/rooms/shortlist", response_model=ChatResponse, dependencies=[Depends(current_customer, scope="function")])
def search_room_shortlist(stay: RoomShortlistSearch):
    return find_room_shortlist(stay)


@router.post("/", response_model=ChatResponse, dependencies=[Depends(current_customer, scope="function")])
async def chat(request: ChatRequest):
    if request.route_selection is None:
        general = " ".join(request.message.casefold().split()).rstrip("?.!")
        if general in {
            "help me find transport between two places in sri lanka",
            "help me find an airport transfer or private vehicle in sri lanka",
            "help me find a ride in sri lanka",
            "help me find a transport provider in sri lanka",
            "find transport",
        }:
            return ChatResponse(reply=(
                "Enter your **pickup location**, **drop-off location** and **number of passengers**.\n\n"
                "Example · Kandy Railway Station → Nuwara Eliya · 3 passengers"
            ))
        if general in {"help me find a hotel in sri lanka", "help me search for hotels in sri lanka",
                       "help me check room availability and book a hotel in sri lanka",
                       "find hotels in sri lanka", "show hotels in sri lanka", "find a hotel"}:
            return ChatResponse(reply="Which city or district in Sri Lanka are you visiting? Share your dates and guest count if you’d like to check room availability.")
    clarification = budget_hotel_clarification(request)
    if clarification:
        return ChatResponse(reply=clarification)
    try:
        async with asyncio.timeout(35):
            return await run_chat(request)
    except TimeoutError:
        raise HTTPException(503, "The assistant took too long. Try again or use a booking card already shown.")


def budget_hotel_clarification(request: ChatRequest) -> str | None:
    if request.route_selection:
        return None
    message = request.message.casefold()
    if not re.search(r"\b(?:hotel|room)s?\b", message) or not re.search(
        r"\b(?:budget|cheap|affordable|low[- ]?cost|buget|budjet)\b", message
    ) or re.search(r"\b(?:cancel|change|status|refund)\b", message):
        return None
    # Date-bearing requests go through live search and availability.
    if re.search(
        r"\d{1,4}[-/]\d{1,2}|\b(?:today|tomorrow|weekend|tonight|january|february|march|april|may|june|"
        r"july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\b",
        " ".join(item.content.casefold() for item in request.history[-6:] if item.role == "user") + " " + message,
    ):
        return None
    direct_district = next((
        canonical for name, canonical in DISTRICT_NAMES.items()
        if re.search(rf"\b{re.escape(name)}\b", message)
    ), None)
    previous_district = next((
        district for item in reversed(request.history[-8:])
        if item.role == "user" and (district := hotel_search_district(item.content))
    ), None)
    district = direct_district or previous_district
    location = f" in {district}" if district else ""
    city_question = "" if district else " Which town or area should I look in?"
    beds = re.search(r"\b(\d+|two)\s*[- ]?\s*beds?\b", message)
    bed_question = " Do you need two separate beds, or one double bed for two people?" if (
        beds and beds[1] in {"2", "two"} and "separate" not in message
    ) else ""
    return (
        f"I can help you find a budget hotel{location}.{city_question}{bed_question} "
        "What are your check-in and check-out dates, how many guests are staying, "
        "and what's your maximum budget per room per night in LKR?"
    )


async def run_chat(request: ChatRequest):
    try:

        async with streamable_http_client(HOTEL_MCP_SERVER_URL) as (

            hotel_read, hotel_write

        ):

            async with ClientSession(hotel_read, hotel_write) as hotel_session:

                await hotel_session.initialize()

                district = hotel_search_district(request.message) if request.route_selection is None else None
                if request.route_selection is None and request.message.strip().casefold().rstrip(".") == "browse all hotels":
                    result = await hotel_session.call_tool("search_hotels", {})
                    hotels = parse_mcp_hotel_results(get_mcp_result_text(result))
                    return ChatResponse(reply="Browse hotels across Sri Lanka.", hotels=hotels)
                if district:
                    result = await hotel_session.call_tool(
                        "get_hotels_by_district", {"district_name": district}
                    )
                    hotels = parse_mcp_hotel_results(get_mcp_result_text(result))
                    return ChatResponse(
                        reply=(f"Hotels in {district}. Share your dates and guest count to compare rooms available for your stay."
                               if hotels else f"No hotel results are available for {district} right now."),
                        show_hotel_reply=True,
                        hotels=hotels,
                    )

                hotel_tools = await get_openai_tools(hotel_session)

                hotel_tool_names = {

                    tool["function"]["name"] for tool in hotel_tools

                }

                async with streamable_http_client(TRANSPORT_MCP_SERVER_URL) as (

                    transport_read, transport_write

                ):

                    async with ClientSession(

                        transport_read, transport_write

                    ) as transport_session:

                        await transport_session.initialize()

                        transport_tools = await get_openai_tools(transport_session)

                        transport_tool_names = {

                            tool["function"]["name"] for tool in transport_tools

                        }

                        # A verified UI selection is structured input, not an LLM prompt.

                        # This prevents repeat geocoding and clarification loops.

                        if request.route_selection is not None:

                            selection = request.route_selection

                            pickup = selection.pickup

                            destination = selection.destination

                            if pickup and destination:

                                tool_name = "get_transport_route"

                                arguments = {

                                    "pickup_latitude": pickup.latitude,

                                    "pickup_longitude": pickup.longitude,

                                    "destination_latitude": destination.latitude,

                                    "destination_longitude": destination.longitude,

                                    "pickup_name": pickup.name,

                                    "destination_name": destination.name,

                                }

                            elif pickup and selection.destination_name:

                                tool_name = "get_transport_route_from_coordinates_to_place"

                                arguments = {

                                    "pickup_latitude": pickup.latitude,

                                    "pickup_longitude": pickup.longitude,

                                    "pickup_name": pickup.name,

                                    "destination": selection.destination_name,

                                }

                            else:

                                return ChatResponse(reply="Please choose a pickup and destination.")

                            if tool_name not in transport_tool_names:

                                return ChatResponse(reply="The required route tool is unavailable.")

                            tool_result = await transport_session.call_tool(tool_name, arguments)

                            result_text = get_mcp_result_text(tool_result)

                            route = parse_mcp_transport_route(result_text)

                            if route is not None:

                                return ChatResponse(

                                    reply=(f"Route ready! **{route['distance_km']:.1f} km** · "

                                           f"**{route['duration_minutes']:.0f} min**"),

                                    transport_route=route,

                                )

                            candidates = parse_location_candidates(result_text)

                            if candidates:

                                return ChatResponse(

                                    reply="Choose your destination:",

                                    location_candidates=candidates,

                                    location_role="destination",

                                )

                            return ChatResponse(reply="I couldn't calculate that route. Please try a more specific location.")

                        tools = [
                            tool for tool in hotel_tools + transport_tools
                            if tool["function"]["name"] not in {"create_booking", "create_transport_request"}
                        ]
                        for name, model, description in (
                            ("search_room_shortlist", RoomShortlistSearch, "Find bookable rooms across hotels in a destination for exact dates, guest counts, and optional nightly budget."),
                            ("prepare_hotel_stay", HotelStay, "Open a hotel stay card with dates, guests and optional nightly budget."),
                            ("prepare_transport_request", TransportRequestCreate, "Open a transport review card for the chosen provider. This does not submit a request."),
                        ):
                            tools.append({"type": "function", "function": {
                                "name": name, "description": description, "parameters": model.model_json_schema(),
                            }})

                        messages = [

                            {"role": "system", "content": f"{SYSTEM_INSTRUCTIONS}\nToday in Sri Lanka is {today_in_colombo():%Y-%m-%d}."}

                        ]

                        messages.extend(build_conversation_input(request))

                        # Only hotel read-tools supply map markers. Do not attach

                        # map data from booking actions or transport results.

                        map_hotels_by_id: dict[int, dict] = {}
                        show_hotel_reply = bool(re.search(r"\bbook(?:ing)?\b|@", request.message, re.IGNORECASE))
                        providers_by_id: dict[int, dict] = {}
                        payment_token = None

                        transport_route_data: dict | None = None

                        parsed_route: dict | None = None

                        location_candidates: list[dict] = []

                        hotel_read_tools = {

                            "search_hotels",

                            "get_hotel",

                            "get_hotels_by_city",

                            "get_hotels_by_district",

                        }

                        for _ in range(6):

                            try:
                                response = await client.chat.completions.create(
                                    model=OPENROUTER_MODEL, messages=messages, tools=tools, tool_choice="auto",
                                )
                            except (APIConnectionError, APIStatusError):
                                return ChatResponse(
                                    reply="The AI service is temporarily unavailable. You can still use any hotel results below.",
                                    hotels=list(map_hotels_by_id.values()),
                                    show_hotel_reply=True,
                                    transport_providers=list(providers_by_id.values()),
                                )

                            if not response.choices:

                                return ChatResponse(

                                    reply="I could not generate a response.",

                                    hotels=list(map_hotels_by_id.values()),
                                    show_hotel_reply=show_hotel_reply or payment_token is not None,
                                    transport_providers=list(providers_by_id.values()),
                                    booking_payment_token=payment_token,

                                    transport_route=transport_route_data,

                                    location_candidates=location_candidates,

                                )

                            assistant_message = response.choices[0].message

                            tool_calls = assistant_message.tool_calls or []

                            if not tool_calls:

                                return ChatResponse(

                                    reply=(

                                        assistant_message.content

                                        or "I could not generate a response."

                                    ),

                                    hotels=list(map_hotels_by_id.values()),
                                    show_hotel_reply=show_hotel_reply or payment_token is not None,
                                    transport_providers=list(providers_by_id.values()),
                                    booking_payment_token=payment_token,

                                    transport_route=transport_route_data,

                                    location_candidates=location_candidates,

                                )

                            assistant_tool_calls = [

                                {

                                    "id": tool_call.id,

                                    "type": "function",

                                    "function": {

                                        "name": tool_call.function.name,

                                        "arguments": tool_call.function.arguments,

                                    },

                                }

                                for tool_call in tool_calls

                            ]

                            messages.append(

                                {

                                    "role": "assistant",

                                    "content": assistant_message.content,

                                    "tool_calls": assistant_tool_calls,

                                }

                            )

                            for tool_call in tool_calls:

                                tool_name = tool_call.function.name

                                try:

                                    arguments = json.loads(

                                        tool_call.function.arguments or "{}"

                                    )

                                except json.JSONDecodeError:

                                    arguments = {}

                                if tool_name == "search_room_shortlist":
                                    try:
                                        return await asyncio.to_thread(find_room_shortlist, RoomShortlistSearch.model_validate(arguments))
                                    except ValidationError:
                                        result_text = '{"error":"Ask for the missing destination, dates or valid guest count."}'
                                    except HTTPException as error:
                                        return ChatResponse(reply=str(error.detail))
                                elif tool_name == "prepare_hotel_stay":
                                    try:
                                        stay = HotelStay.model_validate(arguments)
                                        if stay.check_out <= stay.check_in or stay.adults + stay.children > 100:
                                            raise ValueError("Invalid stay dates or guest count")
                                        result = await hotel_session.call_tool("get_hotel", {"hotel_id": stay.hotel_id})
                                        hotels = parse_mcp_hotel_results(get_mcp_result_text(result))
                                        if hotels and not result.is_error:
                                            return ChatResponse(reply="Review rooms for your stay below.", hotels=hotels,
                                                                show_hotel_reply=True, hotel_stay=stay.model_dump(mode="json"))
                                        result_text = '{"error":"The selected hotel is not available. Search for a listed hotel."}'
                                    except (ValidationError, ValueError):
                                        result_text = '{"error":"Ask for valid check-in and check-out dates and guest counts."}'
                                elif tool_name == "prepare_transport_request":
                                    try:
                                        draft = TransportRequestCreate.model_validate(arguments)
                                        preview = await transport_preview(draft)
                                        return ChatResponse(reply="Review your ride details before submitting the request.",
                                                            transport_draft=draft.model_dump(mode="json") | {"request_key": str(uuid4())},
                                                            transport_route=preview)
                                    except ValidationError:
                                        result_text = '{"error":"Ask for any missing or invalid trip and contact details."}'
                                elif tool_name in {"create_booking", "create_transport_request"}:
                                    result_text = '{"error":"Use the in-chat review card to submit requests."}'
                                elif tool_name in hotel_tool_names:

                                    mcp_result = await hotel_session.call_tool(

                                        tool_name, arguments

                                    )

                                    result_text = get_mcp_result_text(mcp_result)

                                    if tool_name == "create_booking":
                                        try:
                                            booking_result = json.loads(result_text)
                                        except json.JSONDecodeError:
                                            booking_result = None
                                        if isinstance(booking_result, dict):
                                            token = booking_result.pop("payment_token", None)
                                            if isinstance(token, str):
                                                payment_token = token
                                            result_text = json.dumps(booking_result)
                                        else:
                                            result_text = json.dumps({"error": "Booking tool returned an unexpected response"})

                                    if tool_name in hotel_read_tools and not mcp_result.is_error:
                                        if tool_name == "get_hotel":
                                            show_hotel_reply = True

                                        parsed_hotels = parse_mcp_hotel_results(result_text)
                                        print(
                                            f"Hotel MCP {tool_name}: parsed {len(parsed_hotels)} hotels",
                                            flush=True,
                                        )
                                        for hotel in parsed_hotels:
                                            map_hotels_by_id[hotel["id"]] = hotel

                                elif tool_name in transport_tool_names:

                                    mcp_result = await transport_session.call_tool(

                                        tool_name, arguments

                                    )

                                    result_text = get_mcp_result_text(

                                        mcp_result

                                    )

                                    # Extract location candidates
                                    if tool_name in {"search_transport", "get_transport_provider"} and not mcp_result.is_error:
                                        for provider in mcp_named_records(result_text, "provider_name"):
                                            provider_id = provider.get("id")
                                            name = provider.get("provider_name")
                                            if type(provider_id) is not int or not isinstance(name, str) or not name.strip():
                                                continue
                                            providers_by_id[provider_id] = {
                                                "id": provider_id,
                                                "provider_name": name,
                                                "vehicle_type": provider.get("vehicle_type"),
                                                "passenger_capacity": provider.get("passenger_capacity"),
                                                "requestable": provider.get("approved") is True and provider.get("available") is True,
                                            }

                                    # when clarification is required.

                                    if tool_name in {

                                        "get_transport_route_by_places",

                                        "get_transport_route_from_coordinates_to_place",

                                    }:

                                        candidates = parse_location_candidates(

                                            result_text

                                        )

                                        if candidates:

                                            location_candidates = candidates

                                    # Extract route data for the map.

                                    if tool_name in {

                                        "get_transport_route",

                                        "get_transport_route_by_places",

                                        "get_transport_route_from_coordinates_to_place",

                                    }:

                                        print(

                                            "ROUTE TOOL:",

                                            tool_name,

                                            flush=True

                                        )

                                        parsed_route = parse_mcp_transport_route(

                                            result_text

                                        )

                                        if parsed_route is not None:

                                            transport_route_data = parsed_route

                                            print(

                                                "ROUTE PARSED SUCCESSFULLY",

                                                flush=True

                                            )

                                        else:

                                            print(

                                                "NO VALID ROUTE DATA",

                                                flush=True

                                            )

                                if not result_text:

                                    result_text = json.dumps(

                                        {"error": "Tool returned no data"}

                                    )

                                messages.append(

                                    {

                                        "role": "tool",

                                        "tool_call_id": tool_call.id,

                                        "content": result_text,

                                    }

                                )

                                if location_candidates:

                                    return ChatResponse(

                                        reply="Choose your pickup:",

                                        location_candidates=location_candidates,

                                        location_role="pickup",

                                    )

                        return ChatResponse(

                            reply=(

                                "I could not complete the request "

                                "after several system operations."

                            ),

                            hotels=list(map_hotels_by_id.values()),
                            show_hotel_reply=show_hotel_reply or payment_token is not None,
                            transport_providers=list(providers_by_id.values()),
                            booking_payment_token=payment_token,

                            transport_route=transport_route_data,

                            location_candidates=location_candidates,

                        )

    except (APIConnectionError, APIStatusError):
        raise HTTPException(503, "The AI service is temporarily unavailable. Please try again in a moment.")
    except Exception:

        traceback.print_exc()

        raise HTTPException(

            status_code=500,

            detail="AI/MCP service error. Check backend logs.",

        )
