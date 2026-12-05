# WorkBuddy 技能包的发布与交付

给维护者看。本页从 `AGENTS.md` 和 `README.md` 移来，规则原文不变。用户怎么装见 [README](../../README.md#workbuddy-skill) 和 [技能说明](../../skills/askill/SKILL.md)。

<a id="workbuddy-release"></a>

## 交付基线

- GitHub 公开工作台源码、Skill、人物方法归纳和来源链接，以及「实际怎么做」用到的精简成交、持仓表和成交日前后的发言摘录（每天至多 3 条、每条附原帖链接，用 `scripts/export_public_mentor_deeds.py` 导出到 `knowledge/mentors/deeds/`）。其余论坛原帖全文、原图与裁剪图、OCR、逐字问答及配套完整 ZIP 仅本机交付。用 `scripts/export_public_mentor_profiles.py` 生成公开版人物资料，在独立的公开检出中暂存并审查发布文件。运行 `scripts/build-git-workspace-manifest.py --output <仓库外的清单路径>` 从公开 Git 索引生成小包的核验清单。

- 后续版本沿用 Askill 1.0.6 修复包的安装、启动、WorkBuddy 授权接入和手机穿透能力，继续在 `skills/askill/` 维护。原始对照件为工作区的 `delivery/Askill-1.0.6.zip`，SHA-256 为 `a7395e42af022df6f30c6527a95f2751103787e7f09d5c0010553fa3f4391707`。新版本另存。
- 用 `scripts/package-workbuddy-delivery.py` 将当次验收过的工作台主体与 Skill 放进同一份完整 ZIP，根目录保留 `SKILL.md`，排除本机私有数据和过往发布 ZIP。部署入口应能定位、校验并使用随包版本。
- WorkBuddy 的「上传技能」限制为 3 MB，`examples_zh` 和 `examples_en` 各最多 3 个示例。仅更新 Skill 时沿用已验收的配套完整包，并为上传包指定新版本。例如 `python scripts/package-workbuddy-upload.py --bundle ../delivery/Askill-1.0.14.zip --checkout-manifest git-workspace.json --skill-version 1.0.17 --output ../delivery/Askill-Skill-1.0.17.zip`。`git-workspace.json` 为本次公开工作树的校验清单。完整包和小包均用各自的版本号另存。`assets/askill/Askill-WorkBuddy-Skill.zip` 对应公开的上传包，完整包单独本地交付。
- 从最终完整 ZIP 解压到新目录，核对工作台主体与本次优化版本一致，并通过随包入口验证一项本次改动。核对上传 ZIP 的大小、根目录技能入口和匹配的完整包，从上传包验证配套工作台。复跑 WorkBuddy 接入、手机链接开启／查询／关闭和未授权访问拒绝的回归，确认两份实际交付件分别与其下载件一致。

## 打包命令

维护者用 Python 3.11 或更高版本在项目根目录打包。工作台更新时用 `scripts/package-workbuddy-delivery.py` 生成新的完整包。Skill 2.5.0 配套工作台 2.5.0，按 WorkBuddy 的要求在每种语言中最多提供三个示例。

```bash
python scripts/build-git-workspace-manifest.py --output ../delivery/git-workspace.json
python scripts/package-workbuddy-delivery.py --output ../delivery/Askill-2.5.0.zip
python scripts/package-workbuddy-upload.py --bundle ../delivery/Askill-2.5.0.zip --checkout-manifest ../delivery/git-workspace.json --output ../delivery/Askill-Skill-2.5.0.zip
```
