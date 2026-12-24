# @himawari-agent/sensitive-capture

识别并遮盖文本里的敏感信息：机器密钥、密码、验证码、银行卡号、证件号。只做识别和遮盖，不读写文件、数据库或网络，也不依赖 Himawari 的其他包，Node 和浏览器里都能用。

决定和背景见 [ADR 0305](../../docs/adr/0305-recognizing-and-masking-secrets.md)。

## 内容

| 文件 | 作用 |
|---|---|
| `src/machine-secrets.ts` | 机器密钥规则：扫描（`scanMachineSecrets`）、遮盖（`redactMachineSecrets`）、断言（`assertMachineSecretFree`） |
| `src/redaction.ts` | 发给模型前的遮盖（`redactForEgress`，带字段的数据用 `redactFields`）：机器密钥、密码、验证码、银行卡、证件号，生成稳定的占位符 |
| `src/secret-labels.ts` | 密码和验证码的关键词；密码和“密码：”分在两行、两个字段或两条消息里时怎么认（`SecretConversation`）；一个词长得像不像密码（`secretShapedTokens`） |
| `src/json-text.ts` | 从一段文字里找出夹着的 JSON（带字段名的数据格式），好逐个字段遮，遮完仍是完整的 JSON |
| `src/restoration.ts` | 把模型抄回来的占位符换回原值（`placeholderTable`、`restorePlaceholders`） |
| `src/identifiers.ts` | 存储时判断受限信息（`containsRestrictedIdentifier`）和凭据（`containsCredential`）、导入时的敏感提示（`mentionsSensitiveMaterial`）、诊断日志打码时的敏感字段名和网址参数名（`isSensitiveFieldName`、`isSensitiveQueryParameter`）、追踪记录打码时的敏感字段名（`isSensitiveTraceKey`） |

## 约定

- 识别规则只写在这个包里。`npm run check:egress-redaction` 会拒绝其他产品代码里出现识别规则的特征写法。
- 同一段文字，每次遮出来的字节必须相同（见 `.agents/instructions/prompt-prefix.md` 第 11 条）。
