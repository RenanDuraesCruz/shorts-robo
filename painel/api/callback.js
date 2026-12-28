// Retorno do login do TikTok (/integrations/social/tiktok). É também a entrada do painel:
// só abre sessão para convidados, e guarda o login de cada criador no arquivo dele.
const {
  Aviso, cookies, criarSessao, lerSelado, mudarSelado, ttApi, formTT, uidDe, arqConta, ARQ_CONVITES,
  usuariosPermitidos, TT, TT_REDIRECT,
} = require("./_lib");
const { doApp, paraApp } = require("./retorno");

module.exports = async (req, res) => {
  if (doApp(req.query)) return paraApp("tiktok", req.query, res);
  const erro = (codigo) => res.redirect(302, "/painel?erro=" + encodeURIComponent(codigo));
  const { code, state, error } = req.query;
  if (error) return erro("cancelado");
  const esperado = cookies(req).tt_state;
  if (!code || !state || !esperado || state !== esperado) return erro("expirou");
  try {
    const j = await (await fetch(`${TT}/oauth/token/`,
      formTT({ code, grant_type: "authorization_code", redirect_uri: TT_REDIRECT }))).json();
    if (!j.access_token || !j.refresh_token || !j.open_id) throw new Aviso("recusado");

    const u = await ttApi("/user/info/", j.access_token, { query: { fields: "open_id,username" } });
    const usuario = String((u.data && u.data.user && u.data.user.username) || "").toLowerCase();
    if (!usuario) return erro("permissoes");
    const convidado = usuariosPermitidos().includes(usuario) || (await lerSelado(ARQ_CONVITES, [])).includes(usuario);
    if (!convidado) {
      // sem convite: não abre sessão, não guarda nada e devolve o acesso
      await fetch(`${TT}/oauth/revoke/`, formTT({ token: j.access_token })).catch(() => {});
      return erro("convite");
    }
    const uid = uidDe(j.open_id);
    await mudarSelado(arqConta(uid), null, () => ({ ...j, usuario, renovado: new Date().toISOString() }));
    criarSessao(res, uid, ["tt_state=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0"]);
    res.redirect(302, "/painel?tiktok=conectado");
  } catch (e) {
    if (!(e instanceof Aviso)) console.error(e);
    erro(e instanceof Aviso ? e.message : "geral");
  }
};
