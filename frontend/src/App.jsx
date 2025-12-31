import { useState, useRef, useEffect } from "react";
import { createClient, LiveTranscriptionEvents } from "@deepgram/sdk";
import "./App.css";

const DEEPGRAM_API_KEY = "4357a3f15045cb4c12a2ba6619be40f7cefa0270";
const BATCH_INTERVAL_MS = 15000; // 15 seconds

function App() {
  const [isRecording, setIsRecording] = useState(false);
  const [transcripts, setTranscripts] = useState([]);
  const [currentBatchTranscripts, setCurrentBatchTranscripts] = useState([]);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [status, setStatus] = useState("Ready to start");
  const [error, setError] = useState("");
  const [backendStatus, setBackendStatus] = useState("Not connected");
  const [processingStatus, setProcessingStatus] = useState([]);
  const [currentRxJson, setCurrentRxJson] = useState(null);
  const [rxHistory, setRxHistory] = useState([]);
  const [showPatientForm, setShowPatientForm] = useState(true);
  const [patientData, setPatientData] = useState({
    name: "",
    age: "",
    gender: "Male",
    weight: "",
    vitals: [],
  });
  const [batchCount, setBatchCount] = useState(0);
  const [countdown, setCountdown] = useState(15);

  const deepgramRef = useRef(null);
  const connectionRef = useRef(null);
  const backendWsRef = useRef(null);
  const audioContextRef = useRef(null);
  const processorRef = useRef(null);
  const streamRef = useRef(null);
  const batchIntervalRef = useRef(null);
  const countdownIntervalRef = useRef(null);
  const pendingTranscriptsRef = useRef([]);

  useEffect(() => {
    return () => {
      if (connectionRef.current) connectionRef.current.finish();
      if (backendWsRef.current) backendWsRef.current.close();
      if (batchIntervalRef.current) clearInterval(batchIntervalRef.current);
      if (countdownIntervalRef.current)
        clearInterval(countdownIntervalRef.current);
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

          if (data.status === "patient_data_received") {
            setProcessingStatus((prev) => [
              ...prev,
              {
                message: "✓ Patient data stored",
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
          } else if (
            data.status === "ai_complete" &&
            data.type === "rx_update"
          ) {
            setCurrentRxJson(data.rx_json);
            setRxHistory((prev) => [
              ...prev,
              {
                rx_json: data.rx_json,
                transcript: data.transcript,
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
            setProcessingStatus((prev) => [
              ...prev,
              {
                message: "✓ RX JSON updated",
                timestamp: new Date().toLocaleTimeString(),
              },
            ]);
          } else if (data.status === "complete") {
            if (data.final_rx_json) {
              setCurrentRxJson(data.final_rx_json);
            }
            setStatus("Recording complete - Prescription generated");
          } else if (data.status === "ai_error") {
            setError(data.error);
          }
        };

        ws.onerror = (error) => {
          console.error("Backend error:", error);
          setBackendStatus("Connection error");
          reject(error);
        };

        ws.onclose = () => {
          console.log("Backend closed");
          setBackendStatus("Disconnected");
        };
      } catch (err) {
        reject(err);
      }
    });
  };

  const sendBatchToBackend = () => {
    if (pendingTranscriptsRef.current.length === 0) {
      console.log("No transcripts to send in this batch");
      return;
    }

    // Combine all pending transcripts into one batch
    const batchText = pendingTranscriptsRef.current
      .map((t) => t.text)
      .join(" ");

    console.log(
      `📦 Sending batch ${batchCount + 1}: ${batchText.substring(0, 100)}...`
    );

    const batchTranscript = {
      text: batchText,
      timestamp: new Date().toLocaleTimeString(),
      confidence:
        pendingTranscriptsRef.current.reduce(
          (sum, t) => sum + (t.confidence || 0),
          0
        ) / pendingTranscriptsRef.current.length,
      batch_number: batchCount + 1,
      transcript_count: pendingTranscriptsRef.current.length,
    };

    // Send to backend
    if (
      backendWsRef.current &&
      backendWsRef.current.readyState === WebSocket.OPEN
    ) {
      backendWsRef.current.send(
        JSON.stringify({
          type: "transcript",
          data: batchTranscript,
        })
      );

      setProcessingStatus((prev) => [
        ...prev,
        {
          message: `📦 Batch ${batchCount + 1} sent (${
            pendingTranscriptsRef.current.length
          } transcripts)`,
          timestamp: new Date().toLocaleTimeString(),
        },
      ]);
    }

    // Update batch count
    setBatchCount((prev) => prev + 1);

    // Clear pending transcripts
    pendingTranscriptsRef.current = [];

    // Reset countdown
    setCountdown(15);
  };

  const startRecording = async () => {
    try {
      if (!patientData.name || !patientData.age || !patientData.gender) {
        setError("Please fill in patient name, age, and gender");
        return;
      }

      setError("");
      setTranscripts([]);
      setCurrentBatchTranscripts([]);
      setInterimTranscript("");
      setProcessingStatus([]);
      setRxHistory([]);
      setCurrentRxJson(null);
      setBatchCount(0);
      setCountdown(15);
      pendingTranscriptsRef.current = [];
      setStatus("Connecting...");
      setShowPatientForm(false);

      await connectToBackend();

      // Send patient data
      if (
        backendWsRef.current &&
        backendWsRef.current.readyState === WebSocket.OPEN
      ) {
        backendWsRef.current.send(
          JSON.stringify({
            type: "patient_data",
            data: patientData,
          })
        );
        console.log("→ Sent patient data to backend");
      }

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

      const deepgram = createClient(DEEPGRAM_API_KEY);
      deepgramRef.current = deepgram;

      const connection = deepgram.listen.live({
        model: "nova-3",
        language: "hi",
        smart_format: true,
        interim_results: true,
        punctuate: true,
        encoding: "linear16",
        sample_rate: 16000,
        channels: 1,
      });
      connectionRef.current = connection;

      connection.on(LiveTranscriptionEvents.Open, () => {
        console.log("✓ Deepgram connection opened");
        setStatus("Recording... Speak now");
        setIsRecording(true);

        // Start batch interval timer (send every 15 seconds)
        batchIntervalRef.current = setInterval(() => {
          sendBatchToBackend();
        }, BATCH_INTERVAL_MS);

        // Start countdown timer (visual feedback)
        countdownIntervalRef.current = setInterval(() => {
          setCountdown((prev) => {
            if (prev <= 1) {
              return 15;
            }
            return prev - 1;
          });
        }, 1000);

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
            const pcmData = new Int16Array(inputData.length);
            for (let i = 0; i < inputData.length; i++) {
              const s = Math.max(-1, Math.min(1, inputData[i]));
              pcmData[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
            }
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

            const newTranscript = {
              text: transcript,
              timestamp: new Date().toLocaleTimeString(),
              confidence: data.channel.alternatives[0].confidence,
            };

            // Add to display
            setTranscripts((prev) => [...prev, newTranscript]);
            setCurrentBatchTranscripts((prev) => [...prev, newTranscript]);

            // Add to pending batch (will be sent in next 15-second interval)
            pendingTranscriptsRef.current.push(newTranscript);

            setInterimTranscript("");

            console.log(
              `✓ Transcript added to batch (${pendingTranscriptsRef.current.length} pending)`
            );
          } else {
            setInterimTranscript(transcript);
          }
        }
      });

      connection.on(LiveTranscriptionEvents.Error, (error) => {
        console.error("Deepgram error:", error);
        setError(`Deepgram error: ${error.message || error}`);
      });

      connection.on(LiveTranscriptionEvents.Close, () => {
        console.log("Deepgram connection closed");
      });
    } catch (err) {
      console.error("Error:", err);
      setError(`Error: ${err.message}`);
      setIsRecording(false);
    }
  };

  const stopRecording = () => {
    setStatus("Finalizing...");
    setIsRecording(false);
    setInterimTranscript("");

    // Clear intervals
    if (batchIntervalRef.current) {
      clearInterval(batchIntervalRef.current);
      batchIntervalRef.current = null;
    }
    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }

    // Send any remaining transcripts
    if (pendingTranscriptsRef.current.length > 0) {
      console.log(
        `📦 Sending final batch with ${pendingTranscriptsRef.current.length} transcripts`
      );
      sendBatchToBackend();
    }

    // Stop audio
    if (processorRef.current) {
      processorRef.current.disconnect();
      processorRef.current = null;
    }

    if (audioContextRef.current) {
      audioContextRef.current.close();
      audioContextRef.current = null;
    }

    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }

    if (connectionRef.current) {
      connectionRef.current.finish();
      connectionRef.current = null;
    }

    // Send END signal to backend
    setTimeout(() => {
      if (
        backendWsRef.current &&
        backendWsRef.current.readyState === WebSocket.OPEN
      ) {
        backendWsRef.current.send(JSON.stringify({ type: "end" }));
        console.log("→ Sent END signal to backend");
      }
    }, 500);

    setStatus("Processing complete");
  };

  const clearAll = () => {
    setTranscripts([]);
    setCurrentBatchTranscripts([]);
    setInterimTranscript("");
    setProcessingStatus([]);
    setRxHistory([]);
    setCurrentRxJson(null);
    setBatchCount(0);
    setCountdown(15);
    pendingTranscriptsRef.current = [];
    setError("");
    setStatus("Ready to start");
    setShowPatientForm(true);
  };

  const downloadRxJson = () => {
    if (!currentRxJson) return;
    const blob = new Blob([JSON.stringify(currentRxJson, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `prescription_${patientData.name}_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const copyAllText = () => {
    const fullText = transcripts.map((t) => t.text).join(" ");
    navigator.clipboard.writeText(fullText);
    setStatus("Copied to clipboard!");
    setTimeout(() => setStatus("Ready to start"), 2000);
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-blue-50 via-indigo-50 to-purple-50 p-4">
      <div className="max-w-7xl mx-auto">
        <div className="text-center mb-8 pt-8">
          <h1 className="text-5xl font-bold mb-3 bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
            🏥 Clinical Voice Documentation
          </h1>
          <p className="text-gray-600 text-lg">
            Optimized: 15-second batching • Reduced API calls • Real-time
            transcription
          </p>
        </div>

        {/* Patient Form */}
        {showPatientForm && (
          <div className="bg-white rounded-2xl shadow-xl p-8 mb-6">
            <h2 className="text-2xl font-bold text-gray-800 mb-6">
              Patient Information
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">
                  Patient Name *
                </label>
                <input
                  type="text"
                  value={patientData.name}
                  onChange={(e) =>
                    setPatientData({ ...patientData, name: e.target.value })
                  }
                  className="w-full px-4 py-3 border-2 border-gray-300 rounded-lg focus:border-blue-500 focus:outline-none"
                  placeholder="Enter patient name"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">
                  Age *
                </label>
                <input
                  type="number"
                  value={patientData.age}
                  onChange={(e) =>
                    setPatientData({ ...patientData, age: e.target.value })
                  }
                  className="w-full px-4 py-3 border-2 border-gray-300 rounded-lg focus:border-blue-500 focus:outline-none"
                  placeholder="Enter age"
                />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">
                  Gender *
                </label>
                <select
                  value={patientData.gender}
                  onChange={(e) =>
                    setPatientData({ ...patientData, gender: e.target.value })
                  }
                  className="w-full px-4 py-3 border-2 border-gray-300 rounded-lg focus:border-blue-500 focus:outline-none"
                >
                  <option>Male</option>
                  <option>Female</option>
                  <option>Other</option>
                </select>
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-2">
                  Weight (kg)
                </label>
                <input
                  type="number"
                  value={patientData.weight}
                  onChange={(e) =>
                    setPatientData({ ...patientData, weight: e.target.value })
                  }
                  className="w-full px-4 py-3 border-2 border-gray-300 rounded-lg focus:border-blue-500 focus:outline-none"
                  placeholder="Enter weight"
                />
              </div>
            </div>
          </div>
        )}

        {/* Status Dashboard */}
        <div className="bg-white rounded-2xl shadow-xl p-6 mb-6">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            <div>
              <p className="text-sm text-gray-600">Status</p>
              <p
                className={`text-lg font-bold ${
                  isRecording ? "text-red-600 animate-pulse" : "text-gray-800"
                }`}
              >
                {isRecording ? "● RECORDING" : status}
              </p>
            </div>
            <div>
              <p className="text-sm text-gray-600">Backend</p>
              <p
                className={`text-lg font-bold ${
                  backendStatus === "Connected"
                    ? "text-green-600"
                    : "text-gray-500"
                }`}
              >
                {backendStatus}
              </p>
            </div>
            <div>
              <p className="text-sm text-gray-600">Transcripts</p>
              <p className="text-2xl font-bold text-blue-600">
                {transcripts.length}
              </p>
            </div>
            <div>
              <p className="text-sm text-gray-600">Batches Sent</p>
              <p className="text-2xl font-bold text-purple-600">{batchCount}</p>
            </div>
            <div>
              <p className="text-sm text-gray-600">Next Batch In</p>
              <p className="text-2xl font-bold text-orange-600">
                {isRecording ? `${countdown}s` : "-"}
              </p>
            </div>
          </div>

          {isRecording && (
            <div className="mt-4 bg-gradient-to-r from-orange-100 to-yellow-100 rounded-lg p-3">
              <div className="flex items-center justify-between">
                <span className="text-sm font-semibold text-orange-800">
                  📦 Current batch: {pendingTranscriptsRef.current.length}{" "}
                  transcripts pending
                </span>
                <div className="flex-1 mx-4">
                  <div className="h-2 bg-white rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-orange-500 to-yellow-500 transition-all duration-1000"
                      style={{ width: `${((15 - countdown) / 15) * 100}%` }}
                    ></div>
                  </div>
                </div>
                <span className="text-xs text-orange-700">
                  {countdown}s until batch send
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Controls */}
        <div className="flex gap-4 justify-center mb-6 flex-wrap">
          <button
            onClick={startRecording}
            disabled={isRecording}
            className={`px-8 py-4 rounded-xl font-bold text-white text-lg shadow-lg transition-all ${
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
            className={`px-8 py-4 rounded-xl font-bold text-white text-lg shadow-lg transition-all ${
              !isRecording
                ? "bg-gray-400 cursor-not-allowed"
                : "bg-gradient-to-r from-red-500 to-pink-600 hover:from-red-600 hover:to-pink-700"
            }`}
          >
            ■ Stop Recording
          </button>

          {currentRxJson && !isRecording && (
            <>
              <button
                onClick={downloadRxJson}
                className="px-6 py-4 rounded-xl font-bold text-white text-lg bg-gradient-to-r from-blue-500 to-cyan-600 hover:from-blue-600 hover:to-cyan-700 shadow-lg"
              >
                💾 Download RX
              </button>
              <button
                onClick={copyAllText}
                className="px-6 py-4 rounded-xl font-bold text-white text-lg bg-gradient-to-r from-indigo-500 to-purple-600 hover:from-indigo-600 hover:to-purple-700 shadow-lg"
              >
                📋 Copy Text
              </button>
              <button
                onClick={clearAll}
                className="px-6 py-4 rounded-xl font-bold text-white text-lg bg-gradient-to-r from-gray-500 to-slate-600 hover:from-gray-600 hover:to-slate-700 shadow-lg"
              >
                🗑️ Clear
              </button>
            </>
          )}
        </div>

        {error && (
          <div className="bg-red-50 border-2 border-red-200 rounded-xl p-4 mb-6">
            <p className="text-red-700 font-semibold">⚠️ {error}</p>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Transcripts */}
          {(transcripts.length > 0 || interimTranscript) && (
            <div className="bg-white rounded-2xl shadow-xl p-6 max-h-96 overflow-y-auto">
              <h3 className="text-xl font-bold text-gray-800 mb-4">
                📝 Live Transcription
              </h3>
              <div className="space-y-3">
                {transcripts.map((item, index) => (
                  <div
                    key={index}
                    className="bg-blue-50 rounded-lg p-3 border-l-4 border-blue-500"
                  >
                    <p className="text-sm text-gray-800">{item.text}</p>
                    <p className="text-xs text-gray-500 mt-1">
                      {item.timestamp}
                    </p>
                  </div>
                ))}
                {interimTranscript && (
                  <div className="bg-gray-100 rounded-lg p-3 border-l-4 border-gray-300 italic">
                    <p className="text-sm text-gray-600">{interimTranscript}</p>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* RX JSON */}
          {currentRxJson && (
            <div className="bg-white rounded-2xl shadow-xl p-6 max-h-96 overflow-y-auto">
              <h3 className="text-xl font-bold text-gray-800 mb-4">
                💊 Generated Prescription
              </h3>
              <div className="bg-gray-50 rounded-lg p-4 font-mono text-xs overflow-x-auto">
                <pre>{JSON.stringify(currentRxJson, null, 2)}</pre>
              </div>
            </div>
          )}
        </div>

        {/* Processing Log */}
        {processingStatus.length > 0 && (
          <div className="bg-white rounded-2xl shadow-xl p-6 mt-6 max-h-64 overflow-y-auto">
            <h3 className="text-xl font-bold text-gray-800 mb-4">
              📊 Processing Log
            </h3>
            <div className="space-y-2">
              {processingStatus.map((item, index) => (
                <div
                  key={index}
                  className="flex justify-between bg-gray-50 rounded-lg p-3"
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

        {/* Optimization Info */}
        <div className="bg-gradient-to-r from-green-50 to-emerald-50 border-2 border-green-200 rounded-2xl p-6 mt-6">
          <h3 className="text-lg font-bold text-green-900 mb-3">
            ⚡ Optimization Features
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-sm">
            <div className="bg-white rounded-lg p-4">
              <p className="font-bold text-green-700 mb-2">
                🔄 15-Second Batching
              </p>
              <p className="text-gray-700">
                Transcripts are batched every 15 seconds before sending to
                backend
              </p>
            </div>
            <div className="bg-white rounded-lg p-4">
              <p className="font-bold text-green-700 mb-2">
                💰 Reduced API Costs
              </p>
              <p className="text-gray-700">
                {batchCount > 0
                  ? `${batchCount} batches vs ${
                      transcripts.length
                    } individual calls (${Math.round(
                      (1 - batchCount / Math.max(transcripts.length, 1)) * 100
                    )}% reduction)`
                  : "API calls minimized by batching"}
              </p>
            </div>
            <div className="bg-white rounded-lg p-4">
              <p className="font-bold text-green-700 mb-2">
                ⏱️ Visual Countdown
              </p>
              <p className="text-gray-700">
                Progress bar shows time until next batch is sent
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default App;
