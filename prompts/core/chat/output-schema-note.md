---
id: core.chat.output-schema-note
version: 1
description: 通道不支持服务端 schema 时,附在提示后的 JSON 输出要求
variables: [schema]
---
**最终回复必须是一个 JSON 对象,且只有这个 JSON —— 不要代码围栏、不要任何解释文字。**
它必须符合下面这份 JSON Schema(你所在的通道不支持由服务端强制 schema,所以这里靠你自己遵守):
```json
{{schema}}
```
