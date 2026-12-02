from collections import defaultdict
from datetime import date, datetime, timezone
from decimal import Decimal
import json
from typing import Literal
from urllib.parse import urlsplit

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from booking_dates import today_in_colombo
from database import get_db
from models import Booking, Hotel, HotelStaff, Payment, RoomAudit, RoomBlock, RoomSetup, RoomType
from routers.hotel_staff import get_current_hotel_staff
from routers.transport import get_current_admin


router = APIRouter(prefix="/rooms", tags=["Room Inventory"])


def validate_stay(start: date, end: date):
    if start < today_in_colombo() or not 1 <= (end - start).days <= 30:
        raise HTTPException(422, "Choose a stay of 1 to 30 nights starting today or later.")


def lock_hotel(db: Session, hotel_id: int):
    hotel = db.query(Hotel).filter_by(id=hotel_id).populate_existing().with_for_update().first()
    if hotel is None:
        raise HTTPException(404, "Hotel not found")
    return hotel


def online(hotel: Hotel, setup: RoomSetup | None):
    return (hotel.is_active and hotel.available
            and hotel.verification_status in ("legacy", "verified")
            and setup is not None and setup.status == "approved")


def reserved_peak(db: Session, room_id: int, start: date, end: date | None = None):
    payment_pending = db.query(Payment.id).filter(
        Payment.booking_id == Booking.id, Payment.status == "pending",
    ).exists()
    bookings = db.query(Booking.check_in, Booking.check_out, Booking.room_quantity).filter(
        Booking.room_type_id == room_id, Booking.check_out > start,
        or_(Booking.status.in_(("paid", "confirmed")),
            and_(Booking.status == "approved", or_(Booking.hold_expires_at > datetime.now(timezone.utc), payment_pending))),
    )
    blocks = db.query(RoomBlock.start_date, RoomBlock.end_date, RoomBlock.quantity).filter(
        RoomBlock.room_type_id == room_id, RoomBlock.end_date > start,
    )
    if end is not None:
        bookings = bookings.filter(Booking.check_in < end)
        blocks = blocks.filter(RoomBlock.start_date < end)
    changes = defaultdict(int)
    for first, last, quantity in [*bookings.all(), *blocks.all()]:
        changes[max(start, first)] += quantity
        changes[min(last, end) if end else last] -= quantity
    occupied = peak = 0
    for day in sorted(changes):
        occupied += changes[day]
        peak = max(peak, occupied)
    return peak


def room_for_hotel(db: Session, hotel_id: int, room_id: int):
    room = db.query(RoomType).filter_by(hotel_id=hotel_id, id=room_id).first()
    if room is None:
        raise HTTPException(404, "Room type not found")
    return room


class RoomDetails(BaseModel):
    name: str = Field(min_length=1, max_length=100, pattern=r"\S")
    air_conditioned: bool
    capacity: int = Field(ge=1, le=20)
    beds: str = Field(min_length=1, max_length=150, pattern=r"\S")
    amenities: str = Field(default="", max_length=300)
    photo_url: str | None = Field(default=None, max_length=500)
    nightly_lkr: Decimal = Field(gt=0, max_digits=10, decimal_places=2)
    stock: int = Field(ge=1, le=1000)
    active: bool = True

    @field_validator("photo_url")
    @classmethod
    def validate_photo(cls, value):
        if value is None:
            return value
        url = urlsplit(value)
        if url.scheme != "https" or not url.hostname or url.username or url.password:
            raise ValueError("Enter an HTTPS photo URL")
        return value


class BlockDetails(BaseModel):
    start_date: date
    end_date: date
    quantity: int = Field(ge=1, le=1000)
    reason: Literal["phone", "whatsapp", "walk_in", "maintenance", "other"]


class SubmitSetup(BaseModel):
    policy: str = Field(min_length=1, max_length=1000, pattern=r"\S")


class ReviewSetup(BaseModel):
    decision: Literal["approved", "changes_requested", "paused"]
    note: str = Field(default="", max_length=500)


def room_data(room):
    return {key: getattr(room, key) for key in RoomDetails.model_fields} | {"id": room.id}


def public_room(room):
    data = room_data(room)
    del data["stock"], data["active"]
    return data | {"nightly_lkr": str(room.nightly_lkr)}


