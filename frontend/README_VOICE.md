# Voice Recording Frontend

## Features

- Real-time voice recording using Web Audio API
- Audio streaming to backend via WebSocket
- Clean, modern UI with Tailwind CSS
- Error handling and status updates

## Setup

1. Install dependencies:

```bash
npm install
```

2. Start the development server:

```bash
npm run dev
```

3. Make sure the backend is running on `http://localhost:8000`

## How it works

1. Click "Start Recording" to begin recording
2. Audio is captured and sent in chunks (every 250ms) to the backend via WebSocket
3. Click "Stop Recording" when done
4. Backend processes the audio and returns the transcription
5. Transcription appears in the UI

## Technical Details

- Uses MediaRecorder API for audio capture
- WebSocket connection for real-time streaming
- Audio format: 16kHz mono (optimized for speech recognition)
- Chunks sent every 250ms for efficient streaming
