// POST {senha} entra no painel; DELETE sai.
const crypto = require("crypto");
const { env, criarSessao } = require("./_lib");

module.exports = async (req, res) => {
  if (req.method === "DELETE") {
    res.setHeader("Set-Cookie", "painel=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
    return res.status(204).end();
  }
  if (req.method !== "POST") return res.status(405).end();
  const a = crypto.createHash("sha256").update(String((req.body || {}).senha || "")).digest();
  const b = crypto.createHash("sha256").update(env("PANEL_PASSWORD")).digest();
  if (!crypto.timingSafeEqual(a, b)) {
    await new Promise((r) => setTimeout(r, 800));
    return res.status(401).json({ erro: "senha errada" });
  }
  criarSessao(res);
  res.status(204).end();
};
