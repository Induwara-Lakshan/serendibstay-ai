from datetime import date, datetime, time, timedelta, timezone
from decimal import Decimal
import logging
import os
from urllib.parse import urlencode, urlsplit
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException
from jose import JWTError, jwt
from pydantic import BaseModel, Field
from sqlalchemy import case
from sqlalchemy.orm import Session

from booking_dates import COLOMBO, today_in_colombo
from database import get_db
from email_service import send_booking_payment_email
from models import Booking, Hotel, HotelStaff, Payment, RoomSetup
from request_idempotency import replay_request
from routers.hotel_staff import get_current_hotel_staff
from routers.rooms import lock_hotel, online, reserved_peak, room_for_hotel, validate_stay
from schemas import BookingCreate, BookingResponse


router = APIRouter(
    prefix="/bookings",
    tags=["Bookings"],
)

PUBLIC_VERIFICATION_STATUSES = ("legacy", "verified")
PAYMENT_AUDIENCE = "serendibstay-booking-payment"
logger = logging.getLogger(__name__)


def active_hold(booking: Booking) -> bool:
    expiry = booking.hold_expires_at
    return booking.room_type_id is None or (
        expiry is not None and expiry.replace(tzinfo=expiry.tzinfo or timezone.utc) > datetime.now(timezone.utc)
    )


def booking_payment_token(booking_id: int, check_in: date | None = None) -> str:
    expires_at = datetime.now(timezone.utc) + timedelta(days=30)
    if check_in is not None:
        expires_at = max(expires_at, datetime.combine(
            check_in + timedelta(days=1), time.min, tzinfo=COLOMBO
        ))
    return jwt.encode({
        "sub": str(booking_id),
        "aud": PAYMENT_AUDIENCE,
        "exp": expires_at,
    }, os.environ["JWT_SECRET_KEY"], algorithm="HS256")


def booking_from_payment_token(token: str, db: Session, *, lock: bool = False) -> Booking:
    try:
        claims = jwt.decode(token, os.environ["JWT_SECRET_KEY"], algorithms=["HS256"],
                            audience=PAYMENT_AUDIENCE, options={"require_exp": True, "require_aud": True})
        booking_id = int(claims["sub"])
    except (JWTError, KeyError, ValueError, TypeError):
        raise HTTPException(status_code=404, detail="Booking payment link is invalid or expired")
    query = db.query(Booking).filter(Booking.id == booking_id)
    booking = (query.with_for_update() if lock else query).first()
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found")
    return booking


class BookingApproval(BaseModel):
    total_lkr: Decimal = Field(gt=0, max_digits=12, decimal_places=2)


def is_test_email(email: str) -> bool:
    domain = email.rpartition("@")[2].casefold()
    return domain in {"example.com", "example.net", "example.org"} or domain.endswith((".test", ".invalid", ".localhost"))


def email_recipient_hint(email: str) -> str:
    local, _, domain = email.rpartition("@")
    if not local or not domain:
        return "Invalid email address"
    suffix = local[-4:] if len(local) > 7 else ""
    return f"{local[:2]}***{suffix}@{domain}"


def send_approved_booking_email(booking: Booking, hotel_name: str, token: str) -> str:
    if is_test_email(booking.customer_email):
        return "test_recipient"
    try:
        configured_url = os.getenv("BOOKING_PAYMENT_FRONTEND_URL") or os.getenv("PAYHERE_RETURN_URL", "")
        url = urlsplit(configured_url.strip())
        if url.scheme not in {"http", "https"} or not url.hostname or url.username or url.password:
            return "unavailable"
        is_local = url.hostname in {"localhost", "127.0.0.1", "::1"}
        if not is_local and url.scheme != "https":
            return "unavailable"
        payment_url = url._replace(query="", fragment=urlencode({"booking_payment": token})).geturl()
        send_booking_payment_email(
            booking.customer_email, booking.id, hotel_name,
            booking.check_in, booking.check_out, booking.approved_total_lkr, payment_url,
        )
        return "sent_local_link" if is_local else "sent"
    except Exception as error:
        # Recipient addresses and payment links must stay out of logs.
        logger.warning("Booking %s payment email failed (%s)", booking.id, type(error).__name__)
        return "failed"


