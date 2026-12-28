// TikTok no painel.
//   GET  ?acao=entrar  -> login oficial (Login Kit); é também a entrada do painel, por isso não exige sessão
//   GET  ?acao=perfil  -> perfil (user.info.*) + o que a conta aceita agora (creator_info, video.publish)
//   POST {acao:"sair"} -> desconecta: apaga o login guardado e o que estava agendado
const crypto = require("crypto");
const {
  Aviso, comCriador, fimDaSessao, apagarArquivo, arqConta, arqPosts, usuariosPermitidos,
  ttToken, ttApi, formTT, TT, TT_REDIRECT, TT_ESCOPOS, PAINEL_URL, env,
} = require("./_lib");

const logado = comCriador(async (req, res, { uid, conta, dono }) => {
  const acao = req.method === "GET" ? req.query.acao : (req.body || {}).acao;
  if (acao === "perfil" && req.method === "GET") {
    const tok = await ttToken(uid, conta);
    const [u, c] = await Promise.all([
      ttApi("/user/info/", tok, { query: { fields: "open_id,avatar_url,display_name,username,profile_deep_link,bio_description,is_verified" } }),
      ttApi("/post/publish/creator_info/query/", tok, { method: "POST", body: {} }),
    ]);
    const codigo = (r) => (r.error && r.error.code !== "ok" ? r.error.code : null);
    return res.json({
      dono, escopos: conta.scope, usuario: (u.data && u.data.user) || { username: conta.usuario },
      criador: codigo(c) ? null : c.data, erro: codigo(u) || codigo(c),
    });
  }
  if (acao === "sair" && req.method === "POST") {
    await apagarArquivo(arqPosts(uid));
    await apagarArquivo(arqConta(uid));
    // As contas de PAINEL_USUARIOS também postam pelo aplicativo do computador com este mesmo app do TikTok:
    // revogar aqui poderia derrubar aquele login junto.
    if (!usuariosPermitidos().includes(conta.usuario)) {
      await fetch(`${TT}/oauth/revoke/`, formTT({ token: conta.access_token })).catch(() => {});
    }
    res.setHeader("Set-Cookie", fimDaSessao);
    return res.json({ ok: true });
  }
  throw new Aviso("geral");
});

module.exports = async (req, res) => {
  if (req.method !== "GET" || req.query.acao !== "entrar") return logado(req, res);
  // o cookie de state precisa nascer no mesmo domínio para onde o TikTok devolve
  if (req.headers.host !== new URL(PAINEL_URL).host) return res.redirect(302, `${PAINEL_URL}/api/tiktok?acao=entrar`);
  const state = crypto.randomBytes(16).toString("hex");
  res.setHeader("Set-Cookie", `tt_state=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=900`);
  res.redirect(302, "https://www.tiktok.com/v2/auth/authorize/?" + new URLSearchParams({
    client_key: env("TT_CLIENT_KEY"), response_type: "code", scope: TT_ESCOPOS,
    redirect_uri: TT_REDIRECT, state, disable_auto_auth: "1",
  }));
};
