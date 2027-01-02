"""What the review key opens (v152): take the week's chats, hand in a review. Nothing else of the CRM."""
from fastapi import APIRouter, Depends, Header, HTTPException, Response

from .. import review_agent


def _key(response: Response, authorization: str = Header(default="")):  # noqa: B008
    kind, _, key = authorization.partition(" ")
    if kind.lower() != "bearer" or not review_agent.check(key.strip()):
        raise HTTPException(status_code=401, detail="Ключ разбора не подходит — создайте новый: CRM → Аналитика → Качество общения")
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(prefix="/review-agent", tags=["review-agent"], dependencies=[Depends(_key)])


@router.get("/status")
def status():
    from .. import chat_review, config
    last = chat_review.latest()["review"]
    return {"ok": True, "version": config.APP_VERSION, "last": {k: last[k] for k in ("id", "created_at", "period_from", "period_to", "source")} if last else None}


@router.get("/chats")
def chats(days: int = 31, part: int = 1):
    return review_agent.chats(days, part)


@router.post("/start")
def start(days: int = 7):
    return review_agent.start(days)


@router.post("/{review_id}")
def finish(review_id: int, report: review_agent.Report):
    try:
        return review_agent.finish(review_id, report)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
