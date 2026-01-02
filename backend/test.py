import requests
import json
import os
from dotenv import load_dotenv

load_dotenv()

API_KEY = os.getenv("GEMINI_API_KEY_TEST")

url = (
    "https://generativelanguage.googleapis.com/v1/models/"
    "gemini-2.5-flash:generateContent"
    f"?key={API_KEY}"
)

payload = {
    "contents": [
        {
            "parts": [
                {"text": "Reply with exactly this sentence: Gemini API is working."}
            ]
        }
    ]
}

headers = {"Content-Type": "application/json"}

response = requests.post(url, headers=headers, json=payload)

print("Status Code:", response.status_code)
print("Raw Response:")
print(response.text)

if response.status_code == 200:
    data = response.json()
    print("\nExtracted Text:")
    print(data["candidates"][0]["content"]["parts"][0]["text"])
