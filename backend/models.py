
from sqlalchemy import Column, Integer, BigInteger, String, Float, Boolean, Date, Time, DateTime, Numeric, ForeignKey, JSON

from database import Base


from sqlalchemy.sql import func


class ChatCustomer(Base):
    __tablename__ = "chat_customers"
    id = Column(Integer, primary_key=True)
    username = Column(String(32), nullable=False, unique=True)
    password_hash = Column(String, nullable=False)
    recovery_email = Column(String(254))
    pending_email = Column(String(254))
    verify_digest = Column(String(64), unique=True)
    verify_expires = Column(DateTime(timezone=True))
    reset_digest = Column(String(64), unique=True)
    reset_expires = Column(DateTime(timezone=True))
    session_version = Column(Integer, nullable=False, server_default="0")


class SavedChat(Base):
    __tablename__ = "saved_chats"
    id = Column(String(36), primary_key=True)
    customer_id = Column(Integer, ForeignKey("chat_customers.id"), nullable=False, index=True)
    title = Column(String(100), nullable=False)
    messages = Column(JSON, nullable=False)
    updated_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class City(Base):
    __tablename__ = "cities"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    district = Column(String)
    province = Column(String)


class Hotel(Base):
    __tablename__ = "hotels"
    id = Column(Integer, primary_key=True, index=True)
    name = Column(String, nullable=False)
    address = Column(String)
    description = Column(String)
    district = Column(String, nullable=False)
    accommodation_type = Column(String)
    registration_no = Column(String)
    licence_no = Column(String)
    source = Column(String, default="Sri Lanka Tourism")
    price_per_night = Column(Float, nullable=True)
    rating = Column(Float, nullable=True)
    available = Column(Boolean, default=True)
    city_id = Column(Integer, ForeignKey("cities.id"))
    latitude = Column(Float, nullable=True)
    longitude = Column(Float, nullable=True)

    # Separate administrative status from hotel availability.
    # 'legacy' means previously listed, NOT officially verified.
    verification_status = Column(
        String, nullable=False, default="pending", server_default="pending"
    )
    is_active = Column(
        Boolean, nullable=False, default=False, server_default="false"
    )


class HotelStaff(Base):
    __tablename__ = "hotel_staff"
    id = Column(Integer, primary_key=True)
    hotel_id = Column(Integer, ForeignKey("hotels.id"), nullable=False, index=True)
    email = Column(String(254), nullable=False, unique=True)
    password_hash = Column(String, nullable=False)
    active = Column(Boolean, nullable=False, default=True, server_default="true")


class HotelStaffInvite(Base):
    __tablename__ = "hotel_staff_invites"
    token_hash = Column(String(64), primary_key=True)
    hotel_id = Column(Integer, ForeignKey("hotels.id"), nullable=False)
    email = Column(String(254), nullable=False, unique=True)
    expires_at = Column(DateTime(timezone=True), nullable=False)


class Booking(Base):
    __tablename__ = "bookings"
    request_key = Column(String(36), unique=True)
    id = Column(Integer, primary_key=True, index=True)
    hotel_id = Column(Integer, ForeignKey("hotels.id"))
    customer_name = Column(String, nullable=False)
    customer_email = Column(String, nullable=False)
    check_in = Column(Date)
    check_out = Column(Date)
    status = Column(String)
    approved_total_lkr = Column(Numeric(12, 2), nullable=True)
    room_type_id = Column(Integer, ForeignKey("hotel_room_types.id"), index=True)
    room_quantity = Column(Integer)
    adults = Column(Integer)
    children = Column(Integer)
    quoted_total_lkr = Column(Numeric(12, 2))
    room_name = Column(String(100))
    room_air_conditioned = Column(Boolean)
    room_beds = Column(String(150))
    cancellation_policy = Column(String(1000))
    hold_expires_at = Column(DateTime(timezone=True))