@router.get("/hotel")
def list_bookings_for_approval(
    staff: HotelStaff = Depends(get_current_hotel_staff), db: Session = Depends(get_db),
):
    rows = db.query(Booking, Hotel.name).join(Hotel, Hotel.id == Booking.hotel_id).filter(
        Booking.hotel_id == staff.hotel_id,
        Booking.status.in_(("pending", "approved", "paid", "rejected")),
        ~db.query(Payment.id).filter(
            Payment.booking_id == Booking.id, Payment.order_id.like("DEMO-%")
        ).exists(),
    ).order_by(case((Booking.status == "pending", 0), else_=1), Booking.id.desc()).all()
    pending_payments = {booking_id for (booking_id,) in db.query(Payment.booking_id).join(Booking).filter(
        Booking.hotel_id == staff.hotel_id, Payment.status == "pending",
    )}
    return [{
        "id": booking.id, "hotel_name": name, "check_in": booking.check_in,
        "check_out": booking.check_out,
        "status": ("payment_pending" if booking.id in pending_payments else "expired")
        if booking.status == "approved" and not active_hold(booking) else booking.status,
        "recipient_hint": email_recipient_hint(booking.customer_email),
        "test_recipient": is_test_email(booking.customer_email),
        "room_name": booking.room_name, "room_quantity": booking.room_quantity,
        "air_conditioned": booking.room_air_conditioned, "room_beds": booking.room_beds,
        "adults": booking.adults, "children": booking.children,
        "quoted_total_lkr": str(booking.quoted_total_lkr) if booking.quoted_total_lkr is not None else None,
        "hold_expires_at": booking.hold_expires_at,
        "total_lkr": str(booking.approved_total_lkr) if booking.approved_total_lkr is not None else None,
        "payment_token": booking_payment_token(booking.id, booking.check_in)
        if booking.status == "approved" and active_hold(booking) else None,
    } for booking, name in rows]


def hotel_booking(db: Session, booking_id: int, hotel_id: int, *, lock: bool = False) -> Booking:
    query = db.query(Booking).filter(
        Booking.id == booking_id, Booking.hotel_id == hotel_id,
        ~db.query(Payment.id).filter(
            Payment.booking_id == Booking.id, Payment.order_id.like("DEMO-%")
        ).exists(),
    )
    booking = (query.with_for_update() if lock else query).first()
    if booking is None:
        raise HTTPException(status_code=404, detail="Booking not found")
    return booking


@router.post("/{booking_id}/approve")
def approve_booking(
    booking_id: int, data: BookingApproval,
    staff: HotelStaff = Depends(get_current_hotel_staff), db: Session = Depends(get_db),
):
    booking = hotel_booking(db, booking_id, staff.hotel_id, lock=True)
    hotel = lock_hotel(db, booking.hotel_id)
    if (booking.status != "pending" or db.query(Payment.id).filter(Payment.booking_id == booking_id).first()
            or not booking.check_in or not booking.check_out or booking.check_in < today_in_colombo()
            or booking.check_out <= booking.check_in):
        raise HTTPException(status_code=409, detail="Booking cannot be approved")
    if booking.room_type_id is not None:
        room = room_for_hotel(db, booking.hotel_id, booking.room_type_id)
        if (not online(hotel, db.get(RoomSetup, hotel.id)) or not room.active
                or booking.adults + booking.children > room.capacity * booking.room_quantity
                or reserved_peak(db, room.id, booking.check_in, booking.check_out) + booking.room_quantity > room.stock):
            raise HTTPException(409, "This room is no longer available for the requested stay.")
        if data.total_lkr != booking.quoted_total_lkr:
            raise HTTPException(409, "Approve this booking at its quoted total.")
        check_in_end = datetime.combine(booking.check_in + timedelta(days=1), time.min,
                                        tzinfo=COLOMBO)
        booking.hold_expires_at = min(datetime.now(timezone.utc) + timedelta(hours=2), check_in_end)
    booking.approved_total_lkr = data.total_lkr
    booking.status = "approved"
    db.commit()
    token = booking_payment_token(booking_id, booking.check_in)
    return {"status": "approved", "payment_token": token, "hold_expires_at": booking.hold_expires_at,
            "email_status": send_approved_booking_email(booking, hotel.name, token)}


@router.post("/{booking_id}/reject")
def reject_booking(
    booking_id: int, staff: HotelStaff = Depends(get_current_hotel_staff),
    db: Session = Depends(get_db),
):
    booking = hotel_booking(db, booking_id, staff.hotel_id, lock=True)
    if booking.status != "pending" or db.query(Payment.id).filter_by(booking_id=booking_id).first():
        raise HTTPException(status_code=409, detail="Booking cannot be rejected")
    booking.status = "rejected"
    db.commit()
    return {"status": "rejected"}


