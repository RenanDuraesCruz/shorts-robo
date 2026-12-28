// Funções comuns do painel: sessão por cookie, GitHub (repo do robô), arquivos cifrados e TikTok.
const crypto = require("crypto");

const env = (k) => {
  const v = (process.env[k] || "").trim();
  if (!v) throw new Error(`falta a variável ${k}`);
  return v;
};

// ---------------------------------------------------------------- sessão (diz qual criador entrou)
const COOKIE = "painel", DIAS30 = 30 * 24 * 3600;
const assinar = (valor) => crypto.createHmac("sha256", env("SESSION_SECRET")).update(valor).digest("base64url");
function cookies(req) {
  const out = {};
  for (const p of (req.headers.cookie || "").split(";")) {
    const i = p.indexOf("=");
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  }
  return out;
}
function criarSessao(res, uid, outros = []) {
  const corpo = `${uid}.${Date.now() + DIAS30 * 1000}`;
  res.setHeader("Set-Cookie", [
    `${COOKIE}=${corpo}.${assinar(corpo)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DIAS30}`, ...outros]);
}
const fimDaSessao = `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
function uidDaSessao(req) {
  const [uid, exp, sig] = (cookies(req)[COOKIE] || "").split(".");
  if (!/^[0-9a-f]{32}$/.test(uid || "") || !sig || !(Number(exp) > Date.now())) return null;
  const a = Buffer.from(sig), b = Buffer.from(assinar(`${uid}.${exp}`));
  return a.length === b.length && crypto.timingSafeEqual(a, b) ? uid : null;
}

// Quem entra sempre (usuários do TikTok sem @, separados por vírgula). O primeiro é o dono, que convida os outros.
const usuariosPermitidos = () => (process.env.PAINEL_USUARIOS || "night_zi")
  .split(",").map((u) => u.trim().replace(/^@/, "").toLowerCase()).filter(Boolean);
const DONO = () => usuariosPermitidos()[0];

/** Erro que a tela sabe traduzir: o texto é um código (painel.html -> T.*.e_<codigo>). */
class Aviso extends Error {
  constructor(codigo, status = 400) { super(codigo); this.status = status; }
}
/** Embrulha uma rota: exige um criador com login guardado e devolve os erros como código. */
const comCriador = (rota) => async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const uid = uidDaSessao(req);
    const conta = uid && await lerSelado(arqConta(uid));
    if (!conta) throw new Aviso("login", 401);
    await rota(req, res, { uid, conta, dono: conta.usuario === DONO() });
  } catch (e) {
    if (!(e instanceof Aviso)) console.error(e);
    res.status(e.status || 500).json({ erro: e instanceof Aviso ? e.message : "geral" });
  }
};

// ---------------------------------------------------------------- GitHub
const GH = "https://api.github.com";
async function gh(path, opts = {}) {
  const r = await fetch(GH + path, {
    ...opts,
    headers: {
      Authorization: `Bearer ${env("GH_PAT")}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(opts.headers || {}),
    },
  });
  if (!r.ok && r.status !== 404) throw new Error(`GitHub ${path}: ${r.status} ${await r.text()}`);
  return r;
}
const repo = () => process.env.GH_REPO || "RenanDuraesCruz/shorts-robo";

