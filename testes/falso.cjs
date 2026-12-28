// Painel de verdade + GitHub e TikTok de mentira, para testar sem publicar nada.
//   node testes/falso.cjs      -> abre http://localhost:4100 (o login "do TikTok" entra como criador de teste)
//   node testes/painel.cjs     -> roda os testes
const http = require("http"), fs = require("fs"), path = require("path"), crypto = require("crypto");
const { spawn } = require("child_process");
const PORTA = Number(process.env.PORTA || 4100), BASE = `http://localhost:${PORTA}`;
// "localhost" custa 2 s por pedido ao Python no Windows (tenta IPv6 antes)
const API = `http://127.0.0.1:${PORTA}`, PAINEL = path.join(__dirname, "..", "painel");
Object.assign(process.env, {
  PAINEL_URL: BASE, SESSION_SECRET: "s", TOKEN_KEY: "teste", GH_PAT: "g", GH_REPO: "r/r", CRON_SECRET: "c",
  TT_CLIENT_KEY: "k", TT_CLIENT_SECRET: "x", PAINEL_USUARIOS: "night_zi",
});
const M = { arquivos: {}, assets: [], release: false, usuario: "night_zi", privada: true, disparos: [], posts: {}, erroCriador: null, revogados: 0, robo: true, maxSeg: 600, falharPut: 0, cad: 0, log: "", avatar: "/icon.png" };
const real = globalThis.fetch;
globalThis.fetch = (u, o) => real(String(u).replace("https://api.github.com", API + "/gh").replace("https://uploads.github.com", API + "/up").replace("https://open.tiktokapis.com/v2", API + "/tt"), o);
const sha = (b) => crypto.createHash("sha1").update(b).digest("hex");
const asset = (a) => ({ id: a.id, name: a.name, size: a.dados.length, state: "uploaded", created_at: a.em, url: `${API}/gh/repos/r/r/releases/assets/${a.id}` });
const cria = { creator_nickname: "Night", creator_username: "night_zi", creator_avatar_url: "/icon.png", comment_disabled: false, duet_disabled: false, stitch_disabled: false };

