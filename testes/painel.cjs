// Painel e robô de verdade contra o GitHub e o TikTok de mentira. Os dois grupos podem rodar juntos:
//   PORTA=4101 node testes/painel.cjs 1    e    PORTA=4102 node testes/painel.cjs 2    (sem número = tudo)
const assert = require("assert"), crypto = require("crypto");
const { M, BASE, robo, ligar, desligar } = require("./falso.cjs");
const L = require("../painel/api/_lib");
const bytes = crypto.randomBytes(21_000_000); // 6 pedaços do painel, 2 do TikTok
let cookie = "";
const pedir = async (rota, corpo, extra = {}) => {
  const bin = Buffer.isBuffer(corpo);
  const r = await fetch(BASE + rota, { redirect: "manual", method: corpo ? "POST" : "GET", headers: { cookie, ...(corpo ? { "Content-Type": bin ? "application/octet-stream" : "application/json" } : {}), ...extra }, body: corpo && (bin ? corpo : JSON.stringify(corpo)) });
  return { st: r.status, loc: r.headers.get("location"), ck: r.headers.getSetCookie(), j: await r.json().catch(() => null) };
};
async function entrar(usuario) {
  M.usuario = usuario;
  const a = await fetch(BASE + "/api/tiktok?acao=entrar", { redirect: "manual" });
  const st = a.headers.getSetCookie()[0].split(";")[0];
  const b = await fetch(BASE + a.headers.get("location"), { redirect: "manual", headers: { cookie: st } });
  const c = b.headers.getSetCookie().find((x) => x.startsWith("painel="));
  return { loc: b.headers.get("location"), cookie: c ? c.split(";")[0] : "" };
}
async function subir(dados = bytes, so) {
  const id = crypto.randomUUID();
  for (let i = 0; i * 4e6 < dados.length; i++) if (so === undefined || i < so) assert.equal((await pedir(`/api/video?id=${id}&n=${i}`, dados.subarray(i * 4e6, (i + 1) * 4e6))).st, 200);
  return id;
}
const post = (id, k = {}) => ({ acao: "criar", id, modo: "agora", tamanho: bytes.length, tipo: "video/mp4", segundos: 14, legenda: "Oi #teste", privacidade: "SELF_ONLY", comentarios: true, ...k });
const ate = async (id, st) => {
  for (let i = 0; i < 80; i++) { const p = (await pedir("/api/posts")).j.find((x) => x.id === id); if (p && st.includes(p.status)) return p; await new Promise((ok) => setTimeout(ok, 500)); }
  throw new Error("não chegou em " + st + "\n" + M.log);
};
const uid = () => cookie.split("=")[1].split(".")[0];
const T = [], GRUPO = Number(process.argv[2] || 0);
let atual = 1;
const teste = (n, f) => { if (!GRUPO || GRUPO === atual) T.push([n, f]); };

