from datetime import datetime, timedelta, timezone
from hashlib import sha256
from secrets import token_urlsafe

from fastapi import APIRouter, Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from pydantic import BaseModel, EmailStr, Field
from sqlalchemy.exc import IntegrityError
from sqlalchemy import delete, func
from sqlalchemy.orm import Session

from database import get_db
from models import Hotel, HotelStaff, HotelStaffInvite
from routers.transport import JWT_SECRET_KEY, get_current_admin, pwd_context


router = APIRouter(prefix="/hotel-staff", tags=["Hotel Staff"])
staff_bearer = HTTPBearer(auto_error=False)
STAFF_AUDIENCE = "serendibstay-hotel-staff"


class StaffLogin(BaseModel):
    email: EmailStr
    password: str = Field(min_length=1, max_length=72)


class StaffInvite(BaseModel):
    email: EmailStr
    hotel_id: int = Field(gt=0)


class StaffActivation(BaseModel):
    token: str = Field(min_length=43, max_length=43)
    password: str = Field(min_length=12, max_length=72)


def get_current_hotel_staff(
    credentials: HTTPAuthorizationCredentials | None = Depends(staff_bearer),
    db: Session = Depends(get_db),
) -> HotelStaff:
    invalid_session = HTTPException(status_code=401, detail="Sign in to the Hotel Portal")
    if credentials is None:
        raise invalid_session
    try:
        claims = jwt.decode(credentials.credentials, JWT_SECRET_KEY, algorithms=["HS256"],
                            audience=STAFF_AUDIENCE, options={"require_exp": True, "require_aud": True})
        if claims.get("role") != "hotel_staff":
            raise invalid_session
        staff_id = int(claims["sub"])
    except (JWTError, KeyError, ValueError, TypeError):
        raise invalid_session
    staff = db.get(HotelStaff, staff_id)
    if staff is None or not staff.active:
        raise invalid_session
    return staff


@router.post("/login")
def login(data: StaffLogin, db: Session = Depends(get_db)):
    staff = db.query(HotelStaff).filter_by(email=data.email.casefold()).first()
    if (staff is None or not staff.active or len(data.password.encode()) > 72
            or not pwd_context.verify(data.password, staff.password_hash)):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    return {"access_token": jwt.encode({
        "sub": str(staff.id),
        "aud": STAFF_AUDIENCE,
        "role": "hotel_staff",
        "exp": datetime.now(timezone.utc) + timedelta(hours=1),
    }, JWT_SECRET_KEY, algorithm="HS256")}


@router.get("/me")
def profile(staff: HotelStaff = Depends(get_current_hotel_staff), db: Session = Depends(get_db)):
    return {"hotel_name": db.get(Hotel, staff.hotel_id).name}


@router.get("/admin", dependencies=[Depends(get_current_admin)])
def list_staff(db: Session = Depends(get_db)):
    rows = db.query(HotelStaff, Hotel.name).join(Hotel, Hotel.id == HotelStaff.hotel_id)
    return [{"id": staff.id, "email": staff.email, "hotel_name": name, "active": staff.active}
            for staff, name in rows.order_by(HotelStaff.id.desc()).all()]


@router.post("/admin/invites", status_code=201, dependencies=[Depends(get_current_admin)])
def invite_staff(data: StaffInvite, db: Session = Depends(get_db)):
    if db.get(Hotel, data.hotel_id) is None:
        raise HTTPException(status_code=404, detail="Hotel not found")
    email = data.email.casefold()
    if db.query(HotelStaff.id).filter_by(email=email).first():
        raise HTTPException(status_code=409, detail="This email already has a hotel staff account")
    token = token_urlsafe(32)
    expires_at = datetime.now(timezone.utc) + timedelta(hours=24)
    db.execute(delete(HotelStaffInvite).where(HotelStaffInvite.email == email))
    db.add(HotelStaffInvite(token_hash=sha256(token.encode()).hexdigest(),
                            hotel_id=data.hotel_id, email=email, expires_at=expires_at))
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="An invitation already exists. Please retry.")
    return {"invite_token": token, "expires_at": expires_at}


@router.post("/activate", status_code=201)
def activate_staff(data: StaffActivation, db: Session = Depends(get_db)):
    if len(data.password.encode()) > 72:
        raise HTTPException(status_code=422, detail="Password must be at most 72 bytes")
    invite = db.execute(delete(HotelStaffInvite).where(
        HotelStaffInvite.token_hash == sha256(data.token.encode()).hexdigest(),
        HotelStaffInvite.expires_at > func.now(),
    ).returning(HotelStaffInvite.hotel_id, HotelStaffInvite.email)).one_or_none()
    if invite is None:
        raise HTTPException(status_code=404, detail="This invitation is invalid, expired, or already used")
    staff = HotelStaff(hotel_id=invite.hotel_id, email=invite.email, password_hash=pwd_context.hash(data.password))
    db.add(staff)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This email already has a hotel staff account")
    return {"id": staff.id}


@router.patch("/admin/{staff_id}/disable", dependencies=[Depends(get_current_admin)])
def disable_staff(staff_id: int, db: Session = Depends(get_db)):
    staff = db.get(HotelStaff, staff_id)
    if staff is None:
        raise HTTPException(status_code=404, detail="Hotel staff account not found")
    staff.active = False
    db.commit()
    return {"active": False}
