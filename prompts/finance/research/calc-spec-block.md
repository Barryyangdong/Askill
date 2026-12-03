---
id: finance.research.calc-spec-block
version: 1
description: 计算函数契约的包裹说明
variables: [spec]
---
【计算函数契约】calculate 的 function 与 args 以此为准,参数名照抄、不要猜。契约里的命令行写法对应 calculate 的字段:实参 JSON = args,--evidence = evidence_ids,--calc = calculation_ids;序列输入(history_csv / history_json)整体放进 args。退出码等是产品内部细节,结果看 calculate 的返回。
<<<CALC_SPEC_BEGIN>>>
{{spec}}
<<<CALC_SPEC_END>>>
