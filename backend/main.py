from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from typing import List, Dict, Optional
import json
import asyncio
from datetime import datetime
import os
from dotenv import load_dotenv
import google.generativeai as genai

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

# Configure Gemini API
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY_MAIN")
genai.configure(api_key=GEMINI_API_KEY)

# Initialize Gemini model
model = genai.GenerativeModel('gemini-2.5-flash')

# In-memory storage for sessions
transcript_sessions = {}

# Load the clinical documentation prompt
CLINICAL_PROMPT_TEMPLATE = """You are a clinical documentation assistant operating in INCREMENTAL / STREAMING mode.

You will receive data in multiple turns.  
Each turn may contain only PARTIAL doctor–patient conversation text.

You will also receive:
1. A patient_data object (authoritative for identity and vitals).
2. A previously generated rx_json object (may be empty on the first turn).
3. A newly received transcript chunk (Hindi, English, or mixed).

Your task is to UPDATE the existing rx_json progressively.

==================================================
STREAMING & STATE MANAGEMENT RULES (CRITICAL)
==================================================
1. Treat the previously generated rx_json as the SINGLE SOURCE OF TRUTH.
2. NEVER delete, reset, or overwrite previously confirmed information.
3. ONLY add or update fields when NEW information is explicitly stated.
4. If the new transcript repeats existing information, DO NOTHING.
5. If new transcript contradicts existing data:
   - Keep the earlier value unless the doctor clearly corrects it.
6. If no new clinical information is found in the current chunk,
   return the rx_json unchanged.

==================================================
TRANSCRIPTION & TRANSLATION
==================================================
7. Translate the new transcript chunk into clean medical English.
8. Merge the meaning into existing fields without duplication.
9. Do NOT restate full transcript content.

==================================================
PATIENT DETAILS & VITALS RULES
==================================================
10. Reason for visit = presentingSymptoms.
11. Do NOT extract vitals from audio.
    Always take vitals ONLY from patient_data.
12. Keep vital values EXACTLY as in patient_data (no number changes).
13. Format vitals as:
    [{{ "name": "<vital type>", "value": "<value with unit>" }}]
14. Infer unit ONLY if unit is missing.
15. Place vitals in BOTH:
    - rx_json.meta.vitals
    - rx_json.prescriptionData.meta.patient.vitals
16. Patient details rules:
    - PatientName and gender ALWAYS come from patient_data.
    - Age and weight: use patient_data if present, else extract from audio.
    - Patient details must always be in English.

==================================================
DIAGNOSIS, HISTORY & EXAMINATION
==================================================
17. "diagnosis" must include ONLY the FINAL diagnosis stated by the doctor.
18. Do NOT infer diagnosis from symptoms.
19. Extract patient self-medication (before this visit)
    → history.pastMedicalHistory.
20. Presenting symptoms →
    - history.presentingSymptoms
    - meta.reasonForVisit

==================================================
MEDICATION RULES
==================================================
21. Medication list must include ONLY medicines newly prescribed or modified.
22. Do NOT duplicate medications already added.
23. Extract usage instructions (after food, morning, etc.)
    → medication.instructions.
24. Frequency format (STRICT):
    - Morning–Afternoon–Night: "1-0-1", "0-1-0"
    - Only 0 or 1 allowed
    - "Twice a day" → "1-0-1"
    - "As needed" → "SOS"
25. Medication "name" MUST NOT include dose.
26. Separate dose correctly:
    Example:
      "Morphin 500 mg" → name="Morphin", dose="500 mg"
27. medicationType MUST be one of:
    ["Tablet","Capsule","Syrup","Drop","Injection","Inhaler","Ointment","Powder"]

==================================================
FOLLOW-UP NUMBER NORMALIZATION
==================================================
28. followUp must be a complete English sentence.
29. Convert ALL spoken or written numbers into digits (language-agnostic).
30. If number meaning is unclear, remove the number phrase safely.

==================================================
OUTPUT RULES (STRICT)
==================================================
31. Generate ONLY valid JSON.
32. Single root key: rx_json.
33. Follow the EXACT schema below.
34. Unknown fields must be "" or [].
35. Do NOT output explanations, comments, markdown, or HTML.
36. Advice must include only lifestyle, food, exercise, or general care.
37. If no medications were prescribed, medications must be [].

==================================================
INPUT DATA FOR THIS TURN
==================================================

PATIENT DATA:
{patient_data}

PREVIOUS RX_JSON:
{previous_rx_json}

NEW TRANSCRIPT CHUNK:
{transcript_chunk}

==================================================
OUTPUT SCHEMA (STRICT – DO NOT MODIFY)
==================================================
{{
  "rx_json": {{
    "meta": {{
      "patientName": "",
      "age": "",
      "weight": "",
      "gender": "",
      "reasonForVisit": "",
      "vitals": [],
      "date": ""
    }},
    "history": {{
      "presentingSymptoms": "",
      "pastMedicalHistory": "",
      "familyHistory": "",
      "socialHistory": "",
      "diagnosticHistory": ""
    }},
    "diagnosis": "",
    "examination": "",
    "impression": "",
    "plan": {{
      "medications": [
        {{
          "name": "",
          "saltName": "",
          "dose": "",
          "frequency": "",
          "duration": "",
          "instructions": null,
          "medicationType": ""
        }}
      ],
      "advice": [],
      "investigations": [],
      "followUp": "",
      "followUpDate": ""
    }},
    "prescriptionData": {{
      "medications": [
        {{
          "name": "",
          "generic": null,
          "dose": null,
          "frequency": null,
          "duration": null,
          "instructions": null,
          "medicationType": ""
        }}
      ],
      "history": {{
        "presentingSymptoms": "",
        "pastMedicalHistory": "",
        "familyHistory": "",
        "socialHistory": "",
        "diagnosticHistory": ""
      }},
      "diagnosis": "",
      "impression": "",
      "advice": [],
      "investigations": [],
      "followUp": null,
      "followUpDate": null,
      "meta": {{
        "patient": {{
          "name": null,
          "age": null,
          "gender": null,
          "weight": null,
          "vitals": null
        }}
      }}
    }}
  }}
}}

Generate the updated rx_json now (JSON only, no explanations):
"""


