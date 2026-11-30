"""
Nunexa worker — classify → parse → extract (P1+).

P0: health check only.
"""

from fastapi import FastAPI

app = FastAPI(title="Nunexa Worker", version="0.1.0")


@app.get("/health")
def health():
    return {"ok": True, "service": "nunexa-worker", "phase": "P0"}


@app.get("/")
def root():
    return {
        "product": "Nunexa",
        "docs": "See nunexa/BUILD-PLAN.md — implement classify in P1",
    }