async function lerArquivo(nome) {
  const r = await gh(`/repos/${repo()}/contents/${nome}?ref=main`);
  if (r.status === 404) return { conteudo: null, sha: null };
  const j = await r.json();
  return { conteudo: Buffer.from(j.content, "base64"), sha: j.sha };
}
async function dispararRobo(inputs) {
  const r = await gh(`/repos/${repo()}/actions/workflows/postar.yml/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main", inputs }),
  });
  if (r.status !== 204) throw new Error(`não consegui acionar o robô: ${r.status}`);
}

// ---------------------------------------------------------------- criadores
// Tudo do painel fica em criadores/ no repositório, que é público: por isso cada arquivo vai cifrado
// (AES-256-GCM, chave = SHA-256 de "criadores:" + TOKEN_KEY; o mesmo em criadores.py).
//   criadores/convites.enc      quem pode entrar além de PAINEL_USUARIOS   (só o painel escreve)
//   criadores/contas/<uid>.enc  login do TikTok de um criador              (painel e robô, ao renovar)
//   criadores/posts/<uid>.enc   o que ele mandou publicar                  (só o painel escreve)
//   criadores/estado/<uid>.enc  o que aconteceu com cada um                (só o robô escreve)
//   release "criadores"         vídeos em pedaços <uid>.<post>.<n>
// tiktok_token.enc e nuvem/ são da fila do aplicativo do computador: o painel nunca mexe neles.
const chave = () => crypto.createHash("sha256").update("criadores:" + env("TOKEN_KEY")).digest();
function selar(dados) {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", chave(), iv);
  return Buffer.concat([iv, c.update(dados), c.final(), c.getAuthTag()]);
}
function abrir(b) {
  const d = crypto.createDecipheriv("aes-256-gcm", chave(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(-16));
  return Buffer.concat([d.update(b.subarray(12, -16)), d.final()]);
}
const uidDe = (openId) => crypto.createHash("sha256").update(openId).digest("hex").slice(0, 32);
const arqConta = (uid) => `criadores/contas/${uid}.enc`;
const arqPosts = (uid) => `criadores/posts/${uid}.enc`;
const arqEstado = (uid) => `criadores/estado/${uid}.enc`;
const ARQ_CONVITES = "criadores/convites.enc";

async function lerSelado(nome, padrao = null) {
  const { conteudo } = await lerArquivo(nome);
  return conteudo ? JSON.parse(abrir(conteudo).toString("utf8")) : padrao;
}
/** Lê, muda e grava. Se outro gravou no meio, lê de novo: nenhuma mudança se perde. */
async function mudarSelado(nome, padrao, mudar, mensagem = "painel: criadores") {
  for (let t = 0; t < 6; t++) {
    const { conteudo, sha } = await lerArquivo(nome);
    const novo = await mudar(conteudo ? JSON.parse(abrir(conteudo).toString("utf8")) : padrao);
    const r = await fetch(`${GH}/repos/${repo()}/contents/${nome}`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${env("GH_PAT")}`, Accept: "application/vnd.github+json" },
      body: JSON.stringify({ message: mensagem, branch: "main", content: selar(JSON.stringify(novo)).toString("base64"), sha: sha || undefined }),
    });
    if (r.ok) return novo;
    if (r.status !== 409 && r.status !== 422) throw new Error(`gravar ${nome}: ${r.status}`);
    await new Promise((ok) => setTimeout(ok, 400 * (t + 1)));
  }
  throw new Error(`não consegui gravar ${nome}`);
}
async function apagarArquivo(nome) {
  const { sha } = await lerArquivo(nome);
  if (sha) await gh(`/repos/${repo()}/contents/${nome}`, { method: "DELETE", body: JSON.stringify({ message: "painel: criadores", branch: "main", sha }) });
}
/** Release com os pedaços de vídeo; nasce sozinho na primeira vez. */
async function releaseVideos() {
  const r = await gh(`/repos/${repo()}/releases/tags/criadores`);
  if (r.status !== 404) return (await r.json()).id;
  return (await (await gh(`/repos/${repo()}/releases`, {
    method: "POST", body: JSON.stringify({ tag_name: "criadores", target_commitish: "main", name: "criadores", prerelease: true }),
  })).json()).id;
}

// ---------------------------------------------------------------- TikTok
const TT = "https://open.tiktokapis.com/v2";
// Endereço público do painel. Para trocar de domínio, defina PAINEL_URL na Vercel (ex.: https://meudominio.com)
// e cadastre o mesmo Redirect URI no Login Kit do TikTok.
const PAINEL_URL = (process.env.PAINEL_URL || "https://renanshorts.duckdns.org").trim().replace(/\/+$/, "");
const TT_REDIRECT = `${PAINEL_URL}/integrations/social/tiktok`;
const TT_ESCOPOS = "user.info.basic,user.info.profile,video.upload,video.publish";

/** Token do criador, renovado se passou de 12 h (o de acesso dura 24 h). */
async function ttToken(uid, conta) {
  if (Date.now() - Date.parse(conta.renovado) < 12 * 3600 * 1000) return conta.access_token;
  const j = await (await fetch(`${TT}/oauth/token/`, formTT({ grant_type: "refresh_token", refresh_token: conta.refresh_token }))).json();
  if (!j.access_token) throw new Aviso("reconectar", 401);
  await mudarSelado(arqConta(uid), conta, (c) => ({ ...c, ...j, renovado: new Date().toISOString() }));
  return j.access_token;
}
const formTT = (dados) => ({
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ client_key: env("TT_CLIENT_KEY"), client_secret: env("TT_CLIENT_SECRET"), ...dados }),
});
async function ttApi(path, token, { method = "GET", body, query } = {}) {
  const url = `${TT}${path}${query ? "?" + new URLSearchParams(query) : ""}`;
  const r = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

module.exports = {
  env, Aviso, comCriador, criarSessao, fimDaSessao, cookies, gh, repo, dispararRobo,
  selar, lerSelado, mudarSelado, apagarArquivo, releaseVideos, uidDe, arqConta, arqPosts, arqEstado, ARQ_CONVITES,
  usuariosPermitidos, ttToken, ttApi, formTT, TT, TT_REDIRECT, TT_ESCOPOS, PAINEL_URL,
};
