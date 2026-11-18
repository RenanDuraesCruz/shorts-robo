// TikTok no painel.
//   GET  ?acao=entrar    -> login oficial (Login Kit)
//   GET  ?acao=perfil    -> dados do perfil (user.info.basic/profile) + creator_info (video.publish)
//   POST {acao:"sair"}   -> desconecta (revoga o token e apaga do repo)
//   POST {acao:"postar", ep, modo, ...escolhas} -> modo "agora" ou "rascunho" aciona o robô já;
//                                                  "agendar" guarda as escolhas para a data do EP
const crypto = require("crypto");
const {
  env, exigirLogin, lerJson, gravarArquivo, lerArquivo, gh, repo, dispararRobo,
  ttToken, ttApi, TT, TT_ARQ, TT_REDIRECT, TT_ESCOPOS,
} = require("./_lib");

const PRIVACIDADES = ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"];

async function perfil() {
  const tok = await ttToken();
  if (!tok) return { conectado: false };
  const [u, c] = await Promise.all([
    ttApi("/user/info/", tok.access_token, {
      query: { fields: "open_id,avatar_url,display_name,username,profile_deep_link,bio_description,is_verified" },
    }),
    ttApi("/post/publish/creator_info/query/", tok.access_token, { method: "POST", body: {} }),
  ]);
  return {
    conectado: true,
    escopos: tok.scope,
    usuario: u.data && u.data.user,
    erro_usuario: u.error && u.error.code !== "ok" ? u.error : null,
    criador: c.data || null,
    erro_criador: c.error && c.error.code !== "ok" ? c.error : null,
  };
}

function validar(b, criador) {
  const ep = Number(b.ep);
  if (!ep) throw new Error("Escolha o EP.");
  if (!["agora", "agendar", "rascunho"].includes(b.modo)) throw new Error("Modo inválido.");
  const e = { modo: b.modo };
  if (b.modo === "rascunho") return { ep, escolhas: e };
  const opcoes = (criador && criador.privacy_level_options) || PRIVACIDADES;
  if (!opcoes.includes(b.privacy_level)) throw new Error("Escolha quem pode ver o vídeo.");
  const marca = !!b.brand_organic_toggle, parceria = !!b.brand_content_toggle;
  if (b.divulgacao && !marca && !parceria) throw new Error("Indique se o conteúdo promove você ou um terceiro.");
  if (parceria && b.privacy_level === "SELF_ONLY") throw new Error("Conteúdo de marca não pode ser privado.");
  Object.assign(e, {
    title: String(b.title || "").slice(0, 2200),
    privacy_level: b.privacy_level,
    disable_comment: !b.permitir_comentarios || !!(criador && criador.comment_disabled),
    disable_duet: !b.permitir_dueto || !!(criador && criador.duet_disabled),
    disable_stitch: !b.permitir_stitch || !!(criador && criador.stitch_disabled),
    brand_organic_toggle: marca,
    brand_content_toggle: parceria,
    escolhido_em: new Date().toISOString(),
  });
  return { ep, escolhas: e };
}

module.exports = async (req, res) => {
  if (!exigirLogin(req, res)) return;
  try {
    const acao = req.method === "GET" ? req.query.acao : (req.body || {}).acao;

    if (acao === "entrar") {
      const state = crypto.randomBytes(16).toString("hex");
      res.setHeader("Set-Cookie", `tt_state=${state}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=900`);
      return res.redirect(302, "https://www.tiktok.com/v2/auth/authorize/?" + new URLSearchParams({
        client_key: env("TT_CLIENT_KEY"), response_type: "code", scope: TT_ESCOPOS,
        redirect_uri: TT_REDIRECT, state,
      }));
    }

    if (acao === "perfil") {
      res.setHeader("Cache-Control", "no-store");
      return res.json(await perfil());
    }

    if (acao === "sair") {
      const tok = await ttToken();
      if (tok) {
        await fetch(`${TT}/oauth/revoke/`, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_key: env("TT_CLIENT_KEY"), client_secret: env("TT_CLIENT_SECRET"), token: tok.access_token,
          }),
        });
        const { sha } = await lerArquivo(TT_ARQ);
        await gh(`/repos/${repo()}/contents/${TT_ARQ}`, {
          method: "DELETE", body: JSON.stringify({ message: "TikTok: desconectado pelo painel", sha }),
        });
      }
      return res.json({ ok: true });
    }

    if (acao === "postar") {
      const p = await perfil();
      if (!p.conectado) throw new Error("Conecte o TikTok primeiro.");
      if (p.criador && p.criador.can_post === false) {
        throw new Error("O TikTok não está aceitando novos posts desta conta agora. Tente mais tarde.");
      }
      const { ep, escolhas } = validar(req.body, p.criador);
      if (escolhas.modo === "agendar") {
        const cfg = await lerJson("tiktok_config.json", {});
        cfg[ep] = escolhas;
        await gravarArquivo("tiktok_config.json", JSON.stringify(cfg, null, 1), `TikTok: escolhas do EP ${ep}`);
        return res.json({ ok: true, mensagem: `Pronto: o EP ${ep} vai ser publicado no TikTok na data dele, com essas escolhas.` });
      }
      await dispararRobo({ ep: String(ep), so: "tiktok", tt: JSON.stringify(escolhas) });
      return res.json({
        ok: true,
        mensagem: escolhas.modo === "rascunho"
          ? `Enviando o EP ${ep} para a caixa de entrada do seu TikTok. Leva alguns minutos.`
          : `Publicando o EP ${ep} no TikTok. O vídeo pode levar alguns minutos para aparecer no seu perfil.`,
      });
    }

    res.status(400).json({ erro: "ação desconhecida" });
  } catch (e) {
    res.status(400).json({ erro: String(e.message || e) });
  }
};
