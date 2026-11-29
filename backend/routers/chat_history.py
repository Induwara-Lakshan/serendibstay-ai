from datetime import datetime, timedelta, timezone
import json
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from jose import JWTError, jwt
from pydantic import BaseModel, ConfigDict, Field, model_validator
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from database import get_db
from models import ChatCustomer, SavedChat
from routers.transport import JWT_SECRET_KEY, pwd_context


router = APIRouter(prefix="/chat-history", tags=["Customer Chat History"])
bearer = HTTPBearer(auto_error=False)
AUDIENCE = "serendibstay-customer-history"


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
        "sub": str(customer.id), "aud": AUDIENCE,
        "exp": datetime.now(timezone.utc) + timedelta(hours=12),
    }, JWT_SECRET_KEY, algorithm="HS256")
    return {"username": customer.username, "access_token": token}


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
