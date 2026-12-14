from datetime import datetime, timedelta, timezone
import json
import logging
import os
from hashlib import sha256
from secrets import token_urlsafe
from typing import Literal
from urllib.parse import urlencode, urlsplit
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from pydantic import BaseModel, ConfigDict, EmailStr, Field, model_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from database import get_db
from email_service import send_chat_account_email
from models import ChatCustomer, SavedChat
from routers.transport import JWT_SECRET_KEY, pwd_context


router = APIRouter(prefix="/chat-history", tags=["Customer Chat History"])
bearer = HTTPBearer(auto_error=False)
AUDIENCE = "serendibstay-customer-history"
logger = logging.getLogger(__name__)
VERIFY_TTL = timedelta(minutes=30)
RESET_TTL = timedelta(minutes=20)
RESEND_DELAY = timedelta(minutes=2)


class Credentials(BaseModel):
    username: str = Field(pattern=r"^[a-zA-Z0-9._-]{3,32}$")
    password: str = Field(min_length=12, max_length=72)


class ChatEntry(BaseModel):
    model_config = ConfigDict(extra="allow")
    role: Literal["user", "assistant"]
    text: str = Field(min_length=1, max_length=32000)

    @model_validator(mode="after")
    def limit_size(self):
        if len(json.dumps(self.model_dump(), ensure_ascii=False).encode()) > 128_000:
            raise ValueError("This message is too large to save")
        return self


def session(customer):
    token = jwt.encode({
        "sub": str(customer.id), "aud": AUDIENCE, "version": customer.session_version,
        "exp": datetime.now(timezone.utc) + timedelta(hours=12),
    }, JWT_SECRET_KEY, algorithm="HS256")
    return {"username": customer.username, "access_token": token,
            "recovery_configured": bool(customer.recovery_email)}


def current_customer(
    response: Response, credentials: HTTPAuthorizationCredentials | None = Depends(bearer),
    db: Session = Depends(get_db),
):
    response.headers["Cache-Control"] = "no-store"
    try:
        if credentials is None:
            raise ValueError("missing credentials")
        claims = jwt.decode(credentials.credentials, JWT_SECRET_KEY, algorithms=["HS256"],
                            audience=AUDIENCE, options={"require_exp": True, "require_aud": True})
        customer = db.get(ChatCustomer, int(claims["sub"]))
        if customer and claims.get("version", 0) != customer.session_version:
            customer = None
    except (JWTError, ValueError, KeyError, TypeError):
        customer = None
    if customer is None:
        raise HTTPException(401, "Sign in to view your saved chats")
    return customer


@router.post("/register", status_code=201)
def register(data: Credentials, response: Response, db: Session = Depends(get_db)):
    if len(data.password.encode()) > 72:
        raise HTTPException(422, "Password must be at most 72 bytes")
    customer = ChatCustomer(username=data.username.lower(), password_hash=pwd_context.hash(data.password))
    db.add(customer)
    try:
        db.commit()
    except IntegrityError:
        db.rollback()
        raise HTTPException(409, "Choose a different username")
    response.headers["Cache-Control"] = "no-store"
    return session(customer)


@router.post("/login")
def login(data: Credentials, response: Response, db: Session = Depends(get_db)):
    customer = db.query(ChatCustomer).filter_by(username=data.username.lower()).first()
    if customer is None or len(data.password.encode()) > 72 or not pwd_context.verify(data.password, customer.password_hash):
        raise HTTPException(401, "Invalid username or password")
    response.headers["Cache-Control"] = "no-store"
    return session(customer)


class RecoveryEmail(BaseModel):
    email: EmailStr = Field(max_length=254)
    password: str = Field(min_length=12, max_length=72)


class RecoveryToken(BaseModel):
    token: str = Field(min_length=32, max_length=128)


class ResetRequest(BaseModel):
    username: str = Field(pattern=r"^[a-zA-Z0-9._-]{3,32}$")


class ResetPassword(RecoveryToken):
    password: str = Field(min_length=12, max_length=72)


def utc(value: datetime):
    return value.replace(tzinfo=value.tzinfo or timezone.utc)


def digest(token: str) -> str:
    return sha256(token.encode()).hexdigest()


