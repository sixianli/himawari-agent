<a id="phone-hand"></a>
# 替 Himawari 点手机的小板子

这里是那块小板子（ESP32-S3，一种带蓝牙的小电路板）的程序。它连上 iPhone 后当一根手指：手机 App 说点哪里，它就点哪里。为什么这样做、什么时候不许点，见 [ADR 0432](../../docs/adr/0432-himawari-works-your-phone-apps-through-a-small-board.md)。

状态：能编译，换算、口令、什么时候自己断开都有测试；**还没在板子和手机上跑过**。

<a id="orders"></a>
## App 怎么指挥它

App 写一行字，前面是编号，编号必须一次比一次大；板子回同一个编号。位置是画面的万分之几，左上角是 `0 0`，右下角是 `10000 10000`。

| 写 | 做什么 |
| --- | --- |
| `1 ping` | 什么都不做，回 `1 ok finger-1`，后面是程序版本 |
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

`pio` 是 PlatformIO（给这类板子编译程序的工具）。改了 `src/hand_reports.h` 里告诉手机的那张表，要把 `REPORT_MAP_VERSION` 加一，手机上要重新配对一次。测试由 `test/tooling/phone-hand.test.mjs` 编译并运行，不需要板子。