teste("sem login não entra em nada", async () => {
  for (const r of ["/api/posts", "/api/convites", "/api/tiktok?acao=perfil"]) assert.equal((await pedir(r)).st, 401);
  assert.equal((await pedir("/api/video?id=" + crypto.randomUUID() + "&n=0", Buffer.from("x"))).st, 401);
});
teste("cookie forjado ou do formato antigo não vale", async () => {
  for (const c of [`painel=${"a".repeat(32)}.${Date.now() + 1e9}.x`, `painel=${Date.now() + 1e9}.abc`]) { cookie = c; assert.equal((await pedir("/api/posts")).st, 401); }
  cookie = "";
});
teste("quem não foi convidado fica fora e o acesso é devolvido", async () => {
  const r = await entrar("estranho"); assert.match(r.loc, /erro=convite/); assert.equal(r.cookie, ""); assert.equal(M.revogados, 1);
  assert.ok(!Object.keys(M.arquivos).length);
});
teste("dono entra, vê o perfil e a tela de convites", async () => {
  const r = await entrar("night_zi"); assert.equal(r.loc, "/painel?tiktok=conectado"); cookie = r.cookie;
  const p = (await pedir("/api/tiktok?acao=perfil")).j; assert.ok(p.dono && p.criador && !p.erro);
});
teste("publicar agora: vídeo chega igual, com as escolhas certas, e os pedaços somem", async () => {
  const id = await subir(); assert.equal((await pedir("/api/posts", post(id))).st, 200);
  assert.equal((await pedir("/api/posts", post(id))).st, 200); // clique repetido
  const p = await ate(id, ["publicado", "falhou"]); assert.equal(p.status, "publicado", JSON.stringify(p));
  const v = Object.values(M.posts); assert.equal(v.length, 1); assert.ok(v[0].dados.equals(bytes)); assert.equal(v[0].pedacos, 2);
  assert.deepEqual([v[0].info.privacy_level, v[0].info.disable_comment, v[0].info.disable_duet, v[0].info.title, v[0].info.brand_content_toggle], ["SELF_ONLY", false, true, "Oi #teste", false]);
  await new Promise((ok) => setTimeout(ok, 1500)); assert.equal(M.assets.length, 0);
});
teste("rascunho vai para a caixa de entrada; conta pública sem auditoria também", async () => {
  let id = await subir(); await pedir("/api/posts", post(id, { modo: "rascunho", privacidade: "" })); await ate(id, ["rascunho"]);
  M.privada = false; id = await subir(); await pedir("/api/posts", post(id, { privacidade: "PUBLIC_TO_EVERYONE" })); await ate(id, ["rascunho"]); M.privada = true;
});
teste("queda no envio tenta de novo sem repetir o post", async () => {
  const n = Object.keys(M.posts).length; M.falharPut = 1;
  const id = await subir(); await pedir("/api/posts", post(id)); assert.equal((await ate(id, ["publicado", "falhou"])).status, "publicado");
  assert.equal(Object.values(M.posts).slice(n).filter((p) => p.em).length, 1);
});
teste("regras do TikTok valem no servidor também", async () => {
  const id = await subir();
  for (const [k, e] of [[{ privacidade: "" }, "privacidade"], [{ privacidade: "PUBLIC_TO_EVERYONE" }, "privacidade"], [{ divulgacao: true }, "divulgacao"], [{ divulgacao: true, parceriaPaga: true }, "marca_privada"], [{ segundos: 601 }, "duracao"], [{ legenda: "x".repeat(2201) }, "legenda"], [{ modo: "agendar", quando: new Date().toISOString() }, "data"], [{ modo: "agendar", quando: "x" }, "data"], [{ modo: "agendar", quando: new Date(Date.now() + 90 * 864e5).toISOString() }, "data_longe"], [{ tipo: "text/html" }, "envio"], [{ tamanho: 5 }, "envio"]]) {
    const r = await pedir("/api/posts", post(id, k)); assert.equal(r.st, 400); assert.equal(r.j.erro, e, JSON.stringify(k));
  }
  M.erroCriador = "spam_risk_too_many_posts"; assert.equal((await pedir("/api/posts", post(id))).j.erro, "sem_vaga"); M.erroCriador = null;
  const falta = await subir(bytes, 3); assert.equal((await pedir("/api/posts", post(falta))).j.erro, "envio");
});
teste("robô não acorda: avisa e não deixa nada na fila", async () => {
  M.robo = null; const id = await subir(); assert.equal((await pedir("/api/posts", post(id))).j.erro, "robo");
  assert.ok(!(await pedir("/api/posts")).j.some((p) => p.id === id)); M.robo = false;
});
atual = 2;
teste("agendar para longe não chama o robô; cancelar tira; a passada publica na hora", async () => {
  const d = M.disparos.length, longe = await subir();
  await pedir("/api/posts", post(longe, { modo: "agendar", quando: new Date(Date.now() + 3 * 864e5).toISOString() }));
  assert.equal(M.disparos.length, d); assert.equal((await pedir("/api/posts")).j.find((p) => p.id === longe).status, "agendado");
  const perto = await subir(), b = post(perto, { modo: "agendar", quando: new Date(Date.now() + 7 * 6e4).toISOString() });
  await pedir("/api/posts", b); assert.equal(M.disparos.length, d + 1);
  // vence agora e é da passada de hora em hora
  await L.mudarSelado(L.arqPosts(uid()), [], (l) => l.map((p) => (p.id === perto ? { ...p, propria: false, quando: new Date(Date.now() + 3000).toISOString() } : p)));
  assert.equal(await robo(), 0); await ate(perto, ["publicado"]);
  assert.equal((await pedir("/api/posts", { acao: "cancelar", id: perto })).j.erro, "tarde");
  assert.equal((await pedir("/api/posts", { acao: "cancelar", id: longe })).st, 200); assert.ok(!(await pedir("/api/posts")).j.some((p) => p.id === longe));
});
teste("atrasado demais não sai; sobra velha é apagada", async () => {
  const id = await subir(), n = Object.keys(M.posts).length;
  await pedir("/api/posts", post(id, { modo: "agendar", quando: new Date(Date.now() + 3 * 864e5).toISOString() }));
  await L.mudarSelado(L.arqPosts(uid()), [], (l) => l.map((p) => (p.id === id ? { ...p, quando: new Date(Date.now() - 4 * 36e5).toISOString() } : p)));
  for (const a of M.assets) a.em = new Date(Date.now() - 2 * 864e5).toISOString();
  assert.equal(await robo(), 1); assert.equal((await ate(id, ["falhou"])).codigo, "atrasado"); assert.equal(Object.keys(M.posts).length, n); assert.equal(M.assets.length, 0);
});
teste("cada criador só vê e posta o que é dele; tirar o convite encerra na hora", async () => {
  M.robo = true; const dono = cookie, antes = (await pedir("/api/posts")).j.length;
  assert.equal((await pedir("/api/convites", { usuario: "<script>" })).j.erro, "usuario");
  assert.deepEqual((await pedir("/api/convites", { usuario: "@Amiga.1" })).j, ["amiga.1"]);
  cookie = (await entrar("amiga.1")).cookie; assert.ok(cookie);
  assert.deepEqual((await pedir("/api/posts")).j, []); assert.equal((await pedir("/api/convites")).st, 403); assert.equal((await pedir("/api/tiktok?acao=perfil")).j.dono, false);
  const id = await subir(); await pedir("/api/posts", post(id)); assert.match((await ate(id, ["publicado"])).link, /@amiga\.1/);
  const dela = cookie; cookie = dono; assert.equal((await pedir("/api/posts")).j.length, antes);
  assert.deepEqual((await pedir("/api/convites", { usuario: "amiga.1", tirar: true })).j, []);
  cookie = dela; assert.equal((await pedir("/api/posts")).st, 401); assert.match((await entrar("amiga.1")).loc, /convite/); cookie = dono; assert.equal((await pedir("/api/posts")).st, 200);
});
teste("nada em texto aberto no repositório nem no log", async () => {
  assert.ok(Object.keys(M.arquivos).every((n) => n.startsWith("criadores/") && n.endsWith(".enc")));
  for (const b of Object.values(M.arquivos)) assert.ok(!/legenda|night_zi|access_token|teste/.test(b.toString("latin1")));
  assert.ok(!/night_zi|#teste/.test(M.log));
});
teste("desconectar apaga o login do dono sem revogar (o app do PC usa o mesmo)", async () => {
  const r = M.revogados; assert.equal((await pedir("/api/tiktok", { acao: "sair" })).st, 200); assert.equal(M.revogados, r);
  assert.equal((await pedir("/api/posts")).st, 401); assert.ok(!Object.keys(M.arquivos).some((n) => n.includes(uid()) && !n.includes("estado")));
});
teste("despertador aciona as filas e exige a senha", async () => {
  M.robo = false; M.disparos.length = 0; assert.equal((await pedir("/api/cron")).st, 401);
  assert.equal((await pedir("/api/cron", null, { authorization: "Bearer c" })).st, 200);
  assert.deepEqual(M.disparos.map((d) => d[0]).filter((x) => x !== "postar.yml"), ["agenda.yml", "criadores.yml"]);
});
teste("login do aplicativo do PC continua passando por aqui", async () => {
  assert.match((await pedir("/integrations/social/tiktok?code=1&state=app-x")).loc, /^http:\/\/localhost:3000\/api\/retorno\/tiktok/);
});
(async () => {
  await ligar(); let ruim = 0;
  if (GRUPO === 2) { cookie = (await entrar("night_zi")).cookie; M.robo = false; }
  for (const [n, f] of T) { try { await f(); console.log("ok    ", n); } catch (e) { ruim++; console.log("FALHOU", n, "\n", e.message.slice(0, 1500)); } }
  console.log(ruim ? `${ruim} falharam` : `${T.length} de ${T.length} passaram`); desligar(); process.exit(ruim ? 1 : 0);
})();
