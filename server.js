const path = require("path");
const express = require("express");

const app = express();
const publicDir = path.join(__dirname, "public");

app.use(express.static(publicDir)); // serves /styles.css, /app.js, etc.
app.use("/public", express.static(publicDir)); // serves /public/styles.css for GitHub Pages parity

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`✅ Static build available at http://localhost:${PORT}`));
