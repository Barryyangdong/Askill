# 短线王人物包 v1

在「游资研判」点击「导入人物包」，选择 UTF-8 编码的 JSON 文件。每个文件描述一位人物，最大 32 MiB。导入后即可从人物选择器进入「今日研判」「方法与历史」「素材管理」。当前服务使用的[完整字段规格（JSON Schema）](/api/mentors/pack-schema)可供数据生产端读取。

## 从一条资料开始

以下是格式示例，其中姓名、引文和网址均为演示数据。制作正式人物包时，替换为可查证的来源及公开时间。

```json
{
  "formatVersion": 1,
  "id": "example-author",
  "name": "示例作者",
  "version": "1",
  "summary": "按发言日期整理的公开笔记。",
  "quotes": [{
    "date": "2020-06-08 14:30",
    "text": "我把当天的判断和盘后要核对的条件写在一起。",
    "source": "复盘笔记，第 12 楼",
    "url": "https://example.org/posts/1#reply12"
  }],
  "methods": [{
    "id": "review",
    "title": "记录判断与复核条件",
    "principle": "把当时的判断和事后能检查的条件写在同一份笔记里。",
    "trigger": "形成一次需要留档的判断时。",
    "limits": "这段发言没有给出固定的买卖阈值。",
    "quoteDate": "2020-06-08 14:30",
    "quoteUrl": "https://example.org/posts/1#reply12"
  }],
  "cases": []
}
```

## 数据怎样进入功能

| 字段 | 填写口径 | 对应功能 |
| --- | --- | --- |
| `id`、`name`、`version`、`summary` | 稳定编号、名称、数据版本、简介。编号以小写英文字母开头，可含小写字母、数字、下划线和短横线，最多 64 字符。 | 人物选择、资料与学习记录归属 |
| `quotes` | 填写原文、来源、公开日期及 HTTP(S) 链接。二手材料显式标记 `origin: "secondary"`。 | 人物原话、方法引用、按日期检索和追问 |
| `sourceExercises` | 每项含 `prompt`、`quoteUrl`。同一链接收录多条发言时用 `quoteDate` 指明时间。省略该字段时，系统从可定位的本人原话生成至多三道原文核对题。 | 原帖对照练习及本机学习笔记 |
| `methods` | 每张卡填写学习要点、适用场景、边界及匹配的原话日期和链接。有支持例或反例时填写 `support`、`counter`，各含 `caseId`、`note`。 | 方法卡、来源、配对练习及研判引用 |
| `methods[].rule` | 有明确依据时才声明 `input`、`op`、`threshold`、`expected`。支持市场广度、昨日近涨停组当日平均涨幅和本人仓位；数值单位为百分数。持仓未披露时留空。 | 当日规则核对、有可比成交证据时的样本统计 |
| `cases` | 每题给出稳定编号、题面日期、下一交易日、问题、指数涨跌幅、起始持仓和揭晓出处，具体格式见下文。允许空数组。 | 历史盲练、揭晓、订正、教练、学习档案和历史盘面对照 |
| `dialogues` | 每条含 `date`、`questionAuthor`、`answerAuthor`、`question`、`answer` 和 `url`。答复人须与人物名称一致，可加双方楼层 ID。 | 原帖对话、按人名与内容检索、带双方署名的研判引用 |
| `records` | 每条含 `kind`（`image`、`record` 或 `dialogue`）、`date`、`source`、`text`、`url`。配图可附 `imageUrl`，OCR 文本放在 `text`。 | 原始材料、配图与 OCR 检索 |
| `referenceProfile`、`behavior` | 记录整理资料的来源、覆盖范围、条件、失效边界及有依据的观察值。 | 参考方法、资料对照练习和行为观察 |
| `archiveResources` | 已在本机发布的整套离线档案可指定 `home` 和 `dialogues` 静态资源。单文件接入可以直接写入 `dialogues`、`records` 和原站 URL。 | 本地原楼层、原图和档案入口 |

## 历史盲练的时间与出处

- `date` 是答题时已经收盘的交易日，`nextDate` 是要揭晓的下一交易日。时间按北京时间填写。仅知日期的发言不用于同日收盘时点的题前线索。
- `market.pct`、`d5`、`d20` 分别为上证指数收盘较 1、5、20 个交易日前收盘的百分比变动。`holdingCount` 和 `positionPct` 未披露时填 `null`。
- 可选 `context` 保存当时已公开的发言，含 `date`、`text`、`source`、`url`。可选 `scene.metrics` 保存行情值、单位、计算口径和来源。
- `reveal` 含 `action`、`summary`、非空的 `sources`，可带 `sourcePosts`。后者每项含 `title`、`url`，安装了离线材料时可加 `archivePath`。
- 以作者公开发言揭晓的题须填 `evidenceType: "author_post"` 及 `reveal.publishedAt`。此时 `open` 表示作者自述有买入，`no_open` 表示有材料确认当天未买入，`unknown` 表示无法核定。交割单题的同一组字段用于核对是否买入期初未持有的标的。
- 历史市场对照、问答和研判使用所选日期之前已公开的材料。只有可比的指标和对应的案例证据才会产生数值结论。

## 追加资料

同一份文件可重复导入。更新自定义人物时，保留 `id`、姓名和已发布的原话、方法、案例、对话、原帖练习及材料，修改 `version` 后追加新条目。系统先校验整包再写入，先前的作答和订正继续关联原案例。内置人物由项目数据包维护，日常补充资料可直接进该人物的「素材管理」。