def listed_rooms(db, hotel_id):
    return db.query(RoomType).filter_by(hotel_id=hotel_id, active=True).order_by(RoomType.nightly_lkr, RoomType.id)


@router.get("/catalog/{hotel_id}")
def room_catalog(hotel_id: int, db: Session = Depends(get_db)):
    hotel = db.get(Hotel, hotel_id)
    if hotel is None:
        raise HTTPException(404, "Hotel not found")
    setup = db.get(RoomSetup, hotel_id)
    if not online(hotel, setup):
        return {"status": "not_open", "hotel_name": hotel.name, "rooms": []}
    return {"status": "open", "hotel_name": hotel.name, "policy": setup.policy,
            "rooms": [public_room(room) for room in listed_rooms(db, hotel_id)]}


def audit(db, hotel_id, actor, action, **details):
    db.add(RoomAudit(hotel_id=hotel_id, actor=actor, action=action,
                     details=json.dumps(details, default=str)))


@router.get("/availability/{hotel_id}")
def availability(hotel_id: int, check_in: date, check_out: date, adults: int = 1,
                 children: int = 0, db: Session = Depends(get_db)):
    validate_stay(check_in, check_out)
    if adults < 1 or children < 0 or adults + children > 100:
        raise HTTPException(422, "Enter a valid guest count.")
    hotel = db.get(Hotel, hotel_id)
    if hotel is None:
        raise HTTPException(404, "Hotel not found")
    setup = db.get(RoomSetup, hotel_id)
    if not online(hotel, setup):
        return {"status": "not_open", "rooms": []}
    options = []
    for room in listed_rooms(db, hotel_id):
        quantity = (adults + children + room.capacity - 1) // room.capacity
        left = max(0, room.stock - reserved_peak(db, room.id, check_in, check_out))
        options.append(public_room(room) | {
            "rooms_left": left, "recommended_quantity": quantity,
            "total_lkr": str(room.nightly_lkr * quantity * (check_out - check_in).days),
        })
    return {"status": "open", "policy": setup.policy, "rooms": options}


@router.get("/staff")
def staff_inventory(staff: HotelStaff = Depends(get_current_hotel_staff), db: Session = Depends(get_db)):
    setup = db.get(RoomSetup, staff.hotel_id)
    rooms = db.query(RoomType).filter_by(hotel_id=staff.hotel_id).order_by(RoomType.id).all()
    blocks = db.query(RoomBlock).join(RoomType).filter(
        RoomType.hotel_id == staff.hotel_id, RoomBlock.end_date > today_in_colombo(),
    ).order_by(RoomBlock.start_date).all()
    return {"status": setup.status if setup else "draft", "policy": setup.policy if setup else "",
            "review_note": setup.review_note if setup else "", "rooms": [room_data(room) for room in rooms],
            "blocks": blocks}


@router.post("/staff/types", status_code=201)
@router.put("/staff/types/{room_id}")
def save_room(data: RoomDetails, room_id: int | None = None,
              staff: HotelStaff = Depends(get_current_hotel_staff), db: Session = Depends(get_db)):
    lock_hotel(db, staff.hotel_id)
    setup = db.get(RoomSetup, staff.hotel_id)
    if setup and setup.status == "submitted":
        raise HTTPException(409, "Room details are awaiting review.")
    values = data.model_dump()
    if room_id is None:
        room = RoomType(hotel_id=staff.hotel_id, **values)
        db.add(room)
    else:
        room = room_for_hotel(db, staff.hotel_id, room_id)
        if data.stock < reserved_peak(db, room.id, today_in_colombo()):
            raise HTTPException(409, "Stock cannot be reduced below existing reservations and blocks.")
        before = room_data(room)
        for key, value in values.items():
            setattr(room, key, value)
        values = {key: {"from": before[key], "to": value} for key, value in values.items() if before[key] != value}
    db.flush()
    audit(db, staff.hotel_id, staff.email, "room_updated" if room_id else "room_added", room_id=room.id, fields=values)
    db.commit()
    return room_data(room)