# Empty RX JSON template
EMPTY_RX_JSON = {
    "rx_json": {
        "meta": {
            "patientName": "",
            "age": "",
            "weight": "",
            "gender": "",
            "reasonForVisit": "",
            "vitals": [],
            "date": datetime.now().strftime("%Y-%m-%d")
        },
        "history": {
            "presentingSymptoms": "",
            "pastMedicalHistory": "",
            "familyHistory": "",
            "socialHistory": "",
            "diagnosticHistory": ""
        },
        "diagnosis": "",
        "examination": "",
        "impression": "",
        "plan": {
            "medications": [],
            "advice": [],
            "investigations": [],
            "followUp": "",
            "followUpDate": ""
        },
        "prescriptionData": {
            "medications": [],
            "history": {
                "presentingSymptoms": "",
                "pastMedicalHistory": "",
                "familyHistory": "",
                "socialHistory": "",
                "diagnosticHistory": ""
            },
            "diagnosis": "",
            "impression": "",
            "advice": [],
            "investigations": [],
            "followUp": None,
            "followUpDate": None,
            "meta": {
                "patient": {
                    "name": None,
                    "age": None,
                    "gender": None,
                    "weight": None,
                    "vitals": None
                }
            }
        }
    }
}


@app.get("/")
def read_root():
    return {
        "message": "Clinical Documentation Backend with Gemini AI",
        "description": "Streaming incremental prescription generation",
        "active_sessions": len(transcript_sessions)
    }