function robo(post) {
  const cod = `import sys;sys.path.insert(0,${JSON.stringify(path.join(__dirname, ".."))})
import nuvem,post,criadores as c
nuvem.REPO="${API}/gh/repos/r/r";post.TT_API=c.TT_API="${API}/tt"
import time;dormir=time.sleep
# só encurta as pausas entre consultas; a espera pela hora marcada continua real
time.sleep=lambda s:dormir(.4 if s in (5,10,20,40) else s)
sys.exit(c.so_um(sys.argv[1]) if len(sys.argv)>1 else c.rodar())`;
  return new Promise((ok) => {
    const p = spawn("python", ["-c", cod, ...(post ? [post] : [])], { env: { ...process.env, GH_TOKEN: "g", PYTHONUTF8: "1" } });
    const g = (d) => { M.log += d; if (require.main === module) process.stdout.write(d); };
    p.stdout.on("data", g); p.stderr.on("data", g); p.on("exit", ok);
  });
}
function gh(req, url, corpo, json) {
  const c = url.pathname.replace(/^\/gh\/repos\/r\/r/, ""), b = () => JSON.parse(corpo.toString());
  if (c.startsWith("/contents/")) {
    const n = c.slice(10), a = M.arquivos[n];
    if (req.method === "GET") {
      if (a) return json(200, { content: a.toString("base64"), sha: sha(a) });
      const l = Object.keys(M.arquivos).filter((k) => k.startsWith(n + "/"));
      return l.length ? json(200, l.map((k) => ({ name: k.slice(n.length + 1) }))) : json(404, {});
    }
    const x = b();
    if ((a ? sha(a) : undefined) !== x.sha) return json(409, {});
    if (req.method === "DELETE") delete M.arquivos[n]; else M.arquivos[n] = Buffer.from(x.content, "base64");
    return json(200, {});
  }
  if (c.endsWith("/dispatches")) { M.disparos.push([c.split("/")[3], b().inputs]); if (M.robo && c.includes("criadores")) robo(b().inputs && b().inputs.post); if (M.robo === null) return json(500, {}); return json(204); }
  if (c === "/releases/tags/criadores") return M.release ? json(200, { id: 1 }) : json(404, {});
  if (c === "/releases") { M.release = true; return json(201, { id: 1 }); }
  if (c.startsWith("/releases/1/assets")) { const p = Number(url.searchParams.get("page")); return json(200, M.assets.slice((p - 1) * 100, p * 100).map(asset)); }
  const m = c.match(/^\/releases\/assets\/(\d+)$/), i = m && M.assets.findIndex((a) => a.id === Number(m[1]));
  if (m && i >= 0) { if (req.method === "DELETE") { M.assets.splice(i, 1); return json(204); } return json(200, M.assets[i].dados); }
  json(404, {});
}
function tiktok(req, url, corpo, json) {
  const c = url.pathname.slice(3), ok = (data) => json(200, { data, error: { code: "ok" } }), nao = (code) => json(400, { error: { code, message: "não" } });
  const opcoes = [M.privada ? "FOLLOWER_OF_CREATOR" : "PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"];
  if (c === "/oauth/token/") return json(200, { access_token: "a", refresh_token: "r", open_id: "oid-" + M.usuario, scope: "user.info.basic,user.info.profile,video.upload,video.publish" });
  if (c === "/oauth/revoke/") { M.revogados++; return json(200, {}); }
  if (c === "/user/info/") return ok({ user: { username: M.usuario, display_name: "Night", avatar_url: "/icon.png", bio_description: "Minecraft + Cobblemon", profile_deep_link: "https://www.tiktok.com/@night_zi" } });
  if (c.endsWith("/creator_info/query/")) return M.erroCriador ? nao(M.erroCriador) : ok({ ...cria, creator_username: M.usuario, privacy_level_options: opcoes, max_video_post_duration_sec: M.maxSeg });
  if (c.startsWith("/put/")) {
    if (M.falharPut-- > 0) return json(500, {});
    const p = M.posts[c.slice(5)]; p.dados = Buffer.concat([p.dados, corpo]); if (p.dados.length === p.tam) p.em = Date.now(); return json(201, {});
  }
  const b = JSON.parse(corpo.toString() || "{}");
  if (c.endsWith("/video/init/")) {
    const inbox = c.includes("inbox");
    if (!inbox && !M.privada) return nao("unaudited_client_can_only_post_to_private_accounts");
    const id = "p" + Object.keys(M.posts).length;
    M.posts[id] = { info: b.post_info, inbox, tam: b.source_info.video_size, pedacos: b.source_info.total_chunk_count, dados: Buffer.alloc(0) };
    return ok({ publish_id: id, upload_url: `${API}/tt/put/${id}` });
  }
  if (c.endsWith("/status/fetch/")) {
    const p = M.posts[b.publish_id];
    return ok({ status: !p.em ? "PROCESSING_UPLOAD" : p.recusa ? "FAILED" : Date.now() - p.em < 1200 ? "PROCESSING_UPLOAD" : p.inbox ? "SEND_TO_USER_INBOX" : "PUBLISH_COMPLETE", fail_reason: p.recusa });
  }
  nao("x");
}
const TIPO = { ".html": "text/html; charset=utf-8", ".png": "image/png", ".ico": "image/x-icon" };
const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, BASE), ped = [];
  for await (const d of req) ped.push(d);
  const corpo = Buffer.concat(ped);
  const json = (st, d) => { res.writeHead(st, { "Content-Type": Buffer.isBuffer(d) ? "application/octet-stream" : "application/json" }); res.end(st === 204 ? undefined : Buffer.isBuffer(d) ? d : JSON.stringify(d ?? null)); };
  if (url.pathname.startsWith("/gh/")) return gh(req, url, corpo, json);
  if (url.pathname.startsWith("/up/")) {
    const name = url.searchParams.get("name");
    if (M.assets.some((a) => a.name === name)) return json(422, {});
    M.assets.push({ id: ++M.cad, name, dados: corpo, em: new Date().toISOString() }); return json(201, {});
  }
  if (url.pathname.startsWith("/tt/")) return tiktok(req, url, corpo, json);
  // o que a Vercel faz por cada rota de painel/api
  const rota = url.pathname === "/integrations/social/tiktok" ? "/api/callback" : url.pathname;
  if (rota.startsWith("/api/")) {
    if (corpo.length > 4.5e6) return json(413, {});
    const h = require(path.join(PAINEL, rota + ".js"));
    req.query = Object.fromEntries(url.searchParams);
    const tipo = req.headers["content-type"] || "";
    req.body = tipo.includes("json") ? JSON.parse(corpo.toString()) : corpo.length ? corpo : undefined;
    res.status = (s) => { res.statusCode = s; return res; };
    res.json = (d) => { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(d)); return res; };
    res.send = (d) => res.end(d);
    res.redirect = (s, l) => {
      if (l.startsWith("https://www.tiktok.com/v2/auth")) l = `/integrations/social/tiktok?code=1&state=${new URL(l).searchParams.get("state")}`;
      res.statusCode = s; res.setHeader("Location", l); res.end();
    };
    return h(req, res);
  }
  let f = path.join(PAINEL, url.pathname === "/" ? "index.html" : url.pathname);
  if (!path.extname(f)) f += ".html";
  if (!fs.existsSync(f)) return json(404, {});
  res.writeHead(200, { "Content-Type": TIPO[path.extname(f)] || "text/plain" }); res.end(fs.readFileSync(f));
});
module.exports = { M, BASE, robo, ligar: () => new Promise((ok) => servidor.listen(PORTA, "127.0.0.1", ok)), desligar: () => servidor.close() };
if (require.main === module) module.exports.ligar().then(() => console.log("Painel de teste em", BASE));