@router.post("/staff/types/{room_id}/blocks", status_code=201)
def add_block(room_id: int, data: BlockDetails, staff: HotelStaff = Depends(get_current_hotel_staff),
              db: Session = Depends(get_db)):
    if data.start_date < today_in_colombo() or not 1 <= (data.end_date - data.start_date).days <= 366:
        raise HTTPException(422, "Choose a future block of 1 to 366 nights.")
    lock_hotel(db, staff.hotel_id)
    room = room_for_hotel(db, staff.hotel_id, room_id)
    if data.quantity + reserved_peak(db, room.id, data.start_date, data.end_date) > room.stock:
        raise HTTPException(409, "There are not enough unreserved rooms for this block.")
    block = RoomBlock(room_type_id=room.id, **data.model_dump())
    db.add(block)
    db.flush()
    audit(db, staff.hotel_id, staff.email, "block_added", block_id=block.id, **data.model_dump())
    db.commit()
    return {"id": block.id}


@router.delete("/staff/blocks/{block_id}")
def remove_block(block_id: int, staff: HotelStaff = Depends(get_current_hotel_staff), db: Session = Depends(get_db)):
    lock_hotel(db, staff.hotel_id)
    block = db.query(RoomBlock).join(RoomType).filter(
        RoomType.hotel_id == staff.hotel_id, RoomBlock.id == block_id,
    ).first()
    if block is None:
        raise HTTPException(404, "Room block not found")
    audit(db, staff.hotel_id, staff.email, "block_removed", block_id=block.id, room_id=block.room_type_id)
    db.delete(block)
    db.commit()
    return {"removed": True}


@router.post("/staff/submit")
def submit_setup(data: SubmitSetup, staff: HotelStaff = Depends(get_current_hotel_staff),
                 db: Session = Depends(get_db)):
    lock_hotel(db, staff.hotel_id)
    setup = db.get(RoomSetup, staff.hotel_id)
    if setup and setup.status in ("approved", "submitted"):
        raise HTTPException(409, "This setup has already been submitted.")
    if not db.query(RoomType.id).filter_by(hotel_id=staff.hotel_id, active=True).first():
        raise HTTPException(422, "Add at least one active room type before submitting.")
    if setup is None:
        setup = RoomSetup(hotel_id=staff.hotel_id)
        db.add(setup)
    setup.policy = data.policy.strip()
    setup.status = "submitted"
    audit(db, staff.hotel_id, staff.email, "setup_submitted", policy=setup.policy)
    db.commit()
    return {"status": setup.status}


@router.get("/admin", dependencies=[Depends(get_current_admin)])
def review_queue(db: Session = Depends(get_db)):
    rows = db.query(RoomSetup, Hotel.name).join(Hotel).order_by(RoomSetup.hotel_id).all()
    return [{"hotel_id": setup.hotel_id, "hotel_name": name, "status": setup.status,
             "policy": setup.policy, "review_note": setup.review_note} for setup, name in rows]


@router.get("/admin/{hotel_id}", dependencies=[Depends(get_current_admin)])
def review_details(hotel_id: int, db: Session = Depends(get_db)):
    rooms = db.query(RoomType).filter_by(hotel_id=hotel_id).order_by(RoomType.id)
    history = db.query(RoomAudit).filter_by(hotel_id=hotel_id).order_by(RoomAudit.id.desc()).limit(100)
    return {"rooms": [room_data(room) for room in rooms], "history": history.all()}


@router.post("/admin/{hotel_id}/review")
def review_setup(hotel_id: int, data: ReviewSetup, admin: dict = Depends(get_current_admin),
                 db: Session = Depends(get_db)):
    hotel = lock_hotel(db, hotel_id)
    setup = db.get(RoomSetup, hotel_id)
    allowed = {"submitted": {"approved", "changes_requested"}, "approved": {"paused"}}
    if setup is None or data.decision not in allowed.get(setup.status, set()):
        raise HTTPException(409, "This setup is no longer in a reviewable state.")
    if data.decision != "approved" and not data.note.strip():
        raise HTTPException(422, "Enter a note for hotel staff.")
    if data.decision == "approved" and (not hotel.is_active or hotel.verification_status not in ("legacy", "verified")):
        raise HTTPException(409, "Activate and verify the hotel before approving its room setup.")
    setup.status = data.decision
    setup.review_note = data.note.strip()
    audit(db, hotel_id, str(admin.get("sub", "platform_admin")), data.decision, note=setup.review_note)
    db.commit()
    return {"status": setup.status}
