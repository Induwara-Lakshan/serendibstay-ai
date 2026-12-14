from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from contextlib import asynccontextmanager

from database import engine
from models import Booking, HotelStaff, HotelStaffInvite, RoomType, RoomSetup, RoomBlock, RoomAudit, ChatCustomer, SavedChat
from sqlalchemy import inspect, text
from pathlib import Path
from routers.rooms import router as room_router
from routers.chat_history import router as history_router
from routers.hotel_staff import router as hotel_staff_router


from routers.payhere import router as payhere_router

from routers.hotels import router as hotels_router
from routers.bookings import router as bookings_router
from routers.chat import router as chat_router
from routers.transport import router as transport_router
from routers.transport_routes import router as transport_routes_router

from routers.directions import router as directions_router

@asynccontextmanager
async def lifespan(app: FastAPI):
    HotelStaff.__table__.create(bind=engine, checkfirst=True)
    HotelStaffInvite.__table__.create(bind=engine, checkfirst=True)
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(125184321)"))
        for model in (RoomType, RoomSetup, RoomBlock, RoomAudit, ChatCustomer, SavedChat):
            model.__table__.create(bind=connection, checkfirst=True)
        customer_columns = {column["name"] for column in inspect(connection).get_columns("chat_customers")}
        if "session_version" not in customer_columns:
            connection.execute(text("""
                ALTER TABLE chat_customers
                ADD COLUMN recovery_email VARCHAR(254),
                ADD COLUMN pending_email VARCHAR(254),
                ADD COLUMN verify_digest VARCHAR(64) UNIQUE,
                ADD COLUMN verify_expires TIMESTAMPTZ,
                ADD COLUMN reset_digest VARCHAR(64) UNIQUE,
                ADD COLUMN reset_expires TIMESTAMPTZ,
                ADD COLUMN session_version INTEGER NOT NULL DEFAULT 0
            """))
        columns = {column["name"] for column in inspect(connection).get_columns("bookings")}
        if not (set(Booking.__table__.columns.keys()) - {"request_key"}).issubset(columns):
            migration = Path(__file__).with_name("migrations") / "add_room_inventory.sql"
            connection.execute(text(migration.read_text(encoding="utf-8")))
        for table in ("bookings", "transport_requests"):
            connection.execute(text(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS request_key VARCHAR(36)"))
            connection.execute(text(f"CREATE UNIQUE INDEX IF NOT EXISTS {table}_request_key_idx ON {table} (request_key)"))
    yield


app = FastAPI(
    title="Sri Lanka Hotel API",  
    description="REST API for searching and booking hotels in Sri Lanka",
    version="1.0.0",
    lifespan=lifespan,
)

# Allow React frontend to communicate with FastAPI
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:5174",
    "http://127.0.0.1:5174",
    "http://localhost:5175",
    "http://127.0.0.1:5175",
],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(hotels_router)
app.include_router(bookings_router)
app.include_router(hotel_staff_router)
app.include_router(room_router)
app.include_router(history_router)
app.include_router(chat_router)
app.include_router(transport_router)
app.include_router(transport_routes_router)

app.include_router(directions_router)

app.include_router(payhere_router)


@app.get("/")
def root():
    return {
        "message": "Sri Lanka Hotel API is running"
    }