class RoomSetup(Base):
    __tablename__ = "hotel_room_setup"
    hotel_id = Column(Integer, ForeignKey("hotels.id"), primary_key=True)
    status = Column(String(24), nullable=False, default="draft")
    policy = Column(String(1000), nullable=False, default="")
    review_note = Column(String(500), nullable=False, default="")


class RoomType(Base):
    __tablename__ = "hotel_room_types"
    id = Column(Integer, primary_key=True)
    hotel_id = Column(Integer, ForeignKey("hotels.id"), nullable=False, index=True)
    name = Column(String(100), nullable=False)
    air_conditioned = Column(Boolean, nullable=False)
    capacity = Column(Integer, nullable=False)
    beds = Column(String(150), nullable=False)
    amenities = Column(String(300), nullable=False)
    photo_url = Column(String(500))
    nightly_lkr = Column(Numeric(10, 2), nullable=False)
    stock = Column(Integer, nullable=False)
    active = Column(Boolean, nullable=False)


class RoomBlock(Base):
    __tablename__ = "hotel_room_blocks"
    id = Column(Integer, primary_key=True)
    room_type_id = Column(Integer, ForeignKey("hotel_room_types.id"), nullable=False, index=True)
    start_date = Column(Date, nullable=False)
    end_date = Column(Date, nullable=False)
    quantity = Column(Integer, nullable=False)
    reason = Column(String(30), nullable=False)


class RoomAudit(Base):
    __tablename__ = "hotel_room_audit"
    id = Column(Integer, primary_key=True)
    hotel_id = Column(Integer, ForeignKey("hotels.id"), nullable=False, index=True)
    actor = Column(String(254), nullable=False)
    action = Column(String(100), nullable=False)
    details = Column(String, nullable=False)
    created_at = Column(DateTime(timezone=True), nullable=False, server_default=func.now())


class TransportProvider(Base):
    __tablename__ = "transport_providers"
    id = Column(Integer, primary_key=True, index=True)
    provider_name = Column(String, nullable=False)
    phone = Column(String, nullable=False)
    email = Column(String, nullable=False)
    password_hash = Column(String, nullable=True)
    vehicle_type = Column(String, nullable=False)
    vehicle_number = Column(String, nullable=False)
    passenger_capacity = Column(Integer, nullable=False)
    base_district = Column(String, nullable=False)
    approved = Column(Boolean, default=False)
    available = Column(Boolean, default=True)


class ProviderServiceDistrict(Base):
    __tablename__ = "provider_service_districts"
    id = Column(Integer, primary_key=True, index=True)
    provider_id = Column(Integer, ForeignKey("transport_providers.id"), nullable=False)
    district = Column(String, nullable=False)


class TransportRequest(Base):
    __tablename__ = "transport_requests"
    request_key = Column(String(36), unique=True)
    id = Column(Integer, primary_key=True, index=True)
    response_token = Column(String, nullable=True, unique=True)
    provider_id = Column(Integer, ForeignKey("transport_providers.id"), nullable=False)
    customer_name = Column(String, nullable=False)
    customer_email = Column(String, nullable=False)
    customer_phone = Column(String, nullable=False)
    pickup_location = Column(String, nullable=False)
    destination = Column(String, nullable=False)
    pickup_date = Column(Date, nullable=False)
    pickup_time = Column(Time, nullable=False)
    passengers = Column(Integer, nullable=False)
    status = Column(String, default="pending")



class Payment(Base):
    __tablename__ = "payments"

    id = Column(BigInteger, primary_key=True, index=True)

    booking_id = Column(
        Integer,
        ForeignKey("bookings.id", ondelete="RESTRICT"),
        nullable=False
    )

    order_id = Column(String(100), nullable=False, unique=True)

    provider = Column(String(30), nullable=False, default="payhere")

    amount = Column(Numeric(12, 2), nullable=False)

    currency = Column(String(3), nullable=False, default="LKR")

    status = Column(String(30), nullable=False, default="pending")

    payhere_payment_id = Column(
        String(100),
        unique=True,
        nullable=True
    )

    created_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now()
    )

    updated_at = Column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now()
    )


