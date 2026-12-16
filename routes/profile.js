const express = require("express");
const path = require("path");
const router = express.Router();

const { getInstagramProfile } = require("../services/instagram");

const COOKIE_FILE = path.join(process.cwd(), "cookies", "instagram.txt");

// GET /profile?username=natgeo  or  POST /profile {"username": "natgeo"}
// "username" may also be "@natgeo" or a profile link.
async function handle(req, res) {
  const input = req.query.username || req.body?.username || req.body?.url;
  if (!input) {
    return res.status(400).json({ success: false, error: "username is required" });
  }
  try {
    const profile = await getInstagramProfile(input, COOKIE_FILE);
    return res.json({ success: true, platform: "Instagram", ...profile });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ success: false, error: err.message || "Profile lookup failed" });
  }
}

router.get("/", handle);
router.post("/", handle);

module.exports = router;
