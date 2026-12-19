const express = require("express");
const cors = require("cors");
const dotenv = require("dotenv");
const path = require("path");

// Load environment variables
dotenv.config();

const downloadRoute = require("./routes/download");
const audioRoute = require("./routes/audioToText");
const profileRoute = require("./routes/profile");
const mergeRoute = require("./routes/merge");
const rateLimit = require("express-rate-limit");

const app = express();

// Railway sits in front of the app, so the visitor's IP is in X-Forwarded-For.
app.set("trust proxy", 1);

// CORS: only our own websites may call the API from a browser.
// Extra sites can be added in the CORS_ORIGINS variable (comma separated);
// CORS_ORIGINS=* opens it to every site again.
const DEFAULT_ORIGINS = [
  "https://www.fhdmp4.com",
  "https://fhdmp4.com",
  "https://fhdmp4-hd.blogspot.com",
  "https://www.twitterdownload.com",
  "https://twitterdownload.com",
  "https://twittervideodownloader-hd.blogspot.com",
  "https://www.reelsvideo.in",
  "https://reelsvideo.in",
];
const extraOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((s) => s.trim().replace(/\/$/, ""))
  .filter(Boolean);
const openCors = extraOrigins.includes("*");
const allowedOrigins = new Set([...DEFAULT_ORIGINS, ...extraOrigins]);

app.use(
  cors({
    // Requests without an Origin (apps, servers, curl) are not affected by CORS.
    origin: openCors ? "*" : (origin, cb) => cb(null, !origin || allowedOrigins.has(origin)),
  })
);
app.use(express.json());

// Rate limits per visitor IP. Requests from our own Cloudflare Workers
// (they send a CF-Worker header, e.g. api.reelsvideo.in) are not limited,
// because all their visitors share the Worker's IP.
const TRUSTED_WORKERS = (process.env.TRUSTED_WORKERS || "reelsvideo.in,twitterdownload.com,fhdmp4.com")
  .split(",")
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const fromTrustedWorker = (req) => TRUSTED_WORKERS.includes(String(req.get("cf-worker") || "").toLowerCase());
const limiter = (max) =>
  rateLimit({
    windowMs: 60 * 1000,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    skip: (req) => req.method === "OPTIONS" || fromTrustedWorker(req),
    message: { success: false, error: "Too many requests. Please wait a minute and try again." },
  });

// Home
app.get("/", (req, res) => {
  res.json({
    success: true,
    app: "SnapFetch API",
    version: "2.0.0"
  });
});

// Health Check
app.get("/health", (req, res) => {
  res.json({
    success: true,
    status: "OK",
    timestamp: new Date().toISOString()
  });
});

// Routes
app.use("/download", limiter(Number(process.env.RATE_LIMIT_PER_MIN || 10)), downloadRoute);
app.use("/merge", limiter(Number(process.env.MERGE_LIMIT_PER_MIN || 5)), mergeRoute);
app.use("/mp3", limiter(Number(process.env.MERGE_LIMIT_PER_MIN || 5)), mergeRoute.mp3);
app.use("/audio-to-text", audioRoute);
app.use("/profile", profileRoute);

// Static uploads
app.use(
  "/uploads",
  express.static(path.join(__dirname, "uploads"))
);

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log("==================================");
  console.log("🚀 SnapFetch API Started");
  console.log(`📌 Port : ${PORT}`);
  console.log(
    `🔑 Groq : ${
      process.env.GROQ_API_KEY ? "Loaded ✅" : "Missing ❌"
    }`
  );
  console.log("==================================");
});