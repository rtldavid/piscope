# Container image for the PiScope Python app (Flask backend plus static UI).
# Starts server.py, which wires the app modules together.
FROM python:3.12-slim

WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY *.py ./
COPY static ./static

EXPOSE 80
CMD ["python", "server.py"]
