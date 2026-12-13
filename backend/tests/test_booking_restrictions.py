"""Isolated booking API tests; never connects to the project's PostgreSQL DB.

Run inside the backend environment:
    python -m unittest discover -s tests -p 'test_booking_restrictions.py' -v
"""
import unittest
from datetime import datetime, timedelta, timezone

from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from booking_dates import today_in_colombo
from database import Base, get_db
from models import Booking, Hotel, HotelStaff
from routers.bookings import router as bookings_router
from routers.hotel_staff import get_current_hotel_staff
from routers.rooms import router as rooms_router
from routers.transport import get_current_admin


class BookingRestrictionTests(unittest.TestCase):
    def setUp(self):
        self.engine = create_engine(
            "sqlite+pysqlite:///:memory:",
            connect_args={"check_same_thread": False},
            poolclass=StaticPool,
        )
        Base.metadata.create_all(bind=self.engine)
        self.Session = sessionmaker(bind=self.engine, autoflush=False, autocommit=False)
        self.app = FastAPI()
        self.app.include_router(bookings_router)
        self.app.include_router(rooms_router)

        def override_get_db():
            session = self.Session()
            try:
                yield session
            finally:
                session.close()

        self.app.dependency_overrides[get_db] = override_get_db
        self.client = TestClient(self.app)

    def tearDown(self):
        self.client.close()
        self.app.dependency_overrides.clear()
        Base.metadata.drop_all(bind=self.engine)
        self.engine.dispose()

    def add_hotel(self, *, verification_status="legacy", is_active=True, available=True):
        with self.Session() as session:
            hotel = Hotel(
                name="Automated Test Hotel",
                district="Kandy",
                verification_status=verification_status,
                is_active=is_active,
                available=available,
            )
            session.add(hotel)
            session.commit()
            session.refresh(hotel)
            return hotel.id

    def booking_payload(self, hotel_id):
        check_in = today_in_colombo() + timedelta(days=30)
        return {
            "hotel_id": hotel_id,
            "customer_name": "Test Guest",
            "customer_email": "test@example.com",
            "check_in": check_in.isoformat(),
            "check_out": (check_in + timedelta(days=2)).isoformat(),
            "status": "pending",
        }

    def assert_blocked(self, **hotel_settings):
        hotel_id = self.add_hotel(**hotel_settings)
        response = self.client.post("/bookings/", json=self.booking_payload(hotel_id))
        self.assertEqual(response.status_code, 409, response.text)

    def test_pending_hotel_blocked(self):
        self.assert_blocked(verification_status="pending", is_active=False)

    def test_rejected_hotel_blocked(self):
        self.assert_blocked(verification_status="rejected")

    def test_inactive_hotel_blocked(self):
        self.assert_blocked(is_active=False)

    def test_unavailable_hotel_blocked(self):
        self.assert_blocked(available=False)

    def test_missing_hotel_returns_404(self):
        response = self.client.post("/bookings/", json=self.booking_payload(999999))
        self.assertEqual(response.status_code, 404, response.text)

    def test_unconfigured_hotel_requires_a_room_type(self):
        hotel_id = self.add_hotel()
        response = self.client.post("/bookings/", json=self.booking_payload(hotel_id))
        self.assertEqual(response.status_code, 422, response.text)

    def test_room_review_availability_and_hold(self):
        hotel_id = self.add_hotel(verification_status="verified")
        other_hotel_id = self.add_hotel()
        self.app.dependency_overrides[get_current_hotel_staff] = lambda: HotelStaff(
            hotel_id=hotel_id, email="staff@example.com",
        )
        self.app.dependency_overrides[get_current_admin] = lambda: {"sub": "admin"}
        booking = self.booking_payload(hotel_id)
        dates = {"check_in": booking["check_in"], "check_out": booking["check_out"]}
        path = f"/rooms/availability/{hotel_id}"
        catalog_path = f"/rooms/catalog/{hotel_id}"
        self.assertEqual(self.client.get(path, params=dates).json()["status"], "not_open")
        self.assertEqual(self.client.get(catalog_path).json()["rooms"], [])
        room = self.client.post("/rooms/staff/types", json={
            "name": "Family Room", "air_conditioned": True, "capacity": 4, "beds": "Two doubles",
            "nightly_lkr": "8000.00", "stock": 2,
        })
        self.assertEqual(room.status_code, 201, room.text)
        room_id = room.json()["id"]
        self.assertEqual(self.client.post("/rooms/staff/submit", json={"policy": "Pay after approval"}).status_code, 200)
        self.assertEqual(self.client.get(path, params=dates).json()["status"], "not_open")
        self.assertEqual(self.client.get(catalog_path).json()["status"], "not_open")
        self.assertEqual(self.client.post(f"/rooms/admin/{hotel_id}/review", json={"decision": "approved"}).status_code, 200)
        catalog_room = self.client.get(catalog_path).json()["rooms"][0]
        self.assertEqual(catalog_room["beds"], "Two doubles")
        self.assertEqual(catalog_room["capacity"], 4)
        self.assertTrue(catalog_room["air_conditioned"])
        self.assertNotIn("stock", catalog_room)
        self.assertNotIn("rooms_left", catalog_room)
        block = self.client.post(f"/rooms/staff/types/{room_id}/blocks", json={
            "start_date": dates["check_in"], "end_date": dates["check_out"], "quantity": 1, "reason": "phone",
        })
        self.assertEqual(block.status_code, 201, block.text)
        self.assertEqual(self.client.get(path, params=dates).json()["rooms"][0]["rooms_left"], 1)
        booking.update(room_type_id=room_id, adults=3, children=1, expected_total_lkr="16000.00")
        self.assertEqual(self.client.post("/bookings/", json=booking | {"adults": 5}).status_code, 422)
        self.assertEqual(self.client.post("/bookings/", json=booking | {"expected_total_lkr": "1.00"}).status_code, 409)
        headers = {"Idempotency-Key": "9c117b12-0d77-4d8e-8ca6-67cfe785c2aa"}
        first = self.client.post("/bookings/", json=booking, headers=headers)
        self.assertEqual(first.status_code, 200, first.text)
        first_id = first.json()["id"]
        retry = self.client.post("/bookings/", json=booking, headers=headers)
        self.assertEqual(retry.status_code, 200, retry.text)
        self.assertEqual(retry.json()["id"], first_id)
        second_id = self.client.post("/bookings/", json=booking).json()["id"]
        self.assertEqual(self.client.get(path, params=dates).json()["rooms"][0]["rooms_left"], 1)
        approval = {"total_lkr": "16000.00"}
        approved = self.client.post(f"/bookings/{first_id}/approve", json=approval)
        self.assertEqual(approved.status_code, 200, approved.text)
        self.assertEqual(approved.json()["email_status"], "test_recipient")
        self.assertEqual(self.client.get(path, params=dates).json()["rooms"][0]["rooms_left"], 0)
        self.assertEqual(self.client.post(f"/bookings/{second_id}/approve", json=approval).status_code, 409)
        with self.Session() as session:
            session.get(Booking, first_id).hold_expires_at = datetime.now(timezone.utc) - timedelta(minutes=1)
            session.commit()
        self.assertEqual(self.client.get(path, params=dates).json()["rooms"][0]["rooms_left"], 1)
        self.assertEqual(self.client.post(f"/bookings/{second_id}/approve", json=approval).status_code, 200)
        end = today_in_colombo() + timedelta(days=34)
        later = {"check_in": dates["check_out"], "check_out": end.isoformat()}
        self.assertEqual(self.client.get(path, params=later).json()["rooms"][0]["rooms_left"], 2)
        self.app.dependency_overrides[get_current_hotel_staff] = lambda: HotelStaff(
            hotel_id=other_hotel_id, email="other@example.com",
        )
        self.assertEqual(self.client.get("/rooms/staff").json()["rooms"], [])
        self.assertEqual(self.client.delete(f"/rooms/staff/blocks/{block.json()['id']}").status_code, 404)
        self.assertEqual(self.client.get("/bookings/hotel").json(), [])


if __name__ == "__main__":
    unittest.main()
