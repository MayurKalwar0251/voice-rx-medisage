import { useState, useRef, useEffect } from "react";
import { createClient, LiveTranscriptionEvents } from "@deepgram/sdk";
import "./App.css";

// Deepgram API Key - Replace with your key or use environment variable
const DEEPGRAM_API_KEY = "4357a3f15045cb4c12a2ba6619be40f7cefa0270";

function App() {
  const [isRecording, setIsRecording] = useState(false);
  const [transcripts, setTranscripts] = useState([]);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [status, setStatus] = useState("Ready to start");
  const [error, setError] = useState("");
  const [backendStatus, setBackendStatus] = useState("Not connected");
  const [processingStatus, setProcessingStatus] = useState([]);
  const [aiResponses, setAiResponses] = useState([]);
  const [currentRxJson, setCurrentRxJson] = useState(null);
  const [rxHistory, setRxHistory] = useState([]);
  const [showPatientForm, setShowPatientForm] = useState(true);
  const [patientData, setPatientData] = useState({
    name: "",
    age: "",
    gender: "",
    weight: "",
    vitals: [],
  });
  const [currentAiResponse, setCurrentAiResponse] = useState("");
  const [finalSummary, setFinalSummary] = useState("");

  const deepgramRef = useRef(null);
  const connectionRef = useRef(null);
  const backendWsRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioContextRef = useRef(null);
  const processorRef = useRef(null);
  const streamRef = useRef(null);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (connectionRef.current) {
        connectionRef.current.finish();
      }
      if (backendWsRef.current) {
        backendWsRef.current.close();
      }
    };
  }, []);

  const connectToBackend = () => {
    return new Promise((resolve, reject) => {
      try {
        const ws = new WebSocket("ws://localhost:8000/ws/transcripts");
        backendWsRef.current = ws;

        ws.onopen = () => {
          console.log("✓ Connected to backend");
          setBackendStatus("Connected");
          resolve();
        };

        ws.onmessage = (event) => {
          const data = JSON.parse(event.data);
          console.log("Backend response:", data);

          if (data.status === "processing") {
            setProcessingStatus((prev) => [
              ...prev,
              {
                message: data.message,
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
          } else if (data.status === "ai_processing") {
            setProcessingStatus((prev) => [
              ...prev,
              {
                message: "🤖 " + data.message,
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
            setCurrentAiResponse("");
          } else if (data.status === "ai_streaming" && data.type === "chunk") {
            // Streaming AI response chunks
            setCurrentAiResponse(data.accumulated_text);
          } else if (data.status === "ai_complete") {
            // AI response complete
            setAiResponses((prev) => [
              ...prev,
              {
                response: data.full_response,
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
            setCurrentAiResponse("");
            setProcessingStatus((prev) => [
              ...prev,
              {
                message: "✓ AI analysis complete",
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
          } else if (data.status === "final_processing") {
            setProcessingStatus((prev) => [
              ...prev,
              {
                message: "📊 " + data.message,
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
            setFinalSummary("");
          } else if (data.status === "final_streaming") {
            // Final summary streaming
            setFinalSummary(data.accumulated_text);
          } else if (data.status === "complete") {
            setProcessingStatus((prev) => [
              ...prev,
              {
                message: "✓ Session complete",
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
            setStatus("Recording complete - All processing finished");
          } else if (data.status === "ai_error") {
            setError(data.error);
          }
        };

        ws.onerror = (error) => {
          console.error("Backend WebSocket error:", error);
          setBackendStatus("Connection error");
          reject(error);
        };

        ws.onclose = () => {
          console.log("Backend WebSocket closed");
          setBackendStatus("Disconnected");
        };
      } catch (err) {
        reject(err);
      }
    });
  };

  const startRecording = async () => {
    try {
      setError("");
      setTranscripts([]);
      setInterimTranscript("");
      setProcessingStatus([]);
      setStatus("Connecting...");

      // Connect to backend first
      await connectToBackend();

      // Get microphone access
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          sampleRate: 16000,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;

      // Initialize Deepgram client
      const deepgram = createClient(DEEPGRAM_API_KEY);
      deepgramRef.current = deepgram;

      // Create live transcription connection
      const connection = deepgram.listen.live({
        model: "nova-2-medical",
        language: "en",
        smart_format: true,
        interim_results: true,
        punctuate: true,
        encoding: "linear16",
        sample_rate: 16000,
        channels: 1,
        utterances: true,
        // // Increase these values to make chunks longer (10 seconds)
        // utterance_end_ms: 10000, // Wait 10 seconds of silence before finalizing
        // vad_turnoff: 10000, // Voice Activity Detection timeout (10 seconds)
      });
      connectionRef.current = connection;

      // Setup Deepgram event handlers
      connection.on(LiveTranscriptionEvents.Open, () => {
        console.log("✓ Deepgram connection opened");
        setStatus("Recording... Speak now");
        setIsRecording(true);

        // Setup audio processing
        const audioContext = new (window.AudioContext ||
          window.webkitAudioContext)({
          sampleRate: 16000,
        });
        audioContextRef.current = audioContext;

        const source = audioContext.createMediaStreamSource(stream);
        const processor = audioContext.createScriptProcessor(4096, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (e) => {
          if (connection.getReadyState() === 1) {
            const inputData = e.inputBuffer.getChannelData(0);

            // Convert Float32Array to Int16Array (PCM)
            const pcmData = new Int16Array(inputData.length);
            for (let i = 0; i < inputData.length; i++) {
              const s = Math.max(-1, Math.min(1, inputData[i]));
              pcmData[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
            }

            // Send to Deepgram
            connection.send(pcmData.buffer);
          }
        };

        source.connect(processor);
        processor.connect(audioContext.destination);
      });

      connection.on(LiveTranscriptionEvents.Transcript, (data) => {
        const transcript = data.channel.alternatives[0].transcript;

        if (transcript && transcript.length > 0) {
          if (data.is_final) {
            console.log("Final transcript:", transcript);

            // Add to transcripts array
            const newTranscript = {
              text: transcript,
              timestamp: new Date().toLocaleTimeString(),
              confidence: data.channel.alternatives[0].confidence,
            };
            setTranscripts((prev) => [...prev, newTranscript]);
            setInterimTranscript("");

            // Send to backe  nd for processing
            if (
              backendWsRef.current &&
              backendWsRef.current.readyState === WebSocket.OPEN
            ) {
              backendWsRef.current.send(
                JSON.stringify({
                  type: "transcript",
                  data: newTranscript,
                })
              );
              console.log("→ Sent to backend:", transcript);
            }
          } else {
            // Interim result
            setInterimTranscript(transcript);
          }
        }
      });

      connection.on(LiveTranscriptionEvents.Metadata, (data) => {
        console.log("Metadata:", data);
      });

      connection.on(LiveTranscriptionEvents.Error, (error) => {
        console.error("Deepgram error:", error);
        setError(`Deepgram error: ${error.message || error}`);
        setStatus("Error occurred");
      });

      connection.on(LiveTranscriptionEvents.Close, () => {
        console.log("Deepgram connection closed");
      });
    } catch (err) {
      console.error("Error starting recording:", err);
      setError(`Error: ${err.message}`);
      setStatus("Error");
      setIsRecording(false);
    }
  };

  const stopRecording = () => {
    setStatus("Stopping...");
    setIsRecording(false);
    setInterimTranscript("");

    // Stop audio processing
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }

    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }

    // Stop microphone
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    // Close Deepgram connection
    if (connectionRef.current) {
      connectionRef.current.finish();
      connectionRef.current = null;
    }

    // Send END signal to backend
    if (
      backendWsRef.current &&
      backendWsRef.current.readyState === WebSocket.OPEN
    ) {
      backendWsRef.current.send(JSON.stringify({ type: "end" }));
      console.log("→ Sent END signal to backend");
    }

    setStatus("Recording stopped");
  };

  const clearAll = () => {
    setTranscripts([]);
    setInterimTranscript("");
    setProcessingStatus([]);
    setAiResponses([]);
    setCurrentAiResponse("");
    setFinalSummary("");
    setError("");
    setStatus("Ready to start");
  };

  const copyAllText = () => {
    const fullText = transcripts.map((t) => t.text).join(" ");
    navigator.clipboard.writeText(fullText);
    setStatus("Copied to clipboard!");
    setTimeout(() => setStatus("Ready to start"), 2000);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-indigo-50 via-purple-50 to-pink-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-3xl shadow-2xl p-8 max-w-6xl w-full">
        <div className="text-center mb-8">
          <h1 className="text-5xl font-bold mb-3 bg-gradient-to-r from-indigo-600 to-purple-600 bg-clip-text text-transparent">
            Real-Time Voice Transcription
          </h1>
          <p className="text-gray-600 text-lg">
            Industry-standard STT pipeline: Deepgram → Backend → AI Processing
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 mb-6">
          {/* Status Panel */}
          <div className="bg-gradient-to-br from-blue-50 to-indigo-50 rounded-2xl p-6 border border-indigo-200">
            <h3 className="text-lg font-bold text-indigo-900 mb-4">
              System Status
            </h3>

            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-700">Recording:</span>
                <span
                  className={`font-semibold ${
                    isRecording ? "text-red-600 animate-pulse" : "text-gray-500"
                  }`}
                >
                  {isRecording ? "● LIVE" : "○ Stopped"}
                </span>
              </div>

              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-700">Backend:</span>
                <span
                  className={`font-semibold ${
                    backendStatus === "Connected"
                      ? "text-green-600"
                      : "text-gray-500"
                  }`}
                >
                  {backendStatus}
                </span>
              </div>

              <div className="pt-3 border-t border-indigo-200">
                <p className="text-sm text-gray-600 mb-1">Current Status:</p>
                <p className="text-base font-semibold text-indigo-700">
                  {status}
                </p>
              </div>
            </div>
          </div>

          {/* Stats Panel */}
          <div className="bg-gradient-to-br from-purple-50 to-pink-50 rounded-2xl p-6 border border-purple-200">
            <h3 className="text-lg font-bold text-purple-900 mb-4">
              Statistics
            </h3>

            <div className="space-y-3">
              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-700">Transcripts:</span>
                <span className="text-2xl font-bold text-purple-600">
                  {transcripts.length}
                </span>
              </div>

              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-700">Total Words:</span>
                <span className="text-2xl font-bold text-purple-600">
                  {transcripts.reduce(
                    (sum, t) => sum + t.text.split(" ").length,
                    0
                  )}
                </span>
              </div>

              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-700">Backend Events:</span>
                <span className="text-2xl font-bold text-purple-600">
                  {processingStatus.length}
                </span>
              </div>

              <div className="flex justify-between items-center">
                <span className="text-sm text-gray-700">AI Responses:</span>
                <span className="text-2xl font-bold text-purple-600">
                  {aiResponses.length}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Controls */}
        <div className="flex gap-4 justify-center mb-6 flex-wrap">
          <button
            onClick={startRecording}
            disabled={isRecording}
            className={`px-8 py-4 rounded-xl font-bold text-white text-lg shadow-lg transition-all transform hover:scale-105 ${
              isRecording
                ? "bg-gray-400 cursor-not-allowed"
                : "bg-gradient-to-r from-green-500 to-emerald-600 hover:from-green-600 hover:to-emerald-700"
            }`}
          >
            {isRecording ? "● Recording..." : "▶ Start Recording"}
          </button>

          <button
            onClick={stopRecording}
            disabled={!isRecording}
            className={`px-8 py-4 rounded-xl font-bold text-white text-lg shadow-lg transition-all transform hover:scale-105 ${
              !isRecording
                ? "bg-gray-400 cursor-not-allowed"
                : "bg-gradient-to-r from-red-500 to-pink-600 hover:from-red-600 hover:to-pink-700"
            }`}
          >
            ■ Stop Recording
          </button>

          {transcripts.length > 0 && !isRecording && (
            <>
              <button
                onClick={copyAllText}
                className="px-6 py-4 rounded-xl font-bold text-white text-lg bg-gradient-to-r from-blue-500 to-cyan-600 hover:from-blue-600 hover:to-cyan-700 shadow-lg transition-all transform hover:scale-105"
              >
                📋 Copy All
              </button>
              <button
                onClick={clearAll}
                className="px-6 py-4 rounded-xl font-bold text-white text-lg bg-gradient-to-r from-gray-500 to-slate-600 hover:from-gray-600 hover:to-slate-700 shadow-lg transition-all transform hover:scale-105"
              >
                🗑️ Clear
              </button>
            </>
          )}
        </div>

        {/* Error Display */}
        {error && (
          <div className="bg-red-50 border-2 border-red-200 rounded-xl p-4 mb-6">
            <p className="text-red-700 font-semibold">⚠️ {error}</p>
          </div>
        )}

        {/* Transcripts Display */}
        {(transcripts.length > 0 || interimTranscript) && (
          <div className="bg-gradient-to-br from-indigo-50 to-purple-50 border-2 border-indigo-200 rounded-2xl p-6 mb-6 max-h-96 overflow-y-auto">
            <h3 className="text-xl font-bold text-indigo-900 mb-4">
              Live Transcription
            </h3>
            <div className="space-y-3">
              {transcripts.map((item, index) => (
                <div
                  key={index}
                  className="bg-white rounded-xl p-4 border-l-4 border-indigo-500 shadow-sm hover:shadow-md transition-shadow"
                >
                  <div className="flex justify-between items-start mb-2">
                    <span className="text-xs font-bold text-indigo-600 bg-indigo-100 px-3 py-1 rounded-full">
                      #{index + 1}
                    </span>
                    <span className="text-xs text-gray-500">
                      {item.timestamp}
                    </span>
                  </div>
                  <p className="text-gray-800 text-lg leading-relaxed">
                    {item.text}
                  </p>
                  {item.confidence && (
                    <p className="text-xs text-gray-500 mt-2">
                      Confidence: {(item.confidence * 100).toFixed(1)}%
                    </p>
                  )}
                </div>
              ))}

              {interimTranscript && (
                <div className="bg-gray-50 rounded-xl p-4 border-l-4 border-gray-300 italic">
                  <p className="text-gray-500 text-lg">{interimTranscript}</p>
                  <p className="text-xs text-gray-400 mt-1">Processing...</p>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Backend Processing Status */}
        {processingStatus.length > 0 && (
          <div className="bg-gradient-to-br from-green-50 to-emerald-50 border-2 border-green-200 rounded-2xl p-6 mb-6 max-h-64 overflow-y-auto">
            <h3 className="text-xl font-bold text-green-900 mb-4">
              Backend Processing Log
            </h3>
            <div className="space-y-2">
              {processingStatus.map((item, index) => (
                <div
                  key={index}
                  className="flex items-center justify-between bg-white rounded-lg p-3 shadow-sm"
                >
                  <span className="text-sm text-gray-700">{item.message}</span>
                  <span className="text-xs text-gray-500">
                    {item.timestamp}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* AI Responses Display */}
        {(aiResponses.length > 0 || currentAiResponse) && (
          <div className="bg-gradient-to-br from-blue-50 to-cyan-50 border-2 border-blue-200 rounded-2xl p-6 mb-6 max-h-96 overflow-y-auto">
            <h3 className="text-xl font-bold text-blue-900 mb-4">
              🤖 Gemini AI Analysis
            </h3>
            <div className="space-y-4">
              {aiResponses.map((item, index) => (
                <div
                  key={index}
                  className="bg-white rounded-xl p-5 border-l-4 border-blue-500 shadow-md"
                >
                  <div className="flex justify-between items-start mb-3">
                    <span className="text-xs font-bold text-blue-600 bg-blue-100 px-3 py-1 rounded-full">
                      AI Response #{index + 1}
                    </span>
                    <span className="text-xs text-gray-500">
                      {item.timestamp}
                    </span>
                  </div>
                  <div className="prose prose-sm max-w-none">
                    <p className="text-gray-800 whitespace-pre-wrap leading-relaxed">
                      {item.response}
                    </p>
                  </div>
                </div>
              ))}

              {currentAiResponse && (
                <div className="bg-blue-50 rounded-xl p-5 border-l-4 border-blue-300 animate-pulse">
                  <div className="flex items-center mb-3">
                    <span className="text-xs font-bold text-blue-600 bg-blue-100 px-3 py-1 rounded-full">
                      Streaming...
                    </span>
                  </div>
                  <div className="prose prose-sm max-w-none">
                    <p className="text-gray-700 whitespace-pre-wrap leading-relaxed">
                      {currentAiResponse}
                    </p>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Final Summary Display */}
        {finalSummary && (
          <div className="bg-gradient-to-br from-purple-50 to-pink-50 border-2 border-purple-200 rounded-2xl p-6 mb-6">
            <h3 className="text-xl font-bold text-purple-900 mb-4">
              📊 Final Summary
            </h3>
            <div className="bg-white rounded-xl p-6 shadow-lg">
              <div className="prose prose-sm max-w-none">
                <p className="text-gray-800 whitespace-pre-wrap leading-relaxed">
                  {finalSummary}
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Info Panel */}
        <div className="bg-gradient-to-br from-amber-50 to-yellow-50 border-2 border-amber-200 rounded-2xl p-6">
          <h3 className="text-lg font-bold text-amber-900 mb-3">
            🎯 Architecture Flow
          </h3>
          <div className="space-y-2 text-sm text-amber-800">
            <p className="flex items-center gap-2">
              <span className="font-bold">1.</span> Microphone captures audio in
              real-time
            </p>
            <p className="flex items-center gap-2">
              <span className="font-bold">2.</span> Deepgram STT converts audio
              → text instantly
            </p>
            <p className="flex items-center gap-2">
              <span className="font-bold">3.</span> Transcripts stream to
              backend via WebSocket
            </p>
            <p className="flex items-center gap-2">
              <span className="font-bold">4.</span> Backend processes/stores for
              AI summarization
            </p>
          </div>
          <div className="mt-4 pt-4 border-t border-amber-300">
            <p className="text-xs text-amber-700">
              💡 <strong>Pro Tip:</strong> This architecture allows you to
              easily integrate AI APIs (OpenAI, Claude, etc.) in the backend to
              summarize, analyze, or process transcripts in real-time or batch
              mode.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
