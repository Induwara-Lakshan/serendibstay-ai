from datetime import date, time
from typing import Literal
from decimal import Decimal

from pydantic import BaseModel, ConfigDict, EmailStr, Field, model_validator
from booking_dates import today_in_colombo


class HotelResponse(BaseModel):
    id: int
    name: str
    address: str | None = None
    description: str | None = None
    district: str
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

    model_config = ConfigDict(from_attributes=True)


class BookingCreate(BaseModel):
    hotel_id: int = Field(gt=0)
    customer_name: str = Field(min_length=1, max_length=150, pattern=r"\S")
    customer_email: EmailStr
    check_in: date
    check_out: date
    status: Literal["pending"] = "pending"
    room_type_id: int | None = Field(default=None, gt=0)
    room_quantity: int = Field(default=1, ge=1, le=100)
    adults: int = Field(default=1, ge=1, le=100)
    children: int = Field(default=0, ge=0, le=99)
    expected_total_lkr: Decimal | None = Field(default=None, gt=0, max_digits=12, decimal_places=2)

    @model_validator(mode="after")
    def validate_dates(self):
        if self.check_in < today_in_colombo():
            raise ValueError("Check-in date cannot be in the past")
        if self.check_out <= self.check_in:
            raise ValueError("Check-out date must be after check-in date")
        return self


class BookingResponse(BaseModel):
    id: int
    hotel_id: int
    customer_name: str
    customer_email: str
    check_in: date
    check_out: date
    status: str
    payment_token: str | None = None

    model_config = ConfigDict(from_attributes=True)


class TransportProviderCreate(BaseModel):
    provider_name: str
    phone: str
    email: str
    password: str
    vehicle_type: str
    vehicle_number: str
    passenger_capacity: int
    base_district: str
    service_districts: list[str]


class TransportProviderLogin(BaseModel):
    email: str
    password: str


class TransportProviderResponse(BaseModel):
    id: int
    provider_name: str
    phone: str
    email: str
    vehicle_type: str
    vehicle_number: str
    passenger_capacity: int
    base_district: str
    service_districts: list[str] = Field(default_factory=list)
    approved: bool
    available: bool

    model_config = ConfigDict(from_attributes=True)


class TransportRequestCreate(BaseModel):
    provider_id: int
    customer_name: str
    customer_email: EmailStr
    customer_phone: str
    pickup_location: str
    destination: str
    pickup_date: date
    pickup_time: time
    passengers: int


class TransportRequestResponse(TransportRequestCreate):
    id: int
    status: str

    model_config = ConfigDict(from_attributes=True)