@router.post("/{booking_id}/resend-payment-email")
def resend_booking_payment_email(
    booking_id: int, staff: HotelStaff = Depends(get_current_hotel_staff),
    db: Session = Depends(get_db),
):
    booking = hotel_booking(db, booking_id, staff.hotel_id)
    if (booking.status != "approved" or booking.approved_total_lkr is None
            or not booking.check_in or booking.check_in < today_in_colombo() or not active_hold(booking)):
        raise HTTPException(status_code=409, detail="Booking is not ready for payment")
    hotel = db.get(Hotel, booking.hotel_id)
    if hotel is None:
        raise HTTPException(status_code=404, detail="Hotel not found")
    token = booking_payment_token(booking_id, booking.check_in)
    return {"payment_token": token, "email_status": send_approved_booking_email(booking, hotel.name, token)}


@router.post("/", response_model=BookingResponse)
def create_booking(
    booking_data: BookingCreate,
    db: Session = Depends(get_db),
    idempotency_key: UUID | None = Header(default=None),
):
    existing = replay_request(db, Booking, idempotency_key)
    if existing:
        return BookingResponse.model_validate(existing).model_copy(
            update={"payment_token": booking_payment_token(existing.id, existing.check_in)}
        )
    hotel = db.query(Hotel).filter(
        Hotel.id == booking_data.hotel_id
    ).first()

    if hotel is None:
        raise HTTPException(status_code=404, detail="Hotel not found")

    if (
        hotel.verification_status not in PUBLIC_VERIFICATION_STATUSES
        or hotel.is_active is not True
        or hotel.available is not True
    ):
        raise HTTPException(
            status_code=409,
            detail="This hotel is not currently accepting bookings",
        )

    if booking_data.check_in is None or booking_data.check_out is None:
        raise HTTPException(
            status_code=422,
            detail="Check-in and check-out dates are required",
        )

    if booking_data.check_in < today_in_colombo():
        raise HTTPException(
            status_code=422,
            detail="Check-in date cannot be in the past",
        )

    if booking_data.check_out <= booking_data.check_in:
        raise HTTPException(
            status_code=422,
            detail="Check-out date must be after check-in date",
        )

    if booking_data.room_type_id is None:
        raise HTTPException(422, "Choose an available room type before submitting a booking.")
    validate_stay(booking_data.check_in, booking_data.check_out)
    hotel = lock_hotel(db, hotel.id)
    setup = db.get(RoomSetup, hotel.id)
    if not online(hotel, setup):
        raise HTTPException(409, "Online room booking is not set up for this hotel.")
    room = room_for_hotel(db, hotel.id, booking_data.room_type_id)
    guests = booking_data.adults + booking_data.children
    if guests > 100 or guests > booking_data.room_quantity * room.capacity or guests < booking_data.room_quantity:
        raise HTTPException(422, "Choose a room quantity that fits the number of guests.")
    if not room.active or (reserved_peak(db, room.id, booking_data.check_in, booking_data.check_out)
                           + booking_data.room_quantity > room.stock):
        raise HTTPException(409, "The requested rooms are no longer available.")
    total = room.nightly_lkr * booking_data.room_quantity * (booking_data.check_out - booking_data.check_in).days
    if total > Decimal("9999999999.99") or booking_data.expected_total_lkr != total:
        raise HTTPException(409, "The room price changed. Check availability and review the current total.")
    booking = Booking(
        request_key=str(idempotency_key) if idempotency_key else None,
        hotel_id=booking_data.hotel_id,
        customer_name=booking_data.customer_name,
        customer_email=booking_data.customer_email,
        check_in=booking_data.check_in,
        check_out=booking_data.check_out,
        status="pending",
        room_type_id=room.id,
        room_quantity=booking_data.room_quantity,
        adults=booking_data.adults,
        children=booking_data.children,
        quoted_total_lkr=total,
        room_name=room.name,
        room_air_conditioned=room.air_conditioned,
        room_beds=room.beds,
        cancellation_policy=setup.policy,
    )

    try:
        db.add(booking)
        db.commit()
        db.refresh(booking)
    except Exception:
        db.rollback()
        raise HTTPException(status_code=500, detail="Unable to save booking")

    return BookingResponse.model_validate(booking).model_copy(
        update={"payment_token": booking_payment_token(booking.id, booking.check_in)}
    )