def recovery_link(action: str, token: str):
    value = os.getenv("CHAT_ACCOUNT_FRONTEND_URL") or os.getenv("BOOKING_PAYMENT_FRONTEND_URL") or "http://localhost:5174/"
    url = urlsplit(value)
    if (not url.hostname or url.username or url.password or
        not (url.scheme == "https" or url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1"})):
        raise HTTPException(503, "Account email links are not configured")
    return url._replace(query="", fragment=urlencode({action: token})).geturl()


def deliver_recovery(to_email: str, subject: str, link: str):
    try:
        send_chat_account_email(to_email, subject, link)
    except Exception:
        logger.warning("Chat account email delivery failed")


@router.get("/account")
def account(customer: ChatCustomer = Depends(current_customer)):
    return {"recovery_configured": bool(customer.recovery_email)}


@router.post("/recovery-email")
def request_recovery_email(data: RecoveryEmail, jobs: BackgroundTasks,
                           customer: ChatCustomer = Depends(current_customer), db: Session = Depends(get_db)):
    customer = db.query(ChatCustomer).filter_by(id=customer.id).with_for_update().populate_existing().one()
    if len(data.password.encode()) > 72 or not pwd_context.verify(data.password, customer.password_hash):
        raise HTTPException(401, "Incorrect current password")
    now = datetime.now(timezone.utc)
    if customer.verify_expires and utc(customer.verify_expires) - VERIFY_TTL + RESEND_DELAY > now:
        raise HTTPException(429, "Wait two minutes before requesting another verification email")
    token = token_urlsafe(32)
    link = recovery_link("verify_chat_email", token)
    customer.pending_email = str(data.email)
    customer.verify_digest = digest(token)
    customer.verify_expires = now + VERIFY_TTL
    db.commit()
    jobs.add_task(deliver_recovery, str(data.email), "Verify your SerendibStay recovery email", link)
    return {"message": "Verification requested. Check your email to confirm this address."}


@router.post("/verify-recovery-email")
def verify_recovery_email(data: RecoveryToken, db: Session = Depends(get_db)):
    customer = db.query(ChatCustomer).filter_by(verify_digest=digest(data.token)).with_for_update().first()
    if not customer or not customer.pending_email or not customer.verify_expires or utc(customer.verify_expires) <= datetime.now(timezone.utc):
        raise HTTPException(400, "Verification link is invalid or expired")
    customer.recovery_email = customer.pending_email
    customer.pending_email = customer.verify_digest = customer.verify_expires = None
    customer.reset_digest = customer.reset_expires = None
    db.commit()
    return {"message": "Recovery email verified"}


@router.post("/forgot-password")
def forgot_password(data: ResetRequest, jobs: BackgroundTasks, db: Session = Depends(get_db)):
    customer = db.query(ChatCustomer).filter_by(username=data.username.lower()).with_for_update().first()
    now = datetime.now(timezone.utc)
    if customer and customer.recovery_email and (
        not customer.reset_expires or utc(customer.reset_expires) - RESET_TTL + RESEND_DELAY <= now
    ):
        token = token_urlsafe(32)
        link = recovery_link("reset_chat_password", token)
        email = customer.recovery_email
        customer.reset_digest = digest(token)
        customer.reset_expires = now + RESET_TTL
        db.commit()
        jobs.add_task(deliver_recovery, email, "Reset your SerendibStay password", link)
    return {"message": "If this account has a verified recovery email, you'll receive a reset link."}


@router.post("/reset-password")
def reset_password(data: ResetPassword, db: Session = Depends(get_db)):
    if len(data.password.encode()) > 72:
        raise HTTPException(422, "Password must be at most 72 bytes")
    customer = db.query(ChatCustomer).filter_by(reset_digest=digest(data.token)).with_for_update().first()
    if not customer or not customer.reset_expires or utc(customer.reset_expires) <= datetime.now(timezone.utc):
        raise HTTPException(400, "Reset link is invalid or expired")
    customer.password_hash = pwd_context.hash(data.password)
    customer.reset_digest = customer.reset_expires = None
    customer.pending_email = customer.verify_digest = customer.verify_expires = None
    customer.session_version += 1
    db.commit()
    return {"message": "Password updated. Sign in using your new password."}


def owned_chat(db, customer, chat_id, *, lock=False):
    query = db.query(SavedChat).filter_by(id=chat_id, customer_id=customer.id)
    chat = (query.with_for_update() if lock else query).first()
    if chat is None:
        raise HTTPException(404, "Chat not found")
    return chat


def summary(chat):
    return {"id": chat.id, "title": chat.title, "updated_at": chat.updated_at}


@router.get("/chats")
def list_chats(customer: ChatCustomer = Depends(current_customer), db: Session = Depends(get_db)):
    rows = db.query(SavedChat.id, SavedChat.title, SavedChat.updated_at).filter_by(customer_id=customer.id)
    return [summary(row) for row in rows.order_by(SavedChat.updated_at.desc(), SavedChat.id).all()]


@router.post("/chats", status_code=201)
def create_chat(entry: ChatEntry, customer: ChatCustomer = Depends(current_customer), db: Session = Depends(get_db)):
    if entry.role != "user":
        raise HTTPException(422, "A chat must start with a user message")
    db.query(ChatCustomer.id).filter_by(id=customer.id).with_for_update().one()
    if db.query(SavedChat.id).filter_by(customer_id=customer.id).count() >= 200:
        raise HTTPException(409, "Delete an old chat before starting another saved chat")
    chat = SavedChat(id=str(uuid4()), customer_id=customer.id,
                     title=" ".join(entry.text.split())[:100] or "New chat", messages=[entry.model_dump()])
    db.add(chat)
    db.commit()
    return summary(chat)


@router.get("/chats/{chat_id}")
def get_chat(chat_id: str, customer: ChatCustomer = Depends(current_customer), db: Session = Depends(get_db)):
    chat = owned_chat(db, customer, chat_id)
    return summary(chat) | {"messages": chat.messages}


@router.post("/chats/{chat_id}/messages")
def append_message(chat_id: str, entry: ChatEntry, customer: ChatCustomer = Depends(current_customer),
                   db: Session = Depends(get_db)):
    chat = owned_chat(db, customer, chat_id, lock=True)
    messages = [*chat.messages, entry.model_dump()]
    if len(messages) > 500 or len(json.dumps(messages, ensure_ascii=False).encode()) > 2_000_000:
        raise HTTPException(409, "This chat is full. Start a new chat to keep saving messages")
    chat.messages = messages
    chat.updated_at = datetime.now(timezone.utc)
    db.commit()
    return summary(chat)


@router.delete("/chats/{chat_id}")
def delete_chat(chat_id: str, customer: ChatCustomer = Depends(current_customer), db: Session = Depends(get_db)):
    db.delete(owned_chat(db, customer, chat_id, lock=True))
    db.commit()
    return {"deleted": True}