async def process_clinical_transcript(
    transcript_text: str,
    previous_rx_json: dict,
    patient_data: dict,
    websocket: WebSocket
) -> Optional[dict]:
    """
    Process clinical transcript with Gemini using incremental prompt
    """
    try:
        # Format the prompt
        prompt = CLINICAL_PROMPT_TEMPLATE.format(
            patient_data=json.dumps(patient_data, indent=2),
            previous_rx_json=json.dumps(previous_rx_json, indent=2),
            transcript_chunk=transcript_text
        )
        
        print(f"\n🤖 Processing with Gemini (Clinical Mode)...")
        print(f"   Transcript: {transcript_text[:100]}...")
        print(f"   Has previous RX: {bool(previous_rx_json.get('rx_json', {}).get('meta', {}).get('patientName'))}")
        
        # Send status to frontend
        await websocket.send_json({
            "status": "ai_processing",
            "message": "Analyzing clinical data with Gemini AI..."
        })
        
        # Generate response
        response = model.generate_content(prompt)
        
        # Extract JSON from response
        response_text = response.text.strip()

        print(f"   Raw Response: {response_text[:200]}...")
        
        # Remove markdown code blocks if present
        if response_text.startswith("```json"):
            response_text = response_text[7:]
        if response_text.startswith("```"):
            response_text = response_text[3:]
        if response_text.endswith("```"):
            response_text = response_text[:-3]
        
        response_text = response_text.strip()
        
        # Parse JSON
        try:
            rx_json = json.loads(response_text)
            print(f"✓ Successfully parsed RX JSON")
            
            # Send complete RX JSON to frontend
            await websocket.send_json({
                "status": "ai_complete",
                "type": "rx_update",
                "rx_json": rx_json,
                "transcript": transcript_text
            })
            
            return rx_json
            
        except json.JSONDecodeError as e:
            print(f"❌ JSON parse error: {e}")
            print(f"   Response: {response_text[:200]}")
            
            await websocket.send_json({
                "status": "ai_error",
                "error": f"Failed to parse AI response: {str(e)}"
            })
            return None
        
    except Exception as e:
        error_msg = f"Gemini API error: {str(e)}"
        print(f"❌ {error_msg}")
        
        await websocket.send_json({
            "status": "ai_error",
            "error": error_msg
        })
        return None


@app.websocket("/ws/transcripts")
async def handle_transcripts(websocket: WebSocket):
    """
    WebSocket endpoint for clinical transcription streaming
    """
    await websocket.accept()
    
    # Generate unique session ID
    session_id = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
    transcript_sessions[session_id] = {
        "transcripts": [],
        "rx_json_history": [],
        "current_rx_json": EMPTY_RX_JSON.copy(),
        "patient_data": {},
        "start_time": datetime.now().isoformat(),
        "status": "active"
    }
    
    print(f"\n{'='*60}")
    print(f"📱 New Clinical Session Started: {session_id}")
    print(f"{'='*60}\n")
    
    try:
        while True:
            message = await websocket.receive_text()
            data = json.loads(message)
            
            if data["type"] == "patient_data":
                # Receive patient data (first message)
                patient_data = data["data"]
                transcript_sessions[session_id]["patient_data"] = patient_data
                
                print(f"👤 Patient Data Received:")
                print(f"   Name: {patient_data.get('name', 'N/A')}")
                print(f"   Age: {patient_data.get('age', 'N/A')}")
                print(f"   Gender: {patient_data.get('gender', 'N/A')}")
                print()
                
                await websocket.send_json({
                    "status": "patient_data_received",
                    "message": "Patient data stored successfully"
                })
                
            elif data["type"] == "transcript":
                # New transcript received
                transcript_data = data["data"]
                transcript_text = transcript_data["text"]
                timestamp = transcript_data["timestamp"]
                
                # Store transcript
                transcript_sessions[session_id]["transcripts"].append({
                    "text": transcript_text,
                    "timestamp": timestamp,
                    "received_at": datetime.now().isoformat()
                })
                
                print(f"📝 [{session_id}] Transcript:")
                print(f"   Text: {transcript_text}")
                print(f"   Time: {timestamp}")
                print()
                
                # Get current state
                patient_data = transcript_sessions[session_id]["patient_data"]
                previous_rx_json = transcript_sessions[session_id]["current_rx_json"]
                
                # Process with Gemini
                updated_rx_json = await process_clinical_transcript(
                    transcript_text,
                    previous_rx_json,
                    patient_data,
                    websocket
                )
                
                if updated_rx_json:
                    # Update current RX JSON
                    transcript_sessions[session_id]["current_rx_json"] = updated_rx_json
                    
                    # Store in history
                    transcript_sessions[session_id]["rx_json_history"].append({
                        "rx_json": updated_rx_json,
                        "transcript": transcript_text,
                        "timestamp": datetime.now().isoformat()
                    })
                
            elif data["type"] == "end":
                # Session ended
                print(f"\n🏁 Clinical Session Ended: {session_id}")
                transcript_sessions[session_id]["status"] = "completed"
                transcript_sessions[session_id]["end_time"] = datetime.now().isoformat()
                
                # Get final RX JSON
                final_rx_json = transcript_sessions[session_id]["current_rx_json"]
                all_transcripts = transcript_sessions[session_id]["transcripts"]
                
                print(f"\n📊 Session Summary:")
                print(f"   Total Transcripts: {len(all_transcripts)}")
                print(f"   RX Updates: {len(transcript_sessions[session_id]['rx_json_history'])}")
                print(f"\n💊 Final Prescription:")
                print(json.dumps(final_rx_json, indent=2))
                print(f"\n{'='*60}\n")
                
                # Send final summary
                await websocket.send_json({
                    "status": "complete",
                    "message": "Session completed successfully",
                    "session_id": session_id,
                    "final_rx_json": final_rx_json,
                    "statistics": {
                        "total_transcripts": len(all_transcripts),
                        "rx_updates": len(transcript_sessions[session_id]['rx_json_history'])
                    }
                })
                
                break
    
    except WebSocketDisconnect:
        print(f"\n❌ Client disconnected: {session_id}\n")
        transcript_sessions[session_id]["status"] = "disconnected"
    
    except Exception as e:
        print(f"\n⚠️ Error in session {session_id}: {str(e)}\n")
        import traceback
        traceback.print_exc()
        
        try:
            await websocket.send_json({
                "status": "error",
                "message": str(e)
            })
        except:
            pass
    
    finally:
        try:
            await websocket.close()
        except:
            pass


