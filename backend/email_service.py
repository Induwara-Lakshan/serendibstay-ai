import os
import smtplib

from email.message import EmailMessage
from html import escape
from dotenv import load_dotenv


load_dotenv()


SMTP_HOST = os.getenv("SMTP_HOST")
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_EMAIL = os.getenv("SMTP_EMAIL")
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD")


def send_chat_account_email(to_email: str, subject: str, link: str):
    if not all((SMTP_HOST, SMTP_EMAIL, SMTP_PASSWORD)):
        raise RuntimeError("Account email is not configured")
    message = EmailMessage()
    message["From"] = SMTP_EMAIL
    message["To"] = to_email
    message["Subject"] = subject
    message.set_content(f"{subject}\n\n{link}\n\nIf you did not request this, you can ignore this message.")
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=10) as server:
        server.starttls()
        server.login(SMTP_EMAIL, SMTP_PASSWORD)
        server.send_message(message)


def send_booking_payment_email(
    to_email: str,
    booking_id: int,
    hotel_name: str,
    check_in,
    check_out,
    total_lkr,
    payment_url: str,
):
    if not all((SMTP_HOST, SMTP_EMAIL, SMTP_PASSWORD)):
        raise RuntimeError("Booking email SMTP is not configured")

    message = EmailMessage()
    message["Subject"] = f"Booking #{booking_id} approved - SerendibStay AI"
    message["From"] = SMTP_EMAIL
    message["To"] = to_email
    summary = (
        f"Hotel: {hotel_name}\n"
        f"Check-in: {check_in}\n"
        f"Check-out: {check_out}\n"
        f"Total: LKR {total_lkr:,.2f}"
    )
    message.set_content(
        f"Your booking #{booking_id} has been approved.\n\n{summary}\n\n"
        f"Open your booking to check its status or pay:\n{payment_url}\n\n"
        "This link is for your booking. Keep it private."
    )
    message.add_alternative(
        f"<h2>Booking #{booking_id} approved</h2>"
        f"<p>{'<br>'.join(escape(line) for line in summary.splitlines())}</p>"
        f'<p><a href="{escape(payment_url, quote=True)}" '
        'style="display:inline-block;padding:12px 18px;background:#0f766e;color:#fff;'
        'border-radius:8px;text-decoration:none">Pay for this booking</a></p>'
        "<p>If the button does not open, copy this link into your browser:</p>"
        f'<p style="overflow-wrap:anywhere"><a href="{escape(payment_url, quote=True)}">'
        f"{escape(payment_url)}</a></p>"
        "<p>This link is for your booking. Keep it private.</p>",
        subtype="html",
    )
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=10) as server:
        server.starttls()
        server.login(SMTP_EMAIL, SMTP_PASSWORD)
        server.send_message(message)


def send_test_email(to_email: str):
    message = EmailMessage()

    message["Subject"] = "SerendibStay AI - Email Test"
    message["From"] = SMTP_EMAIL
    message["To"] = to_email

    message.set_content(
        "Hello!\n\n"
        "This is a test email from SerendibStay AI.\n\n"
        "The email notification system is working successfully."
    )

    with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as server:
        server.starttls()

        server.login(
            SMTP_EMAIL,
            SMTP_PASSWORD
        )

        server.send_message(message)

    return True

def send_provider_request_email(
    to_email: str,
    request_id: int,
    customer_name: str,
    customer_phone: str,
    pickup_location: str,
    destination: str,
    pickup_date,
    pickup_time,
    passengers: int,
    response_token: str,
):
    message = EmailMessage()

    message["Subject"] = f"New Transport Request #{request_id} - SerendibStay AI"
    message["From"] = SMTP_EMAIL
    message["To"] = to_email

    accept_url = (
        f"http://127.0.0.1:8001/transport/respond"
        f"?request_id={request_id}&action=accept&token={response_token}"
    )

    reject_url = (
        f"http://127.0.0.1:8001/transport/respond"
        f"?request_id={request_id}&action=reject&token={response_token}"
    )

    body = f"""
Hello,

You have received a new transport request through SerendibStay AI.

Request ID: {request_id}

Customer: {customer_name}
Customer Phone: {customer_phone}

Pickup Location: {pickup_location}
Destination: {destination}

Pickup Date: {pickup_date}
Pickup Time: {pickup_time}

Passengers: {passengers}

Status: Pending

Please review this transport request.

Accept Request:
{accept_url}

Reject Request:
{reject_url}

SerendibStay AI
"""

    message.set_content(body)

    with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as server:
        server.starttls()
        server.login(SMTP_EMAIL, SMTP_PASSWORD)
        server.send_message(message)

    return True

def send_customer_status_email(
    to_email: str,
    customer_name: str,
    request_id: int,
    status: str,
    pickup_location: str,
    destination: str,
    pickup_date,
    pickup_time,
):
    message = EmailMessage()

    message["Subject"] = (
        f"Transport Request #{request_id} {status.title()} - SerendibStay AI"
    )
    message["From"] = SMTP_EMAIL
    message["To"] = to_email

    body = f"""
Hello {customer_name},

Your transport request #{request_id} has been {status} by the transport provider.

Pickup Location: {pickup_location}
Destination: {destination}
Pickup Date: {pickup_date}
Pickup Time: {pickup_time}

Status: {status.title()}

Thank you for using SerendibStay AI.
"""

    message.set_content(body)

    with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as server:
        server.starttls()
        server.login(SMTP_EMAIL, SMTP_PASSWORD)
        server.send_message(message)

    return True
