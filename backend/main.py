"""FastAPI entry point:  python -m uvicorn backend.main:app --port 8000"""
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from .api import router

app = FastAPI(title="Eco-Twin AI", version="1.0.0",
              description="Predictive maintenance, energy forecasting, carbon estimation, scheduling, optimisation and a simulated digital twin.")
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
                   allow_methods=["*"], allow_headers=["*"])
app.include_router(router)
