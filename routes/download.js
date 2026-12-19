const express = require("express");
const router = express.Router();

const downloadMedia = require("../services/downloader");

router.post("/", async (req, res) => {

  try {

    const { url } = req.body;

    if (!url) {

      return res.status(400).json({
        success: false,
        error: "URL is required"
      });

    }

    // Base address for links back to this server (used by /merge).
    const proto = (req.get("x-forwarded-proto") || req.protocol || "https").split(",")[0];
    const baseUrl = process.env.PUBLIC_URL || `${proto}://${req.get("host")}`;

    const result = await downloadMedia(url, { baseUrl });

    return res.json(result);

  } catch (err) {

    console.error(err);

    return res.status(500).json({

      success: false,

      error:
        err.message || "Download failed"

    });

  }

});

module.exports = router;