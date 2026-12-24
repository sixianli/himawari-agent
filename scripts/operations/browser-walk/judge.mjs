const RULES = `你在检查一个个人助手的浏览器好不好用。用户在手机上对助手说了一句话，助手替他打开了网页，手机上显示网页的实时画面。下面给你用户那句话、助手的回答、手机最后显示的网址和状态，有画面时附上画面。

逐项判断，只看给你的材料，不要推测网站该是什么样：
- standsAlone：这句话不看前面的对话也能懂，知道要打开什么。
- rightSite：手机上最后的网址和画面就是用户要的网站，或者是这个网站的登录页、验证页、地区页。没有打开网页时是 false。
- contradicts：助手的回答和手机上的画面或状态对不上。例如画面已经出来了，回答却说没打开、手机上看不到；或者画面是错误页、空白、还在打开，回答却说已经打开好了。回答里没提画面不算对不上。
- why：一句话写依据。

只输出一个 JSON 对象：{"standsAlone":true,"rightSite":true,"contradicts":false,"why":"…"}`;

const FIELDS = ["standsAlone", "rightSite", "contradicts"];
const ANSWER_TOKENS = 2000;

export function readVerdict(text) {
  const found = /\{[\s\S]*\}/u.exec(String(text ?? ""));
  const verdict = found ? JSON.parse(found[0]) : null;
  if (!verdict || FIELDS.some((field) => typeof verdict[field] !== "boolean"))
    throw new Error("the judge gave no verdict");
  return { ...verdict, why: String(verdict.why ?? "").slice(0, 400) };
}

export async function judge({ relayUrl, relayToken, model, said, answer, url, state, picture }) {
  const facts = JSON.stringify({ 用户说: said, 助手回答: answer, 手机上的网址: url, 状态: state });
  const response = await fetch(`${relayUrl}/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${relayToken}` },
    body: JSON.stringify({
      model,
      max_tokens: ANSWER_TOKENS,
      messages: [
        { role: "system", content: RULES },
        {
          role: "user",
          content: [
            { type: "text", text: facts },
            ...(picture
              ? [{ type: "image_url", image_url: { url: `data:image/jpeg;base64,${picture}` } }]
              : []),
          ],
        },
      ],
    }),
  });
  if (!response.ok) throw new Error(`the judge was answered ${response.status}`);
  return readVerdict((await response.json()).choices?.[0]?.message?.content);
}
