from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError


try:
    COLOMBO = ZoneInfo("Asia/Colombo")
except ZoneInfoNotFoundError:
    # Windows installations without tzdata still support current Sri Lankan stay dates.
    COLOMBO = timezone(timedelta(hours=5, minutes=30), name="Asia/Colombo")


def today_in_colombo():
    return datetime.now(COLOMBO).date()
