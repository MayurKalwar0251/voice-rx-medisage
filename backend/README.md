# Voice Recognition Backend

## Setup

1. Install Python dependencies:

```bash
pip install -r requirements.txt
```

Note: If you have issues installing PyAudio on Windows, you can install it via:

```bash
pip install pipwin
pipwin install pyaudio
```

2. Run the backend server:

```bash
python main.py
```

The server will start on `http://localhost:8000`

## API Endpoints

- `GET /` - Health check
- `WebSocket /ws/transcribe` - WebSocket endpoint for streaming audio transcription

## How it works

1. Frontend connects to WebSocket endpoint
2. Audio chunks are streamed from frontend in real-time
3. When recording stops, backend receives all chunks
4. Audio is converted to text using Google Speech Recognition API
5. Transcription is sent back to frontend via WebSocket
