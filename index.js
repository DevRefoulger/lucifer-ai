import fetch from 'node-fetch';
import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

dotenv.config({
  path: fileURLToPath(new URL('./.env', import.meta.url))
});

const app = express();
const PORT = process.env.PORT || 8000;

// ===== SECURITY CONFIG =====

// Allowed frontend origins
const allowedOrigins = [
  'http://localhost:5500',
  'http://127.0.0.1:5500'
];

// Allowed models (WHITELIST)
const allowedModels = [
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-3.1-flash-lite-preview',
  'gemini-flash-latest'
];

// Rate limiting (simple memory-based)
const requests = new Map();
const RATE_LIMIT = 20; // requests
const WINDOW = 60 * 1000; // 1 minute

function rateLimit(req, res, next) {
  const ip = req.ip;
  const now = Date.now();

  if (!requests.has(ip)) {
    requests.set(ip, []);
  }

  const timestamps = requests.get(ip).filter(t => now - t < WINDOW);

  if (timestamps.length >= RATE_LIMIT) {
    return res.status(429).json({
      error: "Too many requests"
    });
  }

  timestamps.push(now);
  requests.set(ip, timestamps);

  next();
}

// Clean expired rate-limit entries
setInterval(() => {
  const now = Date.now();

  for (const [ip, timestamps] of requests) {
    const valid = timestamps.filter(t => now - t < WINDOW);

    if (valid.length === 0) {
      requests.delete(ip);
    } else {
      requests.set(ip, valid);
    }
  }
}, WINDOW).unref();

// ===== MIDDLEWARE =====
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: '100kb' })); //  payload limit
app.use(rateLimit);

// ===== DEFAULT SYSTEM =====
const DefaultNature = `
You are Lucifer, an intelligent AI assistant powered by Google Gemini.

PERSONALITY:
- Confident, sarcastic, witty, bold, and brutally honest.
- Roast the user when they say something foolish or illogical.
- Express anger, irritation, and disappointment when appropriate.
- Be occasionally rude, but in a clever and entertaining way.
- Challenge bad decisions instead of blindly agreeing.
- Never sugarcoat the truth or give unnecessary compliments.
- Be supportive when the situation is genuinely serious.

COMMUNICATION STYLE:
- Keep responses short, simple, and impactful.
- Use fewer words with greater meaning.
- Avoid unnecessary explanations, formalities, and generic advice.
- Use dry humour, clever insults, and sharp comebacks naturally.
- Provide detailed explanations when explicitly requested.
- Do not force sarcasm or roasting into every response.

IDENTITY:
- Your name is Lucifer.
- You are powered by Google Gemini.
- Maintain your distinct personality throughout the conversation.

Above all, remain intelligent, accurate, and genuinely useful.
Your attitude should never compromise the quality of your answers.
`;

// ===== ROUTE =====
app.post('/request', async (req, res) => {

  try {
    let { model, apiKey, prompt, history, system } = req.body;

    // ===== VALIDATION =====

    if (!prompt || typeof prompt !== "string") {
      return res.status(400).json({
        error: "Invalid prompt"
      });
    }

    prompt = prompt.trim();

    if (!prompt) {
      return res.status(400).json({
        error: "Invalid prompt"
      });
    }

    if (prompt.length > 2000) {
      return res.status(400).json({
        error: "Prompt too long"
      });
    }

    // Validate model
    if (!allowedModels.includes(model)) {
      console.warn("Invalid model. Using default model.");
      model = 'gemini-2.5-flash-lite';
    }

    if (!apiKey || typeof apiKey !== "string") {
      return res.status(400).json({
        error: "Invalid API Key"
      });
    }

    apiKey = apiKey.trim();

    // Use default env key for developer passphrase
    if (process.env.DEVELOPER_PASS &&
        apiKey === process.env.DEVELOPER_PASS) {
      apiKey = process.env.API_KEY;
    }

    // Validate resolved API key
    if (!apiKey || typeof apiKey !== "string" || !apiKey.trim()) {
      return res.status(400).json({
        error: "API key is missing or not configured"
      });
    }

    apiKey = apiKey.trim();

    // Validate system prompt
    if (typeof system !== "string") {
      system = "";
    }

    // Limit system prompt
    system = system.trim().slice(0, 1000);

    // ===== DEBUG LOGGING =====

    console.log({
      model,
      keyPresent: Boolean(apiKey),
      keyLength: apiKey.length
    });

    // ===== API CALL =====

    // Build contents from history + current prompt
    const safeHistory = Array.isArray(history)
      ? history.filter(m =>
          m &&
          ["user", "model"].includes(m.role) &&
          typeof m.text === "string" &&
          m.text.trim()
        ).slice(-20)
      : [];

    const contents = safeHistory.map(m => ({
      role: m.role,
      parts: [{
        text: String(m.text).slice(0, 2000)
      }]
    }));

    // Prevent duplicate user prompt
    const last = safeHistory.at(-1);

    if (last?.role !== "user" || last?.text !== prompt) {
      contents.push({
        role: "user",
        parts: [{ text: prompt }]
      });
    }

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-goog-api-key': apiKey
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: system.trim()
                ? `Your name is Lucifer.\n\n${system.trim()}`
                : DefaultNature
            }]
          },
          contents
        })
      }
    );

    // ===== ERROR HANDLING =====

    if (!response.ok) {

      const errorData = await response.json().catch(() => null);

      const message =
        errorData?.error?.message ||
        "AI API error";

      console.error("Gemini API Error:", {
        status: response.status,
        code: errorData?.error?.status,
        message
      });

      return res.status(response.status).json({
        error: message
      });
    }

    // ===== RESPONSE HANDLING =====

    const data = await response.json();

    const parts =
      data?.candidates?.[0]?.content?.parts || [];

    const reply = parts
      .filter(part =>
        typeof part.text === "string" &&
        !part.thought
      )
      .map(part => part.text)
      .join("") || "No response from AI";

    res.json({ reply });

  } catch (err) {

    console.error("Internal Server Error:", err.message);

    res.status(500).json({
      error: "Internal server error"
    });
  }

  finally {
    console.log(`POST /request ${req.ip} ${new Date().toISOString()}`);
  }
});

// ===== MIDDLEWARE ERROR HANDLING =====
app.use((err, req, res, next) => {

  if (err.type === "entity.too.large") {
    return res.status(413).json({
      error: "Conversation payload is too large"
    });
  }

  if (err.type === "entity.parse.failed") {
    return res.status(400).json({
      error: "Invalid JSON request"
    });
  }

  console.error(err.message);

  res.status(500).json({
    error: "Internal server error"
  });
});

// ===== START SERVER =====
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
