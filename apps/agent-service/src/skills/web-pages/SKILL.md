---
name: web-pages
description: 做单个 HTML 网页或小游戏，或者用户说网页打不开、一片空白、没声音时使用：给出单文件和声音的写法、在真浏览器里检查的脚本，以及微信和浏览器各为什么打不开。
metadata:
  himawari-title: 做网页和小游戏
---

# 做网页和小游戏：一个文件，转发出去也能用

用户在 Himawari 里点开文件卡片就能直接用，也会把文件转发给别人，在手机浏览器里打开。所以只交一个 HTML 文件：样式、脚本、图片、声音都写在里面，不引用别的文件，也不引用网址。skill 的 read 结果里的 directory 记作 `技能目录`。

## 声音

短音效用 WebAudio 当场合成；录好的声音转成 base64，写成 `data:audio/...` 放进文件。

浏览器要等用户点过一下才准网页出声。手指点屏幕时，“点过”从手指抬起（`touchend`、`pointerup`、`click`）那一刻算起，手指按下（`pointerdown`、`touchstart`）还不算；鼠标是按下就算。所以只在 `pointerdown` 里开声音，电脑上正常，手机上第一下没声音，iPhone 上可能一直没声音。照下面写，手机电脑都行：

```html
<script>
let audio = null;
function unlockSound() {
  if (navigator.audioSession) navigator.audioSession.type = "playback";
  audio ??= new (window.AudioContext || window.webkitAudioContext)();
  if (audio.state !== "running") audio.resume();
}
for (const type of ["pointerdown", "pointerup", "touchend", "click", "keydown"])
  window.addEventListener(type, unlockSound, { capture: true });
</script>
```

- `audioSession` 那一句让 iPhone 拨到静音时也能出声；不写的话，拨到静音就没有合成的声音。
- 不要点过一次就摘掉这些监听：切到别的 App 再回来，声音会被系统停掉，要靠下一次点击重新打开。
- 按钮自己拦了事件（`stopPropagation`）也不影响，因为监听写了 `capture: true`。

## 不运行脚本的地方

有些地方只显示文件、不运行脚本，例如 iPhone 自带的文件预览。画面全靠脚本画的网页在那里是一片空白。所以在 `body` 开头写一段看得见的话，脚本的第一句把它去掉：

```html
<p id="needs-browser">这个页面要用浏览器打开（例如 Chrome），这里只能预览，不能玩。</p>
<script>document.getElementById("needs-browser").remove();</script>
```

## 交出去之前检查

```bash
node 技能目录/check_page.mjs 文件名.html
```

它用真的浏览器断着网打开这个文件，用手指和鼠标各点一次，打印一行 JSON。`problems` 为空才算合格；不为空就照提示改好再跑。`pictures` 是手机和电脑上的两张截图的路径，直接用 read 打开，看画面对不对；它们只给你检查用，不要抄进工作目录。声音只认这个脚本的结果，不要自己写假的 `AudioContext` 来测：假的永远能出声，测不出上面这些问题。

玩法和按钮另外自己试。脚本查不到的是喇叭里的实际音量和音色，交付时照实说。

## 用户说用不了时，先分清是哪一种

先问清或看清是在哪里打开的，再说原因。同一个文件在不同地方，原因不一样：

| 看到的 | 多半是 | 怎么办 |
| --- | --- | --- |
| 空白，什么都没画出来 | 那个地方不运行脚本（微信里直接点开文件、文件预览） | 换浏览器打开，或者放到网址上再发链接 |
| 画面会动、点得动，就是没声音 | 脚本在运行，是声音没打开：点按时机不对，或者 iPhone 拨到了静音 | 跑检查脚本，照“声音”一节改文件 |
| 有的图或声音缺了 | 引用了别的文件或网址，转发时没跟过去 | 全部写进这一个文件 |

画面会动，就不能说成“脚本不能运行”。没有复现过、也没查到出处的原因，说成推测。
