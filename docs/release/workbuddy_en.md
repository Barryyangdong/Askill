# Releasing the WorkBuddy skill package

For maintainers. Moved from `README_en.md`. The full delivery baseline (what goes public, what stays local, how both packages are verified) is in Chinese only: [workbuddy.md](workbuddy.md). For installing, see the [README](../../README_en.md#workbuddy-skill) and the [skill instructions](../../skills/askill/SKILL.md).

## Packaging commands

Maintainers can use Python 3.11 or later at the project root. For a new workbench release, build its full bundle with `scripts/package-workbuddy-delivery.py`. Skill 2.2.0 ships with workbench 2.2.0 and provides up to three examples per language for the WorkBuddy importer.

```bash
python scripts/build-git-workspace-manifest.py --output ../delivery/git-workspace.json
python scripts/package-workbuddy-delivery.py --output ../delivery/Askill-2.2.0.zip
python scripts/package-workbuddy-upload.py --bundle ../delivery/Askill-2.2.0.zip --checkout-manifest ../delivery/git-workspace.json --output ../delivery/Askill-Skill-2.2.0.zip
```