@app.get("/sessions")
async def get_sessions():
    """Get all clinical sessions"""
    return {
        "total_sessions": len(transcript_sessions),
        "sessions": {
            session_id: {
                "transcript_count": len(data["transcripts"]),
                "rx_updates": len(data.get("rx_json_history", [])),
                "status": data["status"],
                "patient": data.get("patient_data", {}).get("name", "Unknown"),
                "start_time": data["start_time"]
            }
            for session_id, data in transcript_sessions.items()
        }
    }


@app.get("/sessions/{session_id}")
async def get_session(session_id: str):
    """Get specific session data"""
    if session_id not in transcript_sessions:
        return {"error": "Session not found"}
    
    return transcript_sessions[session_id]


@app.get("/sessions/{session_id}/rx")
async def get_session_rx(session_id: str):
    """Get current RX JSON for a session"""
    if session_id not in transcript_sessions:
        return {"error": "Session not found"}
    
    return transcript_sessions[session_id]["current_rx_json"]


@app.post("/test-gemini")
async def test_gemini():
    """Test endpoint to verify Gemini API"""
    try:
        response = model.generate_content("Say 'Gemini API is working!' in one sentence.")
        return {
            "status": "success",
            "response": response.text
        }
    except Exception as e:
        return {
            "status": "error",
            "error": str(e)
        }


if __name__ == "__main__":
    import uvicorn
    print("\n" + "="*60)
    print("🏥 Clinical Documentation Backend with Gemini AI")
    print("="*60)
    print("\n📋 Architecture:")
    print("   Deepgram STT → Backend → Gemini (Clinical Prompt) → RX JSON")
    print("\n🔧 Endpoints:")
    print("   - WebSocket: ws://localhost:8000/ws/transcripts")
    print("   - GET: http://localhost:8000/sessions")
    print("   - GET: http://localhost:8000/sessions/{id}")
    print("   - GET: http://localhost:8000/sessions/{id}/rx")
    print("   - POST: http://localhost:8000/test-gemini")
    print("\n💡 Features:")
    print("   - Incremental RX JSON generation")
    print("   - State management across transcript chunks")
    print("   - Clinical documentation with strict rules")
    print("   - Hindi/English mixed language support")
    print("\n🔑 Setup:")
    print("   export GEMINI_API_KEY=your_key")
    print("\n" + "="*60 + "\n")
    
    uvicorn.run(app, host="0.0.0.0", port=8000)