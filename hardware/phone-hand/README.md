<a id="phone-hand"></a>
# 替 Himawari 点手机的小板子

这里是那块小板子（ESP32-S3，一种带蓝牙的小电路板）的程序。它连上 iPhone 后当一根手指：手机 App 说点哪里，它就点哪里。为什么这样做、什么时候不许点，见 [ADR 0432](../../docs/adr/0432-himawari-works-your-phone-apps-through-a-small-board.md)。

状态：能编译；换算、口令有测试；整份程序由一台假 iPhone（用程序装成的手机）走完找到、配对、点、打字、休息、叫醒和重新认出。**真 iPhone 上还没走通过**。

<a id="orders"></a>
## App 怎么指挥它

App 写一行字，前面是编号，编号必须一次比一次大；板子回同一个编号。位置是画面的万分之几，左上角是 `0 0`，右下角是 `10000 10000`。

| 写 | 做什么 |
| --- | --- |
| `1 ping` | 什么都不做，回 `1 ok finger-3`，后面是程序版本 |
| `2 tap 5000 5000` | 点一下 |
| `3 hold 5000 5000 800` | 按住这么多毫秒，最长 3000 |
| `4 swipe 9000 5000 1000 5000 300` | 从一处滑到另一处，最后是毫秒 |
| `5 type 今天天气` | 直接打字，不经过拼音和剪贴板 |
| `6 enter`、`7 home` | 回车键、回主屏幕 |
| `8 stop` | 马上抬手，扔掉还没做的，不回话 |
| `9 rest` | 断开手机，去休息 |

回的话有四种：`ok` 做了，`failed` 没做完，`refused` 看不懂或超出范围所以没做，`repeated` 这个编号做过了所以没再做。`walk`、`move`、`scroll`、`down`、`up`、`click` 是当鼠标用的退路。

<a id="rest"></a>
## 平时休息

通电后不连手机，只等 App 叫醒（写 `wake`）。叫醒后 60 秒没人来、来了 60 秒不说话、或者 App 走掉 3 秒，它自己断开。从没配过对时例外：它等着配对。

<a id="build"></a>
## 编译和装进板子

```bash
cd hardware/phone-hand
pio run
pio run -t upload
```

`pio` 是 PlatformIO（给这类板子编译程序的工具）。改了 `src/hand_reports.h` 里告诉手机的那张表，要把 `REPORT_MAP_VERSION` 加一：板子会换一个新的蓝牙地址，手机把它当成新设备，不会拿记住的旧表来用，所以要重新配对一次，旧的那条可以在蓝牙列表里忽略掉。

<a id="checks"></a>
## 怎么检查

- `test/tooling/phone-hand.test.mjs` 编译并运行换算和口令的测试，不需要板子。
- `virtual/` 让同一份程序、同一份蓝牙库（NimBLE，板子上负责蓝牙的开源库）在 Linux 上跑起来，再由 `virtual/phone.py` 当 iPhone 走一遍。改到这个文件夹的 PR 都会自动跑（`.github/workflows/phone-hand.yml`），合并队列等它过。自己跑：

```bash
pip install -r hardware/phone-hand/virtual/requirements.txt
pio run --project-dir hardware/phone-hand
hardware/phone-hand/virtual/build.sh hardware/phone-hand/.pio/libdeps/luxiaoban/NimBLE-Arduino /tmp/board
python hardware/phone-hand/virtual/phone.py /tmp/board/board
```

它替不了真手机的几件事：iPhone 换蓝牙地址以后还认不认得、手指点得准不准、录屏和点的位置对不对得上。

板子插着 USB 时每秒写一行 `alive`，末尾的 `finger`、`orders`、`wake` 是蓝牙库里现在真的启动了哪几项（1 是启动了）：干活时应是 `1 1 0`，休息时应是 `0 0 1`。连接的经过也会写出来：`link connected`（手机连上了）、`link encrypted`（配对成不成、记住了几台手机）、`link listens`（手机开始收哪一项）、`link gone`（断开，后面是原因编号）。
