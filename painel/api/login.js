// DELETE sai do painel. A entrada é pelo login do TikTok (/api/tiktok?acao=entrar -> callback.js).
module.exports = async (req, res) => {
  if (req.method !== "DELETE") return res.status(405).end();
  res.setHeader("Set-Cookie", "painel=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
  res.status(204).end();
};
