from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
import asyncio
import json
from deepgram import DeepgramClient, LiveTranscriptionEvents, LiveOptions
import os
from dotenv import load_dotenv
from threading import Thread
from queue import Queue

load_dotenv()

app = FastAPI()

# CORS configuration
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:3000"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Set your Deepgram API key here or in environment variable
DEEPGRAM_API_KEY = os.getenv("DEEPGRAM_API_KEY")

@app.get("/")
def read_root():
    return {"message": "Deepgram Real-Time Speech Recognition Backend"}

@app.websocket("/ws/transcribe")
async def transcribe_audio(websocket: WebSocket):
    await websocket.accept()
    print("WebSocket connection established")
    
    # Queue to communicate between threads
    message_queue = Queue()
    is_finals = []
    
    try:
        # Initialize Deepgram client
        deepgram = DeepgramClient(DEEPGRAM_API_KEY)
        dg_connection = deepgram.listen.live.v("1")
        
        # Event handlers - put messages in queue instead of direct async calls
        def on_message(self, result, **kwargs):
            sentence = result.channel.alternatives[0].transcript
            if len(sentence) > 0:
                if result.is_final:
                    message_queue.put({
                        "transcription": sentence,
                        "status": "success",
                        "is_final": True
                    })
                    is_finals.append(sentence)
                else:
                    message_queue.put({
                        "transcription": sentence,
                        "status": "success",
                        "is_final": False
                    })
        
        def on_metadata(self, metadata, **kwargs):
            print(f"Metadata: {metadata}")
        
        def on_error(self, error, **kwargs):
            print(f"Deepgram Error: {error}")
            message_queue.put({
                "error": str(error),
                "status": "error"
            })
        
        def on_close(self, close, **kwargs):
            print("Deepgram connection closed")
        
        # Register event handlers
        dg_connection.on(LiveTranscriptionEvents.Transcript, on_message)
        dg_connection.on(LiveTranscriptionEvents.Metadata, on_metadata)
        dg_connection.on(LiveTranscriptionEvents.Error, on_error)
        dg_connection.on(LiveTranscriptionEvents.Close, on_close)
        
        # Configure Deepgram options
        options = LiveOptions(
            model="nova-2",
            language="en-US",
            smart_format=True,
            encoding="linear16",
            sample_rate=16000,
            channels=1,
            interim_results=True,
            punctuate=True,
            profanity_filter=False,
            diarize=False,
        )
        
        # Start the connection
        if dg_connection.start(options) is False:
            print("Failed to start Deepgram connection")
            await websocket.send_json({
                "error": "Failed to connect to Deepgram",
                "status": "error"
            })
            await websocket.close()
            return
        
        print("Deepgram connection started successfully")
        
        # Background task to send messages from queue to websocket
        async def send_queued_messages():
            while True:
                try:
                    if not message_queue.empty():
                        message = message_queue.get_nowait()
                        await websocket.send_json(message)
                    await asyncio.sleep(0.01)  # Small delay to prevent CPU spinning
                except Exception as e:
                    print(f"Error sending message: {e}")
                    break
        
        # Start background task
        send_task = asyncio.create_task(send_queued_messages())
        
        # Process incoming audio from client
        try:
            while True:
                message = await websocket.receive()
                
                if "text" in message:
                    if message["text"] == "END":
                        print("Received END signal")
                        break
                
                elif "bytes" in message:
                    # Send audio data to Deepgram
                    dg_connection.send(message["bytes"])
        
        except WebSocketDisconnect:
            print("Client disconnected")
        except Exception as e:
            print(f"Error in main loop: {e}")
        
        finally:
            # Cancel background task
            send_task.cancel()
            
            # Close Deepgram connection
            dg_connection.finish()
            
            # Give a moment for final messages
            await asyncio.sleep(0.5)
            
            # Send any remaining messages
            while not message_queue.empty():
                try:
                    message = message_queue.get_nowait()
                    await websocket.send_json(message)
                except:
                    pass
            
            # Send final summary
            if is_finals:
                await websocket.send_json({
                    "status": "complete",
                    "full_transcript": " ".join(is_finals)
                })
    
    except Exception as e:
        print(f"Error: {str(e)}")
        import traceback
        traceback.print_exc()
        try:
            await websocket.send_json({
                "error": str(e),
                "status": "error"
            })
        except:
            pass
    
    finally:
        try:
            await websocket.close()
        except:
            pass

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=8000)