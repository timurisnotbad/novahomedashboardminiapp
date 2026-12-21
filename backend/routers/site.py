"""Public price feed for the website widget (v143): no login, CORS open (main.py), cached 5 minutes."""
from fastapi import APIRouter, Response

from .. import site_prices

router = APIRouter(prefix="/public", tags=["public"])


@router.get("/prices")
def public_prices(response: Response, start: str = "", days: int = 60, apartment: str = ""):
    response.headers["Cache-Control"] = "public, max-age=300"
    return site_prices.feed(start, days, apartment)
