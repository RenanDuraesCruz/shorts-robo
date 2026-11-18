// Funções comuns do painel: sessão por cookie, GitHub (repo do robô), Fernet e TikTok.
const crypto = require("crypto");

const env = (k) => {
  const v = (process.env[k] || "").trim();
  if (!v) throw new Error(`falta a variável ${k}`);
  return v;
};

// ---------------------------------------------------------------- sessão
const COOKIE = "painel";
function assinar(valor) {
  return crypto.createHmac("sha256", env("SESSION_SECRET")).update(valor).digest("base64url");
}
function cookies(req) {
  const out = {};
  for (const p of (req.headers.cookie || "").split(";")) {
    const i = p.indexOf("=");
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  }
  return out;
}
function criarSessao(res) {
  const exp = String(Date.now() + 30 * 24 * 3600 * 1000);
  res.setHeader("Set-Cookie",
    `${COOKIE}=${exp}.${assinar(exp)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${30 * 24 * 3600}`);
}
function logado(req) {
  const [exp, sig] = (cookies(req)[COOKIE] || "").split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const a = Buffer.from(sig), b = Buffer.from(assinar(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function exigirLogin(req, res) {
  if (logado(req)) return true;
  res.status(401).json({ erro: "faça login" });
  return false;
}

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
async function lerJson(nome, padrao) {
  const { conteudo } = await lerArquivo(nome);
  return conteudo ? JSON.parse(conteudo.toString("utf8")) : padrao;
}
async function gravarArquivo(nome, buf, mensagem) {
  for (let tentativa = 0; tentativa < 3; tentativa++) {
    const { sha } = await lerArquivo(nome);
    const r = await gh(`/repos/${repo()}/contents/${nome}`, {
      method: "PUT",
      body: JSON.stringify({ message: mensagem, content: Buffer.from(buf).toString("base64"), sha: sha || undefined }),
    });
    if (r.ok) return;
  }
  throw new Error(`não consegui gravar ${nome}`);
}
async function linkVideo(nome) {
  const rel = await (await gh(`/repos/${repo()}/releases/tags/videos`)).json();
  const a = (rel.assets || []).find((x) => x.name === nome);
  if (!a) throw new Error(`vídeo ${nome} não está no release`);
  const r = await fetch(`${GH}/repos/${repo()}/releases/assets/${a.id}`, {
    redirect: "manual",
    headers: { Authorization: `Bearer ${env("GH_PAT")}`, Accept: "application/octet-stream" },
  });
  return r.headers.get("location");
}
async function dispararRobo(inputs) {
  const r = await gh(`/repos/${repo()}/actions/workflows/postar.yml/dispatches`, {
    method: "POST",
    body: JSON.stringify({ ref: "main", inputs }),
  });
  if (r.status !== 204) throw new Error(`não consegui acionar o robô: ${r.status}`);
}

// ---------------------------------------------------------------- Fernet (compatível com cryptography.fernet)
function fernetChaves() {
  const k = Buffer.from(env("TOKEN_KEY"), "base64url");
  return { assinatura: k.subarray(0, 16), cifra: k.subarray(16) };
}
function fernetCifrar(texto) {
  const { assinatura, cifra } = fernetChaves();
  const iv = crypto.randomBytes(16);
  const ts = Buffer.alloc(8);
  ts.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 1000)));
  const c = crypto.createCipheriv("aes-128-cbc", cifra, iv);
  const corpo = Buffer.concat([Buffer.from([0x80]), ts, iv, c.update(texto, "utf8"), c.final()]);
  const mac = crypto.createHmac("sha256", assinatura).update(corpo).digest();
  const s = Buffer.concat([corpo, mac]).toString("base64url"); // o Python exige o padding "="
  return s + "=".repeat((4 - (s.length % 4)) % 4);
}
function fernetDecifrar(token) {
  const { assinatura, cifra } = fernetChaves();
  const dados = Buffer.from(token.toString().trim(), "base64url");
  const corpo = dados.subarray(0, -32), mac = dados.subarray(-32);
  const esperado = crypto.createHmac("sha256", assinatura).update(corpo).digest();
  if (!crypto.timingSafeEqual(mac, esperado)) throw new Error("token do TikTok inválido");
  const d = crypto.createDecipheriv("aes-128-cbc", cifra, corpo.subarray(9, 25));
  return Buffer.concat([d.update(corpo.subarray(25)), d.final()]).toString("utf8");
}

// ---------------------------------------------------------------- TikTok
const TT = "https://open.tiktokapis.com/v2";
const TT_ARQ = "tiktok_token.enc";
const TT_REDIRECT = "https://renanshorts.duckdns.org/integrations/social/tiktok";
const TT_ESCOPOS = "user.info.basic,user.info.profile,video.upload,video.publish";

async function ttToken() {
  const { conteudo } = await lerArquivo(TT_ARQ);
  if (!conteudo) return null;
  const d = JSON.parse(fernetDecifrar(conteudo));
  // o token de acesso dura 24 h; renova se tiver mais de 12 h
  const idade = Date.now() - Date.parse(d.renovado || d.obtido || 0);
  if (!(idade < 12 * 3600 * 1000)) {
    const r = await fetch(`${TT}/oauth/token/`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_key: env("TT_CLIENT_KEY"), client_secret: env("TT_CLIENT_SECRET"),
        grant_type: "refresh_token", refresh_token: d.refresh_token,
      }),
    });
    const j = await r.json();
    if (!j.access_token) throw new Error(`TikTok não renovou o login: ${JSON.stringify(j)}`);
    Object.assign(d, j, { renovado: new Date().toISOString() });
    await gravarArquivo(TT_ARQ, fernetCifrar(JSON.stringify(d)), "TikTok: login renovado pelo painel");
  }
  return d;
}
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
  env, criarSessao, logado, exigirLogin, cookies,
  lerJson, lerArquivo, gravarArquivo, linkVideo, dispararRobo, gh, repo,
  fernetCifrar, fernetDecifrar, ttToken, ttApi, TT, TT_ARQ, TT_REDIRECT, TT_ESCOPOS,
};
