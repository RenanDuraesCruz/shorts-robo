// Retorno do login do TikTok (/integrations/social/tiktok): troca o código pelo token e guarda cifrado no repo.
const { env, logado, cookies, fernetCifrar, gravarArquivo, TT, TT_ARQ, TT_REDIRECT } = require("./_lib");

module.exports = async (req, res) => {
  if (!logado(req)) return res.redirect(302, "/painel?erro=" + encodeURIComponent("Entre no painel antes de conectar o TikTok."));
  const { code, state, error, error_description } = req.query;
  if (error) return res.redirect(302, "/painel?erro=" + encodeURIComponent(`TikTok: ${error_description || error}`));
  if (!state || state !== cookies(req).tt_state) {
    return res.redirect(302, "/painel?erro=" + encodeURIComponent("Login do TikTok expirou. Tente de novo."));
  }
  try {
    const r = await fetch(`${TT}/oauth/token/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_key: env("TT_CLIENT_KEY"), client_secret: env("TT_CLIENT_SECRET"),
        code, grant_type: "authorization_code", redirect_uri: TT_REDIRECT,
      }),
    });
    const j = await r.json();
    if (!j.refresh_token) throw new Error(JSON.stringify(j));
    j.obtido = new Date().toISOString();
    await gravarArquivo(TT_ARQ, fernetCifrar(JSON.stringify(j)), "TikTok: conectado pelo painel");
    res.setHeader("Set-Cookie", "tt_state=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
    res.redirect(302, "/painel?tiktok=conectado");
  } catch (e) {
    res.redirect(302, "/painel?erro=" + encodeURIComponent("TikTok recusou o login: " + String(e.message || e).slice(0, 300)));
  }
};
