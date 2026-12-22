export default {
  async email(message, env) {
    const mail = await new Response(message.raw).arrayBuffer();
    const response = await fetch(env.INCOMING_URL, {
      method: "POST",
      headers: {
        authorization: `Bearer ${env.INCOMING_TOKEN}`,
        "content-type": "message/rfc822",
        "x-himawari-mail-to": encodeURIComponent(message.to),
      },
      body: mail,
      redirect: "manual",
    });
    await response.body?.cancel();
    if (response.status === 422) {
      message.setReject("Address not found");
      return;
    }
    if (response.status !== 202) throw new Error(`HIMAWARI_INCOMING_MAIL_${response.status}`);
  },
};
