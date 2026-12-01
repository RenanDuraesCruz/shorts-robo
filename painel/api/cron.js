// Gatilho reserva do robô: a Vercel chama isto 3x/dia (vercel.json -> crons, 12h/16h/23h UTC = 9h/13h/20h Brasília,
// minuto aproximado no plano Hobby). O agendamento do GitHub atrasa ou pula; o robô só posta o que
// venceu e ainda não saiu (estado.json), então rodar junto com o GitHub não duplica.
const { env, dispararRobo } = require("./_lib");

module.exports = async (req, res) => {
  if (req.headers.authorization !== `Bearer ${env("CRON_SECRET")}`) {
    return res.status(401).json({ erro: "não autorizado" });
  }
  try {
    await dispararRobo({});
    res.status(200).json({ ok: true, em: new Date().toISOString() });
  } catch (e) {
    res.status(500).json({ erro: String(e.message || e) });
  }
};
