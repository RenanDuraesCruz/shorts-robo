// Despertador do robô: a Vercel chama isto de hora em hora (vercel.json -> crons; no plano Hobby o minuto é
// aproximado). O agendamento do GitHub atrasa horas, então é este que faz os posts saírem na hora.
// agenda.yml = fila do ShortAgenda (nuvem.py); postar.yml = série antiga de EPs, só nos 3 horários dela.
// criadores.yml = vídeos enviados pelo painel (criadores.py).
// Rodar a mais não duplica: cada robô só posta o que venceu e ainda não saiu.
const { env, dispararRobo, gh, repo } = require("./_lib");

module.exports = async (req, res) => {
  if (req.headers.authorization !== `Bearer ${env("CRON_SECRET")}`) {
    return res.status(401).json({ erro: "não autorizado" });
  }
  try {
    const r = await gh(`/repos/${repo()}/actions/workflows/agenda.yml/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) });
    if (r.status !== 204) throw new Error(`não consegui acionar a fila: ${r.status}`);
    if ([12, 16, 23].includes(new Date().getUTCHours())) await dispararRobo({});
    // fila do painel (criadores.py): se falhar, não atrapalha as outras duas
    await gh(`/repos/${repo()}/actions/workflows/criadores.yml/dispatches`, { method: "POST", body: JSON.stringify({ ref: "main" }) }).catch(console.error);
    // quando a chave do GitHub vence, os posts param: quem confere vê a data aqui
    res.status(200).json({ ok: true, em: new Date().toISOString(), chaveVence: r.headers.get("github-authentication-token-expiration") });
  } catch (e) {
    res.status(500).json({ erro: String(e.message || e) });
  }
};
